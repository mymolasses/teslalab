package main

import (
	"bytes"
	"context"
	"fmt"
	"github.com/quic-go/quic-go"
	"io"
	"sync"
	"sync/atomic"
	"time"
)

var version = "dev"
var attempts, failures, cancels, stale, overflows atomic.Uint64
var reloadMu sync.Mutex

type capped struct{ bytes.Buffer }

func (b *capped) Write(p []byte) (int, error) {
	n := len(p)
	b.Buffer.Write(p[:min(n, 8192-b.Len())])
	return n, nil
}

// Avoid bytes.Buffer.ReadFrom bypassing Write in io.Copy.
func (b *capped) ReadFrom(r io.Reader) (int64, error) { return io.Copy(struct{ io.Writer }{b}, r) }

type control struct {
	ctrl   quic.Stream
	ctrlMu sync.Mutex
}
type router struct {
	*control
	mu      sync.Mutex
	current *sessionBridge
	conn    quic.Connection
	closed  bool
	wg      sync.WaitGroup
}

func (r *router) rotate(id string, i int, city string) {
	if r.current != nil {
		r.current.cancel()
		go r.current.closeGemini()
	}
	ctx, cancel := context.WithCancel(r.conn.Context())
	r.current = &sessionBridge{control: r.control, conn: r.conn, session: id, idx: i, city: city, cfg: getLiveConfig(), ctx: ctx, cancel: cancel, nav: make(chan []byte, 8), seen: map[string]bool{}}

}
func (r *router) reload() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.closed {
		s := r.current
		r.rotate(s.session, s.idx, s.city)
	}
}
func (s *sessionBridge) valid(g *GeminiLiveClient) bool {
	s.gemMu.Lock()
	defer s.gemMu.Unlock()
	return s.ctx.Err() == nil && s.gemini == g
}
func (s *sessionBridge) ensureGemini() (*GeminiLiveClient, error) {
	s.gemMu.Lock()
	if err := s.ctx.Err(); err != nil {
		s.gemMu.Unlock()
		return nil, err
	}
	if f := s.flight; f != nil {
		s.gemMu.Unlock()
		select {
		case <-f.done:
			return f.client, f.err
		case <-s.ctx.Done():
			return nil, s.ctx.Err()
		}
	}
	if g := s.gemini; g != nil && g.alive() {
		s.gemMu.Unlock()
		return g, nil
	}
	if time.Now().Before(s.retry) {
		s.gemMu.Unlock()
		return nil, fmt.Errorf("live retry pending")
	}
	f := &flight{done: make(chan struct{})}
	s.flight = f
	s.gemMu.Unlock()
	attempts.Add(1)
	dial := s.dial
	if dial == nil {
		dial = s.connect
	}
	g, err := dial()
	s.gemMu.Lock()
	if err == nil && (s.ctx.Err() != nil || !g.alive()) {
		err = context.Canceled
	}
	if err != nil {
		failures.Add(1)
		s.retry = time.Now().Add(time.Second)
		if g != nil {
			g.Close()
		}
		g = nil
	}
	s.gemini = g
	f.client = g
	f.err = err
	s.flight = nil
	close(f.done)
	s.gemMu.Unlock()
	return g, err
}

type flight struct {
	done   chan struct{}
	client *GeminiLiveClient
	err    error
}

func (g *GeminiLiveClient) alive() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return !g.closed && g.conn != nil
}
func (s *sessionBridge) enqueue(g *GeminiLiveClient, fn func()) {
	if !s.valid(g) {
		return
	}
	epoch := s.epoch.Load()
	s.once.Do(func() {
		s.jobs = make(chan func(), 64)
		go func() {
			defer s.abortReplyStream()
			defer s.finishCaptions(false)
			for {
				select {
				case <-s.ctx.Done():
					return
				case work := <-s.jobs:
					work()
				}
			}
		}()
	})
	select {
	case s.jobs <- func() {
		if s.valid(g) && s.epoch.Load() == epoch {
			fn()
		}
	}:
	default:
		overflows.Add(1)
		s.cancel()
		g.Close()
	}
}

type deadlineWriter struct{ quic.SendStream }

func (w deadlineWriter) Write(p []byte) (int, error) {
	w.SetWriteDeadline(time.Now().Add(3 * time.Second))
	return w.SendStream.Write(p)
}
