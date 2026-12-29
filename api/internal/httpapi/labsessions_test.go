package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/fly"
	"github.com/skelersecurity/skeler-labs/internal/openlinevpn"
	"github.com/skelersecurity/skeler-labs/internal/store"
	"github.com/skelersecurity/skeler-labs/internal/vpnhub"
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
		"Example_Lab 01":     "examplelab01",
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
	env := labEnvironment("SKLER{openline_test}", "", session, 90*time.Minute)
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
	if got := slotURL("skeler-lab-slot-1"); got != "https://skeler-lab-slot-1.fly.dev" {
		t.Fatalf("slotURL = %q", got)
	}
	if got := slotURL("custom-slot"); got != "https://custom-slot.fly.dev" {
		t.Fatalf("fallback slotURL = %q", got)
	}
	api := &API{cfg: config.Config{FlyLabSlotHosts: map[string]string{"skeler-lab-slot-1": "override.example.com"}}}
	if got := api.slotURL("skeler-lab-slot-1"); got != "https://override.example.com" {
		t.Fatalf("configured slotURL = %q", got)
	}
	if got := api.slotURL("skeler-lab-slot-2"); got != slotURL("skeler-lab-slot-2") {
		t.Fatalf("unmapped slotURL = %q", got)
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

	api := &API{flyPaid: fly.New(fly.Options{Token: "test-token", BaseURL: srv.URL})}
	if err := api.clearSlot(t.Context(), api.flyPaid, "slot-1"); err != nil {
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
	api := &API{cfg: config.Config{FlyPaidLabSlots: []string{"skeler-paid-slot-1", "skeler-paid-slot-2"}}}
	conf := "[Interface]\nPrivateKey = test\n"
	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        "11111111-2222-3333-4444-555555555555",
		Slug:      openlinevpn.Slug,
		Status:    "running",
		SlotApp:   "skeler-paid-slot-2",
		PublicURL: "https://skeler-paid-slot-2.fly.dev",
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
		SlotApp:   "skeler-paid-slot-2",
		PublicURL: "https://skeler-paid-slot-2.fly.dev",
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
	slots := []string{"skeler-paid-slot-1", "skeler-paid-slot-2", "skeler-paid-slot-3"}
	api := &API{cfg: config.Config{FlyPaidLabSlots: slots}}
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
			SlotApp:   "skeler-paid-slot-3",
			PublicURL: "https://skeler-paid-slot-3.fly.dev",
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

func TestFlyClientsAreScopedPerPool(t *testing.T) {
	free := fly.New(fly.Options{Token: "free-token"})
	paid := fly.New(fly.Options{Token: "paid-token"})
	api := &API{fly: free, flyPaid: paid}
	if got := api.flyClient(config.ProviderFlyPaid); got != paid {
		t.Fatal("paid provider did not use the paid client")
	}
	if got := api.flyClient(config.ProviderFly); got != free {
		t.Fatal("free provider did not use the personal client")
	}
	if got := api.flyClient(""); got != nil {
		t.Fatal("empty provider must not resolve a client")
	}
	if got := api.flyClient(config.ProviderNorthflank); got != nil {
		t.Fatal("non-fly provider must never resolve a Fly client")
	}

	// A deployment without a personal Fly token still resolves no free client.
	paidOnly := &API{flyPaid: paid}
	if got := paidOnly.flyClient(config.ProviderFly); got != nil {
		t.Fatal("unconfigured free provider must not resolve a client")
	}
}

func TestWriteLabSessionFreeWebReturnsSlotURL(t *testing.T) {
	api := &API{cfg: config.Config{FlyLabSlots: []string{"skeler-lab-slot-1"}}}
	id := "11111111-2222-3333-4444-555555555555"
	wantURL := slotURL("skeler-lab-slot-1")

	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        id,
		Slug:      "authbypass",
		Provider:  config.ProviderFly,
		Status:    "running",
		SlotApp:   "skeler-lab-slot-1",
		PublicURL: wantURL,
		// Stale VPN fields on a free row must never leak to the browser.
		VPNConf:   "[Interface]\nPrivateKey = stale\n",
		Transport: "udp",
	})
	var live labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&live); err != nil {
		t.Fatalf("decode running payload: %v", err)
	}
	if live.Session.PublicURL != wantURL {
		t.Fatalf("url = %q, want %q", live.Session.PublicURL, wantURL)
	}
	if live.Session.InternalIP != "" || live.Session.PrettyHost != "" || live.Session.VPNConf != "" || live.Session.Transport != "" {
		t.Fatalf("free web session leaked VPN fields: %+v", live.Session)
	}

	// A running free row whose URL was not stored yet still resolves via slotURL.
	rec = httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:        id,
		Slug:      "authbypass",
		Provider:  config.ProviderFly,
		Status:    "running",
		SlotApp:   "skeler-lab-slot-1",
	})
	var resolved labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&resolved); err != nil {
		t.Fatalf("decode resolved payload: %v", err)
	}
	if resolved.Session.PublicURL != wantURL {
		t.Fatalf("resolved url = %q, want %q", resolved.Session.PublicURL, wantURL)
	}

	// While starting or after stopping, no slot URL is published.
	for _, status := range []string{"starting", "stopped", "expired"} {
		rec = httptest.NewRecorder()
		api.writeLabSession(rec, store.LabSession{
			ID:        id,
			Slug:      "authbypass",
			Provider:  config.ProviderFly,
			Status:    status,
			SlotApp:   "skeler-lab-slot-1",
			PublicURL: wantURL,
		})
		var payload labSessionPayload
		if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
			t.Fatalf("decode %s payload: %v", status, err)
		}
		if payload.Session.PublicURL != "" || payload.Session.InternalIP != "" || payload.Session.PrettyHost != "" {
			t.Fatalf("%s session leaked endpoints: %+v", status, payload.Session)
		}
	}
}

