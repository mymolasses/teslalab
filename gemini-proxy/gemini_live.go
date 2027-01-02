package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type GeminiCallbacks struct {
	OnUserTranscript func(text string)
	OnModelText      func(text string)
	OnModelSnapshot  func(text string)
	OnModelAudio     func(pcm24k []byte)
	OnToolCall       func(calls []ToolCall)
	OnInterrupted    func()
	OnTurnComplete   func()
	OnError          func(err error)
}

type GeminiLiveClient struct {
	chat         conversation
	apiKey       string
	model                string
	voice                string
	proxyURL             string
	systemPrompt         string
	vadSilenceDurationMs int
	vadPrefixPaddingMs   int
	vadStartSensitivity  string
	vadEndSensitivity    string
	vadActivityHandling  string
	cb                   GeminiCallbacks

	mu          sync.Mutex
	conn        *websocket.Conn
	closed      bool
	ready, done     chan struct{}
	readyOnce       sync.Once
	turnHasOutTrans bool
}

func NewGeminiLiveClient(cfg Config, systemPrompt string, cb GeminiCallbacks) *GeminiLiveClient {
	model := cfg.GeminiModel
	if model == "" {
		model = "gemini-2.5-flash-native-audio-latest"
	}
	voice := cfg.GeminiVoice
	if voice == "" {
		voice = "Kore"
	}
	return &GeminiLiveClient{
		apiKey:               strings.TrimSpace(cfg.GeminiAPIKey),
		model:                model,
		voice:                voice,
		proxyURL:             strings.TrimSpace(cfg.ProxyURL),
		systemPrompt:         systemPrompt,
		vadSilenceDurationMs: cfg.VADSilenceDurationMs,
		vadPrefixPaddingMs:   cfg.VADPrefixPaddingMs,
		vadStartSensitivity:  strings.TrimSpace(cfg.VADStartSensitivity),
		vadEndSensitivity:    strings.TrimSpace(cfg.VADEndSensitivity),
		vadActivityHandling:  strings.TrimSpace(cfg.VADActivityHandling),
		cb:                   cb,
	}
}

func (g *GeminiLiveClient) realtimeInputConfig() map[string]any {
	silenceMs := g.vadSilenceDurationMs
	if silenceMs <= 0 {
		silenceMs = 400
	}
	prefixMs := g.vadPrefixPaddingMs
	if prefixMs <= 0 {
		prefixMs = 250
	}
	startSens := g.vadStartSensitivity
	if startSens == "" {
		startSens = "START_SENSITIVITY_LOW"
	}
	endSens := g.vadEndSensitivity
	if endSens == "" {
		endSens = "END_SENSITIVITY_HIGH"
	}
	cfg := map[string]any{
		"automaticActivityDetection": map[string]any{
			"silenceDurationMs":        silenceMs,
			"prefixPaddingMs":          prefixMs,
			"startOfSpeechSensitivity": startSens,
			"endOfSpeechSensitivity":   endSens,
		},
	}
	if g.vadActivityHandling != "" {
		cfg["activityHandling"] = g.vadActivityHandling
	}
	return cfg
}

func readUpstreamDNS() []string {
	var servers []string
	if b, err := os.ReadFile("/var/run/connman/resolv.conf"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			f := strings.Fields(line)
			if len(f) >= 2 && f[0] == "nameserver" && f[1] != "127.0.0.1" && net.ParseIP(f[1]) != nil {
				servers = append(servers, f[1])
			}
		}
	}
	for _, fb := range []string{"8.8.8.8", "1.1.1.1"} {
		found := false
		for _, s := range servers {
			if s == fb {
				found = true
				break
			}
		}
		if !found {
			servers = append(servers, fb)
		}
	}
	return servers
}

type dnsCacheEntry struct {
	ips     []string
	expires time.Time
}

var (
	dnsCacheMu sync.RWMutex
	dnsCache   = map[string]dnsCacheEntry{}
)

func getCachedIPs(host string) []string {
	dnsCacheMu.RLock()
	e, ok := dnsCache[host]
	dnsCacheMu.RUnlock()
	if ok && time.Now().Before(e.expires) && len(e.ips) > 0 {
		return e.ips
	}
	return nil
}

func setCachedIPs(host string, ips []string) {
	if len(ips) == 0 {
		return
	}
	dnsCacheMu.Lock()
	dnsCache[host] = dnsCacheEntry{ips: ips, expires: time.Now().Add(5 * time.Minute)}
	dnsCacheMu.Unlock()
}

func invalidateCachedIPs(host string) {
	dnsCacheMu.Lock()
	delete(dnsCache, host)
	dnsCacheMu.Unlock()
}

