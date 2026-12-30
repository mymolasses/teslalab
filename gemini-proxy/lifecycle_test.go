package main

import (
	"bytes"
	"context"
	"github.com/gorilla/websocket"
	"github.com/quic-go/quic-go"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type mockConn struct{ quic.Connection }

func (mockConn) Context() context.Context { return context.Background() }
func TestRoute(t *testing.T) {
	r := &router{conn: mockConn{}, control: &control{}}
	r.rotate("a", 1, "")
	old := r.current
	r.handleControlMessage([]byte(`{"command":"interaction_new","session_id":"a","interaction_idx":2}`))
	if old.ctx.Err() == nil {
		t.Fatal("old turn live")
	}
	s := r.current
	s.tools.Store(true)
	id := "t1"
	s.navID.Store(&id)
	for _, m := range []string{`{"command":"register_results","tool_call_id":"wrong","session_id":"a","interaction_idx":2}`, `{"command":"register_results","session_id":"a","interaction_idx":1}`, `{"command":"register_results"}`, `{"command":"register_results","session_id":"b","interaction_idx":2}`} {
		r.handleControlMessage([]byte(m))
	}
	if len(s.nav) != 0 {
		t.Fatal("stale")
	}
	r.handleControlMessage([]byte(`{"command":"register_results","session_id":"a","interaction_idx":2}`))
	if len(s.nav) != 1 {
		t.Fatal("missing")
	}
	s.drainNavResults()
	r.handleControlMessage([]byte(`{"command":"interaction_cancel"}`))
	if _, ok := s.waitNavResults(time.Minute); ok || s.ctx.Err() == nil {
		t.Fatal("cancel")
	}
}
func TestCaps(t *testing.T) {
	var b capped
	io.Copy(&b, io.LimitReader(bytes.NewReader(make([]byte, 1<<20)), 1<<20))
	if b.Len() != 8192 {
		t.Fatal(b.Len())
	}
	var data bytes.Buffer
	for i := 0; i < 17; i++ {
		h := make([]byte, 27)
		copy(h, "OggS")
		h[26] = 255
		data.Write(h)
		data.Write(bytes.Repeat([]byte{255}, 255))
		data.Write(make([]byte, 255*255))
	}
	if err := readOggOpusPackets(&data, nil, nil); err == nil || err.Error() != "oversized Ogg packet" {
		t.Fatal(err)
	}
}
func TestLive(t *testing.T) {
	var count atomic.Int32
	gate := make(chan struct{})
	started := make(chan struct{}, 2)
	drop := make(chan struct{}, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := websocket.Upgrader{}
		c, e := u.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer c.Close()
		if _, _, e = c.ReadMessage(); e != nil {
			return
		}
		started <- struct{}{}
		<-gate
		c.WriteMessage(1, []byte(`{"setupComplete":{}}`))
		select {
		case <-drop:
		case <-time.After(3 * time.Second):
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s := &sessionBridge{ctx: ctx, cancel: cancel}
	s.dial = func() (*GeminiLiveClient, error) {
		count.Add(1)
		c, _, e := websocket.DefaultDialer.Dial("ws"+server.URL[4:], nil)
		if e != nil {
			return nil, e
		}
		g := NewGeminiLiveClient(Config{}, "", GeminiCallbacks{})
		return g, g.setup(ctx, c)
	}
	var wg sync.WaitGroup
	var ready atomic.Int32
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, e := s.ensureGemini(); e != nil {
				t.Error(e)
			}
			ready.Add(1)
		}()
	}
	<-started
	if ready.Load() != 0 {
		t.Fatal("early")
	}
	close(gate)
	wg.Wait()
	if count.Load() != 1 {
		t.Fatal(count.Load())
	}
	g := s.gemini
	drop <- struct{}{}
	<-g.done
	if next, e := s.ensureGemini(); e != nil || g == next || count.Load() != 2 {
		t.Fatal(e)
	}
	drop <- struct{}{}
	s.closeGemini()
	if _, e := s.ensureGemini(); e == nil {
		t.Fatal("resurrection")
	}
}

func TestCancelPendingDial(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	s := &sessionBridge{ctx: ctx, cancel: cancel}
	entered := make(chan struct{})
	result := make(chan error, 1)
	s.dial = func() (*GeminiLiveClient, error) { close(entered); <-ctx.Done(); return nil, ctx.Err() }
	go func() { _, err := s.ensureGemini(); result <- err }()
	<-entered
	s.closeGemini()
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("cancelled dial accepted")
		}
	case <-time.After(time.Second):
		t.Fatal("blocked")
	}
}
func TestInterruptedQueue(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	g := &GeminiLiveClient{}
	s := &sessionBridge{ctx: ctx, cancel: cancel, gemini: g}
	gate := make(chan struct{})
	started := make(chan struct{})
	done := make(chan struct{})
	s.enqueue(g, func() { close(started); <-gate })
	<-started
	var bad atomic.Bool
	s.enqueue(g, func() { bad.Store(true) })
	s.epoch.Add(1)
	s.enqueue(g, func() { close(done) })
	close(gate)
	select {
	case <-done:
		if bad.Load() {
			t.Fatal("stale audio")
		}
	case <-time.After(time.Second):
		t.Fatal("queue blocked")
	}
}
