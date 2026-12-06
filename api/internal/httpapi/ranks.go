package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// handleRanks lists the whole ladder in order, including each rank's level
// milestones and its icon artwork. The same payload backs the public ladder
// and the admin Ranks tab.
func (a *API) handleRanks(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.RankIcons(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) handleAdminSetRankIcon(w http.ResponseWriter, r *http.Request) {
	rank := r.PathValue("rank")
	if _, ok := store.CanonicalRank(rank); !ok {
		writeError(w, http.StatusNotFound, "unknown_rank", "That rank is not on the ladder.")
		return
	}

	var body struct {
		IconURL string `json:"iconUrl"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_rank_icon", "Could not read the rank payload.")
		return
	}
	iconURL := strings.TrimSpace(body.IconURL)

	switch {
	case iconURL == "":
		writeError(w, http.StatusUnprocessableEntity, "invalid_rank_icon",
			"An image URL is required. Use clear to remove an icon.")
		return
	case len(iconURL) > 500:
		writeError(w, http.StatusUnprocessableEntity, "invalid_rank_icon",
			"Image URLs must be 500 characters or fewer.")
		return
	case !isThumbnailURL(iconURL):
		writeError(w, http.StatusUnprocessableEntity, "invalid_rank_icon",
			"Use an http(s) image URL or a site-relative path such as /assets/img/ranks/ghost.webp.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	item, err := a.store.SetRankIcon(ctx, rank, iconURL)
	if err != nil {
		if errors.Is(err, store.ErrUnknownRank) {
			writeError(w, http.StatusNotFound, "unknown_rank", "That rank is not on the ladder.")
			return
		}
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (a *API) handleAdminClearRankIcon(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.ClearRankIcon(ctx, r.PathValue("rank")); err != nil {
		if errors.Is(err, store.ErrUnknownRank) {
			writeError(w, http.StatusNotFound, "unknown_rank", "That rank is not on the ladder.")
			return
		}
		a.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
