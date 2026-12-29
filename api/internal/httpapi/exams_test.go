package httpapi

import (
	"archive/zip"
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

func TestSplitExamFlags(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want []string
	}{
		{"empty", "   \n\t ", nil},
		{"single", "flag{one}", []string{"flag{one}"}},
		{"newlines and spaces", "flag{a}  flag{b}\nflag{c}", []string{"flag{a}", "flag{b}", "flag{c}"}},
		{"mixed separators", "flag{a},flag{b};flag{c}|flag{d}\r\nflag{e}", []string{"flag{a}", "flag{b}", "flag{c}", "flag{d}", "flag{e}"}},
		{"duplicates dropped", "flag{a}\nflag{b}\nflag{a}\nflag{b}", []string{"flag{a}", "flag{b}"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := splitExamFlags(tc.raw)
			if len(got) != len(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("index %d: got %q, want %q", i, got[i], tc.want[i])
				}
			}
		})
	}
}

func docxZip(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("create zip entry: %v", err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatalf("write zip entry: %v", err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func TestExamReportMIME(t *testing.T) {
	pdf := []byte("%PDF-1.7\n...")
	mime, ok := examReportMIME(pdf)
	if !ok || mime != "application/pdf" {
		t.Fatalf("pdf: got %q %v", mime, ok)
	}

	docx := docxZip(t, map[string]string{
		"[Content_Types].xml": "<Types/>",
		"word/document.xml":   "<w:document/>",
	})
	mime, ok = examReportMIME(docx)
	if !ok || mime != "application/vnd.openxmlformats-officedocument.wordprocessingml.document" {
		t.Fatalf("docx: got %q %v", mime, ok)
	}

	plainZip := docxZip(t, map[string]string{"notes.txt": "no document here"})
	if mime, ok := examReportMIME(plainZip); ok {
		t.Fatalf("plain zip accepted as %q", mime)
	}

	if mime, ok := examReportMIME([]byte("just text")); ok {
		t.Fatalf("text accepted as %q", mime)
	}
	if _, ok := examReportMIME(nil); ok {
		t.Fatal("empty report accepted")
	}
	// A truncated zip must be rejected, not panic.
	truncated := docx[:len(docx)/2]
	if mime, ok := examReportMIME(truncated); ok {
		t.Fatalf("truncated zip accepted as %q", mime)
	}
}

func TestSanitizeExamFilename(t *testing.T) {
	cases := []struct {
		raw, ext, want string
	}{
		{"report.pdf", ".pdf", "report.pdf"},
		{"Report Final.DOCX", ".docx", "Report Final.docx"},
		{`C:\Users\me\exam report.docx`, ".docx", "exam report.docx"},
		{"../../etc/passwd", ".pdf", "passwd.pdf"},
		{`bad"name;=+,.pdf`, ".pdf", "badname.pdf"},
		{"....pdf", ".pdf", "pdf.pdf"},
		{"", ".docx", "exam-report.docx"},
		{strings.Repeat("a", 300) + ".pdf", ".pdf", strings.Repeat("a", 100) + ".pdf"},
	}
	for _, tc := range cases {
		got := sanitizeExamFilename(tc.raw, tc.ext)
		if got != tc.want {
			t.Errorf("sanitizeExamFilename(%q, %q) = %q, want %q", tc.raw, tc.ext, got, tc.want)
		}
		if strings.ContainsAny(got, `\/"`) {
			t.Errorf("unsafe filename %q", got)
		}
	}
}

func TestValidateExamInput(t *testing.T) {
	okBody := examBody{
		Slug:            "  Web-101 ",
		Title:           " Web Exploitation ",
		Tagline:         "Baseline certification",
		Description:     "Solve all machines.",
		PricePKR:        5000,
		DurationMinutes: 120,
	}
	in, problem := validateExamInput(okBody, true)
	if problem != "" {
		t.Fatalf("unexpected problem: %s", problem)
	}
	if in.Slug != "web-101" || in.Title != "Web Exploitation" || !in.IsActive {
		t.Fatalf("unexpected normalized input: %+v", in)
	}

	active := false
	in, problem = validateExamInput(examBody{
		Slug: "web-101", Title: "Web", PricePKR: 0, DurationMinutes: 15, IsActive: &active,
	}, true)
	if problem != "" || in.IsActive {
		t.Fatalf("explicit false isActive not honoured: %+v (%s)", in, problem)
	}

	long, problem := validateExamInput(examBody{
		Slug: "web-101", Title: "Web", DurationMinutes: 43200,
	}, true)
	if problem != "" || long.DurationMinutes != 43200 {
		t.Fatalf("long duration rejected: %+v (%s)", long, problem)
	}

	invalid := []struct {
		name string
		body examBody
	}{
		{"slug uppercase only", examBody{Slug: "!!!", Title: "x", DurationMinutes: 60}},
		{"slug too short", examBody{Slug: "a", Title: "x", DurationMinutes: 60}},
		{"empty title", examBody{Slug: "ab", Title: "  ", DurationMinutes: 60}},
		{"long title", examBody{Slug: "ab", Title: strings.Repeat("x", 121), DurationMinutes: 60}},
		{"long tagline", examBody{Slug: "ab", Title: "x", Tagline: strings.Repeat("x", 161), DurationMinutes: 60}},
		{"long description", examBody{Slug: "ab", Title: "x", Description: strings.Repeat("x", 4001), DurationMinutes: 60}},
		{"negative price", examBody{Slug: "ab", Title: "x", PricePKR: -1, DurationMinutes: 60}},
		{"price too high", examBody{Slug: "ab", Title: "x", PricePKR: 1000001, DurationMinutes: 60}},
		{"duration too short", examBody{Slug: "ab", Title: "x", DurationMinutes: 14}},
		{"bad code", examBody{Slug: "ab", Title: "x", Code: "bad code!", DurationMinutes: 60}},
		{"long code", examBody{Slug: "ab", Title: "x", Code: "ABCDEFGHIJKLM", DurationMinutes: 60}},
		{"protocol relative art", examBody{Slug: "ab", Title: "x", ArtworkURL: "//evil.example/a.png", DurationMinutes: 60}},
		{"javascript art", examBody{Slug: "ab", Title: "x", ArtworkURL: "javascript:alert(1)", DurationMinutes: 60}},
		{"long art", examBody{Slug: "ab", Title: "x", ArtworkURL: "https://example.com/" + strings.Repeat("a", 500), DurationMinutes: 60}},
		{"bad path", examBody{Slug: "ab", Title: "x", PrerequisitePath: "Bad Path", DurationMinutes: 60}},
		{"long audience", examBody{Slug: "ab", Title: "x", Audience: strings.Repeat("x", 2001), DurationMinutes: 60}},
		{"too many differentiators", examBody{Slug: "ab", Title: "x", DurationMinutes: 60,
			Differentiators: make([]examDifferentiatorBody, 9)}},
		{"differentiator missing body", examBody{Slug: "ab", Title: "x", DurationMinutes: 60,
			Differentiators: []examDifferentiatorBody{{Title: "Only title"}}}},
		{"differentiator missing title", examBody{Slug: "ab", Title: "x", DurationMinutes: 60,
			Differentiators: []examDifferentiatorBody{{Body: "Only body"}}}},
	}
	for _, tc := range invalid {
		if _, problem := validateExamInput(tc.body, true); problem == "" {
			t.Errorf("%s: expected validation problem", tc.name)
		}
	}

	profile, problem := validateExamInput(examBody{
		Slug: "ab", Title: "x", DurationMinutes: 60,
		Code:             " soc-l1 ",
		ArtworkURL:       " /assets/img/exam.png ",
		PrerequisitePath: " Web-Fundamentals ",
		Audience:         " Blue teams ",
		Differentiators: []examDifferentiatorBody{
			{Title: " One clock ", Body: " Every machine shares a deadline. "},
			{Title: "  ", Body: " "},
		},
	}, true)
	if problem != "" {
		t.Fatalf("profile exam rejected: %s", problem)
	}
	if profile.Code != "SOC-L1" || profile.ArtworkURL != "/assets/img/exam.png" ||
		profile.PrerequisitePath != "web-fundamentals" || profile.Audience != "Blue teams" {
		t.Fatalf("profile not normalized: %+v", profile)
	}
	if len(profile.Differentiators) != 1 ||
		profile.Differentiators[0].Title != "One clock" ||
		profile.Differentiators[0].Body != "Every machine shares a deadline." {
		t.Fatalf("differentiators not normalized: %+v", profile.Differentiators)
	}
}

func TestAttachExamPrerequisites(t *testing.T) {
	exams := []store.Exam{
		{Slug: "with-path", PrerequisitePath: "web-101"},
		{Slug: "no-path"},
		{Slug: "missing-path", PrerequisitePath: "gone"},
	}
	paths := []store.LabPath{
		{Slug: "web-101", Title: "Web 101", LabCount: 4, SolvedCount: 2},
		{Slug: "other", Title: "Other", LabCount: 3, SolvedCount: 3},
	}
	attachExamPrerequisites(exams, paths)
	if exams[0].Prerequisite == nil || exams[0].Prerequisite.Title != "Web 101" ||
		exams[0].Prerequisite.Completed || exams[0].Prerequisite.SolvedCount != 2 {
		t.Fatalf("prerequisite not attached: %+v", exams[0].Prerequisite)
	}
	if exams[1].Prerequisite != nil || exams[2].Prerequisite != nil {
		t.Fatalf("unexpected prerequisite attached: %+v %+v", exams[1].Prerequisite, exams[2].Prerequisite)
	}

	paths[0].SolvedCount = 4
	attachExamPrerequisites(exams, paths)
	if exams[0].Prerequisite == nil || !exams[0].Prerequisite.Completed {
		t.Fatalf("complete path not detected: %+v", exams[0].Prerequisite)
	}

	paths[0].SolvedCount, paths[0].LabCount = 0, 0
	attachExamPrerequisites(exams, paths)
	if exams[0].Prerequisite.Completed {
		t.Fatalf("empty path marked complete: %+v", exams[0].Prerequisite)
	}
}

func TestPresentAdminTestSessionStripsVPNAndMarksExpired(t *testing.T) {
	api := &API{cfg: config.Config{}}
	now := time.Now().UTC()
	sess := store.LabSession{
		ID:               "11111111-1111-1111-1111-111111111111",
		Status:           "running",
		Provider:         config.ProviderFlyPaid,
		VPNConf:          "private-key-material",
		VPNRelayConf:     "relay-config",
		VPNRelayEndpoint: "relay.example:443",
		VPNRelayToken:    "relay-token",
		ExpiresAt:        now.Add(-time.Minute),
	}
	got := api.presentAdminTestSession(sess)
	if got.Status != "expired" {
		t.Fatalf("status = %q, want expired", got.Status)
	}
	if got.VPNConf != "" || got.VPNRelayConf != "" || got.VPNRelayEndpoint != "" ||
		got.VPNRelayToken != "" || got.VPNRelay != nil || got.VPNHealth != nil || got.Transport != "" {
		t.Fatalf("vpn material leaked: %+v", got)
	}
}
