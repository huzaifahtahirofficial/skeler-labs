package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// handleMonths lists the calendar chapters used by the catalog month filter.
func (a *API) handleMonths(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	months, err := a.store.Months(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": months})
}

// handleRoadmap returns every published machine in drop order, including
// scheduled ones, with viewer-specific access. The client groups them into
// calendar-month chapters.
func (a *API) handleRoadmap(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	plan, admin := viewerAccess(r)
	labs, err := a.store.Roadmap(ctx, clientID(r), plan, admin)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": labs})
}

// handlePublicProfile serves the signed-out shareable profile at /u/{handle}.
func (a *API) handlePublicProfile(w http.ResponseWriter, r *http.Request) {
	handle := strings.TrimSpace(r.PathValue("handle"))
	if !handlePattern.MatchString(handle) {
		writeError(w, http.StatusNotFound, "not_found", "No operator goes by that handle.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	profile, err := a.store.PublicProfileByHandle(ctx, handle)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "No operator goes by that handle.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, profile)
}
