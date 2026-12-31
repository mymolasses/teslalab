package main

import (
	"context"
	"fmt"
	"github.com/godbus/dbus/v5"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"time"
)

var hits, blocked, activated, restarts, lagMS, encoded, turnCount, firstMS atomic.Int64
var detectorPID atomic.Int64
var inhibit atomic.Value

func stats() map[string]any {
	pid := detectorPID.Load()
	var rss int
	var fd int
	if pid > 0 {
		path := fmt.Sprintf("/proc/%d", pid)
		raw, _ := os.ReadFile(path + "/status")
		for _, line := range strings.Split(string(raw), "\n") {
			if strings.HasPrefix(line, "VmRSS:") {
				fmt.Sscanf(line, "VmRSS: %d", &rss)
			}
		}
		files, _ := os.ReadDir(path + "/fd")
		fd = len(files)
	}
	return map[string]any{"pid": pid, "rss_kb": rss, "fds": fd, "hits": hits.Load(), "blocked": blocked.Load(), "activated": activated.Load(), "retries": restarts.Load(), "hold": inhibit.Load(), "cue_late_ms": lagMS.Load(), "encoded_bytes": encoded.Load(), "turns": turnCount.Load(), "first_ms": firstMS.Load()}
}
func retryDelay(n int) time.Duration {
	return time.Second * []time.Duration{3, 5, 10, 20, 30, 60}[min(max(n-1, 0), 5)]
}
func dv(ctx context.Context, b *dbus.Conn, name string) (bool, bool) {
	c := b.Object("com.tesla.Debug", "/Debug").CallWithContext(ctx, "com.tesla.Debug.get_data_value", dbus.FlagNoAutoStart, name)
	if c.Err != nil || len(c.Body) < 2 || fmt.Sprint(c.Body[0]) != "true" {
		return false, false
	}
	switch strings.Trim(strings.ToLower(fmt.Sprint(c.Body[1])), " \"") {
	case "true", "1":
		return true, true
	case "false", "0":
		return false, true
	}
	return false, false
}
func competition(links string) bool {
	source := false
	for _, s := range strings.Split(links, "\n") {
		if !strings.HasPrefix(s, " ") {
			source = strings.HasPrefix(s, "speechrec:")
		}
		s = strings.ToLower(s)
		if source && strings.Contains(s, "|->") && !strings.Contains(s, "pw-record") && !strings.Contains(s, "pw-cat") {
			return true
		}
	}
	return false
}
func vehicle(ctx context.Context, b *dbus.Conn, checkLinks bool) string {
	ctx, stop := context.WithTimeout(ctx, 1200*time.Millisecond)
	defer stop()
	if sleep, ok := dv(ctx, b, "POWER_pmStartGoingToSleep"); !ok {
		return "unknown"
	} else if sleep {
		return "sleep"
	}
	for _, name := range []string{"GUI_phoneCallActive", "GUI_hfpCallActive", "GUI_videoCallActive", "ECALL_callActive"} {
		if on, _ := dv(ctx, b, name); on {
			return "phone"
		}
	}
	if checkLinks {
		cmd := exec.CommandContext(ctx, "/usr/bin/pw-link", "-l")
		cmd.Env = append(os.Environ(), "PIPEWIRE_RUNTIME_DIR=/var/run/pipewire")
		data, err := cmd.Output()
		if err != nil {
			return "unknown"
		}
		if competition(string(data)) {
			return "shared-mic"
		}
	}
	return ""
}
