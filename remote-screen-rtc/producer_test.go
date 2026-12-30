package main

import (
	"os/exec"
	"runtime"
	"sync"
	"testing"
	"time"
)

// A real local child replaces the hardware encoder. Exercise concurrent EOF
// and close without signalling any unrelated process.
func TestEncoderChildCleanup(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	child := exec.Command("sleep", "10")
	child.SysProcAttr = encoderAttributes()
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	s := &activeSession{cmd: child, stopCh: make(chan struct{})}
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); s.stopProducer() }()
	}
	s.close("client cancelled")
	wg.Wait()
	done := make(chan error, 1)
	go func() { done <- child.Wait() }()
	select {
	case err := <-done:
		if err == nil || s.cmd != nil {
			t.Fatal("producer not released")
		}
	case <-time.After(2 * time.Second):
		_ = child.Process.Kill()
		<-done
		t.Fatal("producer did not exit")
	}
}
