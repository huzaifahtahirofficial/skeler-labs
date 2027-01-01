package store

import (
	"strings"
	"testing"
	"time"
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

func TestBuildClassLeaderboardRanksByPointsSolvedAndHandle(t *testing.T) {
	earlier := time.Date(2026, 12, 30, 9, 0, 0, 0, time.UTC)
	entries := []leaderboardEntry{
		{userID: "u-zed", handle: "zed", points: 400, solved: 1, total: 4},
		{userID: "u-ali", handle: "ali", points: 700, solved: 2, total: 4, lastSolved: &earlier},
		{userID: "u-bilal", handle: "bilal", points: 700, solved: 3, total: 5},
		{userID: "u-ayesha", handle: "ayesha", points: 700, solved: 2, total: 3},
		{userID: "u-hamza", handle: "hamza", points: 0, solved: 0, total: 0},
	}
	board := buildClassLeaderboard("org", "Test University", "u-ayesha", entries)
	if board.Scope != "org" || board.OrgName != "Test University" || board.Total != 5 {
		t.Fatalf("unexpected header: %+v", board)
	}
	want := []struct {
		handle       string
		points       int
		rank         int
		contribution int
		me           bool
	}{
		{"bilal", 700, 1, 60, false},
		{"ali", 700, 2, 50, false},
		{"ayesha", 700, 3, 67, true},
		{"zed", 400, 4, 25, false},
		{"hamza", 0, 5, 0, false},
	}
	if len(board.Rows) != len(want) {
		t.Fatalf("got %d rows, want %d", len(board.Rows), len(want))
	}
	for i, w := range want {
		row := board.Rows[i]
		if row.Handle != w.handle || row.Points != w.points || row.Rank != w.rank ||
			row.Contribution != w.contribution || row.IsMe != w.me {
			t.Errorf("row %d = %+v, want %+v", i, row, w)
		}
	}
	if board.Rows[1].LastSolvedAt == nil || !board.Rows[1].LastSolvedAt.Equal(earlier) {
		t.Errorf("last solved timestamp was not carried through: %+v", board.Rows[1].LastSolvedAt)
	}
}

func TestBuildClassLeaderboardEmpty(t *testing.T) {
	board := buildClassLeaderboard("none", "", "u-1", nil)
	if board.Rows == nil || len(board.Rows) != 0 || board.Total != 0 {
		t.Fatalf("empty leaderboard should have an empty non-nil row slice: %+v", board)
	}
}

func TestBuildClassProfilesGroupsAndSorts(t *testing.T) {
	labs := []ClassLabRow{
		{Slug: "a", Difficulty: "hard", Category: "Web", SolvedBy: 2, Members: 4},
		{Slug: "b", Difficulty: "Easy", Category: "Web", SolvedBy: 3, Members: 4},
		{Slug: "c", Difficulty: "easy", Category: "Network", SolvedBy: 1, Members: 4},
		{Slug: "d", Difficulty: "medium", Category: "", SolvedBy: 0, Members: 4},
	}
	diff, cat := buildClassProfiles(labs)
	if len(diff) != 3 || diff[0].Key != "easy" || diff[1].Key != "medium" || diff[2].Key != "hard" {
		t.Fatalf("difficulty order = %+v, want easy, medium, hard", diff)
	}
	if diff[0].Labs != 2 || diff[0].Solved != 4 || diff[0].Possible != 8 || diff[0].Completion != 50 {
		t.Errorf("easy bucket = %+v, want labs=2 solved=4 possible=8 completion=50", diff[0])
	}
	if diff[2].Solved != 2 || diff[2].Possible != 4 || diff[2].Completion != 50 {
		t.Errorf("hard bucket = %+v, want solved=2 possible=4 completion=50", diff[2])
	}
	if len(cat) != 3 || cat[0].Key != "Network" || cat[1].Key != "Other" || cat[2].Key != "Web" {
		t.Fatalf("category order = %+v, want Network, Other, Web", cat)
	}
	if cat[2].Labs != 2 || cat[2].Solved != 5 || cat[2].Possible != 8 || cat[2].Completion != 63 {
		t.Errorf("Web bucket = %+v, want labs=2 solved=5 possible=8 completion=63", cat[2])
	}
	if cat[1].Completion != 0 {
		t.Errorf("empty bucket completion = %d, want 0", cat[1].Completion)
	}
}

func TestBuildClassDailyBucketsLastSevenDays(t *testing.T) {
	today := time.Date(2026, 12, 31, 15, 30, 0, 0, time.UTC)
	rows := []classDayCount{
		{Day: "2025-12-25", Difficulty: "easy", Count: 9}, // too old, ignored
		{Day: "2026-12-25", Difficulty: "easy", Count: 2},
		{Day: "2026-12-25", Difficulty: "hard", Count: 1},
		{Day: "2026-12-31", Difficulty: "Medium", Count: 3},
		{Day: "2026-12-31", Difficulty: "other", Count: 1},
		{Day: "2026-12-31", Difficulty: "unknown", Count: 0},
	}
	daily := buildClassDaily(today, rows)
	if len(daily) != 7 {
		t.Fatalf("got %d days, want 7", len(daily))
	}
	if daily[0].Date != "2026-12-25" || daily[6].Date != "2026-12-31" {
		t.Fatalf("date range = %s..%s, want 2026-12-25..2026-12-31", daily[0].Date, daily[6].Date)
	}
	if daily[0].Total != 3 || daily[0].Easy != 2 || daily[0].Hard != 1 || daily[0].Medium != 0 {
		t.Errorf("first day = %+v, want total 3 easy 2 hard 1", daily[0])
	}
	if daily[6].Total != 4 || daily[6].Medium != 3 || daily[6].Easy != 0 {
		t.Errorf("last day = %+v, want total 4 medium 3", daily[6])
	}
	for i := 1; i < 6; i++ {
		if daily[i].Total != 0 {
			t.Errorf("day %d = %+v, want zeroes", i, daily[i])
		}
	}
}

func TestSortAccountOrgsOrdersByRoleThenLoad(t *testing.T) {
	items := []AccountOrg{
		{Slug: "student-org", Name: "Student Org", Role: "student", Batches: 1, Members: 0},
		{Slug: "teacher-b", Name: "Beta College", Role: "teacher", Batches: 2, Members: 10},
		{Slug: "platform-z", Name: "Zeta University", Role: "platform", Batches: 9, Members: 90},
		{Slug: "admin-b", Name: "Beta University", Role: "admin", Batches: 4, Members: 20},
		{Slug: "admin-a", Name: "Alpha University", Role: "admin", Batches: 4, Members: 20},
		{Slug: "admin-big", Name: "Omega University", Role: "admin", Batches: 4, Members: 30},
		{Slug: "teacher-a", Name: "Alpha School", Role: "teacher", Batches: 2, Members: 10},
		{Slug: "unknown", Name: "Mystery Org", Role: ""},
	}
	sortAccountOrgs(items)
	want := []string{
		"admin-big", "admin-a", "admin-b",
		"teacher-a", "teacher-b",
		"platform-z",
		"student-org",
		"unknown",
	}
	for i, slug := range want {
		if items[i].Slug != slug {
			t.Fatalf("position %d = %q, want %q (order: %v)", i, items[i].Slug, slug, orderOf(items))
		}
	}
}

func orderOf(items []AccountOrg) []string {
	out := make([]string, len(items))
	for i, item := range items {
		out[i] = item.Slug
	}
	return out
}

func TestOrgRoleRank(t *testing.T) {
	cases := map[string]int{
		"admin":    0,
		"teacher":  1,
		"platform": 2,
		"student":  3,
		"":         4,
		"other":    4,
	}
	for role, want := range cases {
		if got := orgRoleRank(role); got != want {
			t.Errorf("orgRoleRank(%q) = %d, want %d", role, got, want)
		}
	}
}
