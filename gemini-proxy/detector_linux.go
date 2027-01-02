//go:build linux && amd64

package main

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
)

func bindLifetime(c *exec.Cmd) { c.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL} }

// Only the isolated child loads the vehicle's SDK. No recording files or
// external model downloads. API version and frame size match 2026.26.200.11.
func runKeyword() {
	runtime.LockOSThread()
	if err := detect(); err != nil {
		log.Fatal(err)
	}
}
func detect() error {
	const model = "/opt/sensory/models/model.snsr"
	file, err := os.Open(model)
	if err != nil {
		return err
	}
	hash := sha256.New()
	_, err = io.Copy(hash, io.LimitReader(file, 2<<20))
	file.Close()
	if err != nil || fmt.Sprintf("%x", hash.Sum(nil)) != "e4212f20e6f6f9d8b6d93e06137ca31f95ae5841048ba9cc1fbdf0d6510670b0" {
		return fmt.Errorf("unknown wake model")
	}

	if _, err = purego.Dlopen("/usr/lib/libasound.so.2", purego.RTLD_NOW|purego.RTLD_GLOBAL); err != nil {
		return err
	}
	h, err := purego.Dlopen("/usr/lib/libSnsrJNI.so", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return err
	}
	var create func(*uintptr, string) int32
	var stream func(string, string) uintptr
	var load func(uintptr, uintptr) int32
	var require func(uintptr, string, string) int32
	var cb func(uintptr, uintptr, uintptr) uintptr
	var handler func(uintptr, string, uintptr) int32
	var push func(uintptr, string, *byte, uintptr) int32
	var release func(uintptr)
	for name, fn := range map[string]any{"snsrNewIncludeOSS": &create, "snsrStreamFromFileName": &stream, "snsrLoad": &load, "snsrRequire": &require, "snsrCallback": &cb, "snsrSetHandler": &handler, "snsrPush": &push, "snsrRelease": &release} {
		ptr, e := purego.Dlsym(h, name)
		if e != nil {
			return e
		}
		purego.RegisterFunc(fn, ptr)
	}
	var sess uintptr
	if rc := create(&sess, "7.7.0"); rc != 0 || sess == 0 {
		return fmt.Errorf("SDK init %d", rc)
	}
	defer release(sess)
	st := stream(model, "r")
	if st == 0 || load(sess, st) != 0 || require(sess, "task-type", "phrasespot") != 0 {
		return fmt.Errorf("Hey Grok model unavailable")
	}
	var detected atomic.Bool
	fn := purego.NewCallback(func(_, _, _ uintptr) uintptr { detected.Store(true); return 0 })
	hook := cb(fn, 0, 0)
	if hook == 0 || handler(sess, "^result", hook) != 0 {
		return fmt.Errorf("keyword callback unavailable")
	}

	// Prefer real hardware mic tap from /usr/bin/wake-word (/dev/shm/teslalab_waketap.ring)
	// when available, falling back to PipeWire speechrec otherwise.
	if err := feedFromWakeTap(sess, push, &detected); err == nil {
		return nil
	}

	mic := exec.Command("/usr/bin/pw-record", "--target=speechrec", "--rate=16000", "--channels=1", "--format=s16", "-")
	bindLifetime(mic)
	mic.Env = append(os.Environ(), "PIPEWIRE_RUNTIME_DIR=/var/run/pipewire", "PIPEWIRE_CONFIG_NAME=tesla-client-wakeword.conf")
	mic.Stderr = os.Stderr
	pcm, err := mic.StdoutPipe()
	if err != nil {
		return err
	}
	if err = mic.Start(); err != nil {
		return err
	}
	defer func() { _ = mic.Process.Kill(); _ = mic.Wait() }()
	var frame [320]byte
	ready := false
	watchdog := time.AfterFunc(6*time.Second, func() { _ = mic.Process.Kill() })
	defer watchdog.Stop()
	frames := 0
	for {
		if _, err = io.ReadFull(pcm, frame[:]); err != nil {
			return err
		}
		if rc := push(sess, "->audio-pcm", &frame[0], uintptr(len(frame))); rc != 0 {
			return fmt.Errorf("model feed %d", rc)
		}
		frames++
		if frames%100 == 0 {
			watchdog.Reset(6 * time.Second)
			fmt.Println("pulse")
		}
		if !ready {
			fmt.Println("ready")
			ready = true
		}
		if detected.Swap(false) {
			fmt.Println("hey_grok")
		}
	}
}

func feedFromWakeTap(sess uintptr, push func(uintptr, string, *byte, uintptr) int32, detected *atomic.Bool) error {
	const (
		shmPath   = "/tmp/wake-word/waketap.ring"
		ringMagic = 0x574B5450
		hdrSize   = 128
		ringBytes = 65536
		ringMask  = ringBytes - 1
	)
	f, err := os.Open(shmPath)
	if err != nil {
		return err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.Size() < hdrSize+ringBytes {
		return fmt.Errorf("waketap shm too small")
	}
	mem, err := syscall.Mmap(int(f.Fd()), 0, hdrSize+ringBytes, syscall.PROT_READ, syscall.MAP_SHARED)
	if err != nil {
		return err
	}
	defer syscall.Munmap(mem)

	if binary.LittleEndian.Uint32(mem[0:4]) != ringMagic {
		return fmt.Errorf("waketap bad magic")
	}
	wpPtr := (*uint64)(unsafe.Pointer(&mem[16]))
	rp := atomic.LoadUint64(wpPtr)
	// Confirm producer is actively advancing before committing to waketap source.
	time.Sleep(150 * time.Millisecond)
	if atomic.LoadUint64(wpPtr) == rp {
		return fmt.Errorf("waketap stalled")
	}

	var frame [320]byte
	ready := false
	frames := 0
	stallTicks := 0
	for {
		wp := atomic.LoadUint64(wpPtr)
		if wp < rp || wp-rp > ringBytes {
			rp = wp
		}
		if wp-rp < uint64(len(frame)) {
			time.Sleep(5 * time.Millisecond)
			stallTicks++
			if stallTicks > 1200 { // ~6s without audio
				return fmt.Errorf("waketap audio timeout")
			}
			continue
		}
		stallTicks = 0
		for i := 0; i < len(frame); i++ {
			frame[i] = mem[hdrSize+int((rp+uint64(i))&ringMask)]
		}
		rp += uint64(len(frame))
		if rc := push(sess, "->audio-pcm", &frame[0], uintptr(len(frame))); rc != 0 {
			return fmt.Errorf("model feed %d", rc)
		}
		frames++
		if frames%100 == 0 {
			fmt.Println("pulse")
		}
		if !ready {
			fmt.Println("ready")
			ready = true
		}
		if detected.Swap(false) {
			fmt.Println("hey_grok")
		}
	}
}
