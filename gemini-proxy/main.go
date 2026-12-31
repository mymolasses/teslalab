// gemini-proxy — Route A bridge between Tesla car-assist (QUIC assistant-v1) and Gemini Live API.
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/quic-go/quic-go"
)

type proxyState struct {
	mu               sync.Mutex
	activeConns      int64
	lastSessionID    string
	lastInteraction  int
	lastCity         string
	lastAssistantTyp string
	lastCommand      string
	lastUserText     string
	lastModelText    string
	oggPackets       atomic.Uint64
	oggBytes         atomic.Uint64
	pcmSentBytes     atomic.Uint64
	replyAudioBytes  atomic.Uint64
}

var state proxyState
var (
	liveCfgMu   sync.RWMutex
	liveCfg     Config
	liveCfgPath string
	bridgesMu   sync.Mutex
	bridges     = map[*router]struct{}{}
)

func getLiveConfig() Config {
	liveCfgMu.RLock()
	defer liveCfgMu.RUnlock()
	return liveCfg
}

func applyLiveConfig(next Config) {
	liveCfgMu.Lock()
	// The controller can restart while a Live conversation is in progress.
	if liveCfg == next {
		liveCfgMu.Unlock()
		return
	}
	old := liveCfg
	liveCfg = next
	old.CaptionOffset = next.CaptionOffset
	old.HeyGrok = next.HeyGrok
	if old == next {
		liveCfgMu.Unlock()
		return
	}
	liveCfgMu.Unlock()

	bridgesMu.Lock()
	list := make([]*router, 0, len(bridges))
	for b := range bridges {
		list = append(list, b)
	}
	bridgesMu.Unlock()
	for _, b := range list {
		b.reload()
	}
	log.Printf("[CONFIG] reloaded model=%s voice=%s has_key=%v", next.GeminiModel, next.GeminiVoice, strings.TrimSpace(next.GeminiAPIKey) != "")
}

var (
	opusToolsOnce sync.Once
	opusencPath   string
	opusdecPath   string
)

func resolveOpusTools() (enc, dec string) {
	opusToolsOnce.Do(func() {
		if p, err := exec.LookPath("/usr/bin/opusenc"); err == nil {
			opusencPath = p
		} else if p, err := exec.LookPath("opusenc"); err == nil {
			opusencPath = p
		}
		if p, err := exec.LookPath("/usr/bin/opusdec"); err == nil {
			opusdecPath = p
		} else if p, err := exec.LookPath("opusdec"); err == nil {
			opusdecPath = p
		}
	})
	return opusencPath, opusdecPath
}

type prewarmedEncoder struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout io.ReadCloser
	stderr *capped
}

type sessionBridge struct {
	firstStart atomic.Int64
	captions   captions
	cfg        Config
	conn       quic.Connection
	*control
	ctx        context.Context
	cancel     context.CancelFunc
	dial       func() (*GeminiLiveClient, error)
	flight     *flight
	retry      time.Time
	nav        chan []byte
	once       sync.Once
	jobs       chan func()
	seen       map[string]bool
	audio      atomic.Bool
	tools      atomic.Bool
	started    bool
	session    string
	idx        int
	city       string
	gemMu      sync.Mutex
	gemini     *GeminiLiveClient
	epoch      atomic.Uint64
	replyOwner *GeminiLiveClient
	navID      atomic.Pointer[string]
	replyMu    sync.Mutex
	replySt    quic.SendStream
	replyCmd   *exec.Cmd
	replyIn    io.WriteCloser
	replyDone  chan struct{}
	replyErr   *capped
	warmEnc    *prewarmedEncoder
}

func (s *sessionBridge) startOpusenc() (*prewarmedEncoder, error) {
	encBin, _ := resolveOpusTools()
	if encBin == "" {
		return nil, fmt.Errorf("opusenc not found")
	}
	cmd := exec.CommandContext(s.ctx, encBin,
		"--quiet",
		"--raw",
		"--raw-bits", "16",
		"--raw-rate", "24000",
		"--raw-chan", "1",
		"--bitrate", "48",
		"--framesize", "20",
		"--max-delay", "0",
		"--speech",
		"-",
		"-",
	)
	unbufSo := filepath.Join(s.cfg.CertDir, "libunbuf.so")
	if _, stErr := os.Stat(unbufSo); stErr == nil {
		cmd.Env = append(os.Environ(), "LD_PRELOAD="+unbufSo)
	}
	errBuf := &capped{}
	cmd.WaitDelay = time.Second
	cmd.Stderr = errBuf
	stdin, pErr := cmd.StdinPipe()
	stdout, oErr := cmd.StdoutPipe()
	if pErr != nil || oErr != nil {
		if stdin != nil {
			stdin.Close()
		}
		if stdout != nil {
			stdout.Close()
		}
		return nil, fmt.Errorf("opusenc pipe failed: %v %v", pErr, oErr)
	}
	if err := cmd.Start(); err != nil {
		stdin.Close()
		stdout.Close()
		return nil, err
	}
	return &prewarmedEncoder{cmd: cmd, stdin: stdin, stdout: stdout, stderr: errBuf}, nil
}

func discardEncoder(enc *prewarmedEncoder) {
	if enc == nil {
		return
	}
	_ = enc.stdin.Close()
	_ = enc.stdout.Close()
	if enc.cmd != nil && enc.cmd.Process != nil {
		_ = enc.cmd.Process.Kill()
		_ = enc.cmd.Wait()
	}
}

