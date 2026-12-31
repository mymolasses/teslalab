package main

import (
	"bufio"
	"context"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/godbus/dbus/v5"
)

var wakeStatus atomic.Value

type guardState struct {
	owner <-chan struct{}
	until time.Time
}

var audioGuard atomic.Pointer[guardState]

func (s *sessionBridge) guard(d time.Duration) {
	if s.ctx.Err() == nil {
		audioGuard.Store(&guardState{s.ctx.Done(), time.Now().Add(d)})
	}
}
func (s *sessionBridge) releaseGuard() {
	old := audioGuard.Load()
	if old != nil && old.owner != nil && old.owner == s.ctx.Done() {
		audioGuard.CompareAndSwap(old, &guardState{nil, time.Now().Add(400 * time.Millisecond)})
	}
}
func guarded(now time.Time) bool { g := audioGuard.Load(); return g != nil && now.Before(g.until) }

type wakeGate struct{ busy, wake, quietUntil time.Time }

func (w *wakeGate) signal(name string, now time.Time) {
	switch name {
	case "wakeSessionStarted":
		w.wake = now.Add(10 * time.Second)
	case "wakeSessionFinished", "wakeSessionCanceled":
		w.wake = time.Time{}
		w.quietUntil = maxTime(w.quietUntil, now.Add(400*time.Millisecond))
	case "micSessionStarted":
		w.busy = now.Add(90 * time.Second)
	case "micSessionFinished", "micSessionCanceled":
		w.busy = time.Time{}
		w.quietUntil = maxTime(w.quietUntil, now.Add(1200*time.Millisecond))
	case "assistantVoiceActivity", "micRecordingActivity":
		w.quietUntil = maxTime(w.quietUntil, now.Add(1200*time.Millisecond))
	}
}
func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}
func (w *wakeGate) accept(now time.Time) bool {
	if now.Before(w.wake) || now.Before(w.busy) || now.Before(w.quietUntil) || guarded(now) {
		return false
	}
	w.quietUntil = now.Add(5 * time.Second)
	return true
}

// Only run alongside an existing Chinese engine. Never start, stop, or
// change the default model, custom phrase, or device of the native service.
func chineseEngine(cmd string) bool {
	args := strings.Split(cmd, "\x00")
	if filepath.Base(args[0]) != "wake-word" {
		return false
	}
	for _, arg := range args[1:] {
		if arg == "--sdk_type=aispeech" || arg == "--sdk_type=baidu" {
			return true
		}
	}
	return false
}

// Cache only the proc path and revalidate the SDK on every tick.
var nativeProc string

