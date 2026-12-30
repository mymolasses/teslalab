package main

import (
	"bytes"
	"errors"
	"io"
	"sync"
	"testing"
	"testing/iotest"
)

func TestUnits(t *testing.T) {
	raw := append(bytes.Repeat([]byte{8}, 16), audMarker...)
	raw = append(raw, 1, 2, 3)
	raw = append(raw, audMarker...)
	var got []byte
	err := splitUnits(iotest.OneByteReader(bytes.NewReader(raw)), nil, func(p []byte) error { got = p; return nil })
	if err != io.EOF || !bytes.Equal(got, raw[16:24]) {
		t.Fatal(err, got)
	}
	err = splitUnits(bytes.NewReader(append(audMarker, make([]byte, maxUnit+12)...)), nil, func([]byte) error { return nil })
	if err == nil || err == io.EOF {
		t.Fatal("unbounded")
	}
	fail := errors.New("closed")
	if splitUnits(bytes.NewReader(raw), nil, func([]byte) error { return fail }) != fail {
		t.Fatal("write failure ignored")
	}
}
func TestLateRetire(t *testing.T) {
	old := &activeSession{stopCh: make(chan struct{})}
	next := &activeSession{stopCh: make(chan struct{})}
	srv := &server{active: next}
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); srv.retire(old, "test") }()
	}
	wg.Wait()
	if !srv.current(next) {
		t.Fatal("stale close removed current session")
	}
}

func TestHandover(t *testing.T) {
	makeSession := func(id uint64) *activeSession { return &activeSession{id: id, stopCh: make(chan struct{})} }
	original, aborted, successor := makeSession(1), makeSession(2), makeSession(3)
	srv := &server{active: original, pending: aborted, nextID: 2}
	srv.retire(aborted, "timeout")
	if !srv.current(original) || srv.pending != nil {
		t.Fatal("timeout dropped active")
	}
	srv.pending = successor
	srv.nextID = 3
	if srv.promote(aborted) || !srv.current(original) {
		t.Fatal("stale takeover")
	}
	if !srv.promote(successor) || !srv.current(successor) {
		t.Fatal("handover failed")
	}
	select {
	case <-original.stopCh:
	default:
		t.Fatal("old session open")
	}
	srv.retire(original, "late callback")
	if !srv.current(successor) {
		t.Fatal("new session lost")
	}
}
