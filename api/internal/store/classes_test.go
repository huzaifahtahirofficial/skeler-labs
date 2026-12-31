package store

import (
	"strings"
	"testing"
)

func TestGenerateJoinCode(t *testing.T) {
	seen := make(map[string]bool, 64)
	for i := 0; i < 64; i++ {
		code, err := generateJoinCode()
		if err != nil {
			t.Fatalf("generateJoinCode: %v", err)
		}
		if len(code) != 8 {
			t.Fatalf("join code %q has length %d, want 8", code, len(code))
		}
		for _, r := range code {
			if !strings.ContainsRune(joinCodeAlphabet, r) {
				t.Fatalf("join code %q contains %q outside the alphabet", code, r)
			}
		}
		if normalizeJoinCode(code) != code {
			t.Fatalf("generated code %q does not normalise to itself", code)
		}
		seen[code] = true
	}
	if len(seen) < 60 {
		t.Fatalf("expected distinct codes, got %d of 64", len(seen))
	}
}

func TestNormalizeJoinCode(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"abcd2345", "ABCD2345"},
		{"  ab-cd_23 45 ", "ABCD2345"},
		{"ABCD2345", "ABCD2345"},
		{"abcde", ""},
		{"abcdefghijklm", ""},
		{"ABCD23!", ""},
		{"", ""},
		{"   ", ""},
	}
	for _, tc := range cases {
		if got := normalizeJoinCode(tc.in); got != tc.want {
			t.Errorf("normalizeJoinCode(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestCompletionPercent(t *testing.T) {
	cases := []struct {
		solved, possible, want int
	}{
		{0, 0, 0},
		{0, 10, 0},
		{5, 0, 0},
		{1, 3, 33},
		{2, 3, 67},
		{3, 3, 100},
		{7, 3, 100},
		{-1, 3, 0},
		{1, 2, 50},
	}
	for _, tc := range cases {
		if got := completionPercent(tc.solved, tc.possible); got != tc.want {
			t.Errorf("completionPercent(%d, %d) = %d, want %d", tc.solved, tc.possible, got, tc.want)
		}
	}
}

func TestLikePattern(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"ali", "%ali%"},
		{"  Ali.CE ", "%ali.ce%"},
		{"a%b_c", "%a\\%b\\_c%"},
		{`a\b`, `%a\\b%`},
		{"", "%%"},
	}
	for _, tc := range cases {
		if got := likePattern(tc.in); got != tc.want {
			t.Errorf("likePattern(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