func (s *sessionBridge) prewarmReplyEncoder() {
	if s.ctx.Err() != nil {
		return
	}
	s.replyMu.Lock()
	if s.warmEnc != nil || s.replyIn != nil {
		s.replyMu.Unlock()
		return
	}
	s.replyMu.Unlock()
	enc, err := s.startOpusenc()
	if err != nil {
		return
	}
	s.replyMu.Lock()
	if s.ctx.Err() != nil || s.warmEnc != nil || s.replyIn != nil {
		s.replyMu.Unlock()
		discardEncoder(enc)
		return
	}
	s.warmEnc = enc
	s.replyMu.Unlock()
}

// closeReplyStream gracefully flushes opusenc and waits for all repacked Ogg pages
// to be written to the QUIC stream before closing it (prevents mid-sentence cutoffs).
func (s *sessionBridge) closeReplyStream() {
	s.replyMu.Lock()
	in := s.replyIn
	cmd := s.replyCmd
	st := s.replySt
	done := s.replyDone
	errBuf := s.replyErr
	s.replyIn = nil
	s.replyCmd = nil
	s.replySt = nil
	s.replyDone = nil
	s.replyErr = nil
	s.replyMu.Unlock()

	s.finish(in, cmd, st, done, errBuf, false)
}
func (s *sessionBridge) abortReplyStream() {
	s.replyMu.Lock()
	in, cmd, st, done, errBuf, warm := s.replyIn, s.replyCmd, s.replySt, s.replyDone, s.replyErr, s.warmEnc
	s.replyIn = nil
	s.replyCmd = nil
	s.replySt = nil
	s.replyDone = nil
	s.replyErr = nil
	s.warmEnc = nil
	s.replyMu.Unlock()
	discardEncoder(warm)
	s.finish(in, cmd, st, done, errBuf, true)
}
func (s *sessionBridge) finish(in io.WriteCloser, cmd *exec.Cmd, st quic.SendStream, done chan struct{}, errBuf *capped, abort bool) {
	if st == nil {
		return
	}
	if cmd != nil {
		if abort {
			st.CancelWrite(1)
			cmd.Process.Kill()
		}
		in.Close()
		select {
		case <-done:
		case <-s.ctx.Done():
			st.CancelWrite(1)
			cmd.Process.Kill()
		case <-time.After(3 * time.Second):
			st.CancelWrite(1)
			cmd.Process.Kill()
		}
		timer := time.AfterFunc(time.Second, func() { cmd.Process.Kill() })
		cmd.Wait()
		timer.Stop()
		if errBuf != nil && errBuf.Len() > 0 {
			log.Printf("[REPLY] %s", errBuf.String())
		}
	}
	if abort {
		st.CancelWrite(1)
	} else {
		st.Close()
	}
}

func (s *sessionBridge) writeReplyPCM24k(pcm []byte) {
	if len(pcm) == 0 {
		return
	}
	s.replyMu.Lock()
	if s.replyIn == nil {
		warm := s.warmEnc
		s.warmEnc = nil
		ctx, cancel := context.WithTimeout(s.ctx, 5*time.Second)
		st, err := s.conn.OpenUniStreamSync(ctx)
		cancel()
		if err != nil {
			s.replyMu.Unlock()
			discardEncoder(warm)
			log.Printf("[REPLY] OpenUniStreamSync failed: %v", err)
			return
		}
		enc := warm
		if enc == nil {
			enc, err = s.startOpusenc()
		}
		if enc == nil {
			// Fallback: send raw 24kHz s16le PCM if opusenc is absent.
			s.replySt = st
			s.replyIn = st
			s.replyMu.Unlock()
			log.Printf("[REPLY] opened raw PCM UNI stream=%d (opusenc unavailable: %v)", st.StreamID(), err)
		} else {
			done := make(chan struct{})
			s.replySt = st
			s.replyCmd = enc.cmd
			s.replyIn = enc.stdin
			s.replyErr = enc.stderr
			s.replyDone = done
			sid := st.StreamID()
			wasWarm := warm != nil
			s.replyMu.Unlock()
			log.Printf("[REPLY] opened Ogg/Opus UNI stream=%d via opusenc (20ms unbuf warm=%v)", sid, wasWarm)
			go func(r io.Reader, w quic.SendStream, id quic.StreamID, ch chan struct{}) {
				defer close(ch)
				n, err := repackOggOnePacketPerPage(r, deadlineWriter{w}, 960)
				encoded.Add(int64(n))
				log.Printf("[REPLY] stream=%d sent repacked ogg_bytes=%d err=%v", id, n, err)
			}(enc.stdout, st, sid, done)
		}
	} else {
		s.replyMu.Unlock()
	}

	s.replyMu.Lock()
	in := s.replyIn
	cmd := s.replyCmd
	st := s.replySt
	s.replyMu.Unlock()
	if in != nil {
		if cmd != nil {
			t := time.AfterFunc(3*time.Second, func() { cmd.Process.Kill() })
			defer t.Stop()
		} else if st != nil {
			st.SetWriteDeadline(time.Now().Add(3 * time.Second))
		}
		if n, err := in.Write(pcm); err != nil {
			log.Printf("[REPLY] write pcm err: %v", err)
			s.closeReplyStream()
		} else if n > 0 && s.replyOwner != nil {
			s.audioSubmitted(s.replyOwner, n)
		}
	}
}

