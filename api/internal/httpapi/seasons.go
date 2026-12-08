package httpapi

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// --------------------------------------------------------------------------
// seasons

func (a *API) handleSeasons(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	seasons, err := a.store.Seasons(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": seasons})
}

func (a *API) handleAdminSeasons(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	seasons, err := a.store.AdminSeasons(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": seasons})
}

type seasonPayload struct {
	Slug            string `json:"slug"`
	Name            string `json:"name"`
	Tagline         string `json:"tagline"`
	Thumbnail       string `json:"thumbnail"`
	StartsAt        string `json:"startsAt"`
	EndsAt          string `json:"endsAt"`
	EarlyAccessDays int    `json:"earlyAccessDays"`
	IsActive        bool   `json:"isActive"`
}

func (a *API) handleAdminCreateSeason(w http.ResponseWriter, r *http.Request) {
	payload, ok := decodeSeasonPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildSeasonInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_season", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	season, err := a.store.AdminCreateSeason(ctx, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, season)
}

func (a *API) handleAdminUpdateSeason(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid season identifier.")
		return
	}

	payload, ok := decodeSeasonPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildSeasonInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_season", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	season, err := a.store.AdminUpdateSeason(ctx, id, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, season)
}

func (a *API) handleAdminDeleteSeason(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid season identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.AdminDeleteSeason(ctx, id); err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func decodeSeasonPayload(w http.ResponseWriter, r *http.Request) (seasonPayload, bool) {
	var payload seasonPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return payload, false
	}
	return payload, true
}

func buildSeasonInput(p seasonPayload) (store.SeasonInput, string) {
	p.Slug = strings.ToLower(strings.TrimSpace(p.Slug))
	p.Name = strings.TrimSpace(p.Name)
	p.Tagline = strings.TrimSpace(p.Tagline)
	p.Thumbnail = strings.TrimSpace(p.Thumbnail)
	p.StartsAt = strings.TrimSpace(p.StartsAt)
	p.EndsAt = strings.TrimSpace(p.EndsAt)

	switch {
	case !slugPattern.MatchString(p.Slug):
		return store.SeasonInput{}, "Season slug must be 2–81 lowercase letters, digits or hyphens."
	case p.Name == "":
		return store.SeasonInput{}, "Season name is required."
	case len(p.Name) > 80:
		return store.SeasonInput{}, "Season name must be 80 characters or fewer."
	case len(p.Tagline) > 240:
		return store.SeasonInput{}, "Tagline must be 240 characters or fewer."
	case len(p.Thumbnail) > 2048:
		return store.SeasonInput{}, "Thumbnail URL must be 2048 characters or fewer."
	case p.Thumbnail != "" && !isThumbnailURL(p.Thumbnail):
		return store.SeasonInput{}, "Thumbnail must be an http(s) URL or a site path starting with /."
	case p.EarlyAccessDays < 0 || p.EarlyAccessDays > 60:
		return store.SeasonInput{}, "Early access must be between 0 and 60 days."
	}

	starts, msg := parseSeasonTime(p.StartsAt, false)
	if msg != "" {
		return store.SeasonInput{}, "Start: " + msg
	}
	ends, msg := parseSeasonTime(p.EndsAt, true)
	if msg != "" {
		return store.SeasonInput{}, "End: " + msg
	}
	if starts != nil && ends != nil && ends.Before(*starts) {
		return store.SeasonInput{}, "The season cannot end before it starts."
	}

	return store.SeasonInput{
		Slug:            p.Slug,
		Name:            p.Name,
		Tagline:         p.Tagline,
		Thumbnail:       p.Thumbnail,
		StartsAt:        starts,
		EndsAt:          ends,
		EarlyAccessDays: p.EarlyAccessDays,
		IsActive:        p.IsActive,
	}, ""
}

// parseSeasonTime accepts RFC3339 timestamps and plain YYYY-MM-DD dates. A
// plain end date covers the whole day so "ends 2026-12-31" includes it.
func parseSeasonTime(raw string, endOfDay bool) (*time.Time, string) {
	if raw == "" {
		return nil, ""
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		utc := t.UTC()
		return &utc, ""
	}
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		utc := t.UTC()
		if endOfDay {
			utc = utc.Add(24*time.Hour - time.Second)
		}
		return &utc, ""
	}
	return nil, "use YYYY-MM-DD or an RFC3339 timestamp."
}