func TestVPNLabOnPaidSlotUsesPaidAddressing(t *testing.T) {
	api := &API{cfg: config.Config{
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
	if payload.Session.InternalIP != "10.20.1.10" {
		t.Fatalf("paid slot internalIp = %q, want 10.20.1.10", payload.Session.InternalIP)
	}
	if payload.Session.PrettyHost != "10-20-1-10.sslip.io" {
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

type fakeLaunchStore struct {
	mu          sync.Mutex
	session     store.LabSession
	flagHash    string
	flag2Hash   string
	flagCount   int
	failed      bool
	failReason  string
	running     bool
	runningRun  store.RunningLabSession
	runningTTL  time.Duration
	claimCalled int
}

func (f *fakeLaunchStore) ClaimLabSessionLaunch(_ context.Context, id string, _ time.Duration) (store.LabSession, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if id != f.session.ID {
		return store.LabSession{}, false, nil
	}
	f.claimCalled++
	return f.session, true, nil
}

func (f *fakeLaunchStore) LabSessionByID(_ context.Context, id, _ string) (store.LabSession, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if id != f.session.ID {
		return store.LabSession{}, store.ErrNotFound
	}
	return f.session, nil
}

func (f *fakeLaunchStore) SetLabSessionFlags(_ context.Context, _, flagSHA256, flag2SHA256 string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.flagHash = flagSHA256
	f.flag2Hash = flag2SHA256
	return nil
}

func (f *fakeLaunchStore) LabFlagCount(_ context.Context, _ string) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.flagCount >= 2 {
		return f.flagCount, nil
	}
	return 1, nil
}

func (f *fakeLaunchStore) FailLabSession(_ context.Context, _, reason string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.failed = true
	f.failReason = reason
	return nil
}

func (f *fakeLaunchStore) MarkLabSessionRunning(_ context.Context, _ string, run store.RunningLabSession, ttl time.Duration) (store.LabSession, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.running = true
	f.runningRun = run
	f.runningTTL = ttl
	out := f.session
	out.Status = "running"
	out.MachineID = run.MachineID
	out.VPNConf = run.VPNConf
	out.PublicURL = run.PublicURL
	return out, nil
}

type fakeVPNServer struct {
	server       *httptest.Server
	mu           sync.Mutex
	polls        int
	revoked      []string
	register     int
	lastRegister vpnhub.RegisterRequest
	lastPlayerID string
}

func newFakeVPNServer(t *testing.T, statusFn func(poll int) vpnhub.Status) *fakeVPNServer {
	t.Helper()
	f := &fakeVPNServer{}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/sessions":
			var req vpnhub.RegisterRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Errorf("decode register: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			f.mu.Lock()
			f.register++
			f.lastRegister = req
			f.mu.Unlock()
			_ = json.NewEncoder(w).Encode(vpnhub.Session{
				SessionID:          req.SessionID,
				LabPrivateKey:      "lab-private-key",
				LabAddress:         req.LabIP,
				PeerAddress:        req.PeerIP,
				HubPublicKey:       "hub-public-key",
				Endpoint:           "66.51.126.58:51820",
				LabPrivateEndpoint: "[fdaa:0:1::2]:51820",
				PlayerConfig:       "[Interface]\nPrivateKey = player\nAddress = " + req.PeerIP + "/32\nMTU = 1200\n\n[Peer]\nPublicKey = hub-public-key\nAllowedIPs = 10.20.0.0/16\nEndpoint = 66.51.126.58:51820\nPersistentKeepalive = 25\n",
				ExpiresAt:          time.Now().Add(time.Hour).UTC().Format(time.RFC3339),
			})
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/v1/players/") && strings.HasSuffix(r.URL.Path, "/config"):
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/players/"), "/config")
			f.mu.Lock()
			f.lastPlayerID = id
			f.mu.Unlock()
			_ = json.NewEncoder(w).Encode(vpnhub.PlayerProfile{
				PlayerID:   id,
				UDPAddress: "10.21.1.2",
				TCPAddress: "10.22.1.2",
				UDPConfig:  "client\ndev tun\nproto udp\n",
				TCPConfig:  "client\ndev tun\nproto tcp\n",
			})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/v1/sessions/"):
			f.mu.Lock()
			f.polls++
			poll := f.polls
			f.mu.Unlock()
			_ = json.NewEncoder(w).Encode(statusFn(poll))
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/v1/sessions/"):
			f.mu.Lock()
			f.revoked = append(f.revoked, strings.TrimPrefix(r.URL.Path, "/v1/sessions/"))
			f.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected hub request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeVPNServer) registeredRequest() vpnhub.RegisterRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.lastRegister
}

func (f *fakeVPNServer) playerID() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.lastPlayerID
}

func (f *fakeVPNServer) pollCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.polls
}

func (f *fakeVPNServer) revokedIDs() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.revoked...)
}

