package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
)

type adminSettingsPayload struct {
	FlyConfigured             bool   `json:"flyConfigured"`
	FreePoolSlots             int    `json:"freePoolSlots"`
	FreeLiveSessions          int    `json:"freeLiveSessions"`
	FreePoolUsedSeconds       int    `json:"freePoolUsedSeconds"`
	FreePoolMonthlySeconds    int    `json:"freePoolMonthlySeconds"`
	FreePoolBudgetReached     bool   `json:"freePoolBudgetReached"`
	FlyPaidConfigured         bool   `json:"flyPaidConfigured"`
	PaidPoolSlots             int    `json:"paidPoolSlots"`
	PaidMaxConcurrentSessions int    `json:"paidMaxConcurrentSessions"`
	PaidLiveSessions          int    `json:"paidLiveSessions"`
	PaidPoolUsedSeconds       int    `json:"paidPoolUsedSeconds"`
	PaidPoolMonthlySeconds    int    `json:"paidPoolMonthlySeconds"`
	PaidPoolBudgetReached     bool   `json:"paidPoolBudgetReached"`
	EventOverrideActive       bool   `json:"eventOverrideActive"`
	EventOverrideUntil        string `json:"eventOverrideUntil,omitempty"`
	EventOverrideMaxMinutes   int    `json:"eventOverrideMaxMinutes"`
	ServerTime                string `json:"serverTime"`
}

type eventOverrideRequest struct {
	Minutes int `json:"minutes"`
}

// settingsPayload reports whether each Fly pool is live and the configured
// guards. Free accounts route to the personal free pool only for browser Web
// labs; VPN labs stay on the SkelerSecurity paid pool, with an auto-expiring
// event override that can temporarily route free accounts there.
func (a *API) settingsPayload() adminSettingsPayload {
	return adminSettingsPayload{
		FlyConfigured:             a.cfg.FlyLabsEnabled(),
		FreePoolSlots:             len(a.cfg.FlyLabSlots),
		FreePoolMonthlySeconds:    a.cfg.FreePoolMonthlyPoolSeconds(),
		FlyPaidConfigured:         a.cfg.FlyPaidLabsEnabled(),
		PaidPoolSlots:             len(a.cfg.FlyPaidLabSlots),
		PaidMaxConcurrentSessions: a.cfg.PaidConcurrencyCap(),
		PaidPoolMonthlySeconds:    a.cfg.PaidPoolMonthlyPoolSeconds(),
		EventOverrideMaxMinutes:   int(a.cfg.EventOverrideMaxDuration() / time.Minute),
	}
}

func (a *API) adminSettings(ctx context.Context) adminSettingsPayload {
	payload := a.settingsPayload()
	now := time.Now().UTC()
	payload.ServerTime = now.Format(time.RFC3339)
	if a.store == nil {
		return payload
	}
	if used, err := a.store.FreePoolMonthSeconds(ctx); err != nil {
		slog.Error("read free pool monthly usage", "err", err)
	} else {
		payload.FreePoolUsedSeconds = used
		payload.FreePoolBudgetReached = used >= payload.FreePoolMonthlySeconds
	}
	if live, err := a.store.LiveLabSessionCount(ctx, config.ProviderFly); err != nil {
		slog.Error("read free pool live sessions", "err", err)
	} else {
		payload.FreeLiveSessions = live
	}
	used, err := a.store.PaidPoolMonthSeconds(ctx)
	if err != nil {
		slog.Error("read paid pool monthly usage", "err", err)
	} else {
		payload.PaidPoolUsedSeconds = used
		payload.PaidPoolBudgetReached = used >= payload.PaidPoolMonthlySeconds
	}
	live, err := a.store.LiveLabSessionCount(ctx, config.ProviderFlyPaid)
	if err != nil {
		slog.Error("read paid pool live sessions", "err", err)
	} else {
		payload.PaidLiveSessions = live
	}
	until, err := a.store.EventPaidOverrideUntil(ctx)
	if err != nil {
		slog.Error("read event paid override", "err", err)
	} else if until.After(now) {
		payload.EventOverrideActive = true
		payload.EventOverrideUntil = until.Format(time.RFC3339)
	}
	return payload
}

// handleAdminSettings returns the lab hosting status, paid-pool budget usage
// and any active event override.
func (a *API) handleAdminSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.adminSettings(r.Context()))
}

// handleAdminEventOverride starts or clears the temporary event window that
// routes free accounts to the paid Fly pool. Body: {"minutes": N}; N=0 clears
// the override immediately. The override always carries an expiry so a demo
// cannot silently leave free usage on SkelerSecurity billing.
func (a *API) handleAdminEventOverride(w http.ResponseWriter, r *http.Request) {
	if !a.cfg.FlyPaidLabsEnabled() {
		writeError(w, http.StatusConflict, "paid_pool_unavailable",
			"Paid lab hosting is not configured, so an event override would have no effect.")
		return
	}
	if a.store == nil {
		writeError(w, http.StatusInternalServerError, "internal_error", "Hosting settings are unavailable.")
		return
	}
	var body eventOverrideRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "Send {\"minutes\": N} to set the event override.")
		return
	}
	if body.Minutes < 0 {
		writeError(w, http.StatusBadRequest, "invalid_minutes", "Event override minutes cannot be negative.")
		return
	}
	now := time.Now().UTC()
	until := time.Time{}
	if body.Minutes > 0 {
		maxDuration := a.cfg.EventOverrideMaxDuration()
		if time.Duration(body.Minutes)*time.Minute > maxDuration {
			writeError(w, http.StatusBadRequest, "override_too_long", fmt.Sprintf(
				"Event override can run for at most %d minutes.", int(maxDuration/time.Minute)))
			return
		}
		until = now.Add(time.Duration(body.Minutes) * time.Minute)
	}
	if err := a.store.SetEventPaidOverrideUntil(r.Context(), until); err != nil {
		slog.Error("set event paid override", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not update the event override.")
		return
	}
	actor := "admin-token"
	if user := userFrom(r); user != nil {
		actor = user.ID
	}
	if until.IsZero() {
		slog.Warn("event paid override cleared", "actor", actor)
	} else {
		slog.Warn("event paid override enabled", "actor", actor,
			"until", until.Format(time.RFC3339), "minutes", body.Minutes)
	}
	writeJSON(w, http.StatusOK, a.adminSettings(r.Context()))
}
