package httpapi

import (
	"strings"
	"testing"
)

func TestNormalizeClassText(t *testing.T) {
	name, desc, msg := normalizeClassText("  Web Security  ", "  Covers the basics.  ")
	if msg != "" || name != "Web Security" || desc != "Covers the basics." {
		t.Fatalf("unexpected normalise: %q %q %q", name, desc, msg)
	}

	cases := []struct {
		name string
		desc string
		ok   bool
	}{
		{"a", "", false},
		{"", "", false},
		{"   ", "", false},
		{strings.Repeat("a", 120), "", true},
		{strings.Repeat("a", 121), "", false},
		{"Class", strings.Repeat("b", 1000), true},
		{"Class", strings.Repeat("b", 1001), false},
		{"Ünïcode", "ok", true},
	}
	for _, tc := range cases {
		_, _, msg := normalizeClassText(tc.name, tc.desc)
		if (msg == "") != tc.ok {
			t.Errorf("normalizeClassText(%d runes, %d runes) msg = %q, ok wanted %v",
				len([]rune(tc.name)), len([]rune(tc.desc)), msg, tc.ok)
		}
	}
}