func (f *fakeVPNServer) registerCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.register
}

type fakeFlyServer struct {
	server     *httptest.Server
	mu         sync.Mutex
	created    int
	destroyed  []string
	createPath string
	createBody []byte
}

func newFakeFlyServer(t *testing.T) *fakeFlyServer {
	t.Helper()
	f := &fakeFlyServer{}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/machines"):
			_, _ = w.Write([]byte(`[]`))
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/machines"):
			body, _ := io.ReadAll(r.Body)
			f.mu.Lock()
			f.created++
			f.createPath = r.URL.Path
			f.createBody = append([]byte(nil), body...)
			f.mu.Unlock()
			_, _ = w.Write([]byte(`{"id":"m-ready","state":"started"}`))
		case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/machines/"):
			_, _ = w.Write([]byte(`{"id":"m-ready","state":"started"}`))
		case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/machines/"):
			f.mu.Lock()
			f.destroyed = append(f.destroyed, r.URL.Path)
			f.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected fly request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeFlyServer) destroyedPaths() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.destroyed...)
}

func (f *fakeFlyServer) createCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.created
}

func (f *fakeFlyServer) lastCreate() (string, []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.createPath, append([]byte(nil), f.createBody...)
}

func readinessTestAPI(t *testing.T, hub *fakeVPNServer, flySrv *fakeFlyServer, st *fakeLaunchStore) *API {
	t.Helper()
	return &API{
		cfg: config.Config{
			FlyPaidAPIToken:    "paid-token",
			FlyPaidLabImage:    "registry.fly.io/skeler-labs/web-exposed-backup:test",
			FlyPaidLabSlots:    []string{"skeler-paid-slot-1"},
			FlyPaidLabRegion:   "fra",
			FlyPaidLabMemoryMB: 512,
			FlyPaidLabCPUs:     1,
			FlyPaidLabTTL:      30 * time.Minute,
			FlyStartTimeout:    5 * time.Second,
			VPNHubURL:          hub.server.URL,
			VPNHubControlToken: "0123456789abcdef0123456789abcdef",
		},
		flyPaid:  fly.New(fly.Options{Token: "paid-token", BaseURL: flySrv.server.URL}),
		vpnHub:   vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef0123456789abcdef"}),
		labStore: st,
	}
}

