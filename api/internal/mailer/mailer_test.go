package mailer

import (
	"strings"
	"testing"
)

// The relay in web/api/mail.js signs the same canonical string. This vector was
// generated from that module, so the two implementations cannot drift without
// failing here.
func TestSignRequestMatchesRelayCanonicalForm(t *testing.T) {
	data := map[string]string{
		"note":   "line one\nline two",
		"link":   "https://x.test/verify-email#token=abc",
		"handle": "Ünïcode",
	}
	got := signRequest("test-secret-value", "1763200000", "payment_received", "ops@example.com", data)
	const want = "1b92ef594e1024eccab66d5943ee2c8b42356043e11a26267c35db28ae5c63bd"
	if got != want {
		t.Fatalf("signature drift: got %s want %s", got, want)
	}
}

func TestSignRequestCoversRecipientAndTimestamp(t *testing.T) {
	data := map[string]string{"plan": "Skeler Pro"}
	base := signRequest("secret", "1763200000", "payment_approved", "a@example.com", data)
	if base == signRequest("secret", "1763200001", "payment_approved", "a@example.com", data) {
		t.Fatal("timestamp is not signed")
	}
	if base == signRequest("secret", "1763200000", "payment_approved", "b@example.com", data) {
		t.Fatal("recipient is not signed")
	}
}

func TestFallbackEscapesTemplateData(t *testing.T) {
	doc := renderFallback(Outbound{
		Template: "payment_rejected",
		Data:     map[string]string{"reason": `<script>alert(1)</script>`},
	})
	if strings.Contains(doc.html, "<script>alert(1)</script>") {
		t.Fatal("template data reached HTML unescaped")
	}
	if !strings.Contains(doc.text, "could not be verified") {
		t.Fatal("fallback text missing body")
	}
}

func TestValidTemplate(t *testing.T) {
	for _, name := range []string{"verification", "payment_received", "delivery_failure"} {
		if !validTemplate(name) {
			t.Fatalf("%q should be valid", name)
		}
	}
	for _, name := range []string{"", "Payment", "a", "pay-ment", "../x"} {
		if validTemplate(name) {
			t.Fatalf("%q should be rejected", name)
		}
	}
}
