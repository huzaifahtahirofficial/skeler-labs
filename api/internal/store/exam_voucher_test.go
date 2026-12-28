package store

import (
	"regexp"
	"testing"
)

func TestNewExamVoucherCode(t *testing.T) {
	pattern := regexp.MustCompile(`^EXAM-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$`)
	seen := make(map[string]bool, 64)
	for i := 0; i < 64; i++ {
		code, err := newExamVoucherCode()
		if err != nil {
			t.Fatalf("newExamVoucherCode: %v", err)
		}
		if !pattern.MatchString(code) {
			t.Fatalf("unexpected code format %q", code)
		}
		if seen[code] {
			t.Fatalf("duplicate code generated: %q", code)
		}
		seen[code] = true
	}
}

func TestNormalizeExamVoucherCode(t *testing.T) {
	cases := map[string]string{
		"":                  "",
		"   ":               "",
		"exam-abcd-2345":    "EXAM-ABCD-2345",
		"  EXAM-ABCD-2345 ": "EXAM-ABCD-2345",
	}
	for raw, want := range cases {
		if got := normalizeExamVoucherCode(raw); got != want {
			t.Errorf("normalizeExamVoucherCode(%q) = %q, want %q", raw, got, want)
		}
	}
}