func newReadinessSession() store.LabSession {
	return store.LabSession{
		ID:       "11111111-2222-3333-4444-555555555555",
		UserID:   "user-1",
		LabID:    "lab-1",
		Slug:     "openline",
		Provider: config.ProviderFlyPaid,
		SlotApp:  "skeler-paid-slot-1",
		Status:   "starting",
		Region:   "fra",
	}
}

func TestWaitForVPNHandshakeWaitsForLabReadiness(t *testing.T) {
	prev := vpnHandshakePollInterval
	vpnHandshakePollInterval = 2 * time.Millisecond
	defer func() { vpnHandshakePollInterval = prev }()

	statuses := []vpnhub.Status{
		{Active: false},
		{Active: true, LabHandshake: false},
		{Active: true, LabHandshake: false},
		{Active: true, LabHandshake: true},
	}
	hub := newFakeVPNServer(t, func(poll int) vpnhub.Status {
		if poll > len(statuses) {
			return statuses[len(statuses)-1]
		}
		return statuses[poll-1]
	})
	api := &API{vpnHub: vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef"})}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if err := api.waitForVPNHandshake(ctx, newReadinessSession().ID); err != nil {
		t.Fatalf("waitForVPNHandshake: %v", err)
	}
	if got := hub.pollCount(); got < len(statuses) {
		t.Fatalf("handshake returned after %d polls, want at least %d", got, len(statuses))
	}
}

func TestLaunchMarksRunningOnlyAfterLabHandshake(t *testing.T) {
	prev := vpnHandshakePollInterval
	vpnHandshakePollInterval = 2 * time.Millisecond
	defer func() { vpnHandshakePollInterval = prev }()

	hub := newFakeVPNServer(t, func(poll int) vpnhub.Status {
		if poll < 2 {
			return vpnhub.Status{Active: true, LabHandshake: false}
		}
		return vpnhub.Status{Active: true, LabHandshake: true}
	})
	flySrv := newFakeFlyServer(t)
	st := &fakeLaunchStore{session: newReadinessSession()}
	api := readinessTestAPI(t, hub, flySrv, st)

	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	running, err := api.launchFlyLabSession(ctx, st.session, "registry.fly.io/skeler-labs/web-exposed-backup:test")
	if err != nil {
		t.Fatalf("launch: %v", err)
	}
	if !st.running || running.Status != "running" {
		t.Fatalf("session was not marked running after readiness: %+v", st)
	}
	if st.flagHash == "" {
		t.Fatal("flag hash was not stored before launch")
	}
	if st.runningRun.VPNConf == "" {
		t.Fatal("running session lost its WireGuard config")
	}
	if st.runningRun.VPNRelayConf != "" || st.runningRun.VPNRelayEndpoint != "" || st.runningRun.VPNRelayToken != "" {
		t.Fatalf("running session stored legacy relay fields: %+v", st.runningRun)
	}
	if got := hub.registeredRequest(); got.PlayerID != st.session.UserID {
		t.Fatalf("hub register playerId = %q, want %q", got.PlayerID, st.session.UserID)
	}
	if got := hub.pollCount(); got < 2 {
		t.Fatalf("launch marked running after %d hub polls, want handshake wait", got)
	}
	if flySrv.createCount() != 1 {
		t.Fatalf("machines created = %d, want 1", flySrv.createCount())
	}
	if len(flySrv.destroyedPaths()) != 0 {
		t.Fatalf("ready machine was destroyed: %v", flySrv.destroyedPaths())
	}
	if len(hub.revokedIDs()) != 0 {
		t.Fatalf("ready session hub peer was revoked: %v", hub.revokedIDs())
	}
}

