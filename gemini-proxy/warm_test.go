package main

import (
	"context"
	"errors"
	"github.com/gorilla/websocket"
	"github.com/quic-go/quic-go"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type probeQUIC struct {
	mockConn
	opened chan bool
	closed chan struct{}
}

func (f probeQUIC) OpenUniStreamSync(ctx context.Context) (quic.SendStream, error) {
	select {
	case <-f.closed:
		f.opened <- false
	default:
		f.opened <- true
	}
	return nil, errors.New("test")
}

type probePipe struct {
	io.Writer
	closed chan struct{}
}

func (w probePipe) Close() error { close(w.closed); return nil }
func TestKeepWarmUntilStreamOpen(t *testing.T) {
	opened := make(chan bool, 1)
	closed := make(chan struct{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	g := &GeminiLiveClient{}
	s := &sessionBridge{ctx: ctx, cancel: cancel, gemini: g, conn: probeQUIC{opened: opened, closed: closed}, warmEnc: &prewarmedEncoder{stdin: probePipe{io.Discard, closed}, stdout: io.NopCloser(strings.NewReader(""))}}
	s.callbacks(g).OnModelAudio([]byte{0, 0})
	select {
	case kept := <-opened:
		if !kept {
			t.Fatal("discarded before first audio")
		}
	case <-time.After(time.Second):
		t.Fatal("not opened")
	}
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("leak on failed open")
	}
}
func TestReloadDropsStandby(t *testing.T) {
	r := &router{conn: mockConn{}, control: &control{}}
	r.rotate("", 0, "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		up := websocket.Upgrader{}
		c, err := up.Upgrade(w, req, nil)
		if err == nil {
			defer c.Close()
			c.ReadMessage()
		}
	}))
	defer srv.Close()
	c, _, err := websocket.DefaultDialer.Dial("ws"+srv.URL[4:], nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	g := &GeminiLiveClient{conn: c}
	r.current.gemini = g
	r.nextTurn("chat", 1, "")
	if r.current.gemini != g {
		t.Fatal("lost warm socket on first turn")
	}
	r.current.session = ""
	r.reload()
	if r.current.gemini != nil {
		t.Fatal("old idle socket reused on reload")
	}
}

func TestNoChangeKeepsConversation(t *testing.T) {
	r := &router{conn: mockConn{}, control: &control{}}
	r.rotate("same", 1, "")
	before := r.current
	bridgesMu.Lock()
	bridges[r] = struct{}{}
	bridgesMu.Unlock()
	defer func() {
		bridgesMu.Lock()
		delete(bridges, r)
		bridgesMu.Unlock()
		r.current.cancel()
	}()
	applyLiveConfig(getLiveConfig())
	if r.current != before || before.ctx.Err() != nil {
		t.Fatal("unchanged config interrupted conversation")
	}
}
