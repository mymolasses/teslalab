package main

import (
	"context"
	"testing"
	"time"
)

func TestDualWakeLifecycle(t *testing.T) {
	now := time.Now().Add(time.Hour)
	for _, order := range [][]string{{"wakeSessionFinished", "micSessionFinished"}, {"micSessionCanceled", "wakeSessionFinished"}} {
		var w wakeGate
		w.signal("wakeSessionStarted", now)
		w.signal("micSessionStarted", now)
		w.signal(order[0], now)
		if w.accept(now.Add(2 * time.Second)) {
			t.Fatal("competing session")
		}
		w.signal(order[1], now.Add(3*time.Second))
		if !w.accept(now.Add(5 * time.Second)) {
			t.Fatal("false lock")
		}
	}
	var w wakeGate
	w.signal("wakeSessionStarted", now)
	w.signal("wakeSessionFinished", now)
	if !w.accept(now.Add(time.Second)) {
		t.Fatal("stuck for 90s")
	}
}
func TestGuardOwner(t *testing.T) {
	a, ca := context.WithCancel(context.Background())
	defer ca()
	b, cb := context.WithCancel(context.Background())
	defer cb()
	x, y := &sessionBridge{ctx: a}, &sessionBridge{ctx: b}
	x.guard(time.Minute)
	y.guard(time.Minute)
	x.releaseGuard()
	if !guarded(time.Now().Add(time.Second)) {
		t.Fatal("old turn cleared current guard")
	}
	y.releaseGuard()
	if guarded(time.Now().Add(time.Second)) {
		t.Fatal("guard after interrupt")
	}
}
func TestRouteAndRetry(t *testing.T) {
	for i, d := range []int{3, 5, 10, 20, 30, 60, 60} {
		if retryDelay(i+1) != time.Duration(d)*time.Second {
			t.Fatal(i)
		}
	}
	base := "speechrec:capture_MONO\n  |-> pw-record:input_MONO\n"
	if competition(base) || !competition(base+"  |-> ALSA plug-in [allplay]:input_MONO\n") {
		t.Fatal("shared mic")
	}
}
