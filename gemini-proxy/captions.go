package main

import (
	"log"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// The native view replaces the whole answer. Keep delta and snapshot sources
// explicit so repeated syllables ("好"+"好") survive streaming.
func mergeCaption(old, part string, snapshot bool) string {
	if snapshot {
		old = ""
	}
	const limit = 16384
	if len(old) >= limit {
		return old
	}
	if len(part) > limit-len(old) {
		part = part[:limit-len(old)]
		for len(part) > 0 && !utf8.ValidString(part) {
			part = part[:len(part)-1]
		}
	}
	return old + part
}
func (s *sessionBridge) captionFrame(text string) map[string]any {
	return map[string]any{"command": "response_text", "session_id": s.session, "interaction_idx": s.idx,
		"response": text, "response_text": text, "text": text,
		"commands": []map[string]any{{"askGrokResponse": map[string]any{}}}}
}

type cue struct {
	at  time.Time
	end int
}
type captions struct {
	mu         sync.Mutex
	text       string
	start      time.Time
	pcm        int64
	cues       []cue
	timer      *time.Timer
	generation uint64
}

// Only the submitted PCM clock is available. Anchor the first cue to audio
// and let later cues follow 24 kHz mono S16 samples, independently of QUIC.
func (c *captions) due() time.Time {
	if c.start.IsZero() {
		return time.Time{}
	}
	return c.start.Add(time.Duration(c.pcm) * time.Second / 48000)
}
func (s *sessionBridge) addCaption(g *GeminiLiveClient, part string, snapshot bool) {
	c := &s.captions
	c.mu.Lock()
	defer c.mu.Unlock()
	before := c.text
	c.text = mergeCaption(c.text, part, snapshot)
	if before == c.text {
		return
	}
	if snapshot && !strings.HasPrefix(c.text, before) {
		// Corrections can shorten the answer or change UTF-8 byte boundaries.
		if c.timer != nil {
			c.timer.Stop()
			c.timer = nil
		}
		c.cues = nil
		c.generation++
	}
	state.mu.Lock()
	if s.ctx.Err() == nil && state.lastSessionID == s.session && state.lastInteraction == s.idx {
		state.lastModelText = c.text
	}
	state.mu.Unlock()
	q := cue{c.due(), len(c.text)}
	if n := len(c.cues); n > 0 && (n >= 128 || q.at.Sub(c.cues[n-1].at) < 75*time.Millisecond) {
		c.cues[n-1] = q
	} else {
		c.cues = append(c.cues, q)
	}
	s.schedule(g)
}
func (s *sessionBridge) audioSubmitted(g *GeminiLiveClient, n int) {
	c := &s.captions
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.start.IsZero() {
		c.start = time.Now()
		if start := s.firstStart.Swap(-1); start > 0 {
			firstMS.Store(time.Since(time.Unix(0, start)).Milliseconds())
		}
		for i := range c.cues {
			c.cues[i].at = c.start
		}
	}
	c.pcm += int64(n)
	s.guard(max(time.Second, min(30*time.Second, time.Until(c.due())+time.Second)))
	s.schedule(g)
}
func (s *sessionBridge) schedule(g *GeminiLiveClient) {
	c := &s.captions
	if c.timer != nil || len(c.cues) == 0 || c.start.IsZero() {
		return
	}
	offset := time.Duration(max(-500, min(500, getLiveConfig().CaptionOffset))) * time.Millisecond
	gen := c.generation
	epoch := s.epoch.Load()
	c.timer = time.AfterFunc(max(0, time.Until(c.cues[0].at.Add(offset))), func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if gen != c.generation {
			return
		}
		c.timer = nil
		if !s.valid(g) || s.epoch.Load() != epoch {
			return
		}
		now := time.Now()
		end := -1
		for len(c.cues) > 0 && !c.cues[0].at.Add(offset).After(now) {
			lagMS.Store(now.Sub(c.cues[0].at.Add(offset)).Milliseconds())
			end = c.cues[0].end
			c.cues = c.cues[1:]
		}
		if end >= 0 {
			if err := s.sendCtrl(s.captionFrame(c.text[:end])); err != nil {
				log.Printf("[CAPTION] send err: %v", err)
			}
		}
		s.schedule(g)
	})
}
func (s *sessionBridge) finishCaptions(flush bool) {
	if !flush {
		s.releaseGuard()
	}
	c := &s.captions
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	c.generation++
	if flush && c.text != "" {
		if err := s.sendCtrl(s.captionFrame(c.text)); err != nil {
			log.Printf("[CAPTION] flush err: %v", err)
		} else {
			log.Printf("[CAPTION] flushed len=%d", len(c.text))
		}
	}
	c.text = ""
	c.cues = nil
	c.start = time.Time{}
	c.pcm = 0
}

// Give the scheduled cues a chance to catch up after the encoder closes.
// Never hold up first audio of another turn or wait indefinitely on a player.
func (s *sessionBridge) drainCaptions(g *GeminiLiveClient, epoch uint64) {
	c := &s.captions
	c.mu.Lock()
	var delay time.Duration
	if n := len(c.cues); n > 0 {
		offset := time.Duration(max(-500, min(500, getLiveConfig().CaptionOffset))) * time.Millisecond
		delay = min(time.Until(c.cues[n-1].at.Add(offset)), min(4*time.Second, 500*time.Millisecond+time.Duration(c.pcm)*time.Second/192000))
	}
	c.mu.Unlock()
	if delay > 0 && s.epoch.Load() == epoch {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-s.ctx.Done():
			return
		}
	}
	s.finishCaptions(s.valid(g) && s.epoch.Load() == epoch)
}
