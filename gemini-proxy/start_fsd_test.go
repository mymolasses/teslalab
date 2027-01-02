package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestExecuteStartFSDAlreadyActive(t *testing.T) {
	setCalls := 0
	io := startFSDIO{
		getDV: func(_ context.Context, name string) (string, error) {
			if name == "DAS_autopilotState" {
				return "ActiveFsd", nil
			}
			return "", nil
		},
		setDV: func(_ context.Context, _, _ string) error {
			setCalls++
			return nil
		},
		sleep: func(_ context.Context, _ time.Duration) error { return nil },
	}
	detail, err := executeStartFSDWithIO(context.Background(), io)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if detail != "FSD 已在运行中" {
		t.Fatalf("unexpected detail: %q", detail)
	}
	if setCalls != 0 {
		t.Fatalf("expected 0 setDV calls, got %d", setCalls)
	}
}

func TestExecuteStartFSDUnavailableReturnsReason(t *testing.T) {
	setCalls := 0
	io := startFSDIO{
		getDV: func(_ context.Context, name string) (string, error) {
			switch name {
			case "DAS_autopilotState":
				return "Available", nil
			case "GUI_startFsdButtonState":
				return "Unavailable", nil
			case "GUI_startFsdButtonUnavailableReason":
				return "ReasonDriverSeatbeltUnbuckled", nil
			default:
				return "", nil
			}
		},
		setDV: func(_ context.Context, _, _ string) error {
			setCalls++
			return nil
		},
		sleep: func(_ context.Context, _ time.Duration) error { return nil },
	}
	_, err := executeStartFSDWithIO(context.Background(), io)
	if err == nil {
		t.Fatalf("expected error when button unavailable")
	}
	if !strings.Contains(err.Error(), "安全带未系") {
		t.Fatalf("expected seatbelt reason in error, got: %v", err)
	}
	if setCalls != 0 {
		t.Fatalf("expected 0 setDV calls, got %d", setCalls)
	}
}

func TestExecuteStartFSDEngagesAndResetsButton(t *testing.T) {
	var sets []string
	polls := 0
	io := startFSDIO{
		getDV: func(_ context.Context, name string) (string, error) {
			switch name {
			case "DAS_autopilotState":
				if len(sets) > 0 {
					polls++
					if polls >= 2 {
						return "ActiveFsd", nil
					}
				}
				return "Available", nil
			case "GUI_startFsdButtonState":
				return "Available", nil
			case "GUI_startFsdButtonUnavailableReason":
				return "ReasonNone", nil
			default:
				return "", nil
			}
		},
		setDV: func(_ context.Context, name, val string) error {
			sets = append(sets, name+"="+val)
			return nil
		},
		sleep: func(_ context.Context, _ time.Duration) error { return nil },
	}
	detail, err := executeStartFSDWithIO(context.Background(), io)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if detail != "已启动 FSD" {
		t.Fatalf("unexpected detail: %q", detail)
	}
	if len(sets) != 2 || sets[0] != "GUI_startFsdButtonPressed=true" || sets[1] != "GUI_startFsdButtonPressed=false" {
		t.Fatalf("unexpected setDV sequence: %v", sets)
	}
}

func TestExecuteStartFSDTimeoutResetsButtonAndFails(t *testing.T) {
	var sets []string
	io := startFSDIO{
		getDV: func(_ context.Context, name string) (string, error) {
			switch name {
			case "DAS_autopilotState":
				return "Available", nil
			case "GUI_startFsdButtonState":
				return "Available", nil
			case "GUI_startFsdButtonUnavailableReason":
				return "ReasonNone", nil
			default:
				return "", nil
			}
		},
		setDV: func(_ context.Context, name, val string) error {
			sets = append(sets, name+"="+val)
			return nil
		},
		sleep: func(_ context.Context, _ time.Duration) error { return nil },
	}
	_, err := executeStartFSDWithIO(context.Background(), io)
	if err == nil {
		t.Fatalf("expected error when FSD never engages")
	}
	if len(sets) != 2 || sets[0] != "GUI_startFsdButtonPressed=true" || sets[1] != "GUI_startFsdButtonPressed=false" {
		t.Fatalf("expected button to be pressed and reset, got: %v", sets)
	}
}
