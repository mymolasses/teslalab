package main

import (
	"context"
	"fmt"
	"github.com/gorilla/websocket"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestLongConversation(t *testing.T) {
	var sockets atomic.Int32
	finish := make(chan struct{})
	stop := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		conn, e := up.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer conn.Close()
		sockets.Add(1)
		if _, _, e = conn.ReadMessage(); e != nil {
			return
		}
		conn.WriteMessage(1, []byte(`{"setupComplete":{}}`))
		for i := 1; ; i++ {
			if _, _, e = conn.ReadMessage(); e != nil {
				return
			}
			if _, _, e = conn.ReadMessage(); e != nil {
				return
			}
			if i == 10 {
				select {
				case <-finish:
				case <-stop:
					return
				}
			}
			conn.WriteMessage(1, []byte(fmt.Sprintf(`{"serverContent":{"inputTranscription":{"text":"q%d"},"turnComplete":true}}`, i)))
		}
	}))
	defer server.Close()
	defer close(stop)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	r := &router{conn: mockConn{}, control: &control{}}
	r.rotate("same", 1, "")
	r.handleControlMessage([]byte(`{"command":"interaction_new","session_id":"same","interaction_idx":1}`))
	defer func() { r.current.closeGemini() }()
	c, _, err := websocket.DefaultDialer.Dial("ws"+server.URL[4:], nil)
	if err != nil {
		t.Fatal(err)
	}
	g := NewGeminiLiveClient(Config{}, "", GeminiCallbacks{})
	if err = g.setup(ctx, c); err != nil {
		t.Fatal(err)
	}
	r.current.gemini = g
	for i := 1; i <= 25; i++ {
		if i > 1 {
			r.handleControlMessage([]byte(fmt.Sprintf(`{"command":"interaction_new","session_id":"same","interaction_idx":%d}`, i)))
		}
		s := r.current
		if got, err := s.ensureGemini(); err != nil || got != g {
			t.Fatal("reconnected", i, err)
		}
		sent := make(chan error, 1)
		go func() { sent <- g.sendInput(ctx, s, []byte{0, 0}) }()
		if i == 11 {
			select {
			case <-sent:
				t.Fatal("bound before old turn finished")
			case <-time.After(10 * time.Millisecond):
			}
			close(finish)
		}
		if err := <-sent; err != nil {
			t.Fatal(err)
		}
		g.chat.mu.Lock()
		done := g.chat.pending
		g.chat.mu.Unlock()
		if i == 10 {
			r.handleControlMessage([]byte(`{"command":"interaction_cancel"}`))
			continue
		}
		if i == 11 {
			state.mu.Lock()
			last := state.lastUserText
			state.mu.Unlock()
			if last != "" {
				t.Fatal("late callback", last)
			}
		}
		g.endInput(s)
		select {
		case <-done:
		case <-ctx.Done():
			t.Fatal("turn stalled", i)
		}
		state.mu.Lock()
		last := state.lastUserText
		state.mu.Unlock()
		if last != fmt.Sprintf("q%d", i) {
			t.Fatal("wrong turn", i, last)
		}
	}
	if sockets.Load() != 1 {
		t.Fatal("extra connection")
	}
	r.handleControlMessage([]byte(`{"command":"session_new","session_id":"other"}`))
	select {
	case <-g.done:
	case <-ctx.Done():
		t.Fatal("old session still active")
	}
	if r.current.gemini != nil {
		t.Fatal("new session inherited connection")
	}
}

func TestThinkingFallback(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up := websocket.Upgrader{}
		c, e := up.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer c.Close()
		n := calls.Add(1)
		var req struct {
			Setup struct {
				Model            string
				GenerationConfig map[string]any
			}
		}
		if c.ReadJSON(&req) != nil {
			return
		}
		if req.Setup.Model != "models/gemini-4-live" || (req.Setup.GenerationConfig["thinkingConfig"] != nil) != (n == 1) {
			t.Error("unexpected setup")
		}
		if n == 1 {
			c.WriteMessage(1, []byte(`{"error":{"code":400,"message":"thinkingLevel not supported"}}`))
			return
		}
		c.WriteMessage(1, []byte(`{"setupComplete":{}}`))
		c.ReadMessage()
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	g := NewGeminiLiveClient(Config{}, "", GeminiCallbacks{})
	g.model = " MODELS/Gemini-4-LIVE "
	defer g.Close()
	err := g.connectWith(ctx, func() (*websocket.Conn, error) {
		c, _, e := websocket.DefaultDialer.Dial("ws"+server.URL[4:], nil)
		return c, e
	})
	if err != nil || calls.Load() != 2 || thinkingConfigForModel("gemini-unknown") != nil || thinkingConfigForModel("gemini-4-unknown")["thinkingLevel"] != "minimal" || thinkingRejected("unauthenticated") {
		t.Fatal(err, calls.Load())
	}
}
