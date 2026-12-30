package main

import (
	"bufio"
	"bytes"
	_ "embed"
	"encoding/binary"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

//go:embed index.html
var indexHTML []byte

const (
	evSyn = 0x00
	evKey = 0x01
	evAbs = 0x03

	synReport     = 0
	btnTouch      = 0x14a // 330
	btnToolFinger = 0x145 // 325

	absMtSlot       = 0x2f // 47
	absMtWidthMajor = 0x32 // 50
	absMtWidthMinor = 0x33 // 51
	absMtPositionX  = 0x35 // 53
	absMtPositionY  = 0x36 // 54
	absMtTrackingID = 0x39 // 57
	absMtPressure   = 0x3a // 58
)

type evItem struct {
	typ  uint16
	code uint16
	val  int32
}

type touchWriter struct {
	mu         sync.Mutex
	devPath    string
	maxX, maxY int
	fd         *os.File
	trackingID int32
	isDown     bool
}

func (w *touchWriter) ensureOpen() error {
	if w.fd != nil {
		return nil
	}
	f, err := os.OpenFile(w.devPath, os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	w.fd = f
	return nil
}

func (w *touchWriter) emitLocked(items []evItem) {
	if err := w.ensureOpen(); err != nil {
		return
	}
	now := time.Now()
	sec := now.Unix()
	usec := int64(now.Nanosecond() / 1000)
	buf := make([]byte, len(items)*24)
	for i, it := range items {
		off := i * 24
		binary.LittleEndian.PutUint64(buf[off:off+8], uint64(sec))
		binary.LittleEndian.PutUint64(buf[off+8:off+16], uint64(usec))
		binary.LittleEndian.PutUint16(buf[off+16:off+18], it.typ)
		binary.LittleEndian.PutUint16(buf[off+18:off+20], it.code)
		binary.LittleEndian.PutUint32(buf[off+20:off+24], uint32(it.val))
	}
	if _, err := w.fd.Write(buf); err != nil {
		_ = w.fd.Close()
		w.fd = nil
		if err2 := w.ensureOpen(); err2 == nil {
			_, _ = w.fd.Write(buf)
		}
	}
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func (w *touchWriter) downLocked(x, y int) {
	x = clamp(x, 0, w.maxX)
	y = clamp(y, 0, w.maxY)
	w.trackingID++
	if w.trackingID > 60000 {
		w.trackingID = 100
	}
	w.isDown = true
	w.emitLocked([]evItem{
		{evAbs, absMtSlot, 0},
		{evAbs, absMtTrackingID, w.trackingID},
		{evAbs, absMtPositionX, int32(x)},
		{evAbs, absMtPositionY, int32(y)},
		{evAbs, absMtWidthMajor, 6},
		{evAbs, absMtWidthMinor, 6},
		{evAbs, absMtPressure, 50},
		{evKey, btnTouch, 1},
		{evKey, btnToolFinger, 1},
		{evSyn, synReport, 0},
	})
}

func (w *touchWriter) moveLocked(x, y int) {
	x = clamp(x, 0, w.maxX)
	y = clamp(y, 0, w.maxY)
	w.emitLocked([]evItem{
		{evAbs, absMtSlot, 0},
		{evAbs, absMtPositionX, int32(x)},
		{evAbs, absMtPositionY, int32(y)},
		{evAbs, absMtPressure, 50},
		{evSyn, synReport, 0},
	})
}

func (w *touchWriter) upLocked() {
	if !w.isDown {
		return
	}
	w.isDown = false
	w.emitLocked([]evItem{
		{evAbs, absMtSlot, 0},
		{evAbs, absMtTrackingID, -1},
		{evKey, btnTouch, 0},
		{evKey, btnToolFinger, 0},
		{evSyn, synReport, 0},
	})
}

type touchMsg struct {
	T  string `json:"t"`
	X  int    `json:"x"`
	Y  int    `json:"y"`
	DY int    `json:"dy,omitempty"`
}

func (w *touchWriter) handle(m touchMsg) {
	w.mu.Lock()
	defer w.mu.Unlock()
	switch m.T {
	case "down":
		w.downLocked(m.X, m.Y)
	case "move":
		if w.isDown {
			w.moveLocked(m.X, m.Y)
		}
	case "up":
		w.upLocked()
	case "swipe":
		if w.isDown {
			return
		}
		x := clamp(m.X, 20, w.maxX-20)
		y := clamp(m.Y, 90, w.maxY-90)
		w.downLocked(x, y)
		const steps = 5
		for i := 1; i <= steps; i++ {
			time.Sleep(12 * time.Millisecond)
			w.moveLocked(x, y+(m.DY*i)/steps)
		}
		time.Sleep(12 * time.Millisecond)
		w.upLocked()
	}
}

func (w *touchWriter) release() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.upLocked()
}

type profileSpec struct {
	Name    string
	Width   int
	Height  int
	FPS     int
	Bitrate int // kbps
}

var profiles = map[string]profileSpec{
	"relay":    {Name: "relay", Width: 960, Height: 600, FPS: 15, Bitrate: 600},
	"fast":     {Name: "fast", Width: 1280, Height: 800, FPS: 30, Bitrate: 2500},
	"balanced": {Name: "balanced", Width: 1440, Height: 900, FPS: 30, Bitrate: 4000},
	"native":   {Name: "native", Width: 1920, Height: 1200, FPS: 30, Bitrate: 6000},
}

func readMemAvailMb() int {
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 3000
	}
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "MemAvailable:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				kb, err := strconv.Atoi(fields[1])
				if err == nil {
					return kb / 1024
				}
			}
		}
	}
	return 3000
}