func TestLaunchFailsCleanlyWhenLabNeverBecomesReady(t *testing.T) {
	prev := vpnHandshakePollInterval
	vpnHandshakePollInterval = 2 * time.Millisecond
	defer func() { vpnHandshakePollInterval = prev }()

	hub := newFakeVPNServer(t, func(int) vpnhub.Status {
		return vpnhub.Status{Active: true, LabHandshake: false}
	})
	flySrv := newFakeFlyServer(t)
	st := &fakeLaunchStore{session: newReadinessSession()}
	api := readinessTestAPI(t, hub, flySrv, st)

	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	if _, err := api.launchFlyLabSession(ctx, st.session, "registry.fly.io/skeler-labs/web-exposed-backup:test"); err == nil {
		t.Fatal("launch succeeded although the lab never became ready")
	}

	st.mu.Lock()
	failed, reason, running := st.failed, st.failReason, st.running
	st.mu.Unlock()
	if running {
		t.Fatal("unready session was marked running")
	}
	if !failed {
		t.Fatal("unready session was not marked failed")
	}
	if reason != "vpn tunnel did not become ready" {
		t.Fatalf("failure reason = %q", reason)
	}

	destroyed := flySrv.destroyedPaths()
	foundDestroy := false
	for _, path := range destroyed {
		if strings.Contains(path, "/machines/m-ready") {
			foundDestroy = true
		}
	}
	if !foundDestroy {
		t.Fatalf("machine was not destroyed on readiness failure: %v", destroyed)
	}
	revoked := hub.revokedIDs()
	foundRevoke := false
	for _, id := range revoked {
		if id == st.session.ID {
			foundRevoke = true
		}
	}
	if !foundRevoke {
		t.Fatalf("hub peer was not revoked on readiness failure: %v", revoked)
	}
	if got := hub.pollCount(); got < 2 {
		t.Fatalf("readiness polled %d times, want repeated polling before timeout", got)
	}
}

