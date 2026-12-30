package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestLiveProfileRequest(t *testing.T) {
	old := &activeSession{id: 9}
	srv := server{active: old, curProfile: "native"}
	request := func(name string) int {
		w := httptest.NewRecorder()
		srv.handleProfile(w, httptest.NewRequest("POST", "/api/profile?profile="+name, nil))
		return w.Code
	}
	if request("unknown") != 400 || request("relay") != 204 || request("fast") != 204 {
		t.Fatal("validation")
	}
	w := httptest.NewRecorder()
	srv.handleHealth(w, httptest.NewRequest("GET", "/health", nil))
	var state struct {
		Profile, Requested string
		ActiveID, Revision uint64
	}
	if err := json.Unmarshal(w.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if state.Profile != "native" || state.Requested != "fast" || state.ActiveID != 9 || state.Revision != 2 || srv.active != old {
		t.Fatalf("%+v", state)
	}
	srv.requestUntil = time.Now().Add(-time.Second)
	srv.handleHealth(httptest.NewRecorder(), httptest.NewRequest("GET", "/health", nil))
	if srv.requested != "" || srv.active != old {
		t.Fatal("expired request")
	}
}

func TestRollbackAndFirstFrame(t *testing.T) {
	for _, mode := range []string{"timeout", "encoder-error", "disconnected", "newer-request", "ok"} {
		t.Run(mode, func(t *testing.T) {
			old := &activeSession{id: 1, profile: profiles["relay"], stopCh: make(chan struct{})}
			next := &activeSession{id: 2, profile: profiles["fast"], stopCh: make(chan struct{}), decoded: make(chan struct{}, 1)}
			srv := server{active: old, pending: next, nextID: 2, curProfile: "relay"}
			restored := false
			ok := srv.switchVideo(next, func(s *activeSession) error {
				if s == old {
					restored = true
					return nil
				}
				if srv.curProfile != "relay" || srv.active != old {
					t.Fatal("premature commit")
				}
				switch mode {
				case "timeout":
					return nil
				case "encoder-error":
					return http.ErrAbortHandler
				case "disconnected":
					s.close("test")
					return nil
				case "newer-request":
					srv.revision++
				}
				next.decoded <- struct{}{}
				return nil
			})
			if mode == "ok" {
				if !ok || restored || srv.active != next || srv.curProfile != "fast" {
					t.Fatal("promotion")
				}
			} else if ok || !restored || !srv.current(old) || srv.curProfile != "relay" {
				t.Fatal("rollback")
			}
		})
	}
}
