package storage

import (
	"encoding/hex"
	"strings"
	"testing"
	"time"
)

func fixedR2() *R2 {
	r, err := NewR2(Config{
		AccountID:       "0123456789abcdef0123456789abcdef",
		AccessKeyID:     "AKIAIOSFODNN7EXAMPLE",
		SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
		Bucket:          "skeler-payloads",
	})
	if err != nil {
		panic(err)
	}
	r.region = "us-east-1"
	r.clock = func() time.Time { return time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC) }
	return r
}

// The signature half of the AWS worked example is checked verbatim so a change
// to the HMAC chain or canonical hashing cannot pass unnoticed.
func TestSignatureMatchesAWSPublishedVector(t *testing.T) {
	canonicalRequest := strings.Join([]string{
		"GET",
		"/test.txt",
		"X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host",
		"host:examplebucket.s3.amazonaws.com\n",
		"host",
		"UNSIGNED-PAYLOAD",
	}, "\n")

	stringToSign := strings.Join([]string{
		algorithm,
		"20130524T000000Z",
		"20130524/us-east-1/s3/aws4_request",
		hexSHA256(canonicalRequest),
	}, "\n")

	key := signingKey("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "20130524", "us-east-1", "s3")
	got := hex.EncodeToString(hmacSHA256(key, stringToSign))
	want := "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
	if got != want {
		t.Fatalf("signature mismatch\n got %s\nwant %s", got, want)
	}
}

func TestPresignGetBuildsPrivateURL(t *testing.T) {
	r := fixedR2()
	raw, expires, err := r.PresignGet("payloads/bone-vault/1700000000-range.ova", "range.ova", 10*time.Minute)
	if err != nil {
		t.Fatalf("presign: %v", err)
	}

	wantPrefix := "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/skeler-payloads/payloads/bone-vault/1700000000-range.ova?"
	if !strings.HasPrefix(raw, wantPrefix) {
		t.Fatalf("unexpected url\n%s", raw)
	}
	for _, part := range []string{
		"X-Amz-Algorithm=AWS4-HMAC-SHA256",
		"X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request",
		"X-Amz-Date=20130524T000000Z",
		"X-Amz-Expires=600",
		"X-Amz-SignedHeaders=host",
		"response-content-disposition=",
		"response-content-type=application%2Foctet-stream",
		"X-Amz-Signature=",
	} {
		if !strings.Contains(raw, part) {
			t.Errorf("url missing %q\n%s", part, raw)
		}
	}
	if !strings.Contains(raw, "filename%3Drange.ova") {
		t.Errorf("attachment filename not signed into the url\n%s", raw)
	}
	if got := expires.Sub(time.Date(2013, 5, 24, 0, 10, 0, 0, time.UTC)); got != 0 {
		t.Fatalf("expiry = %v", expires)
	}

	sig := raw[strings.LastIndex(raw, "X-Amz-Signature=")+len("X-Amz-Signature="):]
	if len(sig) != 64 {
		t.Fatalf("signature must be 64 hex chars, got %d", len(sig))
	}
}

func TestPresignPutOnlySignsHost(t *testing.T) {
	r := fixedR2()
	raw, _, err := r.PresignPut("payloads/x/file.zip", "application/zip", time.Minute)
	if err != nil {
		t.Fatalf("presign: %v", err)
	}
	if strings.Contains(raw, "response-content") {
		t.Fatalf("put url should not carry response overrides: %s", raw)
	}
	if !strings.Contains(raw, "X-Amz-Expires=60") {
		t.Fatalf("ttl not reflected: %s", raw)
	}
}

func TestPresignRejectsBadKeysAndExpiry(t *testing.T) {
	r := fixedR2()
	if _, _, err := r.PresignGet("", "", time.Minute); err == nil {
		t.Fatal("empty key should fail")
	}
	if _, _, err := r.PresignGet("a/../../b", "", time.Minute); err == nil {
		t.Fatal("traversal key should fail")
	}

	_, expires, err := r.PresignGet("a/b", "", 30*24*time.Hour)
	if err != nil {
		t.Fatalf("presign: %v", err)
	}
	if max := time.Date(2013, 5, 31, 0, 0, 0, 0, time.UTC); expires.After(max) {
		t.Fatalf("expiry must clamp to seven days, got %v", expires)
	}
}

func TestDisabledAndIncompleteConfig(t *testing.T) {
	r, err := NewR2(Config{})
	if err != nil || r != nil {
		t.Fatalf("empty config should disable storage, got (%v, %v)", r, err)
	}
	if _, err := NewR2(Config{AccountID: "abc"}); err == nil {
		t.Fatal("partial config should fail")
	}
	var nilR *R2
	if _, _, err := nilR.PresignGet("a", "", time.Minute); err == nil {
		t.Fatal("nil storage should fail")
	}
}

func TestJurisdictionEndpoint(t *testing.T) {
	r, err := NewR2(Config{
		AccountID:       "0123456789abcdef0123456789abcdef",
		AccessKeyID:     "key",
		SecretAccessKey: "secret",
		Bucket:          "skeler-labs",
		Jurisdiction:    "EU",
	})
	if err != nil {
		t.Fatalf("eu config: %v", err)
	}
	raw, _, err := r.PresignPut("payloads/x/file.zip", "application/zip", time.Minute)
	if err != nil {
		t.Fatalf("presign: %v", err)
	}
	want := "https://0123456789abcdef0123456789abcdef.eu.r2.cloudflarestorage.com/skeler-labs/payloads/x/file.zip?"
	if !strings.HasPrefix(raw, want) {
		t.Fatalf("unexpected eu url\n%s", raw)
	}

	if _, err := NewR2(Config{
		AccountID:       "0123456789abcdef0123456789abcdef",
		AccessKeyID:     "key",
		SecretAccessKey: "secret",
		Bucket:          "skeler-labs",
		Jurisdiction:    "mars",
	}); err == nil {
		t.Fatal("unknown jurisdiction should fail")
	}
}

func TestURIEncode(t *testing.T) {
	cases := map[string]string{
		"simple":     "simple",
		"a b":        "a%20b",
		"a/b":        "a%2Fb",
		"skeler.ova": "skeler.ova",
		"ü":          "%C3%BC",
		"a+b&c=d":    "a%2Bb%26c%3Dd",
	}
	for in, want := range cases {
		if got := uriEncode(in, true); got != want {
			t.Errorf("uriEncode(%q) = %q, want %q", in, got, want)
		}
	}
	if got := uriEncode("payloads/a/b.ova", false); got != "payloads/a/b.ova" {
		t.Errorf("path slash should survive, got %q", got)
	}
}