func ensureEncoderCgroup(limitBytes int64) string {
	dir := "/sys/fs/cgroup/memory/remote_screen"
	if err := os.MkdirAll(dir, 0755); err != nil {
		return ""
	}
	_ = os.WriteFile(dir+"/memory.limit_in_bytes", []byte(strconv.FormatInt(limitBytes, 10)), 0644)
	_ = os.WriteFile(dir+"/memory.swappiness", []byte("0"), 0644)
	return dir
}

type activeSession struct {
	processMu sync.Mutex
	track     *webrtc.TrackLocalStaticSample
	paused    bool
	fps, kbps int
	measured  time.Time
	decoded   chan struct{}
	revision  uint64
	id        uint64
	profile   profileSpec
	pc        *webrtc.PeerConnection
	cmd       *exec.Cmd
	stopCh    chan struct{}
	once      sync.Once
}

// stopProducer may race EOF, transport failure and a replacement offer.
// Only the OS-thread owner calls Wait.
func (s *activeSession) stopProducer() {
	s.processMu.Lock()
	defer s.processMu.Unlock()
	if s.cmd == nil || s.cmd.Process == nil {
		return
	}
	proc := s.cmd.Process
	s.cmd = nil
	if group, err := syscall.Getpgid(proc.Pid); err == nil && group == proc.Pid {
		_ = syscall.Kill(-group, syscall.SIGKILL)
	}
	_ = proc.Kill()
}

func (s *activeSession) close(reason string) {
	s.once.Do(func() {
		log.Printf("[session %d] closing (%s)", s.id, reason)
		close(s.stopCh)
		s.stopProducer()
		if s.pc != nil {
			_ = s.pc.Close()
		}
	})
}

type server struct {
	mu             sync.Mutex
	api            *webrtc.API
	tw             *touchWriter
	memFloorMb     int
	memAvailMb     int
	memFuseTripped bool
	cgroupDir      string
	curProfile     string
	requested      string
	revision       uint64
	requestUntil   time.Time
	nextID         uint64
	active         *activeSession
	pending        *activeSession
	encoderMu      sync.Mutex
	transitionMu   sync.Mutex
}

