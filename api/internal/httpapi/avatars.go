package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

type avatarPayload struct {
	Slug      string `json:"slug"`
	Name      string `json:"name"`
	ImageURL  string `json:"imageUrl"`
	SortOrder int    `json:"sortOrder"`
	IsActive  bool   `json:"isActive"`
}

// handleAvatars lists the active portrait library for players.
func (a *API) handleAvatars(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	options, err := a.store.Avatars(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": options})
}

// handleUpdateAvatar points the signed-in account at a library option. An
// empty avatarId clears the choice.
func (a *API) handleUpdateAvatar(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}

	var body struct {
		AvatarID string `json:"avatarId"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	body.AvatarID = strings.TrimSpace(body.AvatarID)
	if body.AvatarID != "" && !uuidPattern.MatchString(body.AvatarID) {
		writeError(w, http.StatusBadRequest, "invalid_avatar", "That avatar id is not valid.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	updated, err := a.store.SetUserAvatar(ctx, user.ID, body.AvatarID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "avatar_not_found",
				"That avatar is no longer available. Pick another from the library.")
			return
		}
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (a *API) handleAdminAvatars(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	options, err := a.store.AdminAvatars(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": options})
}

func (a *API) handleAdminCreateAvatar(w http.ResponseWriter, r *http.Request) {
	in, msg := readAvatarPayload(w, r)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_avatar", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	option, err := a.store.AdminCreateAvatar(ctx, in)
	if err != nil {
		a.avatarFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, option)
}

func (a *API) handleAdminUpdateAvatar(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid avatar id.")
		return
	}
	in, msg := readAvatarPayload(w, r)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_avatar", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	option, err := a.store.AdminUpdateAvatar(ctx, id, in)
	if err != nil {
		a.avatarFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, option)
}

func (a *API) handleAdminDeleteAvatar(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid avatar id.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.AdminDeleteAvatar(ctx, id); err != nil {
		a.avatarFail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) avatarFail(w http.ResponseWriter, err error) {
	if errors.Is(err, store.ErrAvatarSlugTaken) {
		writeError(w, http.StatusConflict, "slug_taken", "Another avatar already uses that slug.")
		return
	}
	a.fail(w, err)
}

func readAvatarPayload(w http.ResponseWriter, r *http.Request) (store.AvatarInput, string) {
	var p avatarPayload
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&p); err != nil {
		return store.AvatarInput{}, "Could not read the avatar payload."
	}
	p.Slug = strings.ToLower(strings.TrimSpace(p.Slug))
	p.Name = strings.TrimSpace(p.Name)
	p.ImageURL = strings.TrimSpace(p.ImageURL)

	switch {
	case !slugPattern.MatchString(p.Slug):
		return store.AvatarInput{}, "Slug must be lowercase letters, digits or dashes (2–81 characters)."
	case p.Name == "":
		return store.AvatarInput{}, "Give the avatar a display name."
	case len(p.Name) > 60:
		return store.AvatarInput{}, "Avatar names must be 60 characters or fewer."
	case p.ImageURL == "":
		return store.AvatarInput{}, "An image URL is required."
	case len(p.ImageURL) > 500:
		return store.AvatarInput{}, "Image URLs must be 500 characters or fewer."
	case !isThumbnailURL(p.ImageURL):
		return store.AvatarInput{}, "Use an http(s) image URL or a site-relative path such as /assets/img/avatars/split-skull.webp."
	case p.SortOrder < 0 || p.SortOrder > 1000:
		return store.AvatarInput{}, "Sort order must be between 0 and 1000."
	}
	return store.AvatarInput{
		Slug:      p.Slug,
		Name:      p.Name,
		ImageURL:  p.ImageURL,
		SortOrder: p.SortOrder,
		IsActive:  p.IsActive,
	}, ""
}
