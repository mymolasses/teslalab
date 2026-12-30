package main

import "testing"

func TestThinkingConfigForModel(t *testing.T) {
	cases := []struct {
		model string
		key   string
		val   any
		isNil bool
	}{
		{"gemini-4-live", "thinkingLevel", "minimal", false},
		{"models/gemini-4-live", "thinkingLevel", "minimal", false},
		{"gemini-3.8-live", "thinkingLevel", "minimal", false},
		{"gemini-3.5-live-preview", "thinkingLevel", "minimal", false},
		{"gemini-4.1-live", "thinkingLevel", "minimal", false},
		{"gemini-3.1-flash-live-preview", "thinkingLevel", "minimal", false},
		{"gemini-2.5-flash-native-audio-latest", "thinkingBudget", 0, false},
		{"gemini-2.5-flash-native-audio-preview-12-2025", "thinkingBudget", 0, false},
		{"gemini-2.5-flash-native-audio-preview-09-2025", "thinkingBudget", 0, false},
		{"gemini-4-live-extended-thinking", "", nil, true},
	}
	for _, tc := range cases {
		got := thinkingConfigForModel(tc.model)
		if tc.isNil {
			if got != nil {
				t.Fatalf("model=%s want nil, got %v", tc.model, got)
			}
			continue
		}
		if got == nil {
			t.Fatalf("model=%s want {%s:%v}, got nil", tc.model, tc.key, tc.val)
		}
		if len(got) != 1 || got[tc.key] != tc.val {
			t.Fatalf("model=%s want {%s:%v}, got %v", tc.model, tc.key, tc.val, got)
		}
	}
}
