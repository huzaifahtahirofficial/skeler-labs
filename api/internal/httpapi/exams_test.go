package httpapi

import (
	"archive/zip"
	"bytes"
	"strings"
	"testing"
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
		{"duration too long", examBody{Slug: "ab", Title: "x", DurationMinutes: 721}},
	}
	for _, tc := range invalid {
		if _, problem := validateExamInput(tc.body, true); problem == "" {
			t.Errorf("%s: expected validation problem", tc.name)
		}
	}
}