func dialBypassDnsmasq(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return (&net.Dialer{Timeout: 8 * time.Second}).DialContext(ctx, network, addr)
	}
	if net.ParseIP(host) == nil && (strings.HasSuffix(host, "googleapis.com") || strings.HasSuffix(host, "google.com")) {
		if cached := getCachedIPs(host); len(cached) > 0 {
			for _, ipStr := range cached {
				if c, derr := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ipStr, port)); derr == nil {
					return c, nil
				}
			}
			invalidateCachedIPs(host)
		}
		for _, ns := range readUpstreamDNS() {
			r := &net.Resolver{
				PreferGo: true,
				Dial: func(dctx context.Context, netw, _ string) (net.Conn, error) {
					return (&net.Dialer{Timeout: 2500 * time.Millisecond}).DialContext(dctx, "udp", net.JoinHostPort(ns, "53"))
				},
			}
			ips, rerr := r.LookupIPAddr(ctx, host)
			if rerr != nil || len(ips) == 0 {
				continue
			}
			var v4s []string
			for _, ip := range ips {
				if ip4 := ip.IP.To4(); ip4 != nil {
					v4s = append(v4s, ip4.String())
				}
			}
			for _, ipStr := range v4s {
				if c, derr := (&net.Dialer{Timeout: 6 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ipStr, port)); derr == nil {
					setCachedIPs(host, v4s)
					return c, nil
				}
			}
			if c, derr := (&net.Dialer{Timeout: 6 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port)); derr == nil {
				setCachedIPs(host, []string{ips[0].IP.String()})
				return c, nil
			}
		}
	}
	return (&net.Dialer{Timeout: 8 * time.Second}).DialContext(ctx, network, addr)
}

func (g *GeminiLiveClient) Connect(ctx context.Context) error {
	if g.apiKey == "" {
		return fmt.Errorf("GEMINI_API_KEY is empty")
	}
	wsURL := "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" + url.QueryEscape(g.apiKey)

	dialer := websocket.Dialer{
		HandshakeTimeout: 10 * time.Second,
		NetDialContext:   dialBypassDnsmasq,
	}
	if g.proxyURL != "" {
		pu, err := url.Parse(g.proxyURL)
		if err != nil {
			return fmt.Errorf("invalid proxy_url %q: %w", g.proxyURL, err)
		}
		dialer.Proxy = http.ProxyURL(pu)
	}

	return g.connectWith(ctx, func() (*websocket.Conn, error) {
		conn, resp, err := dialer.DialContext(ctx, wsURL, nil)
		if err != nil && resp != nil {
			return nil, fmt.Errorf("gemini live dial status=%d: %w", resp.StatusCode, err)
		}
		return conn, err
	})
}

var errThinkingRejected = errors.New("thinking configuration rejected")

func (g *GeminiLiveClient) connectWith(ctx context.Context, dial func() (*websocket.Conn, error)) error {
	conn, err := dial()
	if err != nil {
		return err
	}
	err = g.setup(ctx, conn)
	if err != errThinkingRejected || ctx.Err() != nil {
		return err
	}
	conn, err = dial()
	if err != nil {
		return err
	}
	return g.setupOptions(ctx, conn, nil)
}
func (g *GeminiLiveClient) setup(ctx context.Context, conn *websocket.Conn) error {
	return g.setupOptions(ctx, conn, thinkingConfigForModel(g.model))
}
func (g *GeminiLiveClient) setupOptions(ctx context.Context, conn *websocket.Conn, tc map[string]any) error {
	g.mu.Lock()
	g.conn = conn
	g.closed = false
	g.mu.Unlock()

	modelName := strings.ToLower(strings.TrimSpace(g.model))
	if !strings.HasPrefix(modelName, "models/") {
		modelName = "models/" + modelName
	}

	genCfg := map[string]any{
		"responseModalities": []string{"AUDIO"},
		"speechConfig": map[string]any{
			"voiceConfig": map[string]any{
				"prebuiltVoiceConfig": map[string]any{
					"voiceName": g.voice,
				},
			},
		},
	}
	if tc != nil {
		genCfg["thinkingConfig"] = tc
	}

	setup := map[string]any{
		"setup": map[string]any{
			"model":            modelName,
			"generationConfig": genCfg,
			"realtimeInputConfig": g.realtimeInputConfig(),
			"systemInstruction": map[string]any{
				"parts": []map[string]string{
					{"text": g.systemPrompt + " 规则：1)仅输出大陆简体普通话，地名按当前城市纠偏同音字再调 navigate_to；回家/去公司直接传 home/work，不追问。2)前方第N个路口左转/右转/掉头必须调 turn_at_intersection(direction,count)。3)涉及控车/导航/媒体/电话必须先调工具再口头确认，严禁未调用就声称已执行；工具完成后回复极简（不超过6字，如“好的已开启”）。"},
				},
			},
			"tools": []map[string]any{
				{
					"functionDeclarations": toolDeclarations(),
				},
			},
			"inputAudioTranscription":  map[string]any{},
			"outputAudioTranscription": map[string]any{},
		},
	}

	if err := g.writeJSON(setup); err != nil {
		_ = g.Close()
		return fmt.Errorf("gemini setup send: %w", err)
	}

	g.ready = make(chan struct{})
	g.done = make(chan struct{})
	conn.SetReadLimit(4 << 20)
	rejected := make(chan struct{}, 1)
	go g.readLoop(conn, tc != nil, rejected)
	go g.pingLoop(conn, g.done)
	select {
	case <-g.ready:
	case <-ctx.Done():
		g.Close()
		return ctx.Err()
	case <-g.done:
		select {
		case <-rejected:
			return errThinkingRejected
		default:
		}
		return fmt.Errorf("closed before setupComplete")
	}
	return nil
}