func TestLaunchFreeWebLabSkipsVPNAndUsesPersonalPool(t *testing.T) {
	hub := newFakeVPNServer(t, func(int) vpnhub.Status {
		return vpnhub.Status{}
	})
	flySrv := newFakeFlyServer(t)
	session := store.LabSession{
		ID:       "11111111-2222-3333-4444-555555555555",
		UserID:   "user-1",
		LabID:    "lab-1",
		Slug:     "authbypass",
		Provider: config.ProviderFly,
		SlotApp:  "skeler-lab-slot-1",
		Status:   "starting",
		Region:   "sin",
	}
	st := &fakeLaunchStore{session: session}
	api := &API{
		cfg: config.Config{
			FlyAPIToken:     "free-token",
			FlyLabImage:     "ghcr.io/skeler-labs/web:test",
			FlyLabSlots:     []string{"skeler-lab-slot-1"},
			FlyLabRegion:    "sin",
			FlyLabMemoryMB:  256,
			FlyLabCPUs:      1,
			FlyLabTTL:       30 * time.Minute,
			FlyStartTimeout: 5 * time.Second,
			// A configured hub must stay untouched by a free Web launch.
			VPNHubURL:          hub.server.URL,
			VPNHubControlToken: "0123456789abcdef0123456789abcdef",
		},
		fly:      fly.New(fly.Options{Token: "free-token", BaseURL: flySrv.server.URL}),
		flyPaid:  fly.New(fly.Options{Token: "paid-token", BaseURL: flySrv.server.URL}),
		vpnHub:   vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef0123456789abcdef"}),
		labStore: st,
	}

	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	running, err := api.launchFlyLabSession(ctx, session, "")
	if err != nil {
		t.Fatalf("launch free web lab: %v", err)
	}
	if !st.running || running.Status != "running" {
		t.Fatalf("session was not marked running: %+v", st)
	}
	if st.flagHash == "" {
		t.Fatal("flag hash was not stored before launch")
	}
	wantURL := slotURL("skeler-lab-slot-1")
	if st.runningRun.PublicURL != wantURL || running.PublicURL != wantURL {
		t.Fatalf("running url = %q / %q, want %q", st.runningRun.PublicURL, running.PublicURL, wantURL)
	}
	if st.runningRun.VPNConf != "" {
		t.Fatalf("free web session stored a VPN config: %q", st.runningRun.VPNConf)
	}
	if st.runningTTL != 30*time.Minute {
		t.Fatalf("free web ttl = %s, want 30m", st.runningTTL)
	}
	if flySrv.createCount() != 1 {
		t.Fatalf("machines created = %d, want 1", flySrv.createCount())
	}
	if got := hub.registerCount(); got != 0 {
		t.Fatalf("free web launch registered %d hub sessions, want 0", got)
	}
	if len(hub.revokedIDs()) != 0 {
		t.Fatalf("free web launch touched hub revocation: %v", hub.revokedIDs())
	}

	path, body := flySrv.lastCreate()
	if path != "/apps/skeler-lab-slot-1/machines" {
		t.Fatalf("create path = %q, want slot-1 machines", path)
	}
	var req struct {
		Name   string `json:"name"`
		Region string `json:"region"`
		Config struct {
			Image string `json:"image"`
			Guest struct {
				CPUKind  string `json:"cpu_kind"`
				CPUs     int    `json:"cpus"`
				MemoryMB int    `json:"memory_mb"`
			} `json:"guest"`
			Env  map[string]string `json:"env"`
			Init json.RawMessage   `json:"init"`
		} `json:"config"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		t.Fatalf("decode machine create body: %v", err)
	}
	if req.Name != machineName(session.ID) {
		t.Fatalf("machine name = %q, want %q", req.Name, machineName(session.ID))
	}
	if req.Region != "sin" {
		t.Fatalf("machine region = %q, want sin", req.Region)
	}
	if req.Config.Image != "ghcr.io/skeler-labs/web:test" {
		t.Fatalf("machine image = %q, want free pool image", req.Config.Image)
	}
	if req.Config.Guest.CPUKind != "shared" || req.Config.Guest.CPUs != 1 || req.Config.Guest.MemoryMB != 256 {
		t.Fatalf("machine guest = %+v, want shared 1cpu/256MB", req.Config.Guest)
	}
	if len(req.Config.Init) != 0 && string(req.Config.Init) != "null" {
		t.Fatalf("free web machine must not override init: %s", req.Config.Init)
	}
	if req.Config.Env["LAB_FLAG"] == "" {
		t.Fatal("machine env is missing LAB_FLAG")
	}
	if req.Config.Env["LAB_TTL_SECONDS"] != "1800" {
		t.Fatalf("LAB_TTL_SECONDS = %q, want 1800", req.Config.Env["LAB_TTL_SECONDS"])
	}
	for _, key := range []string{"LAB_WG_PRIVATE_KEY", "LAB_WG_IP", "LAB_WG_PEER", "VPN_HUB_PUBLIC_KEY", "VPN_HUB_ENDPOINT"} {
		if _, ok := req.Config.Env[key]; ok {
			t.Fatalf("free web machine env leaked VPN key %s", key)
		}
	}
}

func TestLaunchDualFlagLabEnvAndHashes(t *testing.T) {
	hub := newFakeVPNServer(t, func(int) vpnhub.Status {
		return vpnhub.Status{}
	})
	flySrv := newFakeFlyServer(t)
	session := store.LabSession{
		ID:       "11111111-2222-3333-4444-555555555555",
		UserID:   "user-1",
		LabID:    "lab-1",
		Slug:     "sceh-medium-web",
		Provider: config.ProviderFly,
		SlotApp:  "skeler-lab-slot-1",
		Status:   "starting",
		Region:   "sin",
	}
	st := &fakeLaunchStore{session: session, flagCount: 2}
	api := &API{
		cfg: config.Config{
			FlyAPIToken:     "free-token",
			FlyLabImage:     "ghcr.io/skeler-labs/web:test",
			FlyLabSlots:     []string{"skeler-lab-slot-1"},
			FlyLabRegion:    "sin",
			FlyLabMemoryMB:  256,
			FlyLabCPUs:      1,
			FlyLabTTL:       30 * time.Minute,
			FlyStartTimeout: 5 * time.Second,
		},
		fly:      fly.New(fly.Options{Token: "free-token", BaseURL: flySrv.server.URL}),
		flyPaid:  fly.New(fly.Options{Token: "paid-token", BaseURL: flySrv.server.URL}),
		vpnHub:   vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef0123456789abcdef"}),
		labStore: st,
	}

	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	if _, err := api.launchFlyLabSession(ctx, session, ""); err != nil {
		t.Fatalf("launch dual flag lab: %v", err)
	}
	if st.flagHash == "" || st.flag2Hash == "" {
		t.Fatalf("flag hashes were not both stored: %q / %q", st.flagHash, st.flag2Hash)
	}
	_, body := flySrv.lastCreate()
	var req struct {
		Config struct {
			Env map[string]string `json:"env"`
		} `json:"config"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		t.Fatalf("decode machine create body: %v", err)
	}
	flag1, flag2 := req.Config.Env["LAB_FLAG"], req.Config.Env["LAB_FLAG_2"]
	if flag1 == "" || flag2 == "" || flag1 == flag2 {
		t.Fatalf("dual flag env = %q / %q, want two distinct flags", flag1, flag2)
	}
	if store.HashFlag(flag1) != st.flagHash || store.HashFlag(flag2) != st.flag2Hash {
		t.Fatal("stored proof hashes do not match the delivered flags")
	}
}

