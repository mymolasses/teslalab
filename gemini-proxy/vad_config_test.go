package main

import "testing"

func TestRealtimeInputConfigDefaultsPlanA(t *testing.T) {
	g := NewGeminiLiveClient(Config{}, "", GeminiCallbacks{})
	ric := g.realtimeInputConfig()
	aad, ok := ric["automaticActivityDetection"].(map[string]any)
	if !ok {
		t.Fatalf("missing automaticActivityDetection: %#v", ric)
	}
	if aad["silenceDurationMs"] != 400 {
		t.Fatalf("expected silenceDurationMs=400, got %v", aad["silenceDurationMs"])
	}
	if aad["prefixPaddingMs"] != 250 {
		t.Fatalf("expected prefixPaddingMs=250, got %v", aad["prefixPaddingMs"])
	}
	if aad["startOfSpeechSensitivity"] != "START_SENSITIVITY_LOW" {
		t.Fatalf("expected START_SENSITIVITY_LOW, got %v", aad["startOfSpeechSensitivity"])
	}
	if aad["endOfSpeechSensitivity"] != "END_SENSITIVITY_HIGH" {
		t.Fatalf("expected END_SENSITIVITY_HIGH, got %v", aad["endOfSpeechSensitivity"])
	}
	if _, exists := ric["activityHandling"]; exists {
		t.Fatalf("expected no activityHandling by default, got %v", ric["activityHandling"])
	}
}

func TestRealtimeInputConfigOverrides(t *testing.T) {
	g := NewGeminiLiveClient(Config{
		VADSilenceDurationMs: 500,
		VADPrefixPaddingMs:   300,
		VADStartSensitivity:  "START_SENSITIVITY_HIGH",
		VADEndSensitivity:    "END_SENSITIVITY_LOW",
		VADActivityHandling:  "NO_INTERRUPTION",
	}, "", GeminiCallbacks{})
	ric := g.realtimeInputConfig()
	aad := ric["automaticActivityDetection"].(map[string]any)
	if aad["silenceDurationMs"] != 500 || aad["prefixPaddingMs"] != 300 ||
		aad["startOfSpeechSensitivity"] != "START_SENSITIVITY_HIGH" ||
		aad["endOfSpeechSensitivity"] != "END_SENSITIVITY_LOW" ||
		ric["activityHandling"] != "NO_INTERRUPTION" {
		t.Fatalf("unexpected overrides: %#v", ric)
	}
}
