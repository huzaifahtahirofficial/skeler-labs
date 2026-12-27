package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"
)

const vpnProfileTimeout = 20 * time.Second

// handleVPNProfiles returns the signed-in account's persistent OpenVPN profiles.
// They are allocated once per account and stay valid across lab sessions, so a
// player imports them into OpenVPN Connect once and then starts any lab like on
// HackTheBox. The response carries private key material and is never logged.
func (a *API) handleVPNProfiles(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	if a.vpnHub == nil || !a.vpnHub.Enabled() || !a.cfg.VPNHubEnabled() {
		writeError(w, http.StatusServiceUnavailable, "vpn_hub_unavailable",
			"VPN access is not configured on this deployment yet.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), vpnProfileTimeout)
	defer cancel()
	profile, err := a.vpnHub.PlayerProfile(ctx, user.ID)
	if err != nil {
		slog.Error("player vpn profile", "user", user.ID, "err", err)
		writeError(w, http.StatusBadGateway, "vpn_profile_unavailable",
			"Could not prepare your VPN profiles. Try again in a moment.")
		return
	}
	writeJSON(w, http.StatusOK, profile)
}
