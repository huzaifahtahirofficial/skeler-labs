package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// handleRateLab records or replaces the caller's score for one lab and returns
// the refreshed community average. Only signed-in operators rate; one row per
// account keeps the result honest and lets people change their mind.
func (a *API) handleRateLab(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}

	client := clientID(r)
	if client == "" {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to rate a lab.")
		return
	}

	var body struct {
		Stars int `json:"stars"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with a stars field.")
		return
	}
	if body.Stars < 1 || body.Stars > 5 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_rating", "Choose a rating from 1 to 5.")
		return
	}

	if ok, retry := a.limiter.allow("rate:"+client, 40, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many rating changes. Try again later.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	summary, err := a.store.RateLab(ctx, slug, client, body.Stars)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Lab not found.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}
