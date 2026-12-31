package main

import (
	"context"
	"sync"
	"sync/atomic"
	"time"
)

// A Live socket can outlive many local interaction contexts. The callback
// snapshot changes only on the first PCM of a new turn, never mid-event.
type conversation struct {
	mu          sync.Mutex
	owner       *sessionBridge
	interrupted chan struct{}
	pending     chan struct{}
	streaming   bool
	callbacks   atomic.Pointer[GeminiCallbacks]
}

var reused, drainTimeouts atomic.Uint64

func (g *GeminiLiveClient) callbacksSnapshot() GeminiCallbacks {
	if p := g.chat.callbacks.Load(); p != nil {
		return *p
	}
	return g.cb
}

// Keep the old owner until its completion marker or a short grace interval.
func (g *GeminiLiveClient) interruptBoundary(complete bool) {
	if complete {
		g.completeInput()
		return
	}
	c := &g.chat
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.pending == nil || c.interrupted != nil {
		return
	}
	pending := c.pending
	c.interrupted = pending
	time.AfterFunc(180*time.Millisecond, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.pending == pending && c.interrupted == pending {
			close(pending)
			c.pending = nil
			c.interrupted = nil
		}
	})
}
func (g *GeminiLiveClient) consumeInterruptedTail(final bool) bool {
	c := &g.chat
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.interrupted == nil {
		return false
	}
	if final && c.pending == c.interrupted {
		close(c.pending)
		c.pending = nil
		c.interrupted = nil
	}
	return true
}
func (g *GeminiLiveClient) completeInput() {
	c := &g.chat
	c.mu.Lock()
	defer c.mu.Unlock()
	c.interrupted = nil
	if c.pending != nil {
		close(c.pending)
		c.pending = nil
	}
}

func (g *GeminiLiveClient) endInput(s *sessionBridge) {
	c := &g.chat
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.owner == s && c.streaming {
		c.streaming = false
		_ = g.SendAudioStreamEnd()
	}
}

// Wait for the previous server turn before binding a new callback set.
// The decoder backpressures the input stream while its first block waits.
func (g *GeminiLiveClient) sendInput(ctx context.Context, s *sessionBridge, p []byte) error {
	c := &g.chat
	c.mu.Lock()
	if c.owner != s && c.pending != nil {
		done := c.pending
		c.mu.Unlock()
		timer := time.NewTimer(2500 * time.Millisecond)
		defer timer.Stop()
		select {
		case <-done:
		case <-ctx.Done():
			return ctx.Err()
		case <-g.done:
			return context.Canceled
		case <-timer.C:
			return context.DeadlineExceeded
		}
		c.mu.Lock()
	}
	defer c.mu.Unlock()
	if ctx.Err() != nil || !s.valid(g) {
		return context.Canceled
	}
	if c.owner != s {
		cb := s.callbacks(g)
		c.callbacks.Store(&cb)
		c.owner = s
	}
	if c.pending == nil {
		c.pending = make(chan struct{})
	}
	c.streaming = true
	return g.SendRealtimePCM16k(p)
}

// Transfer only an established socket within one conversation, or adopt a clean
// unused standby socket from initial "connected" prewarm into the first session.
func (r *router) nextTurn(id string, idx int, city string) {
	old := r.current
	canAdoptStandby := old != nil && old.session == "" && !old.started && (city == "" || city == old.city)
	if (id != old.session && !canAdoptStandby) || (!old.started && city != old.city) {
		r.rotate(id, idx, city)
		return
	}
	old.cancel()
	old.gemMu.Lock()
	g := old.gemini
	old.gemini = nil
	old.gemMu.Unlock()
	r.rotate(id, idx, city)
	if g != nil {
		if !g.alive() {
			g.Close()
			return
		}
		r.current.gemini = g
		reused.Add(1)
		go g.endInput(old)
	}
}
func (s *sessionBridge) cancelTurn() {
	s.releaseGuard()
	s.cancel()
	s.gemMu.Lock()
	g := s.gemini
	s.gemMu.Unlock()
	if g != nil {
		go g.endInput(s)
	}
}
