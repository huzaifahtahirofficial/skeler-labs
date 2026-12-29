package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

var trustTiers = map[string]bool{"pro": true, "squad": true, "advance": true}

// handleTrustApply records a short application for a sponsored seat.
func (a *API) handleTrustApply(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to apply for a sponsored seat.")
		return
	}
	if user.EmailVerifiedAt == nil {
		writeError(w, http.StatusForbidden, "email_unverified",
			"Verify your email address before applying for a sponsored seat.")
		return
	}
	if ok, retry := a.limiter.allow("trust-apply:"+user.ID, 5, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many applications. Try again in a few minutes.")
		return
	}

	var body struct {
		FullName string `json:"fullName"`
		Country  string `json:"country"`
		Reason   string `json:"reason"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}
	body.FullName = strings.TrimSpace(body.FullName)
	body.Country = strings.TrimSpace(body.Country)
	body.Reason = strings.TrimSpace(body.Reason)
	switch {
	case len(body.FullName) < 2 || len(body.FullName) > 120:
		writeError(w, http.StatusUnprocessableEntity, "invalid_name", "Enter your full name (2-120 characters).")
		return
	case len(body.Country) < 2 || len(body.Country) > 80:
		writeError(w, http.StatusUnprocessableEntity, "invalid_country", "Enter your country (2-80 characters).")
		return
	case len(body.Reason) < 10 || len(body.Reason) > 1200:
		writeError(w, http.StatusUnprocessableEntity, "invalid_reason",
			"Tell us briefly why the seat matters to you (10-1200 characters).")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	app, err := a.store.CreateTrustApplication(ctx, user.ID, body.FullName, body.Country, body.Reason)
	if errors.Is(err, store.ErrTrustPending) {
		writeError(w, http.StatusConflict, "application_pending",
			"You already have a sponsored-seat application under review.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"application": app,
		"message":     "Application received. Approved seats are granted by an administrator.",
	})
}

// handleMyTrustApplication returns the account's newest application or null.
func (a *API) handleMyTrustApplication(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to view your application.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	app, err := a.store.UserTrustApplication(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"application": app})
}

/* ------------------------------------------------------------- admin: trust */

func (a *API) handleAdminTrustApplications(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.AdminTrustApplications(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) handleAdminApproveTrustApplication(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid application identifier.")
		return
	}
	var body struct {
		Tier   string `json:"tier"`
		Months int    `json:"months"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}
	body.Tier = strings.ToLower(strings.TrimSpace(body.Tier))
	if body.Tier == "" {
		body.Tier = "pro"
	}
	if !trustTiers[body.Tier] {
		writeError(w, http.StatusUnprocessableEntity, "invalid_tier", "Tier must be pro, squad or advance.")
		return
	}
	if body.Months == 0 {
		body.Months = 1
	}
	if body.Months < 1 || body.Months > 12 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_months", "Grant between 1 and 12 months.")
		return
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	app, err := a.store.ApproveTrustApplication(ctx, id, reviewer, body.Tier, body.Months)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This application has already been reviewed.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"application": app,
		"message":     "Sponsored seat approved and plan access granted.",
	})
}

func (a *API) handleAdminRejectTrustApplication(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid application identifier.")
		return
	}
	var body struct {
		Note string `json:"note"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with an optional note.")
		return
	}
	body.Note = strings.TrimSpace(body.Note)
	if len(body.Note) > 500 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_note", "Note must be 500 characters or fewer.")
		return
	}
	if body.Note == "" {
		body.Note = "The application could not be approved at this time."
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	app, err := a.store.RejectTrustApplication(ctx, id, reviewer, body.Note)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This application has already been reviewed.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"application": app, "message": "Application rejected."})
}
