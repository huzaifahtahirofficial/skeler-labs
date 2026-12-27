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
	"github.com/skelersecurity/skeler-labs/internal/openlinevpn"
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
		"10.20.1.15":  "10-20-1-15.sslip.io",
		"10.20.254.1": "10-20-254-1.sslip.io",
		"fd00::1":     "fd00--1.sslip.io",
		"":            "",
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
		Slug:      "authbypass",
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
	if live.Session.PublicURL != "" {
		t.Fatalf("url = %q, want blank for VPN play", live.Session.PublicURL)
	}

	rec = httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        id,
		Slug:      "openline",
		Provider:  config.ProviderNorthflank,
		Status:    "running",
		PublicURL: "https://legacy.example.test",
	})
	var legacy labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&legacy); err != nil {
		t.Fatalf("decode legacy payload: %v", err)
	}
	if legacy.Session.PublicURL != "https://legacy.example.test" {
		t.Fatalf("legacy url = %q, want preserved", legacy.Session.PublicURL)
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
	if err := api.clearSlot(t.Context(), api.fly, "slot-1"); err != nil {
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

func TestOpenlineSessionReturnsSlotLabIPAndVPNConf(t *testing.T) {
	api := &API{cfg: config.Config{FlyLabSlots: []string{"skeler-lab-slot-1", "skeler-lab-slot-2"}}}
	conf := "[Interface]\nPrivateKey = test\n"
	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        "11111111-2222-3333-4444-555555555555",
		Slug:      openlinevpn.Slug,
		Status:    "running",
		SlotApp:   "skeler-lab-slot-2",
		PublicURL: "https://skeler-lab-slot-2.fly.dev",
		VPNConf:   conf,
	})
	var payload labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.Session.InternalIP != "10.20.2.10" {
		t.Fatalf("internalIp = %q, want 10.20.2.10", payload.Session.InternalIP)
	}
	if payload.Session.PrettyHost != "10-20-2-10.sslip.io" {
		t.Fatalf("prettyHost = %q", payload.Session.PrettyHost)
	}
	if payload.Session.PublicURL != "" {
		t.Fatalf("url = %q, want blank for VPN lab", payload.Session.PublicURL)
	}
	if payload.Session.VPNConf != conf {
		t.Fatalf("vpnConf = %q, want preserved running config", payload.Session.VPNConf)
	}

	rec = httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        "11111111-2222-3333-4444-555555555555",
		Slug:      openlinevpn.Slug,
		Status:    "starting",
		SlotApp:   "skeler-lab-slot-2",
		PublicURL: "https://skeler-lab-slot-2.fly.dev",
		VPNConf:   conf,
	})
	var starting labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&starting); err != nil {
		t.Fatalf("decode starting: %v", err)
	}
	if starting.Session.VPNConf != "" {
		t.Fatalf("starting session leaked vpnConf: %q", starting.Session.VPNConf)
	}
	if starting.Session.PublicURL != "" {
		t.Fatalf("starting session leaked url: %q", starting.Session.PublicURL)
	}
}

func TestVPNLabSessionsReturnSlotLabIPForEveryVPNLab(t *testing.T) {
	slots := []string{"skeler-lab-slot-1", "skeler-lab-slot-2", "skeler-lab-slot-3"}
	api := &API{cfg: config.Config{FlyLabSlots: slots}}
	for _, slug := range []string{
		"openline", "anondrop", "memoryleak", "lightsaber", "apileak",
		"authbypass", "commandinjection", "cookiehijack", "pixelshop",
		"ssrf-cloud", "filedrop", "web-exposed-backup",
	} {
		conf := "[Interface]\nPrivateKey = " + slug + "\n"
		rec := httptest.NewRecorder()
		api.writeLabSession(rec, store.LabSession{
			ID:        "11111111-2222-3333-4444-555555555555",
			Slug:      slug,
			Status:    "running",
			SlotApp:   "skeler-lab-slot-3",
			PublicURL: "https://skeler-lab-slot-3.fly.dev",
			VPNConf:   conf,
		})
		var payload labSessionPayload
		if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
			t.Fatalf("decode %s: %v", slug, err)
		}
		if payload.Session.InternalIP != "10.20.3.10" {
			t.Fatalf("%s internalIp = %q, want 10.20.3.10", slug, payload.Session.InternalIP)
		}
		if payload.Session.PrettyHost != "10-20-3-10.sslip.io" {
			t.Fatalf("%s prettyHost = %q", slug, payload.Session.PrettyHost)
		}
		if payload.Session.PublicURL != "" {
			t.Fatalf("%s publicUrl = %q, want blank", slug, payload.Session.PublicURL)
		}
		if payload.Session.VPNConf != conf {
			t.Fatalf("%s vpnConf = %q, want preserved", slug, payload.Session.VPNConf)
		}
	}
}

func TestFlyClientRoutesByProvider(t *testing.T) {
	free := fly.New(fly.Options{Token: "free-token"})
	paid := fly.New(fly.Options{Token: "paid-token"})
	api := &API{fly: free, flyPaid: paid}
	if got := api.flyClient(config.ProviderFly); got != free {
		t.Fatal("free provider did not use the free client")
	}
	if got := api.flyClient(""); got != free {
		t.Fatal("empty provider did not use the free client")
	}
	if got := api.flyClient(config.ProviderFlyPaid); got != paid {
		t.Fatal("paid provider did not use the paid client")
	}
	if got := api.flyClient(config.ProviderNorthflank); got != free {
		t.Fatal("non-fly provider must never use the paid client")
	}
}

func TestVPNLabOnPaidSlotUsesCombinedAddressing(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyLabSlots:     []string{"skeler-lab-slot-1", "skeler-lab-slot-2", "skeler-lab-slot-3"},
		FlyPaidLabSlots: []string{"skeler-paid-slot-1"},
	}}
	conf := "[Interface]\nPrivateKey = paid\n"
	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        "11111111-2222-3333-4444-555555555555",
		Slug:      "openline",
		Provider:  config.ProviderFlyPaid,
		Status:    "running",
		SlotApp:   "skeler-paid-slot-1",
		PublicURL: "https://skeler-paid-slot-1.fly.dev",
		VPNConf:   conf,
	})
	var payload labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if payload.Session.InternalIP != "10.20.4.10" {
		t.Fatalf("paid slot internalIp = %q, want 10.20.4.10", payload.Session.InternalIP)
	}
	if payload.Session.PrettyHost != "10-20-4-10.sslip.io" {
		t.Fatalf("paid slot prettyHost = %q", payload.Session.PrettyHost)
	}
	if payload.Session.PublicURL != "" {
		t.Fatalf("paid slot url = %q, want blank", payload.Session.PublicURL)
	}
	if payload.Session.VPNConf != conf {
		t.Fatalf("paid slot vpnConf = %q, want preserved", payload.Session.VPNConf)
	}
}

func TestFairUseLabels(t *testing.T) {
	if got := hoursLabel(180000); got != "50 hours" {
		t.Fatalf("hoursLabel(180000) = %q, want %q", got, "50 hours")
	}
	if got := hoursLabel(144000); got != "40 hours" {
		t.Fatalf("hoursLabel(144000) = %q, want %q", got, "40 hours")
	}
	if got := hoursLabel(5400); got != "1.5 hours" {
		t.Fatalf("hoursLabel(5400) = %q, want %q", got, "1.5 hours")
	}
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	if got := quotaResetLabel(now); got != "1 Jan 2027" {
		t.Fatalf("quotaResetLabel = %q, want %q", got, "1 Jan 2027")
	}
}