func (s *sessionBridge) sendCtrl(obj map[string]any) error {
	s.ctrlMu.Lock()
	defer s.ctrlMu.Unlock()
	if s.ctrl == nil || s.ctx.Err() != nil {
		return context.Canceled
	}
	s.ctrl.SetWriteDeadline(time.Now().Add(2 * time.Second))
	return writeJSONMsg(s.ctrl, obj)
}

func (s *sessionBridge) closeGemini() {
	s.releaseGuard()
	s.cancel()
	s.replyMu.Lock()
	warm := s.warmEnc
	s.warmEnc = nil
	s.replyMu.Unlock()
	discardEncoder(warm)
	s.gemMu.Lock()
	g := s.gemini
	s.gemini = nil
	s.gemMu.Unlock()
	if g != nil {
		g.Close()
	}
}
func (s *sessionBridge) connect() (*GeminiLiveClient, error) {
	prompt := s.cfg.SystemPrompt
	if s.city != "" {
		prompt += " 当前车辆位于中国大陆" + s.city + "。用户说导航目的地或路名时，请优先按" + s.city + "当地常见简体中文地名/商圈/路名理解并纠正同音字。"
	}

	g := NewGeminiLiveClient(s.cfg, prompt, GeminiCallbacks{})
	cb := s.callbacks(g)
	g.chat.callbacks.Store(&cb)

	ctx, cancel := context.WithTimeout(s.ctx, 12*time.Second)
	defer cancel()
	if err := g.Connect(ctx); err != nil {
		return nil, err
	}

	return g, nil
}
func (s *sessionBridge) callbacks(g *GeminiLiveClient) GeminiCallbacks {
	return GeminiCallbacks{
		OnUserTranscript: func(text string) {
			if !s.valid(g) {
				return
			}
			log.Printf("[GEMINI USER] %s", text)
			state.mu.Lock()
			if s.ctx.Err() == nil && state.lastSessionID == s.session && state.lastInteraction == s.idx {
				state.lastUserText = mergeCaption(state.lastUserText, text, false)
			}
			state.mu.Unlock()
			_ = s.sendCtrl(map[string]any{
				"command":         "user_transcript",
				"session_id":      s.session,
				"interaction_idx": s.idx,
				"transcript":      text,
				"user_transcript": text,
			})
		},
		OnModelText: func(text string) {
			s.enqueue(g, func() { s.addCaption(g, text, false) })
		},
		OnModelSnapshot: func(text string) { s.enqueue(g, func() { s.addCaption(g, text, true) }) },
		OnModelAudio: func(pcm24k []byte) {
			if !s.valid(g) {
				return
			}
			state.replyAudioBytes.Add(uint64(len(pcm24k)))
			if len(pcm24k) > 128<<10 {
				s.cancel()
				g.Close()
				return
			}
			s.enqueue(g, func() {
				if s.replyOwner != g {
					if s.replyOwner != nil {
						s.abortReplyStream()
					}
					s.replyOwner = g
				}
				s.writeReplyPCM24k(pcm24k)
			})
		},
		OnToolCall: func(calls []ToolCall) {
			if !s.valid(g) {
				return
			}
			if !s.tools.CompareAndSwap(false, true) {
				var rejected []ToolResponse
				for _, c := range calls {
					rejected = append(rejected, ToolResponse{ID: c.ID, Name: c.Name, Response: map[string]any{"ok": false, "error": "busy"}})
				}
				_ = g.SendToolResponses(rejected)
				return
			}
			go func() {
				defer s.tools.Store(false)
				var resps []ToolResponse
				for _, c := range calls {
					if !s.valid(g) {
						return
					}
					if c.ID != "" {
						if s.seen[c.ID] || len(s.seen) >= 256 {
							resps = append(resps, ToolResponse{ID: c.ID, Name: c.Name, Response: map[string]any{"ok": false, "error": "duplicate or limit"}})
							continue
						}
						s.seen[c.ID] = true
					}
					res := s.executeVehicleTool(s.session, s.idx, c)
					resps = append(resps, ToolResponse{
						ID:       c.ID,
						Name:     c.Name,
						Response: res,
					})
				}
				if s.valid(g) && len(resps) > 0 {
					if err := g.SendToolResponses(resps); err != nil {
						log.Print(err)
					}
				}
			}()
		},
		OnInterrupted: func() {
			log.Printf("[GEMINI] interrupted session=%s idx=%d", s.session, s.idx)
			if !s.valid(g) {
				return
			}
			s.epoch.Add(1)
			s.releaseGuard()
			s.enqueue(g, func() {
				s.finishCaptions(false)
				s.abortReplyStream()
				_ = s.sendCtrl(s.captionFrame(""))
				state.mu.Lock()
				if s.ctx.Err() == nil && state.lastSessionID == s.session && state.lastInteraction == s.idx {
					state.lastModelText = ""
				}
				state.mu.Unlock()
			})
		},
		OnTurnComplete: func() {
			epoch := s.epoch.Load()
			log.Printf("[GEMINI] turnComplete session=%s idx=%d", s.session, s.idx)
			s.enqueue(g, func() {
				s.closeReplyStream()
				s.drainCaptions(g, epoch)
				if !s.valid(g) || epoch != s.epoch.Load() {
					return
				}
				_ = s.sendCtrl(map[string]any{
					"command":         "reply_done",
					"session_id":      s.session,
					"interaction_idx": s.idx,
				})
			})
		},
		OnError: func(err error) {
			if s.valid(g) {
				s.epoch.Add(1)
				s.releaseGuard()
				s.enqueue(g, func() { s.finishCaptions(false); s.abortReplyStream() })
			}
			log.Printf("[GEMINI ERR] %v", err)
		},
	}
}
func (r *router) handleControlMessage(payload []byte) {
	var msg map[string]any
	if err := json.Unmarshal(payload, &msg); err != nil {
		log.Printf("[CTRL] invalid json len=%d: %v", len(payload), err)
		return
	}
	cmd, _ := msg["command"].(string)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return
	}
	s := r.current
	sid, _ := msg["session_id"].(string)
	idx, has := msg["interaction_idx"].(float64)
	if sid == "" {
		sid = s.session
	}
	if !has {
		idx = float64(s.idx)
	}
	if idx < 0 || idx > 2147483647 || idx != float64(int(idx)) {
		return
	}
	changed := sid != s.session || int(idx) != s.idx
	if sid == s.session && has && int(idx) < s.idx && (cmd == "interaction_new" || cmd == "interaction_start") {
		return
	}
	if cmd == "interaction_new" && !changed && s.started && s.ctx.Err() == nil && has {
		return
	}
	if cmd == "register_results" {
		id := s.navID.Load()
		callID, _ := msg["tool_call_id"].(string)
		if id == nil || callID != "" && callID != *id || !has || msg["session_id"] != s.session || changed || !s.tools.Load() || s.ctx.Err() != nil {
			stale.Add(1)
			return
		}
		select {
		case s.nav <- payload:
		default:
			overflows.Add(1)
		}
		return
	}
	switch cmd {
	case "session_end", "session_close", "session_cancel", "session_ended", "disconnected":
		if sid == s.session {
			s.closeGemini()
		}
		return
	}
	if cmd == "interaction_cancel" && changed {
		return
	}
	city, _ := msg["ctx_city"].(string)
	if city == "" {
		city = s.city
	}
	switch cmd {
	case "connected", "session_new", "interaction_new", "interaction_start":
		if changed || s.ctx.Err() != nil || cmd == "session_new" || cmd == "interaction_new" && s.started && !has || city != s.city && !s.started {
			if cmd == "session_new" && (s.started || s.session != "" || s.ctx.Err() != nil) {
				r.rotate(sid, int(idx), city)
			} else {
				r.nextTurn(sid, int(idx), city)
			}
			s = r.current
		}
		if cmd == "interaction_start" {
			s.started = true
			if s.firstStart.CompareAndSwap(0, time.Now().UnixNano()) {
				turnCount.Add(1)
			}
			s.guard(2500 * time.Millisecond)
		}
	case "vehicle_context_update":
		if city != s.city && !s.started {
			r.nextTurn(s.session, s.idx, city)
			s = r.current
		}
	}
	if at, ok := msg["assistant_type"].(string); ok && at != "" {
		state.mu.Lock()
		state.lastAssistantTyp = at
		state.mu.Unlock()
	}

	state.mu.Lock()
	if state.lastSessionID != s.session || state.lastInteraction != s.idx || cmd == "session_new" {
		state.lastUserText = ""
		state.lastModelText = ""
	}
	state.lastCommand = cmd
	state.lastSessionID = s.session
	state.lastInteraction = s.idx
	if s.city != "" {
		state.lastCity = s.city
	}
	state.mu.Unlock()

	log.Printf("[CTRL] cmd=%s session=%s idx=%d len=%d", cmd, s.session, s.idx, len(payload))

	switch cmd {
	case "connected":
		// Pre-warm a hot standby Gemini Live WebSocket as soon as car-assist connects.
		if strings.TrimSpace(s.cfg.GeminiAPIKey) != "" {
			go func() {
				if _, err := s.ensureGemini(); err != nil {
					log.Printf("[GEMINI] standby prewarm failed: %v", err)
				}
			}()
		}

	case "interaction_new":
		state.mu.Lock()
		state.lastModelText = ""
		state.lastUserText = ""
		state.mu.Unlock()
		// Start only after the turn identity is known.

		if strings.TrimSpace(s.cfg.GeminiAPIKey) != "" {
			go func() {
				if _, err := s.ensureGemini(); err != nil {
					log.Printf("[GEMINI] prewarm connect failed: %v", err)
				}
			}()
		}

	case "vehicle_context_update":
		// Already captured vehicle city/app context; no reply required.
	case "interaction_start":
		// Immediately acknowledge so car-assist does not stall on interaction_ack_timeout.
		_ = s.sendCtrl(map[string]any{
			"command":         "interaction_ack",
			"session_id":      s.session,
			"interaction_idx": s.idx,
			"msec":            0,
		})
		if strings.TrimSpace(s.cfg.GeminiAPIKey) != "" {
			go s.prewarmReplyEncoder()
			go func() {
				if _, err := s.ensureGemini(); err != nil {
					log.Printf("[GEMINI] connect failed on interaction_start: %v", err)
				}
			}()
		} else {
			log.Printf("[GEMINI] api key not configured; running in ack+capture mode")
		}
	case "interaction_cancel":
		cancels.Add(1)
		s.cancelTurn()
	case "shadow_compare":
		// Diagnostic telemetry only.
	}
}