func (g *GeminiLiveClient) writeJSON(v any) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.conn == nil || g.closed {
		return fmt.Errorf("gemini live connection closed")
	}
	g.conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	err := g.conn.WriteJSON(v)
	if err != nil {
		g.conn.Close()
		g.closed = true
	}
	return err
}

func thinkingConfigForModel(modelName string) map[string]any {
	m := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(modelName)), "models/")
	if strings.Contains(m, "extended-thinking") {
		return nil
	}
	switch {
	case strings.HasPrefix(m, "gemini-3"), strings.HasPrefix(m, "gemini-4"):
		return map[string]any{"thinkingLevel": "minimal"}
	case strings.HasPrefix(m, "gemini-2.5"):
		return map[string]any{"thinkingBudget": 0}
	}
	return nil
}
func thinkingRejected(message string) bool {
	m := strings.ReplaceAll(strings.ToLower(message), "_", "")
	field := strings.Contains(m, "thinkingconfig") || strings.Contains(m, "thinkinglevel") || strings.Contains(m, "thinkingbudget")
	return field && (strings.Contains(m, "unsupported") || strings.Contains(m, "not supported") || strings.Contains(m, "unknown name") || strings.Contains(m, "not allowed") || strings.Contains(m, "unknown field"))
}

func (g *GeminiLiveClient) SendRealtimePCM16k(pcm []byte) error {
	if len(pcm) == 0 {
		return nil
	}
	msg := map[string]any{
		"realtimeInput": map[string]any{
			"audio": map[string]string{
				"mimeType": "audio/pcm;rate=16000",
				"data":     base64.StdEncoding.EncodeToString(pcm),
			},
		},
	}
	return g.writeJSON(msg)
}

func (g *GeminiLiveClient) SendAudioStreamEnd() error {
	return g.writeJSON(map[string]any{
		"realtimeInput": map[string]any{
			"audioStreamEnd": true,
		},
	})
}

func (g *GeminiLiveClient) SendToolResponses(responses []ToolResponse) error {
	if len(responses) == 0 {
		return nil
	}
	return g.writeJSON(map[string]any{
		"toolResponse": map[string]any{
			"functionResponses": responses,
		},
	})
}

func (g *GeminiLiveClient) SendText(text string) error {
	return g.writeJSON(map[string]any{
		"clientContent": map[string]any{
			"turns": []map[string]any{
				{
					"role": "user",
					"parts": []map[string]string{
						{"text": text},
					},
				},
			},
			"turnComplete": true,
		},
	})
}

func (g *GeminiLiveClient) Close() error {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.closed = true
	if g.conn != nil {
		err := g.conn.Close()
		g.conn = nil
		return err
	}
	return nil
}

func (g *GeminiLiveClient) pingLoop(conn *websocket.Conn, done <-chan struct{}) {
	ticker := time.NewTicker(35 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			g.mu.Lock()
			if g.closed || g.conn != conn {
				g.mu.Unlock()
				return
			}
			err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(3*time.Second))
			if err != nil {
				conn.Close()
				g.closed = true
			}
			g.mu.Unlock()
			if err != nil {
				return
			}
		}
	}
}

