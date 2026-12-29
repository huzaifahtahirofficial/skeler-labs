package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/store"
	"github.com/skelersecurity/skeler-labs/internal/vpnhub"
)

func TestHandleVPNProfilesReturnsAccountProfiles(t *testing.T) {
	hub := newFakeVPNServer(t, func(int) vpnhub.Status { return vpnhub.Status{Active: true} })
	api := &API{
		cfg: config.Config{
			VPNHubURL:          hub.server.URL,
			VPNHubControlToken: "0123456789abcdef0123456789abcdef",
		},
		vpnHub: vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef0123456789abcdef"}),
	}

	req := httptest.NewRequest(http.MethodGet, "/api/vpn/profiles", nil)
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, authContext{
		User: store.User{ID: "user-1234"},
	}))
	rec := httptest.NewRecorder()
	api.requireAuth(api.handleVPNProfiles)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := hub.playerID(); got != "user-1234" {
		t.Fatalf("hub player id = %q, want user-1234", got)
	}
	var profile vpnhub.PlayerProfile
	if err := json.NewDecoder(rec.Body).Decode(&profile); err != nil {
		t.Fatalf("decode profile: %v", err)
	}
	if profile.PlayerID != "user-1234" || profile.UDPAddress != "10.21.1.2" || profile.TCPAddress != "10.22.1.2" {
		t.Fatalf("profile = %+v", profile)
	}
	if profile.UDPConfig == "" || profile.TCPConfig == "" {
		t.Fatalf("profiles missing: %+v", profile)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
}

func TestHandleVPNProfilesRequiresAuthAndHub(t *testing.T) {
	hub := newFakeVPNServer(t, func(int) vpnhub.Status { return vpnhub.Status{Active: true} })
	api := &API{
		cfg: config.Config{
			VPNHubURL:          hub.server.URL,
			VPNHubControlToken: "0123456789abcdef0123456789abcdef",
		},
		vpnHub: vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef0123456789abcdef"}),
	}

	anon := httptest.NewRecorder()
	api.requireAuth(api.handleVPNProfiles)(anon, httptest.NewRequest(http.MethodGet, "/api/vpn/profiles", nil))
	if anon.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous status = %d", anon.Code)
	}

	disabled := &API{}
	req := httptest.NewRequest(http.MethodGet, "/api/vpn/profiles", nil)
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, authContext{
		User: store.User{ID: "user-1234"},
	}))
	rec := httptest.NewRecorder()
	disabled.requireAuth(disabled.handleVPNProfiles)(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("disabled hub status = %d", rec.Code)
	}
	if hub.playerID() != "" {
		t.Fatalf("unauthenticated request reached hub for %q", hub.playerID())
	}
}

func TestHandleAdminVPNProfileUsesSignedInAdmin(t *testing.T) {
	hub := newFakeVPNServer(t, func(int) vpnhub.Status { return vpnhub.Status{Active: true} })
	api := &API{
		cfg: config.Config{
			VPNHubURL:          hub.server.URL,
			VPNHubControlToken: "0123456789abcdef0123456789abcdef",
		},
		vpnHub: vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef0123456789abcdef"}),
	}

	req := httptest.NewRequest(http.MethodGet, "/api/admin/vpn/profile", nil)
	req = req.WithContext(context.WithValue(req.Context(), authContextKey{}, authContext{
		User: store.User{ID: "admin-actor", Role: "admin"},
	}))
	rec := httptest.NewRecorder()
	api.requireAdmin(api.handleAdminVPNProfile)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := hub.playerID(); got != "admin-actor" {
		t.Fatalf("hub player id = %q, want admin-actor", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
}

func TestHandleAdminVPNProfileRequiresAdmin(t *testing.T) {
	hub := newFakeVPNServer(t, func(int) vpnhub.Status { return vpnhub.Status{Active: true} })
	api := &API{
		cfg: config.Config{
			AdminToken:         "admin-shared-token",
			VPNHubURL:          hub.server.URL,
			VPNHubControlToken: "0123456789abcdef0123456789abcdef",
		},
		vpnHub: vpnhub.New(vpnhub.Options{BaseURL: hub.server.URL, Token: "0123456789abcdef0123456789abcdef"}),
	}

	anon := httptest.NewRecorder()
	api.requireAdmin(api.handleAdminVPNProfile)(anon, httptest.NewRequest(http.MethodGet, "/api/admin/vpn/profile", nil))
	if anon.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous status = %d", anon.Code)
	}

	memberReq := httptest.NewRequest(http.MethodGet, "/api/admin/vpn/profile", nil)
	memberReq = memberReq.WithContext(context.WithValue(memberReq.Context(), authContextKey{}, authContext{
		User: store.User{ID: "member-1", Role: "member"},
	}))
	member := httptest.NewRecorder()
	api.requireAdmin(api.handleAdminVPNProfile)(member, memberReq)
	if member.Code != http.StatusForbidden {
		t.Fatalf("member status = %d", member.Code)
	}
	if hub.playerID() != "" {
		t.Fatalf("rejected request reached hub for %q", hub.playerID())
	}
}
