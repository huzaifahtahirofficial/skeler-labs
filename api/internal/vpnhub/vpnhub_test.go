package vpnhub

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRegisterSessionSendsBearerAndDecodes(t *testing.T) {
	var gotAuth, gotPath, gotMethod string
	var gotReq RegisterRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		gotMethod = r.Method
		_ = json.NewDecoder(r.Body).Decode(&gotReq)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(Session{
			SessionID:          "session-1234",
			LabPrivateKey:      "lab-private",
			LabAddress:         "10.20.1.10",
			PeerAddress:        "10.20.0.2",
			HubPublicKey:       "hub-public",
			Endpoint:           "203.0.113.10:51820",
			LabPrivateEndpoint: "[fdaa:0:1::2]:51820",
			RelayEndpoint:      "203.0.113.10:443",
			RelayToken:         "relay-token-1234567890",
			PlayerConfig:       "[Interface]\nPrivateKey = peer\n",
			ExpiresAt:          "2026-12-27T12:00:00Z",
		})
	}))
	defer srv.Close()

	client := New(Options{BaseURL: srv.URL, Token: "control-token-123456"})
	sess, err := client.RegisterSession(context.Background(), RegisterRequest{
		SessionID:  "session-1234",
		Slug:       "openline",
		LabIP:      "10.20.1.10",
		PeerIP:     "10.20.0.2",
		PlayerID:   "player-1234",
		TTLSeconds: 3000,
	})
	if err != nil {
		t.Fatalf("RegisterSession: %v", err)
	}
	if gotMethod != http.MethodPost || gotPath != "/v1/sessions" {
		t.Fatalf("request = %s %s", gotMethod, gotPath)
	}
	if gotAuth != "Bearer control-token-123456" {
		t.Fatalf("authorization header = %q", gotAuth)
	}
	if gotReq.SessionID != "session-1234" || gotReq.Slug != "openline" || gotReq.PlayerID != "player-1234" || gotReq.TTLSeconds != 3000 {
		t.Fatalf("request body = %+v", gotReq)
	}
	if sess.LabPrivateKey != "lab-private" || sess.PlayerConfig == "" || sess.Endpoint != "203.0.113.10:51820" {
		t.Fatalf("session = %+v", sess)
	}
	if sess.LabPrivateEndpoint != "[fdaa:0:1::2]:51820" || sess.RelayEndpoint != "203.0.113.10:443" || sess.RelayToken != "relay-token-1234567890" {
		t.Fatalf("transport fields = %+v", sess)
	}
}

func TestRegisterSessionRejectsIncompleteResponse(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(Session{SessionID: "session-1234"})
	}))
	defer srv.Close()

	client := New(Options{BaseURL: srv.URL, Token: "control-token-123456"})
	if _, err := client.RegisterSession(context.Background(), RegisterRequest{SessionID: "session-1234"}); err == nil {
		t.Fatal("incomplete response should fail")
	}
}

func TestRegisterSessionErrorKeepsOnlyErrorCode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]string{
			"error":        "apply_failed",
			"playerConfig": "SecretKey = should-never-surface",
		})
	}))
	defer srv.Close()

	client := New(Options{BaseURL: srv.URL, Token: "control-token-123456"})
	_, err := client.RegisterSession(context.Background(), RegisterRequest{SessionID: "session-1234"})
	if err == nil {
		t.Fatal("expected error")
	}
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("error type = %T (%v)", err, err)
	}
	if apiErr.Status != http.StatusInternalServerError || apiErr.Message != "apply_failed" {
		t.Fatalf("api error = %+v", apiErr)
	}
	if strings.Contains(err.Error(), "SecretKey") {
		t.Fatalf("error leaked response body: %v", err)
	}
}

func TestSessionStatusAndRevoke(t *testing.T) {
	var deleteCalls int
	var deletePath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			if r.URL.Path != "/v1/sessions/session-1234" {
				t.Fatalf("path = %s", r.URL.Path)
			}
			_ = json.NewEncoder(w).Encode(Status{
				SessionID:    "session-1234",
				Active:       true,
				LabHandshake: true,
			})
		case http.MethodDelete:
			deleteCalls++
			deletePath = r.URL.Path
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Fatalf("unexpected method %s", r.Method)
		}
	}))
	defer srv.Close()

	client := New(Options{BaseURL: srv.URL, Token: "control-token-123456"})
	status, err := client.SessionStatus(context.Background(), "session-1234")
	if err != nil {
		t.Fatalf("SessionStatus: %v", err)
	}
	if !status.Active || !status.LabHandshake {
		t.Fatalf("status = %+v", status)
	}
	if err := client.RevokeSession(context.Background(), "session-1234"); err != nil {
		t.Fatalf("RevokeSession: %v", err)
	}
	if deleteCalls != 1 || deletePath != "/v1/sessions/session-1234" {
		t.Fatalf("delete calls = %d path = %s", deleteCalls, deletePath)
	}
}

func TestRevokeSessionTreatsNotFoundAsSuccess(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "not_found"})
	}))
	defer srv.Close()

	client := New(Options{BaseURL: srv.URL, Token: "control-token-123456"})
	if err := client.RevokeSession(context.Background(), "session-1234"); err != nil {
		t.Fatalf("RevokeSession: %v", err)
	}
}

