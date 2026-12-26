package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

type subscriptionStats struct {
	Active   int `json:"active"`
	Expired  int `json:"expired"`
	Expiring int `json:"expiring"`
}

// handleAdminSubscriptions lists accounts carrying a paid plan. Access is
// stored on the account itself, so this is a directory rather than a separate
// subscription ledger.
func (a *API) handleAdminSubscriptions(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	users, err := a.store.AdminUsers(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}

	now := time.Now().UTC()
	items := make([]store.AdminUser, 0, len(users))
	stats := subscriptionStats{}
	for _, user := range users {
		if user.Plan != "premium" && user.PlanTier == "free" {
			continue
		}
		items = append(items, user)
		if user.Tier(now) != "free" {
			stats.Active++
			expires := user.PlanExpiresAt
			if user.SubscriptionEndsAt != nil {
				expires = user.SubscriptionEndsAt
			}
			if expires != nil && expires.Before(now.AddDate(0, 0, 7)) {
				stats.Expiring++
			}
		} else {
			stats.Expired++
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"stats": stats,
	})
}

// handleAdminGrantSubscription gives an account paid access for N months.
func (a *API) handleAdminGrantSubscription(w http.ResponseWriter, r *http.Request) {
	var body struct {
		UserID string `json:"userId"`
		Months int    `json:"months"`
		Tier   string `json:"tier"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with userId, months and tier.")
		return
	}
	body.UserID = strings.TrimSpace(body.UserID)
	body.Tier = strings.ToLower(strings.TrimSpace(body.Tier))
	if !uuidPattern.MatchString(body.UserID) {
		writeError(w, http.StatusBadRequest, "invalid_user", "Choose an account to grant access.")
		return
	}
	if body.Months < 1 || body.Months > 24 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_months", "Grant between 1 and 24 months.")
		return
	}
	if body.Tier != "" && body.Tier != "pro" && body.Tier != "squad" && body.Tier != "advance" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_tier", "Choose the Pro, Squad or Advance Labs plan.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, err := a.store.GrantSubscription(ctx, body.UserID, body.Months, body.Tier)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Account not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

// handleAdminRevokeSubscription returns an account to the free plan.
func (a *API) handleAdminRevokeSubscription(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid account identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	user, err := a.store.RevokeSubscription(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Account not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}