func (srv *server) monitorMemory() {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for range t.C {
		avail := readMemAvailMb()
		srv.mu.Lock()
		srv.memAvailMb = avail
		if avail < srv.memFloorMb {
			if !srv.memFuseTripped {
				srv.memFuseTripped = true
				log.Printf("[fuse] MemAvailable=%dMB < %dMB, tripping fuse & killing encoder!", avail, srv.memFloorMb)
			}
			if srv.pending != nil {
				candidate := srv.pending
				srv.pending = nil
				go candidate.close("memory fuse tripped")
			}
			if srv.active != nil {
				sess := srv.active
				srv.active = nil
				srv.nextID++
				go sess.close("memory fuse tripped")
			}
		} else if srv.memFuseTripped && avail >= srv.memFloorMb+200 {
			srv.memFuseTripped = false
			log.Printf("[fuse] MemAvailable=%dMB recovered, clearing fuse", avail)
		}
		srv.mu.Unlock()
	}
}

func buildGstArgs(p profileSpec) []string {
	// NOTE: Never pass use-damage=0 or endx/endy to Tesla's ximagesrc!
	// That codepath leaks 9.2MB per frame (270MB/s). Default ximagesrc captures 1920x1200 with 0 leak (~76MB steady).
	args := []string{
		"-q",
		"ximagesrc",
		"!", fmt.Sprintf("video/x-raw,framerate=%d/1", p.FPS),
		"!", "queue", "max-size-buffers=2", "leaky=downstream",
		"!", "vaapipostproc",
	}
	if p.Width != 1920 || p.Height != 1200 {
		args = append(args, fmt.Sprintf("width=%d", p.Width), fmt.Sprintf("height=%d", p.Height))
	}
	args = append(args,
		"!", "vaapih264enc",
		"rate-control=cbr",
		fmt.Sprintf("bitrate=%d", p.Bitrate),
		fmt.Sprintf("keyframe-period=%d", p.FPS),
		"max-bframes=0",
		"aud=true",
		"!", "video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au",
		"!", "fdsink", "fd=1",
	)
	return args
}

var audMarker = []byte{0, 0, 0, 1, 9}

const maxUnit = 2 << 20

// Retain only the overlap between reads; avoid rescanning the current AU.
func splitUnits(r io.Reader, stop <-chan struct{}, send func([]byte) error) error {
	buf := make([]byte, 64<<10)
	acc := make([]byte, 0, maxUnit+len(buf)+len(audMarker))
	scan := 0
	for {
		select {
		case <-stop:
			return nil
		default:
		}
		n, err := r.Read(buf)
		acc = append(acc, buf[:n]...)
		if scan == 0 {
			start := bytes.Index(acc, audMarker)
			if start < 0 {
				if len(acc) > 4 {
					acc = acc[:copy(acc, acc[len(acc)-4:])]
				}
			} else {
				acc = acc[:copy(acc, acc[start:])]
				scan = len(audMarker)
			}
		}
		for scan > 0 {
			next := bytes.Index(acc[scan:], audMarker)
			if next < 0 {
				if len(acc) > maxUnit+4 {
					return fmt.Errorf("H264 unit exceeds limit")
				}
				scan = max(len(audMarker), len(acc)-4)
				break
			}
			end := scan + next
			if end > maxUnit {
				return fmt.Errorf("H264 unit exceeds limit")
			}
			if e := send(bytes.Clone(acc[:end])); e != nil {
				return e
			}
			acc = acc[:copy(acc, acc[end:])]
			scan = len(audMarker)
		}
		if err != nil {
			return err
		}
	}
}
func (srv *server) retire(s *activeSession, reason string) {
	srv.mu.Lock()
	if srv.active == s {
		srv.active = nil
		if srv.tw != nil {
			srv.tw.release()
		}
	}
	if srv.pending == s {
		srv.pending = nil
	}
	srv.mu.Unlock()
	s.close(reason)
}

// Commit only a connected candidate whose answer was delivered.
func (srv *server) promote(s *activeSession) bool {
	srv.mu.Lock()
	if srv.pending != s || srv.nextID != s.id || srv.memFuseTripped || s.revision != srv.revision {
		srv.mu.Unlock()
		return false
	}
	old := srv.active
	srv.active = s
	srv.pending = nil
	srv.curProfile = s.profile.Name
	if old != nil && srv.tw != nil {
		srv.tw.release()
	}
	srv.mu.Unlock()
	if old != nil {
		old.close("replaced")
	}
	return true
}

