package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/supauth"
)

func googleTestAPI(supa *supauth.Client) *API {
	return &API{
		cfg: config.Config{
			PublicWebURL:   "https://app.skelersecurity.space",
			AllowedOrigins: []string{"https://skelerlabs.vercel.app", "http://localhost:3000"},
		},
		limiter: newLimiter(),
		supa:    supa,
	}
}

func enabledSupaForTest() *supauth.Client {
	return supauth.New(supauth.Options{
		URL:            "https://project.supabase.co",
		AnonKey:        "anon-key",
		ServiceRoleKey: "service-key",
	})
}

func TestGoogleCallbackTargetValidation(t *testing.T) {
	a := googleTestAPI(nil)
	const fallback = "https://app.skelersecurity.space/auth-callback"

	cases := []struct {
		name string
		raw  string
		want string
	}{
		{"public origin", "https://app.skelersecurity.space/auth-callback", "https://app.skelersecurity.space/auth-callback"},
		{"allowed origin", "https://skelerlabs.vercel.app/auth-callback", "https://skelerlabs.vercel.app/auth-callback"},
		{"localhost dev", "http://localhost:3000/auth-callback", "http://localhost:3000/auth-callback"},
		{"html variant", "https://app.skelersecurity.space/auth-callback.html", "https://app.skelersecurity.space/auth-callback.html"},
		{"empty", "", fallback},
		{"foreign origin", "https://evil.example/auth-callback", fallback},
		{"lookalike origin", "https://app.skelersecurity.space.evil.example/auth-callback", fallback},
		{"wrong path", "https://app.skelersecurity.space/login", fallback},
		{"path traversal", "https://app.skelersecurity.space/auth-callback/../../evil", fallback},
		{"userinfo", "https://user@app.skelersecurity.space/auth-callback", fallback},
		{"fragment", "https://app.skelersecurity.space/auth-callback#x", fallback},
		{"javascript scheme", "javascript:alert(1)", fallback},
		{"too long", "https://app.skelersecurity.space/auth-callback?x=" + strings.Repeat("a", 600), fallback},
	}
	for _, tc := range cases {
		if got := a.googleCallbackTarget(tc.raw); got != tc.want {
			t.Errorf("%s: googleCallbackTarget(%q) = %q, want %q", tc.name, tc.raw, got, tc.want)
		}
	}
}

func TestGoogleStartBuildsAuthorizeRedirect(t *testing.T) {
	a := googleTestAPI(enabledSupaForTest())
	challenge := strings.Repeat("a", 43)
	target := "https%3A%2F%2Fapp.skelersecurity.space%2Fauth-callback"
	req := httptest.NewRequest(http.MethodGet, "/api/auth/google/start?redirect="+target+"&challenge="+challenge, nil)
	rec := httptest.NewRecorder()
	a.handleGoogleStart(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d, want 302; body=%s", rec.Code, rec.Body.String())
	}
	loc, err := url.Parse(rec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse location: %v", err)
	}
	if loc.Host != "project.supabase.co" || loc.Path != "/auth/v1/authorize" {
		t.Fatalf("unexpected authorize endpoint: %s", loc.String())
	}
	q := loc.Query()
	if q.Get("provider") != "google" {
		t.Errorf("provider = %q", q.Get("provider"))
	}
	if q.Get("redirect_to") != "https://app.skelersecurity.space/auth-callback" {
		t.Errorf("redirect_to = %q", q.Get("redirect_to"))
	}
	if q.Get("code_challenge") != challenge || q.Get("code_challenge_method") != "s256" {
		t.Errorf("pkce params missing: challenge=%q method=%q", q.Get("code_challenge"), q.Get("code_challenge_method"))
	}
	if q.Get("apikey") != "anon-key" {
		t.Errorf("apikey = %q", q.Get("apikey"))
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q", got)
	}
}

func TestGoogleStartDropsBadRedirectAndChallenge(t *testing.T) {
	a := googleTestAPI(enabledSupaForTest())
	req := httptest.NewRequest(http.MethodGet,
		"/api/auth/google/start?redirect="+url.QueryEscape("https://evil.example/auth-callback")+"&challenge=short", nil)
	rec := httptest.NewRecorder()
	a.handleGoogleStart(rec, req)

	if rec.Code != http.StatusFound {
		t.Fatalf("status = %d", rec.Code)
	}
	loc, err := url.Parse(rec.Header().Get("Location"))
	if err != nil {
		t.Fatalf("parse location: %v", err)
	}
	q := loc.Query()
	if q.Get("redirect_to") != "https://app.skelersecurity.space/auth-callback" {
		t.Errorf("redirect_to = %q, want fallback", q.Get("redirect_to"))
	}
	if q.Has("code_challenge") || q.Has("code_challenge_method") {
		t.Errorf("invalid challenge must be dropped: %s", loc.RawQuery)
	}
}

func TestGoogleStartDisabled(t *testing.T) {
	a := googleTestAPI(supauth.New(supauth.Options{}))
	req := httptest.NewRequest(http.MethodGet, "/api/auth/google/start", nil)
	rec := httptest.NewRecorder()
	a.handleGoogleStart(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("body: %v", err)
	}
	if payload["error"] != "google_unavailable" {
		t.Errorf("error = %v", payload["error"])
	}
}
