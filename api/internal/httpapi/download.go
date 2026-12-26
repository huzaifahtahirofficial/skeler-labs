package httpapi

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"strconv"
	"strings"
	"time"
)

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
	switch plan {
	case "pro", "squad", "advance", "premium":
		return plan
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