func (g *GeminiLiveClient) readLoop(conn *websocket.Conn, tryThinking bool, rejected chan<- struct{}) {
	defer close(g.done)
	defer conn.Close()
	defer func() {
		g.mu.Lock()
		if g.conn == conn {
			g.conn = nil
			g.closed = true
		}
		g.mu.Unlock()
	}()

	for {
		conn.SetReadDeadline(time.Now().Add(3 * time.Minute))
		_, data, err := conn.ReadMessage()
		if tryThinking {
			select {
			case <-g.ready:
				tryThinking = false
			default:
			}
			if tryThinking {
				var response struct {
					Error struct {
						Message string
						Code    int
					}
				}
				var ce *websocket.CloseError
				if errors.As(err, &ce) && (ce.Code == 1008 || ce.Code == 1003) && thinkingRejected(ce.Text) ||
					err == nil && json.Unmarshal(data, &response) == nil && (response.Error.Code == 0 || response.Error.Code == 400) && thinkingRejected(response.Error.Message) {
					rejected <- struct{}{}
					return
				}
			}
		}
		if err != nil {
			g.mu.Lock()
			wasClosed := g.closed
			g.closed = true
			g.mu.Unlock()
			cb := g.callbacksSnapshot()
			if !wasClosed && cb.OnError != nil {
				cb.OnError(err)
			}
			return
		}
		g.handleEvent(data)
	}
}

func (g *GeminiLiveClient) handleEvent(data []byte) {
	cb := g.callbacksSnapshot()
	var msg struct {
		SetupComplete *struct{} `json:"setupComplete"`
		ToolCall      *struct {
			FunctionCalls []ToolCall `json:"functionCalls"`
		} `json:"toolCall"`
		ServerContent *struct {
			ModelTurn *struct {
				Parts []struct {
					Text       string `json:"text"`
					Thought    bool   `json:"thought"`
					InlineData *struct {
						MimeType string `json:"mimeType"`
						Data     string `json:"data"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"modelTurn"`
			InputTranscription *struct {
				Text string `json:"text"`
			} `json:"inputTranscription"`
			OutputTranscription *struct {
				Accumulated *string `json:"accumulated_response"`
				Text        string  `json:"text"`
			} `json:"outputTranscription"`
			TurnComplete bool `json:"turnComplete"`
			Interrupted  bool `json:"interrupted"`
		} `json:"serverContent"`
	}
	if err := json.Unmarshal(data, &msg); err != nil {
		log.Printf("[GEMINI] decode error: %v", err)
		return
	}
	if msg.SetupComplete != nil {
		g.readyOnce.Do(func() { close(g.ready) })
		log.Printf("[GEMINI] setupComplete model=%s voice=%s", g.model, g.voice)
		return
	}
	if msg.ToolCall != nil && len(msg.ToolCall.FunctionCalls) > 0 && cb.OnToolCall != nil {
		cb.OnToolCall(msg.ToolCall.FunctionCalls)
		return
	}
	sc := msg.ServerContent
	if sc == nil {
		return
	}
	if sc.Interrupted {
		g.turnHasOutTrans = false
		if cb.OnInterrupted != nil {
			cb.OnInterrupted()
		}
		// The interrupted payload belongs to the outgoing answer, even when
		// turnComplete and the tail of a PCM chunk arrive in this same message.
		g.interruptBoundary(sc.TurnComplete)
		return
	}
	// Some servers deliver turnComplete in its own event after interruption.
	// Do not attribute that tail to the following utterance.
	if g.consumeInterruptedTail(sc.TurnComplete) {
		return
	}
	if sc.InputTranscription != nil && sc.InputTranscription.Text != "" && cb.OnUserTranscript != nil {
		cb.OnUserTranscript(sc.InputTranscription.Text)
	}
	if tr := sc.OutputTranscription; tr != nil {
		if tr.Accumulated != nil && cb.OnModelSnapshot != nil {
			g.turnHasOutTrans = true
			cb.OnModelSnapshot(*tr.Accumulated)
		} else if tr.Text != "" && cb.OnModelText != nil {
			g.turnHasOutTrans = true
			cb.OnModelText(tr.Text)
		}
	}
	if sc.ModelTurn != nil {
		for _, p := range sc.ModelTurn.Parts {
			if !g.turnHasOutTrans && !p.Thought && p.Text != "" && cb.OnModelText != nil {
				cb.OnModelText(p.Text)
			}
			if p.InlineData != nil && p.InlineData.Data != "" && cb.OnModelAudio != nil {
				raw, err := base64.StdEncoding.DecodeString(p.InlineData.Data)
				if err == nil && len(raw) > 0 {
					cb.OnModelAudio(raw)
				}
			}
		}
	}
	if sc.TurnComplete {
		g.turnHasOutTrans = false
		defer g.completeInput()
	}
	if sc.TurnComplete && cb.OnTurnComplete != nil {
		cb.OnTurnComplete()
	}
}