// --------------------------------------------------------------------------
// download tickets
//
// Download links are plain browser navigations, so they cannot carry an
// Authorization header. Locked and early labs therefore hand out a short-lived
// signed ticket. It binds the artifact to one slug, one client id and the
// plan/admin snapshot the ticket was issued under: without that snapshot the
// download handler would re-evaluate the navigation as anonymous and lock
// premium subscribers out of their own lab.

const downloadTicketTTL = 5 * time.Minute

type downloadClaim struct {
	Slug     string
	ClientID string
	Plan     string
	Admin    bool
	Expires  time.Time
}

func newTicketKey() []byte {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand should never fail. Fall back to a per-process value so a
		// download gate cannot silently disappear.
		return []byte(strconv.FormatInt(time.Now().UnixNano(), 10))
	}
	return buf
}

func (a *API) signDownloadTicket(slug, clientID, plan string, admin bool, expires time.Time) string {
	adminFlag := "0"
	if admin {
		adminFlag = "1"
	}
	payload := strings.Join([]string{
		slug,
		clientID,
		normalizeTicketPlan(plan),
		adminFlag,
		strconv.FormatInt(expires.Unix(), 10),
	}, "|")
	mac := hmac.New(sha256.New, a.ticketKey)
	_, _ = mac.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." +
		base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a *API) readDownloadTicket(slug, ticket string) (downloadClaim, bool) {
	parts := strings.Split(ticket, ".")
	if len(parts) != 2 {
		return downloadClaim{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return downloadClaim{}, false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return downloadClaim{}, false
	}
	mac := hmac.New(sha256.New, a.ticketKey)
	_, _ = mac.Write(raw)
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return downloadClaim{}, false
	}

	fields := strings.Split(string(raw), "|")
	if len(fields) != 5 || fields[0] != slug {
		return downloadClaim{}, false
	}
	expires, err := strconv.ParseInt(fields[4], 10, 64)
	if err != nil || time.Now().Unix() > expires {
		return downloadClaim{}, false
	}
	return downloadClaim{
		Slug:     fields[0],
		ClientID: fields[1],
		Plan:     normalizeTicketPlan(fields[2]),
		Admin:    fields[3] == "1",
		Expires:  time.Unix(expires, 0).UTC(),
	}, true
}

func normalizeTicketPlan(plan string) string {
	if plan == "premium" {
		return "premium"
	}
	return "free"
}

func (a *API) handleDownloadTicket(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to download this lab.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	lab, err := a.store.GetLab(ctx, slug, user.ClientID, user.Role == "admin")
	if err != nil {
		a.fail(w, err)
		return
	}
	now := time.Now().UTC()
	lab.ApplyAccess(now, planFor(user, now), user.Role == "admin")
	if lab.LabType != "download" || lab.Download == nil {
		writeError(w, http.StatusBadRequest, "not_downloadable", "This lab is not distributed as a download.")
		return
	}
	if lab.Access == nil || lab.Access.State != "open" {
		writeError(w, http.StatusForbidden, "lab_locked", "This download is not available on your current plan.")
		return
	}

	ticket := a.signDownloadTicket(slug, user.ClientID, planFor(user, now), user.Role == "admin", now.Add(downloadTicketTTL))
	writeJSON(w, http.StatusOK, map[string]any{
		"url":       "/api/labs/" + slug + "/download?ticket=" + ticket,
		"expiresAt": now.Add(downloadTicketTTL),
	})
}
