package store

import "testing"

func TestLevelForXP(t *testing.T) {
	cases := []struct {
		xp    int
		level int
		rank  string
		grade string
	}{
		{0, 1, "Newbie", "I"},
		{25, 1, "Newbie", "I"},
		{26, 2, "Newbie", "I"},
		{107, 2, "Newbie", "I"},
		{108, 3, "Newbie", "II"},
		{464, 5, "Newbie", "III"},
		{xpForLevel(7), 7, "Newbie", "III"},
		{xpForLevel(8), 8, "Prowler", "I"},
		{xpForLevel(14), 14, "Prowler", "III"},
		{xpForLevel(15), 15, "Prowler", "III"},
		{xpForLevel(18), 18, "Breaker", "I"},
		{xpForLevel(26), 26, "Breaker", "III"},
		{xpForLevel(31), 31, "Operator", "I"},
		{xpForLevel(41), 41, "Operator", "III"},
		{xpForLevel(47), 47, "Reaper", "I"},
		{xpForLevel(66), 66, "Ghost", "I"},
		{xpForLevel(88), 88, "Revenant", "I"},
		{xpForLevel(113), 113, "Elite", "I"},
		{xpForLevel(125), 125, "Elite", "II"},
		{xpForLevel(140), 140, "Elite", "III"},
		{xpForLevel(141), 141, "Elite", "III"},
	}

	for _, tc := range cases {
		level, rank, grade, into, span := levelForXP(tc.xp)
		if level != tc.level || rank != tc.rank || grade != tc.grade {
			t.Errorf("levelForXP(%d) = level %d %s %s, want level %d %s %s",
				tc.xp, level, rank, grade, tc.level, tc.rank, tc.grade)
		}
		if start := xpForLevel(level); into != tc.xp-start {
			t.Errorf("levelForXP(%d) into = %d, want %d", tc.xp, into, tc.xp-start)
		}
		if span != xpForLevel(level+1)-xpForLevel(level) || span <= 0 {
			t.Errorf("levelForXP(%d) span = %d, want %d", tc.xp, span,
				xpForLevel(level+1)-xpForLevel(level))
		}
	}
}

func TestLevelForXPInvertsCurve(t *testing.T) {
	for xp := 0; xp < 2_000_000; xp += 997 {
		level, _, _, into, span := levelForXP(xp)
		if xpForLevel(level) > xp || xp >= xpForLevel(level+1) {
			t.Fatalf("level %d does not contain xp %d", level, xp)
		}
		if into < 0 || into >= span {
			t.Fatalf("xp %d: into %d outside span %d", xp, into, span)
		}
	}
}

func TestRankLabel(t *testing.T) {
	if got := rankLabel("Prowler", "II"); got != "Prowler II" {
		t.Errorf("rankLabel = %q", got)
	}
	if got := rankLabel("Elite", "III"); got != "Elite" {
		t.Errorf("elite rankLabel = %q", got)
	}
}