func (srv *server) current(s *activeSession) bool {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	return srv.active == s && !srv.memFuseTripped
}

// One hardware encoder, two transports. Keep the previous peer alive until
// the candidate produces video. Replacement attempts run serially.
func (srv *server) switchVideo(next *activeSession, start func(*activeSession) error) bool {
	srv.transitionMu.Lock()
	defer srv.transitionMu.Unlock()
	srv.mu.Lock()
	old := srv.active
	valid := srv.pending == next && srv.nextID == next.id && next.revision == srv.revision && !srv.memFuseTripped
	srv.mu.Unlock()
	if !valid {
		srv.retire(next, "stale candidate")
		return false
	}
	if old != nil {
		old.processMu.Lock()
		old.paused = true
		old.processMu.Unlock()
		old.stopProducer()
	}
	err := start(next)
	if err == nil && next.decoded != nil {
		select {
		case <-next.decoded:
		case <-next.stopCh:
			err = fmt.Errorf("peer lost before decode")
		case <-time.After(4 * time.Second):
			err = fmt.Errorf("first decoded frame timeout")
		}
	}
	if err == nil && srv.promote(next) {
		return true
	}
	srv.retire(next, fmt.Sprintf("candidate failed or superseded: %v", err))
	if old != nil && srv.current(old) {
		if e := start(old); e != nil {
			srv.retire(old, "rollback failed: "+e.Error())
		}
	}
	return false
}

func (srv *server) startEncoder(sess *activeSession) error {
	track := sess.track
	started := make(chan error, 1)
	go func() {
		// Linux PR_SET_PDEATHSIG binds to the calling OS thread (TID).
		// Hold this OS thread from cmd.Start() through cmd.Wait() so the Go scheduler
		// never exits the parent thread and accidentally kills gst-launch-1.0.
		srv.encoderMu.Lock()
		defer srv.encoderMu.Unlock()
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()

		sess.processMu.Lock()
		select {
		case <-sess.stopCh:
			sess.processMu.Unlock()
			started <- fmt.Errorf("closed session")
			return
		default:
		}
		srv.mu.Lock()
		allowed := !srv.memFuseTripped && (srv.active == sess || srv.pending == sess)
		srv.mu.Unlock()
		if !allowed {
			sess.processMu.Unlock()
			started <- fmt.Errorf("superseded session")
			return
		}
		args := buildGstArgs(sess.profile)
		cmd := exec.Command("/usr/bin/gst-launch-1.0", args...)
		cmd.Env = append(os.Environ(), "DISPLAY=:0", "XDG_RUNTIME_DIR=/run")
		cmd.SysProcAttr = encoderAttributes()
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			sess.processMu.Unlock()
			started <- err
			return
		}
		cmd.Stderr = io.Discard
		if err := cmd.Start(); err != nil {
			sess.processMu.Unlock()
			started <- err
			return
		}
		sess.paused = false
		sess.cmd = cmd
		pidStr := strconv.Itoa(cmd.Process.Pid)
		if srv.cgroupDir != "" {
			_ = os.WriteFile(srv.cgroupDir+"/cgroup.procs", []byte(pidStr), 0644)
		}
		_ = os.WriteFile("/proc/"+pidStr+"/oom_score_adj", []byte("900"), 0644)
		log.Printf("[session %d] started gst-launch-1.0 pid=%d (%dx%d@%dfps %dkbps)",
			sess.id, cmd.Process.Pid, sess.profile.Width, sess.profile.Height, sess.profile.FPS, sess.profile.Bitrate)
		sess.processMu.Unlock()
		first := true
		sampleAt, frames, bytesOut := time.Now(), 0, 0

		err = splitUnits(stdout, sess.stopCh, func(unit []byte) error {
			err := track.WriteSample(media.Sample{Data: unit, Duration: time.Second / time.Duration(sess.profile.FPS)})
			frames++
			bytesOut += len(unit)
			if elapsed := time.Since(sampleAt); elapsed >= time.Second {
				srv.mu.Lock()
				sess.fps = int(float64(frames)/elapsed.Seconds() + 0.5)
				sess.kbps = int(float64(bytesOut) * 0.008 / elapsed.Seconds())
				sess.measured = time.Now()
				srv.mu.Unlock()
				sampleAt, frames, bytesOut = time.Now(), 0, 0
			}
			if first && err == nil {
				first = false
				started <- nil
			}
			return err
		})
		if err != nil && err != io.EOF {
			log.Printf("[session %d] output: %v", sess.id, err)
		}
		stdout.Close()
		// A failed consumer must stop the producer before Wait.
		sess.stopProducer()
		_ = cmd.Wait()
		if first {
			started <- fmt.Errorf("encoder exited before first frame")
		}
		sess.processMu.Lock()
		paused := sess.paused
		sess.processMu.Unlock()
		if !paused {
			srv.retire(sess, "encoder exited")
		}
	}()
	select {
	case err := <-started:
		return err
	case <-sess.stopCh:
		return fmt.Errorf("session closed")
	case <-time.After(5 * time.Second):
		return fmt.Errorf("encoder first frame timeout")
	}
}