func TestPoolBudgetsFallBackToConfigLimits(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyLabMonthlyPoolHours:    12,
		FlyPaidMonthlyPoolHours:   7,
		FlyLabImage:               "ghcr.io/skeler/web:latest",
		FlyLabSlots:               []string{"skeler-lab-slot-1"},
		FlyAPIToken:               "free-token",
		FlyPaidAPIToken:           "paid-token",
		FlyPaidLabImage:           "registry.fly.io/paid:latest",
		FlyPaidLabSlots:           []string{"paid-1"},
	}}
	used, limit, reached, err := api.freePoolBudget(t.Context())
	if err != nil || reached || used != 0 || limit != 12*3600 {
		t.Fatalf("free budget = used %d limit %d reached %v err %v", used, limit, reached, err)
	}
	used, limit, reached, err = api.paidPoolBudget(t.Context())
	if err != nil || reached || used != 0 || limit != 7*3600 {
		t.Fatalf("paid budget = used %d limit %d reached %v err %v", used, limit, reached, err)
	}
}

func TestVPNHealthFromStatusMapping(t *testing.T) {
	health := vpnHealthFromStatus(vpnhub.Status{Active: true, PeerSeen: true, PeerAlive: true}, nil)
	if health.State != "connected" || !health.PeerAlive {
		t.Fatalf("connected mapping = %+v", health)
	}
	health = vpnHealthFromStatus(vpnhub.Status{Active: true, PeerHandshake: true, PeerSeen: true, PeerAlive: false, PeerLastRxSeconds: -1}, nil)
	if health.State != "waiting" || health.PeerAlive {
		t.Fatalf("waiting mapping = %+v", health)
	}
	health = vpnHealthFromStatus(vpnhub.Status{Active: true}, nil)
	if health.State != "waiting" || health.PeerSeen {
		t.Fatalf("idle mapping = %+v", health)
	}
	health = vpnHealthFromStatus(vpnhub.Status{}, context.DeadlineExceeded)
	if health.State != "unknown" {
		t.Fatalf("error mapping = %+v", health)
	}
	health = vpnHealthFromStatus(vpnhub.Status{Active: false}, nil)
	if health.State != "unknown" {
		t.Fatalf("inactive mapping = %+v", health)
	}
}

func TestWriteLabSessionAddsTransportAndRelayPayload(t *testing.T) {
	api := &API{cfg: config.Config{FlyPaidLabSlots: []string{"skeler-paid-slot-1"}}}
	id := "11111111-2222-3333-4444-555555555555"
	relayConfig := "[Interface]\nPrivateKey = player\n\n[Peer]\nPublicKey = hub\nEndpoint = 127.0.0.1:51920\n"

	rec := httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:               id,
		Slug:             "anondrop",
		Provider:         config.ProviderFlyPaid,
		SlotApp:          "skeler-paid-slot-1",
		Status:           "running",
		VPNConf:          "[Interface]\nPrivateKey = player\n",
		VPNRelayConf:     relayConfig,
		VPNRelayEndpoint: "66.51.126.58:443",
		VPNRelayToken:    "0123456789abcdef0123456789abcdef0123456789abcdef",
	})
	var live labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&live); err != nil {
		t.Fatalf("decode running payload: %v", err)
	}
	if live.Session.Transport != "udp" {
		t.Fatalf("transport = %q, want udp", live.Session.Transport)
	}
	relay := live.Session.VPNRelay
	if relay == nil || relay.Endpoint != "66.51.126.58:443" || relay.LocalPort != vpnhub.RelayLocalPort ||
		relay.Config != relayConfig || relay.Token == "" || relay.SessionID != id {
		t.Fatalf("relay payload = %+v", relay)
	}

	rec = httptest.NewRecorder()
	api.writeLabSession(rec, store.LabSession{
		ID:               id,
		Slug:             "anondrop",
		Provider:         config.ProviderFlyPaid,
		SlotApp:          "skeler-paid-slot-1",
		Status:           "stopped",
		VPNConf:          "[Interface]\nPrivateKey = player\n",
		VPNRelayConf:     relayConfig,
		VPNRelayEndpoint: "66.51.126.58:443",
		VPNRelayToken:    "0123456789abcdef0123456789abcdef0123456789abcdef",
	})
	var ended labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&ended); err != nil {
		t.Fatalf("decode stopped payload: %v", err)
	}
	if ended.Session.VPNConf != "" || ended.Session.VPNRelay != nil || ended.Session.Transport != "" {
		t.Fatalf("stopped session leaked VPN details: %+v", ended.Session)
	}
}