func (s *router) handleControlStream(st quic.Stream) {
	defer st.Close()
	for {
		msgType, payload, err := readFramedMsg(st)
		if err != nil {
			log.Printf("[CTRL] stream=%d closed: %v", st.StreamID(), err)
			return
		}
		if msgType == msgTypeJSON {
			s.handleControlMessage(payload)
		} else {
			log.Printf("[CTRL] stream=%d non-json type=%d len=%d", st.StreamID(), msgType, len(payload))
		}
	}
}

// handleAudioUniStream consumes car-assist's raw Ogg Opus stream on UNI stream 2.
// If ffmpeg is available and Gemini is configured, it transcodes Ogg/Opus -> PCM s16le 16kHz mono
// and streams it directly to Gemini Live realtimeInput.
func (s *sessionBridge) handleAudioUniStream(st quic.ReceiveStream) {
	if !s.audio.CompareAndSwap(false, true) || s.ctx.Err() != nil {
		st.CancelRead(1)
		return
	}
	defer s.audio.Store(false)
	ctx, cancel := context.WithTimeout(s.ctx, 3*time.Minute)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { st.CancelRead(1) })
	defer stop()
	defer st.CancelRead(1)
	sid := st.StreamID()
	log.Printf("[AUDIO] UNI stream=%d opened", sid)

	var oggFile *os.File
	if s.cfg.DumpOggDir != "" {
		if err := os.MkdirAll(s.cfg.DumpOggDir, 0o755); err == nil {
			p := filepath.Join(s.cfg.DumpOggDir, fmt.Sprintf("mic-%d-s%d.ogg", time.Now().Unix(), sid))
			if f, err := os.Create(p); err == nil {
				oggFile = f
				defer f.Close()
				log.Printf("[AUDIO] dumping raw Ogg Opus to %s", p)
			}
		}
	}

	var src io.Reader = st
	if oggFile != nil {
		src = io.TeeReader(st, oggFile)
	}

	_, opusdecBin := resolveOpusTools()
	if opusdecBin != "" && strings.TrimSpace(s.cfg.GeminiAPIKey) != "" {
		s.streamViaOpusdec(ctx, src, opusdecBin, sid)
		return
	}

	if opusdecBin == "" {
		log.Printf("[AUDIO] opusdec not found; parsing Ogg Opus headers/packets only")
	}
	pkts := 0
	err := readOggOpusPackets(src, nil, func(pkt []byte, isHeader bool) error {
		pkts++
		state.oggPackets.Add(1)
		state.oggBytes.Add(uint64(len(pkt)))
		if isHeader || pkts <= 5 || pkts%50 == 0 {
			log.Printf("[AUDIO] stream=%d pkt#%d header=%v len=%d", sid, pkts, isHeader, len(pkt))
		}
		return nil
	})
	log.Printf("[AUDIO] stream=%d finished pkts=%d err=%v", sid, pkts, err)
}

