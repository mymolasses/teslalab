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
var audioGuard atomic.Int64

func blockWake(d time.Duration) {
	until := time.Now().Add(d).UnixNano()
	for {
		prev := audioGuard.Load()
		if prev >= until || audioGuard.CompareAndSwap(prev, until) {
			return
		}
	}
}

type wakeGate struct{ busy, quietUntil time.Time }

func (w *wakeGate) signal(name string, now time.Time) {
	switch name {
	case "micSessionStarted", "wakeSessionStarted":
		w.busy = now.Add(90 * time.Second)
	case "micSessionFinished", "micSessionCanceled":
		w.busy = time.Time{}
		w.quietUntil = now.Add(1200 * time.Millisecond)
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
	if now.Before(w.busy) || now.Before(w.quietUntil) || now.UnixNano() < audioGuard.Load() {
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
func superviseWake() {
	var cancel context.CancelFunc
	var done chan error
	var retry time.Time
	for {
		cfg := getLiveConfig()
		enabled := cfg.HeyGrok && cfg.GeminiAPIKey != ""
		if enabled && !nativeWakeAlive() {
			enabled = false
			wakeStatus.Store("waiting-native")
		}
		if !cfg.HeyGrok || cfg.GeminiAPIKey == "" {
			wakeStatus.Store("off")
		}
		if !enabled {
			retry = time.Time{}
		}
		if !enabled && cancel != nil {
			cancel()
			<-done
			cancel = nil
			done = nil
		}
		if enabled && cancel == nil && !time.Now().Before(retry) {
			ctx, stop := context.WithCancel(context.Background())
			cancel = stop
			done = make(chan error, 1)
			wakeStatus.Store("starting")
			go func(ch chan error) { ch <- listenWake(ctx) }(done)
		}
		select {
		case err := <-done:
			cancel()
			cancel = nil
			done = nil
			wakeStatus.Store("unavailable")
			log.Printf("[WAKE] offline listener stopped: %v", err)
			retry = time.Now().Add(time.Minute)
		case <-time.After(3 * time.Second):
		}
	}
}
func listenWake(ctx context.Context) error {
	bus, err := dbus.ConnectSystemBus()
	if err != nil {
		return err
	}
	defer bus.Close()
	const iface = "com.tesla.CarAssist"
	const path = dbus.ObjectPath("/CarAssist")
	sig := make(chan *dbus.Signal, 64)
	bus.Signal(sig)
	defer bus.RemoveSignal(sig)
	if err = bus.AddMatchSignal(dbus.WithMatchInterface(iface), dbus.WithMatchObjectPath(path)); err != nil {
		return err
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
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case ev, ok := <-sig:
			if !ok {
				return fmt.Errorf("signal stream closed")
			}
			gate.signal(strings.TrimPrefix(ev.Name, iface+"."), time.Now())
		case ev, ok := <-events:
			if !ok {
				return fmt.Errorf("detector exited")
			}
			if ev == "ready" {
				wakeStatus.Store("listening")
				continue
			}
			if ev != "hey_grok" || !getLiveConfig().HeyGrok || !gate.accept(time.Now()) {
				continue
			}
			callCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
			call := bus.Object(iface, path).CallWithContext(callCtx, iface+".GrokModeEngaged", dbus.FlagNoAutoStart, "grok")
			cancel()
			if call.Err != nil {
				wakeStatus.Store("activation-error")
				log.Printf("[WAKE] %v", call.Err)
			} else {
				wakeStatus.Store("listening")
			}
		}
	}
}