// Only an active viewer can negotiate a live change. Never restart the daemon.
func (srv *server) handleProfile(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("profile")
	if _, ok := profiles[name]; !ok || r.Method != http.MethodPost {
		http.Error(w, "invalid profile request", 400)
		return
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if srv.active == nil {
		if err := os.WriteFile("/run/remote-screen-profile", []byte(name+"\n"), 0644); err != nil {
			http.Error(w, "cannot save profile", 500)
			return
		}
		srv.curProfile = name
		srv.requested = ""
	} else {
		srv.requested = name
		srv.requestUntil = time.Now().Add(30 * time.Second)
	}
	srv.revision++
	w.WriteHeader(http.StatusNoContent)
}

func (srv *server) handleHealth(w http.ResponseWriter, r *http.Request) {
	srv.mu.Lock()
	var activeID uint64
	var fps, kbps int
	if srv.active != nil {
		activeID = srv.active.id
		if time.Since(srv.active.measured) < 3*time.Second {
			fps, kbps = srv.active.fps, srv.active.kbps
		}
	}
	if time.Now().After(srv.requestUntil) {
		srv.requested = ""
	}
	resp := map[string]any{
		"activeID": activeID, "fps": fps, "kbps": kbps,
		"requested":      srv.requested,
		"revision":       srv.revision,
		"ok":             true,
		"mode":           "webrtc-h264-vaapi",
		"profile":        srv.curProfile,
		"active":         srv.active != nil,
		"memAvailMb":     srv.memAvailMb,
		"memFloorMb":     srv.memFloorMb,
		"memFuseTripped": srv.memFuseTripped,
	}
	srv.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(resp)
}

func (srv *server) handleOffer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")

	profName := r.URL.Query().Get("profile")
	prof, ok := profiles[profName]
	if !ok {
		srv.mu.Lock()
		prof = profiles[srv.curProfile]
		srv.mu.Unlock()
	}

	var req struct {
		SDP  string `json:"sdp"`
		Type string `json:"type"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 256*1024)).Decode(&req); err != nil || req.SDP == "" {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "invalid offer"})
		return
	}

	srv.mu.Lock()
	if srv.memFuseTripped || readMemAvailMb() < srv.memFloorMb {
		avail := srv.memAvailMb
		srv.mu.Unlock()
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error": fmt.Sprintf("memory fuse tripped (%dMB < %dMB)", avail, srv.memFloorMb),
		})
		return
	}
	rev := r.URL.Query().Get("revision")
	if time.Now().After(srv.requestUntil) {
		srv.requested = ""
	}
	if rev != "" && (rev != fmt.Sprint(srv.revision) || prof.Name != srv.requested) {
		srv.mu.Unlock()
		http.Error(w, "superseded profile", 409)
		return
	}
	if rev == "" && r.URL.Query().Get("explicit") != "1" && (srv.requested != "" || (r.URL.Query().Get("decode") == "1" && prof.Name != srv.curProfile)) {
		srv.mu.Unlock()
		http.Error(w, "profile changed, reconnect", 409)
		return
	}
	if rev != "" || r.URL.Query().Get("explicit") == "1" {
		srv.requested = ""
	}
	requestRevision := srv.revision
	srv.nextID++
	sid := srv.nextID
	srv.mu.Unlock()

	pc, err := srv.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
		return
	}

	videoTrack, err := webrtc.NewTrackLocalStaticSample(
		webrtc.RTPCodecCapability{
			MimeType:    webrtc.MimeTypeH264,
			ClockRate:   90000,
			SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
		},
		"video",
		"tesla-screen",
	)
	if err != nil {
		_ = pc.Close()
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
		return
	}
	rtpSender, err := pc.AddTrack(videoTrack)
	if err != nil {
		_ = pc.Close()
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
		return
	}

	sess := &activeSession{
		id:       sid,
		track:    videoTrack,
		revision: requestRevision,
		profile:  prof,
		pc:       pc,
		stopCh:   make(chan struct{}),
	}

	if r.URL.Query().Get("decode") == "1" {
		sess.decoded = make(chan struct{}, 1)
	}
	accepted := false
	defer func() {
		if !accepted {
			srv.retire(sess, "offer aborted")
		}
	}()
	// Drain RTCP packets so pion internal buffers never block
	go func() {
		rtcpBuf := make([]byte, 1500)
		for {
			if _, _, err := rtpSender.Read(rtcpBuf); err != nil {
				return
			}
		}
	}()

	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		if dc.Label() != "touch" {
			return
		}
		dc.OnMessage(func(msg webrtc.DataChannelMessage) {
			if sess.decoded != nil && string(msg.Data) == "first-frame" {
				select {
				case sess.decoded <- struct{}{}:
				default:
				}
				return
			}
			var tm touchMsg
			if json.Unmarshal(msg.Data, &tm) == nil {
				if srv.current(sess) {
					srv.tw.handle(tm)
				}
			}
		})
		dc.OnClose(func() {
			if srv.current(sess) {
				srv.tw.release()
			}
		})
	})

	connected := make(chan struct{})
	var readyOnce sync.Once
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateConnected:
			readyOnce.Do(func() { close(connected) })
		case webrtc.PeerConnectionStateDisconnected, webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			go srv.retire(sess, "peer "+state.String())
		}
	})

	if err := pc.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeOffer,
		SDP:  req.SDP,
	}); err != nil {
		_ = pc.Close()
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
		return
	}

	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		_ = pc.Close()
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
		return
	}

	gatherComplete := webrtc.GatheringCompletePromise(pc)
	srv.mu.Lock()
	if srv.nextID != sid || srv.memFuseTripped || r.Context().Err() != nil {
		srv.mu.Unlock()
		http.Error(w, "superseded offer", 409)
		return
	}
	prior := srv.pending
	srv.pending = sess
	srv.mu.Unlock()
	if prior != nil {
		prior.close("pending offer superseded")
	}
	if err := pc.SetLocalDescription(answer); err != nil {
		_ = pc.Close()
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error()})
		return
	}
	select {
	case <-gatherComplete:
	case <-r.Context().Done():
		return
	case <-sess.stopCh:
		http.Error(w, "session closed", 409)
		return
	case <-time.After(8 * time.Second):
		http.Error(w, "ICE timeout", 504)
		return
	}
	srv.mu.Lock()
	if srv.pending != sess || srv.nextID != sid || srv.memFuseTripped || r.Context().Err() != nil {
		srv.mu.Unlock()
		http.Error(w, "superseded offer", 409)
		return
	}
	srv.mu.Unlock()
	localDesc := pc.LocalDescription()
	if localDesc == nil {
		return
	}
	err = json.NewEncoder(w).Encode(map[string]any{
		"sessionID": sid,
		"type":      localDesc.Type.String(),
		"sdp":       localDesc.SDP,
	})
	if err != nil || r.Context().Err() != nil {
		return
	}
	accepted = true
	go func() {
		select {
		case <-sess.stopCh:
			return
		case <-time.After(10 * time.Second):
			srv.retire(sess, "peer connect timeout")
			return
		case <-connected:
		}
		if pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
			srv.retire(sess, "disconnected")
			return
		}
		if !srv.switchVideo(sess, srv.startEncoder) {
			return
		}
		srv.mu.Lock()
		if srv.active == sess {
			_ = os.WriteFile("/run/remote-screen-profile", []byte(prof.Name+"\n"), 0644)
		}
		srv.mu.Unlock()
	}()
}

func main() {
	httpAddr := flag.String("http", "127.0.0.1:18890", "HTTP listen address")
	iceTCPAddr := flag.String("ice-tcp", "127.0.0.1:18891", "WebRTC ICE-TCP mux listen address")
	dev := flag.String("dev", "/dev/input/event2", "evdev touchscreen device")
	memFloor := flag.Int("mem-floor", 1200, "minimum MemAvailable MB before tripping fuse")
	profile := flag.String("profile", "balanced", "default quality profile: relay|fast|balanced|native")
	flag.Parse()

	if _, ok := profiles[*profile]; !ok {
		*profile = "balanced"
	}
	_ = os.WriteFile("/run/remote-screen-profile", []byte(*profile+"\n"), 0644)

	tcpAddr, err := net.ResolveTCPAddr("tcp4", *iceTCPAddr)
	if err != nil {
		log.Fatalf("resolve ice-tcp %s: %v", *iceTCPAddr, err)
	}
	tcpLn, err := net.ListenTCP("tcp4", tcpAddr)
	if err != nil {
		log.Fatalf("listen ice-tcp %s: %v", *iceTCPAddr, err)
	}

	var se webrtc.SettingEngine
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeTCP4})
	se.SetIncludeLoopbackCandidate(true)
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	se.SetICETCPMux(webrtc.NewICETCPMux(nil, tcpLn, 32))
	se.SetNAT1To1IPs([]string{"127.0.0.1"}, webrtc.ICECandidateTypeHost)

	m := &webrtc.MediaEngine{}
	if err := m.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{
			MimeType:    webrtc.MimeTypeH264,
			ClockRate:   90000,
			SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
		},
		PayloadType: 102,
	}, webrtc.RTPCodecTypeVideo); err != nil {
		log.Fatalf("register H264 codec: %v", err)
	}

	api := webrtc.NewAPI(webrtc.WithMediaEngine(m), webrtc.WithSettingEngine(se))

	srv := &server{
		api:        api,
		tw:         &touchWriter{devPath: *dev, maxX: 1919, maxY: 1199, trackingID: 100},
		memFloorMb: *memFloor,
		memAvailMb: readMemAvailMb(),
		cgroupDir:  ensureEncoderCgroup(256 * 1024 * 1024),
		curProfile: *profile,
	}
	go srv.monitorMemory()

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(indexHTML)
	})
	mux.HandleFunc("/api/profile", srv.handleProfile)
	mux.HandleFunc("/health", srv.handleHealth)
	mux.HandleFunc("/api/offer", srv.handleOffer)

	httpSrv := &http.Server{Addr: *httpAddr, Handler: mux, ReadTimeout: 10 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 60 * time.Second}
	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		<-sigCh
		srv.mu.Lock()
		old := srv.active
		pending := srv.pending
		srv.pending = nil
		srv.active = nil
		srv.nextID++
		srv.mu.Unlock()
		if old != nil {
			old.close("server shutdown")
		}
		if pending != nil {
			pending.close("server shutdown")
		}
		_ = httpSrv.Close()
		os.Exit(0)
	}()

	log.Printf("remote-screen-rtc ready: http://%s (ice-tcp=%s, dev=%s, memFloor=%dMB, cgroup=%s)",
		*httpAddr, *iceTCPAddr, *dev, *memFloor, srv.cgroupDir)
	if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("http server: %v", err)
	}
}