func (s *sessionBridge) streamViaOpusdec(parent context.Context, src io.Reader, opusdecBin string, sid quic.StreamID) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()

	cmd := exec.CommandContext(ctx, opusdecBin,
		"--quiet",
		"--rate", "16000",
		"-",
		"-",
	)
	unbufSo := filepath.Join(s.cfg.CertDir, "libunbuf.so")
	if _, stErr := os.Stat(unbufSo); stErr == nil {
		cmd.Env = append(os.Environ(), "LD_PRELOAD="+unbufSo)
	}
	var stderr capped
	cmd.WaitDelay = time.Second
	cmd.Stderr = &stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		log.Printf("[AUDIO] opusdec stdin pipe failed: %v", err)
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		stdin.Close()
		log.Printf("[AUDIO] opusdec stdout pipe failed: %v", err)
		return
	}
	if err := cmd.Start(); err != nil {
		log.Printf("[AUDIO] opusdec start failed: %v", err)
		return
	}
	defer func() {
		cancel()
		_ = stdin.Close()
		_ = cmd.Wait()
		if stderr.Len() > 0 {
			log.Printf("[AUDIO] stream=%d opusdec stderr: %s", sid, strings.TrimSpace(stderr.String()))
		}
	}()

	var inBytes atomic.Uint64
	go func() {
		defer stdin.Close()
		n, rerr := rewriteOggStreamForOpusdec(src, stdin)
		inBytes.Store(uint64(n))
		if rerr != nil {
			log.Printf("[AUDIO] stream=%d ogg rewrite err: %v", sid, rerr)
		}
	}()

	gem, err := s.ensureGemini()
	if err != nil {
		log.Printf("[AUDIO] stream=%d gemini not ready: %v", sid, err)

		return
	}

	buf := make([]byte, 1280) // 40ms of 16kHz s16le mono for low-latency streaming
	sent := 0
	for {
		n, rerr := stdout.Read(buf)
		if n > 0 {
			sent += n
			state.pcmSentBytes.Add(uint64(n))
			err = gem.sendInput(ctx, s, buf[:n])
			if err == context.DeadlineExceeded && sent == n && ctx.Err() == nil && s.valid(gem) {
				// No old-turn boundary. Reconnect only before sending any new audio.
				drainTimeouts.Add(1)
				gem.Close()
				gem, err = s.ensureGemini()
				if err == nil {
					err = gem.sendInput(ctx, s, buf[:n])
				}
			}
			if err != nil {
				log.Printf("[AUDIO] stream=%d send pcm err: %v", sid, err)
				break
			}
		}
		if rerr != nil {
			break
		}
	}
	if gem != nil {
		gem.endInput(s)
	}
	log.Printf("[AUDIO] stream=%d opusdec->gemini finished ogg_in=%d pcm_bytes=%d", sid, inBytes.Load(), sent)
}

