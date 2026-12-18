package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/fly"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

func TestNewLabFlagIsUniqueAndFormatted(t *testing.T) {
	pattern := regexp.MustCompile(`^SKLER\{authbypass_[0-9a-f]{24}\}$`)
	seen := map[string]bool{}
	for i := 0; i < 100; i++ {
		raw, hash := newLabFlag("auth-bypass")
		if !pattern.MatchString(raw) {
			t.Fatalf("flag %q does not match the expected format", raw)
		}
		if len(hash) != 64 {
			t.Fatalf("hash length = %d", len(hash))
		}
		if seen[raw] {
			t.Fatalf("duplicate flag %q", raw)
		}
		seen[raw] = true
	}
}

func TestLabFlagPrefix(t *testing.T) {
	cases := map[string]string{
		"auth-bypass":        "authbypass",
		"cookiehijack":       "cookiehijack",
		"web-exposed-backup": "webexposedba",
		"HTB_Lab 01":         "htblab01",
		"":                   "lab",
		"!!!":                "lab",
	}
	for slug, want := range cases {
		if got := labFlagPrefix(slug); got != want {
			t.Fatalf("labFlagPrefix(%q) = %q, want %q", slug, got, want)
		}
	}
}

func TestNewLabAccessTokenIsUniqueAndHex(t *testing.T) {
	pattern := regexp.MustCompile(`^[0-9a-f]{32}$`)
	seen := map[string]bool{}
	for i := 0; i < 100; i++ {
		token, err := newLabAccessToken()
		if err != nil {
			t.Fatalf("token: %v", err)
		}
		if !pattern.MatchString(token) {
			t.Fatalf("token %q does not match the expected format", token)
		}
		if seen[token] {
			t.Fatalf("duplicate token %q", token)
		}
		seen[token] = true
	}
}

func TestWithAccessToken(t *testing.T) {
	cases := []struct{ rawURL, token, want string }{
		{"https://skeler-lab-slot-1.fly.dev", "0123456789abcdef0123456789abcdef",
			"https://skeler-lab-slot-1.fly.dev?token=0123456789abcdef0123456789abcdef"},
		{"https://lab-x.code.run/", "abcdefabcdefabcdefabcdefabcdefab",
			"https://lab-x.code.run/?token=abcdefabcdefabcdefabcdefabcdefab"},
		{"https://skeler-lab-slot-1.fly.dev", "", "https://skeler-lab-slot-1.fly.dev"},
	}
	for _, tc := range cases {
		if got := withAccessToken(tc.rawURL, tc.token); got != tc.want {
			t.Fatalf("withAccessToken(%q, %q) = %q, want %q", tc.rawURL, tc.token, got, tc.want)
		}
	}
}

func TestReadinessPathFor(t *testing.T) {
	if got := readinessPathFor(""); got != "" {
		t.Fatalf("plain lab readiness path = %q, want empty", got)
	}
	if got := readinessPathFor("0123456789abcdef0123456789abcdef"); got != "/healthz" {
		t.Fatalf("wrapper lab readiness path = %q, want /healthz", got)
	}
}

func TestMachineNameAndURL(t *testing.T) {
	if got := machineName("12345678-90ab-cdef-1234-567890abcdef"); got != "lab-1234567890ab" {
		t.Fatalf("machineName = %q", got)
	}
	if got := slotURL("skeler-lab-slot-1"); got != "https://skeler-lab-slot-1.fly.dev" {
		t.Fatalf("slotURL = %q", got)
	}
}

func TestClearSlotDestroysStaleMachines(t *testing.T) {
	var destroyed []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"id":"m-old","state":"started"}]`))
		case http.MethodDelete:
			destroyed = append(destroyed, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected method %s", r.Method)
		}
	}))
	defer srv.Close()

	api := &API{fly: fly.New(fly.Options{Token: "test-token", BaseURL: srv.URL})}
	if err := api.clearSlot(t.Context(), "slot-1"); err != nil {
		t.Fatalf("clear slot: %v", err)
	}
	if len(destroyed) != 1 || !strings.Contains(destroyed[0], "/machines/m-old") {
		t.Fatalf("destroyed = %v", destroyed)
	}
}

func TestQueueEstimate(t *testing.T) {
	if got := queueEstimate(0, 0); got != 0 {
		t.Fatalf("zero position = %d", got)
	}
	if got := queueEstimate(2, 0); got != 600 {
		t.Fatalf("default estimate = %d", got)
	}
}

func TestFailedSessionIsTerminalForPolling(t *testing.T) {
	api := &API{cfg: config.Config{FlyQueueEstimate: 5 * time.Minute}}
	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{Status: "failed", Error: "machine create failed"})
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
}

func TestQueuedSessionReturnsAccepted(t *testing.T) {
	api := &API{cfg: config.Config{FlyQueueEstimate: 5 * time.Minute}}
	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{Status: "queued", QueuePosition: 2})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusAccepted)
	}
}

func TestStartingSessionUsesProviderTimeout(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyStartTimeout:        90 * time.Second,
		NorthflankStartTimeout: 120 * time.Second,
	}}
	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		Status:   "starting",
		Provider: config.ProviderNorthflank,
	})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusAccepted)
	}
	var payload labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.EstimatedWaitSeconds != 120 {
		t.Fatalf("estimated wait = %d, want 120", payload.EstimatedWaitSeconds)
	}
}

func TestFairUseLabels(t *testing.T) {
	if got := hoursLabel(180000); got != "50 hours" {
		t.Fatalf("hoursLabel(180000) = %q, want %q", got, "50 hours")
	}
	if got := hoursLabel(5400); got != "1.5 hours" {
		t.Fatalf("hoursLabel(5400) = %q, want %q", got, "1.5 hours")
	}
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	if got := quotaResetLabel(now); got != "1 Jan 2027" {
		t.Fatalf("quotaResetLabel = %q, want %q", got, "1 Jan 2027")
	}
}
