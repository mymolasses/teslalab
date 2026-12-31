package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"github.com/quic-go/quic-go"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

type captionStream struct {
	quic.Stream
	out chan []byte
}

func (c *captionStream) SetWriteDeadline(time.Time) error { return nil }
func (c *captionStream) Write(p []byte) (int, error)      { c.out <- bytes.Clone(p); return len(p), nil }
func takeCaption(t *testing.T, out chan []byte, want string) {
	t.Helper()
	select {
	case p := <-out:
		typ, data, err := readFramedMsg(bytes.NewReader(p))
		var v struct {
			Response string
			Commands []map[string]any
			ID       string `json:"session_id"`
			Index    int    `json:"interaction_idx"`
		}
		if err != nil || typ != 2 || json.Unmarshal(data, &v) != nil || v.ID != "test" || v.Index != 3 || v.Response != want || len(v.Commands) != 1 || v.Commands[0]["askGrokResponse"] == nil {
			t.Fatalf("bad native frame %s %v", data, err)
		}
	case <-time.After(time.Second):
		t.Fatal("missing", want)
	}
}
func captionFixture(t *testing.T) (*sessionBridge, *GeminiLiveClient, chan []byte) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	out := make(chan []byte, 20)
	g := &GeminiLiveClient{}
	s := &sessionBridge{ctx: ctx, cancel: cancel, session: "test", idx: 3, gemini: g, control: &control{ctrl: &captionStream{out: out}}}
	t.Cleanup(func() { cancel(); s.finishCaptions(false) })
	return s, g, out
}
func TestSubtitleClockAndReplay(t *testing.T) {
	s, g, out := captionFixture(t)
	s.addCaption(g, "好", false)
	if len(out) != 0 {
		t.Fatal("subtitle before audio")
	}
	s.audioSubmitted(g, 4800)
	takeCaption(t, out, "好")
	s.addCaption(g, "好", false)
	takeCaption(t, out, "好好")
	s.addCaption(g, "。", false)
	s.drainCaptions(g, s.epoch.Load())
	takeCaption(t, out, "好好。")
	s.addCaption(g, "新", false)
	s.finishCaptions(true)
	takeCaption(t, out, "新")
	if mergeCaption("旧", "全量", true) != "全量" {
		t.Fatal("snapshot")
	}
	if a := mergeCaption(strings.Repeat("汉", 5461), "字", false); len(a) > 16384 || !utf8.ValidString(a) {
		t.Fatal("UTF-8")
	}
}
func TestStopPendingCaption(t *testing.T) {
	s, g, out := captionFixture(t)
	s.audioSubmitted(g, 4800)
	s.addCaption(g, "旧", false)
	s.finishCaptions(false)
	select {
	case <-out:
		t.Fatal("late subtitle")
	case <-time.After(140 * time.Millisecond):
	}
}
func TestInterruptionBoundary(t *testing.T) {
	s, g, out := captionFixture(t)
	g.cb = s.callbacks(g)
	done := make(chan struct{})
	g.chat.pending = done
	g.handleEvent([]byte(`{"serverContent":{"interrupted":true,"turnComplete":true,"outputTranscription":{"text":"旧"},"modelTurn":{"parts":[{"inlineData":{"data":"YWI="}}]}}}`))
	select {
	case <-done:
	case <-time.After(400 * time.Millisecond):
		t.Fatal("blocked next turn")
	}
	takeCaption(t, out, "")
	if s.epoch.Load() != 1 || len(out) != 0 {
		t.Fatal("interrupted reply leaked")
	}
}
func TestNativeCoexist(t *testing.T) {
	for _, sdk := range []string{"baidu", "aispeech", "sensory", ""} {
		if chineseEngine("/usr/bin/wake-word\x00--verbose\x00--sdk_type="+sdk+"\x00") != (sdk == "baidu" || sdk == "aispeech") {
			t.Fatal(sdk)
		}
	}
	var w wakeGate
	now := time.Now().Add(10 * time.Minute)
	w.signal("micSessionStarted", now)
	if w.accept(now.Add(time.Second)) {
		t.Fatal("competes with native mic")
	}
	w.signal("micSessionFinished", now.Add(2*time.Second))
	if w.accept(now.Add(3*time.Second)) || !w.accept(now.Add(4*time.Second)) || w.accept(now.Add(5*time.Second)) {
		t.Fatal("debounce")
	}
}
func TestNoStaleTurn(t *testing.T) {
	r := &router{conn: mockConn{}, control: &control{}}
	r.rotate("a", 4, "")
	defer func() { r.current.closeGemini() }()
	first := r.current
	for _, idx := range []int{4, 3, 4} {
		r.handleControlMessage([]byte(fmt.Sprintf(`{"command":"interaction_start","session_id":"a","interaction_idx":%d}`, idx)))
	}
	if first != r.current || first.ctx.Err() != nil {
		t.Fatal("rotated on duplicate or stale turn")
	}
}
func TestCorrectedSnapshot(t *testing.T) {
	s, g, out := captionFixture(t)
	g.cb = s.callbacks(g)
	g.handleEvent([]byte(`{"serverContent":{"outputTranscription":{"text":"旧文字"}}}`))
	g.handleEvent([]byte(`{"serverContent":{"outputTranscription":{"accumulated_response":"新"},"turnComplete":true}}`))
	takeCaption(t, out, "新")
}
func TestInterruptedWithoutComplete(t *testing.T) {
	g := &GeminiLiveClient{}
	done := make(chan struct{})
	g.chat.pending = done
	g.cb.OnModelText = func(string) { t.Error("late text after interrupt") }
	g.handleEvent([]byte(`{"serverContent":{"interrupted":true}}`))
	g.handleEvent([]byte(`{"serverContent":{"outputTranscription":{"text":"late"}}}`))
	select {
	case <-done:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("stuck after interrupt")
	}
}