func handleConn(cfg Config, conn quic.Connection) {
	atomic.AddInt64(&state.activeConns, 1)
	defer atomic.AddInt64(&state.activeConns, -1)

	cid := conn.RemoteAddr().String()
	log.Printf("[CONN] accepted from %s proto=%s", cid, conn.ConnectionState().TLS.NegotiatedProtocol)

	sb := &router{control: &control{}, conn: conn}
	bridgesMu.Lock()
	sb.rotate("", 0, "")
	bridges[sb] = struct{}{}
	bridgesMu.Unlock()
	defer func() {
		bridgesMu.Lock()
		delete(bridges, sb)
		bridgesMu.Unlock()
		sb.mu.Lock()
		sb.closed = true
		sb.current.closeGemini()
		sb.mu.Unlock()
		sb.wg.Wait()
	}()

	sb.wg.Add(1)
	go func() {
		defer sb.wg.Done()
		for {
			st, err := conn.AcceptUniStream(context.Background())
			if err != nil {
				log.Printf("[CONN %s] AcceptUniStream done: %v", cid, err)
				return
			}
			sb.mu.Lock()
			s := sb.current
			sb.mu.Unlock()
			sb.wg.Add(1)
			go func() { defer sb.wg.Done(); s.handleAudioUniStream(st) }()
		}
	}()

	for {
		st, err := conn.AcceptStream(context.Background())
		if err != nil {
			log.Printf("[CONN %s] AcceptStream done: %v", cid, err)
			return
		}
		log.Printf("[BIDI %s] accepted stream=%d", cid, st.StreamID())
		sb.ctrlMu.Lock()
		if sb.ctrl != nil {
			sb.ctrl.CancelRead(1)
		}
		sb.ctrl = st
		sb.ctrlMu.Unlock()
		sb.wg.Add(1)
		go func() { defer sb.wg.Done(); sb.handleControlStream(st) }()
	}
}

