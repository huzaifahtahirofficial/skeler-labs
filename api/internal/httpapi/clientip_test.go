package httpapi

import (
	"net/http/httptest"
	"testing"
)

func TestClientIPUsesLastForwardedHop(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	// A client can prepend anything; the proxy-appended hop is the last one.
	r.Header.Set("X-Forwarded-For", "198.51.100.7, 203.0.113.9")
	if got := clientIP(r); got != "203.0.113.9" {
		t.Fatalf("clientIP = %q, want last hop", got)
	}
}

func TestClientIPFallsBackToRemoteAddr(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("X-Forwarded-For", "not-an-ip")
	r.RemoteAddr = "192.0.2.4:54321"
	if got := clientIP(r); got != "192.0.2.4" {
		t.Fatalf("clientIP = %q, want remote address", got)
	}
}