func nativeWakeAlive() bool {
	if nativeProc != "" {
		if b, e := os.ReadFile(nativeProc); e == nil && chineseEngine(string(b)) {
			return true
		}
		nativeProc = ""
	}
	names, _ := filepath.Glob("/proc/[0-9]*/comm")
	for _, name := range names {
		b, _ := os.ReadFile(name)
		if strings.TrimSpace(string(b)) != "wake-word" {
			continue
		}
		v, _ := os.ReadFile(filepath.Join(filepath.Dir(name), "cmdline"))
		if chineseEngine(string(v)) {
			nativeProc = filepath.Join(filepath.Dir(name), "cmdline")
			return true
		}
	}
	return false
}
func superviseWake(root context.Context) {
	var cancel context.CancelFunc
	var done chan error
	var retry, started time.Time
	failures := 0
	stopping := false
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		cfg := getLiveConfig()
		enabled := cfg.HeyGrok && cfg.GeminiAPIKey != ""
		status := "off"
		if enabled && !nativeWakeAlive() {
			enabled = false
			status = "waiting-native"
		}
		if !enabled {
			wakeStatus.Store(status)
			retry = time.Time{}
			failures = 0
			if cancel != nil && !stopping {
				cancel()
				stopping = true
			}
		}
		if enabled && done == nil && !time.Now().Before(retry) {
			ctx, stop := context.WithCancel(root)
			cancel = stop
			started = time.Now()
			done = make(chan error, 1)
			wakeStatus.Store("starting")
			go func(ch chan error) { ch <- listenWake(ctx) }(done)
		}
		select {
		case <-root.Done():
			if cancel != nil {
				cancel()
				select {
				case <-done:
				case <-time.After(2 * time.Second):
				}
			}
			return
		case err := <-done:
			cancel()
			cancel = nil
			done = nil
			if stopping {
				stopping = false
				continue
			}
			if err == nil {
				retry = time.Now().Add(2 * time.Second)
				continue
			}
			if time.Since(started) > time.Minute {
				failures = 0
			}
			failures++
			restarts.Add(1)
			wakeStatus.Store("unavailable")
			retry = time.Now().Add(retryDelay(failures))
			log.Printf("[WAKE] %v", err)
		case <-ticker.C:
		}
	}
}
func listenWake(ctx context.Context) error {
	type result struct {
		b *dbus.Conn
		e error
	}
	connected := make(chan result)
	connectCtx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	go func() {
		b, e := dbus.ConnectSystemBus(dbus.WithContext(ctx))
		select {
		case connected <- result{b, e}:
		case <-connectCtx.Done():
			if b != nil {
				b.Close()
			}
		}
	}()
	var bus *dbus.Conn
	var err error
	select {
	case r := <-connected:
		bus, err = r.b, r.e
	case <-connectCtx.Done():
		return connectCtx.Err()
	}
	if err != nil {
		return err
	}
	defer bus.Close()
	const iface = "com.tesla.CarAssist"
	const path = dbus.ObjectPath("/CarAssist")
	sig := make(chan *dbus.Signal, 64)
	bus.Signal(sig)
	defer bus.RemoveSignal(sig)
	if err = bus.AddMatchSignalContext(connectCtx, dbus.WithMatchInterface(iface), dbus.WithMatchObjectPath(path)); err != nil {
		return err
	}
	hold := vehicle(ctx, bus, false)
	inhibit.Store(hold)
	if hold == "sleep" || hold == "unknown" {
		wakeStatus.Store(hold)
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, exe, "--offline-keyword")
	bindLifetime(cmd)
	cmd.Args[0] = "teslalab-keyword"
	cmd.Stderr = os.Stderr
	p, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	detectorPID.Store(int64(cmd.Process.Pid))
	defer detectorPID.Store(0)
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	events := make(chan string, 4)
	go func() {
		defer close(events)
		sc := bufio.NewScanner(p)
		for sc.Scan() {
			select {
			case events <- sc.Text():
			default:
			}
		}
	}()
	var gate wakeGate
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	var pending <-chan time.Time
	var deadline = time.After(12 * time.Second)

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-deadline:
			return fmt.Errorf("audio heartbeat timeout")
		case <-bus.Context().Done():
			return fmt.Errorf("bus closed")
		case <-ticker.C:
			hold = vehicle(ctx, bus, false)
			inhibit.Store(hold)
			if hold == "sleep" || hold == "unknown" {
				wakeStatus.Store(hold)
				return nil
			}
		case ev, ok := <-sig:
			if !ok {
				return fmt.Errorf("signal stream closed")
			}
			gate.signal(strings.TrimPrefix(ev.Name, iface+"."), time.Now())
		case ev, ok := <-events:
			if !ok {
				return fmt.Errorf("detector exited")
			}
			if ev == "ready" || ev == "pulse" {
				deadline = time.After(6 * time.Second)
				if ev == "ready" {
					wakeStatus.Store("listening")
				}
				continue
			}
			if ev != "hey_grok" {
				continue
			}
			hits.Add(1)
			if pending != nil {
				blocked.Add(1)
				continue
			}
			pending = time.After(150 * time.Millisecond)
		case <-pending:
			pending = nil
			hold = vehicle(ctx, bus, true)
			inhibit.Store(hold)
		drain:
			for {
				select {
				case m, ok := <-sig:
					if !ok {
						return fmt.Errorf("bus closed")
					}
					gate.signal(strings.TrimPrefix(m.Name, iface+"."), time.Now())
				default:
					break drain
				}
			}
			if hold != "" || ctx.Err() != nil || !getLiveConfig().HeyGrok || !gate.accept(time.Now()) {
				blocked.Add(1)
				continue
			}
			callCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
			call := bus.Object(iface, path).CallWithContext(callCtx, iface+".GrokModeEngaged", dbus.FlagNoAutoStart, "grok")
			cancel()
			if call.Err != nil {
				wakeStatus.Store("activation-error")
				log.Printf("[WAKE] %v", call.Err)
			} else {
				activated.Add(1)
				wakeStatus.Store("listening")
			}
		}
	}
}