func startAdminServer(cfg Config) {
	if cfg.AdminAddr == "" {
		return
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		cur := getLiveConfig()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":          true,
			"has_api_key": strings.TrimSpace(cur.GeminiAPIKey) != "",
			"model":       cur.GeminiModel,
			"voice":       cur.GeminiVoice,
			"api_version": 1,
			"version":     version, "turn_reuses": reused.Load(), "drain_timeouts": drainTimeouts.Load(), "dial_attempts": attempts.Load(), "dial_failures": failures.Load(), "cancels": cancels.Load(), "stale_results": stale.Load(), "overflows": overflows.Load(), "active_conns": atomic.LoadInt64(&state.activeConns),
		})
	})
	mux.HandleFunc("/status", func(w http.ResponseWriter, r *http.Request) {
		cur := getLiveConfig()
		state.mu.Lock()
		snap := map[string]any{
			"ok":            true,
			"has_api_key":   strings.TrimSpace(cur.GeminiAPIKey) != "",
			"model":         cur.GeminiModel,
			"voice":         cur.GeminiVoice,
			"system_prompt": cur.SystemPrompt,
			"api_version":   1,
			"version":       version, "turn_reuses": reused.Load(), "drain_timeouts": drainTimeouts.Load(), "dial_attempts": attempts.Load(), "dial_failures": failures.Load(), "cancels": cancels.Load(), "stale_results": stale.Load(), "overflows": overflows.Load(), "active_conns": atomic.LoadInt64(&state.activeConns),
			"last_session_id":  state.lastSessionID,
			"last_interaction": state.lastInteraction,
			"last_city":        state.lastCity,
			"last_assistant":   state.lastAssistantTyp,
			"hey_grok":         cur.HeyGrok, "wake_state": wakeStatus.Load(), "wake_stats": stats(), "caption_offset_ms": cur.CaptionOffset,
			"last_command":      state.lastCommand,
			"last_user_text":    state.lastUserText,
			"last_model_text":   state.lastModelText,
			"ogg_packets":       state.oggPackets.Load(),
			"ogg_bytes":         state.oggBytes.Load(),
			"pcm_sent_bytes":    state.pcmSentBytes.Load(),
			"reply_audio_bytes": state.replyAudioBytes.Load(),
		}
		state.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(snap)
	})
	mux.HandleFunc("/reload", func(w http.ResponseWriter, r *http.Request) {
		reloadMu.Lock()
		defer reloadMu.Unlock()
		next := getLiveConfig()
		if liveCfgPath != "" {
			if err := loadConfigFile(liveCfgPath, &next); err != nil {
				http.Error(w, "invalid config", 400)
				return
			}
		}
		if r.Body != nil {
			var patch struct {
				CaptionOffset *int   `json:"caption_offset_ms"`
				HeyGrok       *bool  `json:"hey_grok"`
				GeminiAPIKey  string `json:"gemini_api_key"`
				GeminiModel   string `json:"gemini_model"`
				GeminiVoice   string `json:"gemini_voice"`
				SystemPrompt  string `json:"system_prompt"`
				ProxyURL      string `json:"proxy_url"`
			}
			b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
			if err != nil {
				http.Error(w, "invalid body", 400)
				return
			}
			if len(bytes.TrimSpace(b)) > 0 {
				if json.Unmarshal(b, &patch) != nil {
					http.Error(w, "invalid JSON", 400)
					return
				}
				{
					if patch.CaptionOffset != nil {
						next.CaptionOffset = max(-500, min(500, *patch.CaptionOffset))
					}
					if patch.HeyGrok != nil {
						next.HeyGrok = *patch.HeyGrok
					}
					if strings.TrimSpace(patch.GeminiAPIKey) != "" {
						next.GeminiAPIKey = strings.TrimSpace(patch.GeminiAPIKey)
					}
					if strings.TrimSpace(patch.GeminiModel) != "" {
						next.GeminiModel = strings.TrimSpace(patch.GeminiModel)
					}
					if strings.TrimSpace(patch.GeminiVoice) != "" {
						next.GeminiVoice = strings.TrimSpace(patch.GeminiVoice)
					}
					if strings.TrimSpace(patch.SystemPrompt) != "" {
						next.SystemPrompt = strings.TrimSpace(patch.SystemPrompt)
					}
					if patch.ProxyURL != "" {
						next.ProxyURL = strings.TrimSpace(patch.ProxyURL)
					}
				}
			}
		}
		applyLiveConfig(next)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":          true,
			"model":       next.GeminiModel,
			"voice":       next.GeminiVoice,
			"has_api_key": strings.TrimSpace(next.GeminiAPIKey) != "",
		})
	})
	mux.HandleFunc("/exec-tool", func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("name")
		args := map[string]any{}
		for k, vs := range r.URL.Query() {
			if k == "name" || len(vs) == 0 {
				continue
			}
			args[k] = vs[0]
		}
		state.mu.Lock()
		sid := state.lastSessionID
		idx := state.lastInteraction
		state.mu.Unlock()
		if sid == "" {
			sid = "admin-test"
		}
		if idx <= 0 {
			idx = 1
		}
		s := &sessionBridge{ctx: r.Context(), nav: make(chan []byte, 8)}
		res := s.executeVehicleTool(sid, idx, ToolCall{ID: "admin-1", Name: name, Args: args})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(res)
	})
	mux.HandleFunc("/bench", func(w http.ResponseWriter, r *http.Request) {
		cur := getLiveConfig()
		if strings.TrimSpace(cur.GeminiAPIKey) == "" {
			http.Error(w, "GEMINI_API_KEY not configured", http.StatusBadRequest)
			return
		}
		models := []string{
			"gemini-2.5-flash-native-audio-latest",
			"gemini-2.5-flash-native-audio-preview-12-2025",
			"gemini-2.5-flash-native-audio-preview-09-2025",
			"gemini-3.1-flash-live-preview",
			"gemini-3.8-live",
			"gemini-4-live",
		}
		if qm := strings.TrimSpace(r.URL.Query().Get("models")); qm != "" {
			models = strings.Split(qm, ",")
		}
		type benchRes struct {
			Model        string `json:"model"`
			OK           bool   `json:"ok"`
			ConnectMs    int64  `json:"connect_ms"`
			FirstAudioMs int64  `json:"first_audio_ms"`
			TotalMs      int64  `json:"total_ms"`
			AudioBytes   int    `json:"audio_bytes"`
			Reply        string `json:"reply"`
			Error        string `json:"error,omitempty"`
		}
		results := make([]benchRes, 0, len(models))
		silence := make([]byte, 3200) // 100ms 16kHz PCM16
		for _, m := range models {
			m = strings.TrimSpace(m)
			if m == "" {
				continue
			}
			mc := cur
			mc.GeminiModel = m
			res := benchRes{Model: m}
			t0 := time.Now()
			var tFirst time.Time
			var out strings.Builder
			var audioBytes int
			var mu sync.Mutex
			var gemErr error
			done := make(chan struct{}, 1)
			var g *GeminiLiveClient
			g = NewGeminiLiveClient(mc, mc.SystemPrompt, GeminiCallbacks{
				OnModelText: func(t string) {
					mu.Lock()
					out.WriteString(t)
					mu.Unlock()
				},
				OnModelAudio: func(pcm []byte) {
					mu.Lock()
					if tFirst.IsZero() {
						tFirst = time.Now()
					}
					audioBytes += len(pcm)
					mu.Unlock()
				},
				OnTurnComplete: func() {
					select {
					case done <- struct{}{}:
					default:
					}
				},
				OnError: func(e error) {
					mu.Lock()
					if gemErr == nil {
						gemErr = e
					}
					mu.Unlock()
					select {
					case done <- struct{}{}:
					default:
					}
				},
			})
			ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
			if err := g.Connect(ctx); err != nil {
				cancel()
				res.Error = err.Error()
				results = append(results, res)
				continue
			}
			res.ConnectMs = time.Since(t0).Milliseconds()
			tSend := time.Now()
			if err := g.SendRealtimePCM16k(silence); err != nil {
				_ = g.Close()
				cancel()
				res.Error = "send audio: " + err.Error()
				results = append(results, res)
				continue
			}
			if err := g.SendText("你好，用一句话自我介绍"); err != nil {
				_ = g.Close()
				cancel()
				res.Error = "send text: " + err.Error()
				results = append(results, res)
				continue
			}
			select {
			case <-done:
			case <-ctx.Done():
				mu.Lock()
				if gemErr == nil {
					gemErr = fmt.Errorf("timeout (>12s)")
				}
				mu.Unlock()
			}
			_ = g.Close()
			cancel()
			mu.Lock()
			res.AudioBytes = audioBytes
			res.Reply = strings.TrimSpace(out.String())
			if !tFirst.IsZero() {
				res.FirstAudioMs = tFirst.Sub(tSend).Milliseconds()
			}
			res.TotalMs = time.Since(tSend).Milliseconds()
			if gemErr != nil {
				res.Error = gemErr.Error()
			} else if audioBytes > 0 {
				res.OK = true
			} else {
				res.Error = "no audio returned"
			}
			mu.Unlock()
			results = append(results, res)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "results": results})
	})

	mux.HandleFunc("/test-text", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("q")
		if q == "" {
			q = "你好，请用一句话自我介绍。"
		}
		if strings.TrimSpace(cfg.GeminiAPIKey) == "" {
			http.Error(w, "GEMINI_API_KEY not configured", http.StatusBadRequest)
			return
		}
		var out strings.Builder
		done := make(chan struct{}, 1)
		var gemErr error
		var g *GeminiLiveClient
		g = NewGeminiLiveClient(cfg, cfg.SystemPrompt, GeminiCallbacks{
			OnModelText: func(t string) { out.WriteString(t) },
			OnTurnComplete: func() {
				select {
				case done <- struct{}{}:
				default:
				}
			},
			OnError: func(e error) {
				gemErr = e
				select {
				case done <- struct{}{}:
				default:
				}
			},
		})
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		if err := g.Connect(ctx); err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer g.Close()
		if err := g.SendText(q); err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		select {
		case <-done:
		case <-ctx.Done():
			gemErr = ctx.Err()
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":    gemErr == nil,
			"query": q,
			"reply": out.String(),
			"error": func() string {
				if gemErr != nil {
					return gemErr.Error()
				}
				return ""
			}(),
		})
	})

	go func() {
		log.Printf("[ADMIN] listening on http://%s", cfg.AdminAddr)
		if err := (&http.Server{Addr: cfg.AdminAddr, Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second}).ListenAndServe(); err != nil {
			log.Printf("[ADMIN] error: %v", err)
		}
	}()
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--offline-keyword" {
		runKeyword()
		return
	}
	cfg := defaultConfig()
	cfgPath := flag.String("config", "", "optional JSON config file")
	flag.StringVar(&cfg.ListenAddr, "addr", cfg.ListenAddr, "QUIC listen address")
	flag.StringVar(&cfg.AdminAddr, "admin-addr", cfg.AdminAddr, "local HTTP admin address")
	flag.StringVar(&cfg.CertDir, "cert-dir", cfg.CertDir, "directory for CA/server certs")
	flag.StringVar(&cfg.BaseCAFile, "base-ca", cfg.BaseCAFile, "original Tesla CA bundle path")
	flag.StringVar(&cfg.BundleCAOut, "bundle-ca-out", cfg.BundleCAOut, "output path for combined CA bundle (inside sandbox)")
	flag.StringVar(&cfg.GeminiAPIKey, "api-key", cfg.GeminiAPIKey, "Gemini API key (or GEMINI_API_KEY env)")
	flag.StringVar(&cfg.GeminiModel, "model", cfg.GeminiModel, "Gemini Live model")
	flag.StringVar(&cfg.GeminiVoice, "voice", cfg.GeminiVoice, "Gemini prebuilt voice name")
	flag.StringVar(&cfg.ProxyURL, "proxy", cfg.ProxyURL, "optional HTTP/SOCKS proxy for Gemini API")
	flag.StringVar(&cfg.DumpOggDir, "dump-ogg", cfg.DumpOggDir, "optional directory to dump incoming Ogg Opus streams")
	flag.StringVar(&cfg.LogPath, "log", cfg.LogPath, "optional log file path")
	flag.Parse()

	if *cfgPath != "" {
		liveCfgPath = *cfgPath
		if err := loadConfigFile(*cfgPath, &cfg); err != nil {
			log.Fatalf("loadConfigFile(%s): %v", *cfgPath, err)
		}
	}
	liveCfg = cfg

	if cfg.LogPath != "" {
		if f, err := os.OpenFile(cfg.LogPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644); err == nil {
			log.SetOutput(io.MultiWriter(os.Stderr, f))
		}
	}

	cert, caPEM, err := ensureCerts(cfg.CertDir)
	if err != nil {
		log.Fatalf("ensureCerts failed: %v", err)
	}
	if cfg.BundleCAOut != "" {
		if err := buildCABundle(cfg.BaseCAFile, cfg.BundleCAOut, caPEM); err != nil {
			log.Printf("buildCABundle(%s) warning: %v", cfg.BundleCAOut, err)
		} else {
			log.Printf("buildCABundle wrote %s", cfg.BundleCAOut)
		}
	}

	startAdminServer(cfg)

	tlsCfg := &tls.Config{
		Certificates: []tls.Certificate{cert},
		NextProtos:   []string{"assistant-v1"},
		ClientAuth:   tls.RequestClientCert,
		MinVersion:   tls.VersionTLS13,
	}
	ln, err := quic.ListenAddr(cfg.ListenAddr, tlsCfg, &quic.Config{
		KeepAlivePeriod: 15 * time.Second,
	})
	if err != nil {
		log.Fatalf("quic.ListenAddr(%s) failed: %v", cfg.ListenAddr, err)
	}
	root, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	exited := make(chan struct{})
	go func() { defer close(exited); superviseWake(root) }()
	fmt.Printf("GEMINI_PROXY_READY addr=%s admin=%s has_key=%v model=%s\n",
		cfg.ListenAddr, cfg.AdminAddr, strings.TrimSpace(cfg.GeminiAPIKey) != "", cfg.GeminiModel)
	for {
		conn, err := ln.Accept(root)
		if root.Err() != nil {
			ln.Close()
			<-exited
			return
		}
		if err != nil {
			log.Printf("Accept error: %v", err)
			continue
		}
		go handleConn(cfg, conn)
	}
}
