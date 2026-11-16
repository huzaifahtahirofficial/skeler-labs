package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// handleCommunity returns the dashboard card configuration. It is public
// because the Discord card is part of the dashboard shell, not an admin view.
func (a *API) handleCommunity(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	settings, err := a.store.CommunitySettings(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

func (a *API) handleAdminCommunity(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	settings, err := a.store.CommunitySettings(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

func (a *API) handleAdminCommunityUpdate(w http.ResponseWriter, r *http.Request) {
	var body store.CommunitySettings
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send the four community card fields.")
		return
	}

	body.DiscordURL = strings.TrimSpace(body.DiscordURL)
	body.DiscordLogo = strings.TrimSpace(body.DiscordLogo)
	body.InviteIcon = strings.TrimSpace(body.InviteIcon)
	body.InvitePopupIcon = strings.TrimSpace(body.InvitePopupIcon)

	if body.DiscordURL != "" && !isHTTPURL(body.DiscordURL) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_discord_url",
			"The Discord address must start with http:// or https://.")
		return
	}
	if !isThumbnailURL(body.DiscordLogo) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_discord_logo",
			"The Discord logo must be an http(s) link or a path beginning with /.")
		return
	}
	if !isThumbnailURL(body.InviteIcon) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_invite_icon",
			"The invite icon must be an http(s) link or a path beginning with /.")
		return
	}
	if !isThumbnailURL(body.InvitePopupIcon) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_invite_popup_icon",
			"The pop-up icon must be an http(s) link or a path beginning with /.")
		return
	}
	for _, value := range []string{body.DiscordURL, body.DiscordLogo, body.InviteIcon, body.InvitePopupIcon} {
		if len(value) > 500 {
			writeError(w, http.StatusUnprocessableEntity, "url_too_long", "Keep each link under 500 characters.")
			return
		}
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	saved, err := a.store.SaveCommunitySettings(ctx, body)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}
