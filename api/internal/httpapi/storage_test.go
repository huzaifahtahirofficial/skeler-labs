package httpapi

import (
	"strings"
	"testing"
)

func TestPayloadObjectKeyRoundTrip(t *testing.T) {
	key := payloadObjectKey("bone-vault", "Skeler Range (v2).OVA")
	if !payloadKeyPattern.MatchString(key) {
		t.Fatalf("generated key does not match the admin validator: %s", key)
	}
	if !strings.HasPrefix(key, "payloads/bone-vault/") {
		t.Fatalf("unexpected prefix: %s", key)
	}
	if got := payloadDisplayName(key); got != "Skeler-Range-v2-.OVA" {
		t.Fatalf("display name = %q", got)
	}
}

func TestSafePayloadFilenameStripsPathsAndUnicode(t *testing.T) {
	cases := map[string]string{
		"../../etc/passwd":   "passwd",
		`C:\Users\box.iso`:   "box.iso",
		"range (1).ova":      "range-1-.ova",
		"a//b":               "b",
		"":                   "payload.bin",
		"...":                "payload.bin",
		"payload-docker.tgz": "payload-docker.tgz",
	}
	for in, want := range cases {
		if got := safePayloadFilename(in); got != want {
			t.Errorf("safePayloadFilename(%q) = %q, want %q", in, got, want)
		}
	}

	long := strings.Repeat("a", 200) + ".zip"
	if got := safePayloadFilename(long); len(got) > 120 {
		t.Fatalf("name not truncated: %d chars", len(got))
	}
}

func TestPayloadDisplayNameWithoutTimestamp(t *testing.T) {
	if got := payloadDisplayName("payloads/slug/manual-name.ova"); got != "manual-name.ova" {
		t.Fatalf("got %q", got)
	}
	if got := payloadDisplayName("payloads/slug/1700000000123-x.zip"); got != "x.zip" {
		t.Fatalf("got %q", got)
	}
}

func TestBuildAdminInputRejectsTwoPayloadSources(t *testing.T) {
	base := adminLabPayload{
		Slug:           "bone-vault",
		Title:          "Bone Vault",
		LabType:        "download",
		Difficulty:     "medium",
		OS:             "linux",
		DownloadFormat: "OVA",
		UserFlag:       "u",
		RootFlag:       "r",
		DownloadURL:    "https://example.com/a.ova",
		DownloadKey:    "payloads/bone-vault/1700000000000-a.ova",
	}
	if _, msg := buildAdminInput(base, true); msg == "" {
		t.Fatal("expected a rejection when both an upload and an external URL are set")
	}

	base.DownloadURL = ""
	if _, msg := buildAdminInput(base, true); msg != "" {
		t.Fatalf("upload-only payload should pass: %s", msg)
	}

	base.DownloadKey = "not-a-key"
	if _, msg := buildAdminInput(base, true); msg == "" {
		t.Fatal("expected a rejection for a malformed key")
	}
}