func TestAttachVPNHealthReportsOpenVPNPlayerConnected(t *testing.T) {
	hub := newFakeVPNServer(t, func(int) vpnhub.Status {
		return vpnhub.Status{
			SessionID:         "11111111-2222-3333-4444-555555555555",
			Active:            true,
			LabHandshake:      true,
			PeerHandshake:     true,
			PeerSeen:          true,
			PeerAlive:         true,
			PeerLastRxSeconds: 0,
			BytesUsed:         536,
			QuotaBytes:        1048576,
		}
	})
	api := &API{
		cfg: config.Config{FlyPaidLabSlots: []string{"skeler-paid-slot-1"}},
		vpnHub: vpnhub.New(vpnhub.Options{
			BaseURL: hub.server.URL,
			Token:   "0123456789abcdef0123456789abcdef",
		}),
	}
	session := store.LabSession{
		ID:       "11111111-2222-3333-4444-555555555555",
		Slug:     "anondrop",
		Provider: config.ProviderFlyPaid,
		SlotApp:  "skeler-paid-slot-1",
		Status:   "running",
		VPNConf:  "[Interface]\nPrivateKey = player\n",
	}
	api.attachVPNHealth(context.Background(), &session)

	rec := httptest.NewRecorder()
	api.writeLabSession(rec, session)
	var payload labSessionPayload
	if err := json.NewDecoder(rec.Body).Decode(&payload); err != nil {
		t.Fatalf("decode payload: %v", err)
	}
	if payload.Session.Transport != "udp" {
		t.Fatalf("transport = %q, want udp", payload.Session.Transport)
	}
	if payload.Session.VPNHealth == nil || payload.Session.VPNHealth.State != "connected" {
		t.Fatalf("health = %+v", payload.Session.VPNHealth)
	}
	if payload.Session.VPNRelay != nil {
		t.Fatalf("new sessions must not carry a relay payload: %+v", payload.Session.VPNRelay)
	}
}

func TestLookupNetworkIdentityParsesCymruTXT(t *testing.T) {
	prev := lookupTXT
	defer func() { lookupTXT = prev }()
	var queries []string
	lookupTXT = func(_ context.Context, name string) ([]string, error) {
		queries = append(queries, name)
		switch name {
		case "5.16.114.203.origin.asn.cymru.com":
			return []string{"150750 | 203.114.16.0/24 | PK | apnic | 2019-01-01"}, nil
		case "AS150750.asn.cymru.com":
			return []string{"150750 | PK | apnic | 2019-01-01 | IN CABLE INTERNET (PRIVATE) LIMITED"}, nil
		default:
			return nil, nil
		}
	}
	asn, org, country := lookupNetworkIdentity(context.Background(), "203.114.16.5")
	if asn != "150750" || country != "PK" || org != "IN CABLE INTERNET (PRIVATE) LIMITED" {
		t.Fatalf("identity = asn=%q org=%q country=%q", asn, org, country)
	}
	if len(queries) != 2 {
		t.Fatalf("TXT queries = %v", queries)
	}

	queries = nil
	if asn, org, country := lookupNetworkIdentity(context.Background(), "10.20.1.10"); asn != "" || org != "" || country != "" {
		t.Fatalf("private IP should skip lookup: %q %q %q", asn, org, country)
	}
	if len(queries) != 0 {
		t.Fatalf("private IP issued queries: %v", queries)
	}
}

func TestDiagnosticClientIPSkipsProxyHops(t *testing.T) {
	cases := []struct {
		name string
		xff  string
		want string
	}{
		{"render proxy hop last", "203.0.113.9, 10.24.8.2", "203.0.113.9"},
		{"spoofed first entry ignored", "198.51.100.1, 203.0.113.9, 10.24.8.2", "203.0.113.9"},
		{"no public entry falls back", "10.24.8.2", "10.24.8.2"},
		{"absent header falls back to remote addr", "", "192.0.2.10"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/lab-sessions/x", nil)
			r.RemoteAddr = "192.0.2.10:5555"
			if tc.xff != "" {
				r.Header.Set("X-Forwarded-For", tc.xff)
			}
			if got := diagnosticClientIP(r); got != tc.want {
				t.Fatalf("diagnosticClientIP(%q) = %q, want %q", tc.xff, got, tc.want)
			}
		})
	}
}
