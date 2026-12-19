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

func TestSessionInternalIPIsStableAndPrivate(t *testing.T) {
	pattern := regexp.MustCompile(`^10\.20\.([1-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-4])\.([1-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-4])$`)
	id := "11111111-2222-3333-4444-555555555555"
	ip := sessionInternalIP(id)
	if !pattern.MatchString(ip) {
		t.Fatalf("internal ip %q is not in 10.20.x.y", ip)
	}
	if again := sessionInternalIP(id); again != ip {
		t.Fatalf("internal ip changed for the same session: %q != %q", again, ip)
	}
	if other := sessionInternalIP("99999999-2222-3333-4444-555555555555"); other == ip {
		t.Fatalf("two sessions shared internal ip %q", ip)
	}
}

func TestSSlipHost(t *testing.T) {
	cases := map[string]string{
		"10.20.1.15":   "10-20-1-15.sslip.io",
		"10.20.254.1":  "10-20-254-1.sslip.io",
		"fd00::1":      "fd00--1.sslip.io",
		"":             "",
	}
	for ip, want := range cases {
		if got := sslipHost(ip); got != want {
			t.Fatalf("sslipHost(%q) = %q, want %q", ip, got, want)
		}
	}
}

func TestLabEnvironmentCarriesPrettyHost(t *testing.T) {
	session := store.LabSession{
		ID:     "11111111-2222-3333-4444-555555555555",
		UserID: "user-1",
		Slug:   "openline",
	}
	env := labEnvironment("SKLER{openline_test}", session, 90*time.Minute)
	ip := sessionInternalIP(session.ID)
	if env["LAB_INTERNAL_IP"] != ip {
		t.Fatalf("LAB_INTERNAL_IP = %q, want %q", env["LAB_INTERNAL_IP"], ip)
	}
	if env["LAB_PRETTY_HOST"] != sslipHost(ip) {
		t.Fatalf("LAB_PRETTY_HOST = %q, want %q", env["LAB_PRETTY_HOST"], sslipHost(ip))
	}
	if _, ok := env["LAB_TOKEN"]; ok {
		t.Fatalf("LAB_TOKEN must not be set for tokenless sessions")
	}
}

func TestWriteLabSessionReturnsAndClearsPrettyHost(t *testing.T) {
	api := &API{cfg: config.Config{FlyQueueEstimate: 5 * time.Minute}}
	id := "11111111-2222-3333-4444-555555555555"

	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        id,
		Status:    "running",
		PublicURL: "https://skeler-lab-slot-1.fly.dev",
	})
	var live labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&live); err != nil {
		t.Fatalf("decode running payload: %v", err)
	}
	if live.Session.PrettyHost != sslipHost(sessionInternalIP(id)) {
		t.Fatalf("prettyHost = %q", live.Session.PrettyHost)
	}
	if live.Session.InternalIP != sessionInternalIP(id) {
		t.Fatalf("internalIp = %q", live.Session.InternalIP)
	}
	if live.Session.PublicURL != "https://skeler-lab-slot-1.fly.dev" {
		t.Fatalf("url = %q", live.Session.PublicURL)
	}

	rec = httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        id,
		Status:    "stopped",
		PublicURL: "https://skeler-lab-slot-1.fly.dev",
	})
	var ended labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&ended); err != nil {
		t.Fatalf("decode stopped payload: %v", err)
	}
	if ended.Session.PrettyHost != "" || ended.Session.InternalIP != "" || ended.Session.PublicURL != "" {
		t.Fatalf("terminal session leaked endpoints: %+v", ended.Session)
	}
}

func TestMachineNameAndURL(t *testing.T) {
	if got := machineName("12345678-90ab-cdef-1234-567890abcdef"); got != "lab-1234567890ab" {
		t.Fatalf("machineName = %q", got)
	}
	if got := slotURL("skeler-lab-slot-1"); got != "https://66-241-124-48.2a09-8280-1--238-aae6-0.sslip.io" {
		t.Fatalf("slotURL = %q", got)
	}
	if got := slotURL("custom-slot"); got != "https://custom-slot.fly.dev" {
		t.Fatalf("fallback slotURL = %q", got)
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