func TestDisabledClientRejectsCalls(t *testing.T) {
	client := New(Options{})
	if client.Enabled() {
		t.Fatal("empty options should be disabled")
	}
	if _, err := client.RegisterSession(context.Background(), RegisterRequest{}); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("RegisterSession error = %v", err)
	}
	if _, err := client.SessionStatus(context.Background(), "session-1234"); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("SessionStatus error = %v", err)
	}
	if err := client.RevokeSession(context.Background(), "session-1234"); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("RevokeSession error = %v", err)
	}
	if _, err := client.PlayerProfile(context.Background(), "player-1234"); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("PlayerProfile error = %v", err)
	}
	if New(Options{BaseURL: "https://hub.example", Token: "short"}).Enabled() == false {
		t.Fatal("non-empty URL and token should enable the client")
	}
}

func TestRelayPlayerConfigRewritesEndpoint(t *testing.T) {
	conf := "[Interface]\nPrivateKey = player\nAddress = 10.20.0.2/32\nMTU = 1200\n\n[Peer]\nPublicKey = hub\nAllowedIPs = 10.20.0.0/16\nEndpoint = 66.51.126.58:51820\nPersistentKeepalive = 25\n"
	got := RelayPlayerConfig(conf)
	if !strings.Contains(got, "Endpoint = 127.0.0.1:51920\n") {
		t.Fatalf("relay config = %q", got)
	}
	if strings.Contains(got, "66.51.126.58") {
		t.Fatalf("relay config kept the UDP endpoint: %q", got)
	}
	if !strings.Contains(got, "PrivateKey = player") || !strings.Contains(got, "AllowedIPs = 10.20.0.0/16") {
		t.Fatalf("relay config lost fields: %q", got)
	}
	if got := RelayPlayerConfig("[Interface]\nPrivateKey = x\n"); got != "" {
		t.Fatalf("config without an Endpoint should not be rewritten, got %q", got)
	}
}

func TestSessionStatusDecodesPeerLiveness(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"sessionId":"session-1234","active":true,"labHandshake":true,"peerHandshake":true,"peerSeen":true,"peerAlive":false,"peerLastRxSeconds":95,"quotaBytes":1048576,"bytesUsed":536,"quotaExceeded":false}`))
	}))
	defer srv.Close()

	client := New(Options{BaseURL: srv.URL, Token: "control-token-123456"})
	status, err := client.SessionStatus(context.Background(), "session-1234")
	if err != nil {
		t.Fatalf("SessionStatus: %v", err)
	}
	if !status.PeerSeen || status.PeerAlive || status.PeerLastRxSeconds != 95 {
		t.Fatalf("liveness = %+v", status)
	}
	if status.QuotaBytes != 1048576 || status.BytesUsed != 536 {
		t.Fatalf("quota = %+v", status)
	}
}

func TestPlayerProfileSendsBearerAndDecodes(t *testing.T) {
	var gotAuth, gotPath, gotMethod string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		gotMethod = r.Method
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(PlayerProfile{
			PlayerID:   "player-1234",
			UDPAddress: "10.21.1.2",
			TCPAddress: "10.22.1.2",
			UDPConfig:  "client\nproto udp\n<key>\nprivate\n</key>\n",
			TCPConfig:  "client\nproto tcp\n<key>\nprivate\n</key>\n",
		})
	}))
	defer srv.Close()

	client := New(Options{BaseURL: srv.URL, Token: "control-token-123456"})
	profile, err := client.PlayerProfile(context.Background(), "player-1234")
	if err != nil {
		t.Fatalf("PlayerProfile: %v", err)
	}
	if gotMethod != http.MethodPost || gotPath != "/v1/players/player-1234/config" {
		t.Fatalf("request = %s %s", gotMethod, gotPath)
	}
	if gotAuth != "Bearer control-token-123456" {
		t.Fatalf("authorization header = %q", gotAuth)
	}
	if profile.UDPAddress != "10.21.1.2" || profile.TCPAddress != "10.22.1.2" ||
		!strings.Contains(profile.UDPConfig, "proto udp") || !strings.Contains(profile.TCPConfig, "proto tcp") {
		t.Fatalf("profile = %+v", profile)
	}
}

func TestPlayerProfileRejectsIncompleteAndLeakyErrors(t *testing.T) {
	incomplete := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(PlayerProfile{PlayerID: "player-1234", UDPConfig: "u"})
	}))
	defer incomplete.Close()
	if _, err := New(Options{BaseURL: incomplete.URL, Token: "control-token-123456"}).
		PlayerProfile(context.Background(), "player-1234"); err == nil {
		t.Fatal("incomplete profile should fail")
	}

	failing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]string{
			"error":      "player_capacity",
			"udpConfig":  "SecretKey = should-never-surface",
		})
	}))
	defer failing.Close()
	_, err := New(Options{BaseURL: failing.URL, Token: "control-token-123456"}).
		PlayerProfile(context.Background(), "player-1234")
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Message != "player_capacity" {
		t.Fatalf("error = %v", err)
	}
	if strings.Contains(err.Error(), "SecretKey") {
		t.Fatalf("error leaked response body: %v", err)
	}
}
