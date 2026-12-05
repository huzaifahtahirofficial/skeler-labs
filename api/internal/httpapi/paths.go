package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

type collectionPayload struct {
	Slug        string   `json:"slug"`
	Title       string   `json:"title"`
	Tagline     string   `json:"tagline"`
	Description string   `json:"description"`
	Difficulty  string   `json:"difficulty"`
	Image       string   `json:"image"`
	Icon        string   `json:"icon"`
	Accent      string   `json:"accent"`
	SortOrder   int      `json:"sortOrder"`
	LabIDs      []string `json:"labIds"`
}

type recommendedPayload struct {
	Position *int   `json:"position"`
	LabSlug  string `json:"labSlug"`
	Eyebrow  string `json:"eyebrow"`
	Title    string `json:"title"`
	Body     string `json:"body"`
	ImageURL string `json:"imageUrl"`
	ImageAlt string `json:"imageAlt"`
	CTALabel string `json:"ctaLabel"`
	IsActive *bool  `json:"isActive"`
}

/* ------------------------------------------------------------- public slider */

// handleRecommended is the dashboard carousel. Only active slides whose lab is
// still in the catalog are returned.
func (a *API) handleRecommended(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	slides, err := a.store.RecommendedSlides(ctx, false)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": slides, "total": len(slides)})
}

/* ------------------------------------------------- public reactions */

// Likes and enrollment are collection reactions, so tracks and paths share the
// same handlers with the kind fixed by the route.
func (a *API) handleLikeTrack(w http.ResponseWriter, r *http.Request) {
	a.toggleCollectionLike(w, r, store.TrackCollection)
}

func (a *API) handleLikePath(w http.ResponseWriter, r *http.Request) {
	a.toggleCollectionLike(w, r, store.PathCollection)
}

func (a *API) handleEnrollTrack(w http.ResponseWriter, r *http.Request) {
	a.toggleCollectionEnrollment(w, r, store.TrackCollection)
}

func (a *API) handleEnrollPath(w http.ResponseWriter, r *http.Request) {
	a.toggleCollectionEnrollment(w, r, store.PathCollection)
}

func (a *API) toggleCollectionLike(w http.ResponseWriter, r *http.Request, kind store.CollectionKind) {
	client := clientID(r)
	if client == "" {
		writeError(w, http.StatusUnauthorized, "unauthorized",
			"Enable browser storage or sign in to like a module.")
		return
	}
	slug, ok := a.reactionSlug(w, r)
	if !ok {
		return
	}
	if ok, retry := a.limiter.allow("like:"+client, 120, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many reactions. Try again later.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	likes, liked, err := a.store.ToggleCollectionLike(ctx, kind, slug, client)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "That collection no longer exists.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"likes": likes, "liked": liked})
}

func (a *API) toggleCollectionEnrollment(w http.ResponseWriter, r *http.Request, kind store.CollectionKind) {
	client := clientID(r)
	if client == "" {
		writeError(w, http.StatusUnauthorized, "unauthorized",
			"Enable browser storage or sign in to enroll in a module.")
		return
	}
	slug, ok := a.reactionSlug(w, r)
	if !ok {
		return
	}
	if ok, retry := a.limiter.allow("enroll:"+client, 60, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many enrollment changes. Try again later.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	enrolled, err := a.store.ToggleCollectionEnrollment(ctx, kind, slug, client)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "That collection no longer exists.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"enrolled": enrolled})
}

func (a *API) reactionSlug(w http.ResponseWriter, r *http.Request) (string, bool) {
	slug := strings.TrimSpace(r.PathValue("slug"))
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid collection slug.")
		return "", false
	}
	return slug, true
}

/* ------------------------------------------------------------ admin: tracks */

func (a *API) handleAdminTracks(w http.ResponseWriter, r *http.Request) {
	a.adminCollections(w, r, store.TrackCollection)
}

func (a *API) handleAdminCreateTrack(w http.ResponseWriter, r *http.Request) {
	a.adminCreateCollection(w, r, store.TrackCollection, "layers")
}

func (a *API) handleAdminUpdateTrack(w http.ResponseWriter, r *http.Request) {
	a.adminUpdateCollection(w, r, store.TrackCollection, "layers")
}

func (a *API) handleAdminDeleteTrack(w http.ResponseWriter, r *http.Request) {
	a.adminDeleteCollection(w, r, store.TrackCollection)
}

/* ------------------------------------------------------------- admin: paths */

func (a *API) handleAdminPaths(w http.ResponseWriter, r *http.Request) {
	a.adminCollections(w, r, store.PathCollection)
}

func (a *API) handleAdminCreatePath(w http.ResponseWriter, r *http.Request) {
	a.adminCreateCollection(w, r, store.PathCollection, "route")
}

func (a *API) handleAdminUpdatePath(w http.ResponseWriter, r *http.Request) {
	a.adminUpdateCollection(w, r, store.PathCollection, "route")
}

func (a *API) handleAdminDeletePath(w http.ResponseWriter, r *http.Request) {
	a.adminDeleteCollection(w, r, store.PathCollection)
}

func (a *API) adminCollections(w http.ResponseWriter, r *http.Request, kind store.CollectionKind) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.AdminCollections(ctx, kind)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) adminCreateCollection(w http.ResponseWriter, r *http.Request, kind store.CollectionKind, defaultIcon string) {
	payload, ok := decodeCollectionPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildCollectionInput(payload, defaultIcon)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_collection", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	item, err := a.store.AdminCreateCollection(ctx, kind, input)
	if err != nil {
		a.collectionFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (a *API) adminUpdateCollection(w http.ResponseWriter, r *http.Request, kind store.CollectionKind, defaultIcon string) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	payload, ok := decodeCollectionPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildCollectionInput(payload, defaultIcon)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_collection", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	item, err := a.store.AdminUpdateCollection(ctx, kind, id, input)
	if err != nil {
		a.collectionFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (a *API) adminDeleteCollection(w http.ResponseWriter, r *http.Request, kind store.CollectionKind) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.AdminDeleteCollection(ctx, kind, id); err != nil {
		a.collectionFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) collectionFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "That collection no longer exists.")
	case errors.Is(err, store.ErrInvalidCollectionLab):
		writeError(w, http.StatusUnprocessableEntity, "invalid_lab",
			"One of the selected labs no longer exists.")
	default:
		a.adminFail(w, err)
	}
}

/* ------------------------------------------------------ admin: slider slides */

func (a *API) handleAdminRecommended(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	slides, err := a.store.RecommendedSlides(ctx, true)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": slides, "total": len(slides)})
}

func (a *API) handleAdminCreateRecommended(w http.ResponseWriter, r *http.Request) {
	payload, ok := decodeRecommendedPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildRecommendedInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_slide", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if msg := a.checkSlideLab(ctx, input.LabSlug); msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_lab", msg)
		return
	}
	slide, err := a.store.CreateRecommendedSlide(ctx, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, slide)
}

func (a *API) handleAdminUpdateRecommended(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid slide identifier.")
		return
	}
	payload, ok := decodeRecommendedPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildRecommendedInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_slide", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if msg := a.checkSlideLab(ctx, input.LabSlug); msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_lab", msg)
		return
	}
	slide, err := a.store.UpdateRecommendedSlide(ctx, id, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, slide)
}

func (a *API) handleAdminDeleteRecommended(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid slide identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.DeleteRecommendedSlide(ctx, id); err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) checkSlideLab(ctx context.Context, slug string) string {
	if slug == "" {
		return ""
	}
	exists, err := a.store.LabSlugExists(ctx, slug)
	if err != nil {
		return "The lab link could not be checked. Try again."
	}
	if !exists {
		return "That lab slug is not in the catalog."
	}
	return ""
}

/* ---------------------------------------------------------------- validation */

func decodeCollectionPayload(w http.ResponseWriter, r *http.Request) (collectionPayload, bool) {
	var payload collectionPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return payload, false
	}
	return payload, true
}

func buildCollectionInput(p collectionPayload, defaultIcon string) (store.AdminCollectionInput, string) {
	p.Slug = strings.ToLower(strings.TrimSpace(p.Slug))
	p.Title = strings.TrimSpace(p.Title)
	p.Tagline = strings.TrimSpace(p.Tagline)
	p.Description = strings.TrimSpace(p.Description)
	p.Difficulty = strings.ToLower(strings.TrimSpace(p.Difficulty))
	p.Image = strings.TrimSpace(p.Image)
	p.Icon = strings.TrimSpace(p.Icon)
	p.Accent = strings.ToLower(strings.TrimSpace(p.Accent))
	if p.Icon == "" {
		p.Icon = defaultIcon
	}
	if p.Accent == "" {
		p.Accent = "blood"
	}

	switch {
	case !slugPattern.MatchString(p.Slug):
		return store.AdminCollectionInput{}, "Slug must be lowercase letters, numbers and dashes."
	case p.Title == "":
		return store.AdminCollectionInput{}, "A title is required."
	case len(p.Title) > 120:
		return store.AdminCollectionInput{}, "Titles are limited to 120 characters."
	case len(p.Tagline) > 200:
		return store.AdminCollectionInput{}, "Taglines are limited to 200 characters."
	case len(p.Description) > 2000:
		return store.AdminCollectionInput{}, "Descriptions are limited to 2000 characters."
	case p.Difficulty != "easy" && p.Difficulty != "medium" && p.Difficulty != "hard":
		return store.AdminCollectionInput{}, "Difficulty must be easy, medium or hard."
	case len(p.Image) > 2048:
		return store.AdminCollectionInput{}, "The image URL is too long."
	case p.Image != "" && !isThumbnailURL(p.Image):
		return store.AdminCollectionInput{}, "Image must be an http(s) URL or a site path starting with /."
	case len(p.Icon) > 40:
		return store.AdminCollectionInput{}, "Icon names are limited to 40 characters."
	case p.Accent != "blood" && p.Accent != "amber" && p.Accent != "bone":
		return store.AdminCollectionInput{}, "Accent must be blood, amber or bone."
	case p.SortOrder < 0 || p.SortOrder > 10000:
		return store.AdminCollectionInput{}, "Order must be between 0 and 10000."
	case len(p.LabIDs) > 60:
		return store.AdminCollectionInput{}, "A collection can hold at most 60 labs."
	}
	for _, labID := range p.LabIDs {
		if !uuidPattern.MatchString(strings.TrimSpace(labID)) {
			return store.AdminCollectionInput{}, "One of the selected lab identifiers is invalid."
		}
	}

	return store.AdminCollectionInput{
		Slug:        p.Slug,
		Title:       p.Title,
		Tagline:     p.Tagline,
		Description: p.Description,
		Difficulty:  p.Difficulty,
		Image:       p.Image,
		Icon:        p.Icon,
		Accent:      p.Accent,
		SortOrder:   p.SortOrder,
		LabIDs:      p.LabIDs,
	}, ""
}

func decodeRecommendedPayload(w http.ResponseWriter, r *http.Request) (recommendedPayload, bool) {
	var payload recommendedPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return payload, false
	}
	return payload, true
}

func buildRecommendedInput(p recommendedPayload) (store.RecommendedSlideInput, string) {
	p.LabSlug = strings.ToLower(strings.TrimSpace(p.LabSlug))
	p.Eyebrow = strings.TrimSpace(p.Eyebrow)
	p.Title = strings.TrimSpace(p.Title)
	p.Body = strings.TrimSpace(p.Body)
	p.ImageURL = strings.TrimSpace(p.ImageURL)
	p.ImageAlt = strings.TrimSpace(p.ImageAlt)
	p.CTALabel = strings.TrimSpace(p.CTALabel)

	switch {
	case p.Title == "":
		return store.RecommendedSlideInput{}, "A slide needs a title."
	case len(p.Title) > 120:
		return store.RecommendedSlideInput{}, "Titles are limited to 120 characters."
	case len(p.Body) > 400:
		return store.RecommendedSlideInput{}, "Slide copy is limited to 400 characters."
	case len(p.Eyebrow) > 60:
		return store.RecommendedSlideInput{}, "The eyebrow is limited to 60 characters."
	case len(p.ImageURL) > 2048:
		return store.RecommendedSlideInput{}, "The image URL is too long."
	case p.ImageURL != "" && !isThumbnailURL(p.ImageURL):
		return store.RecommendedSlideInput{}, "Image must be an http(s) URL or a site path starting with /."
	case len(p.ImageAlt) > 200:
		return store.RecommendedSlideInput{}, "Alt text is limited to 200 characters."
	case len(p.CTALabel) > 40:
		return store.RecommendedSlideInput{}, "The button label is limited to 40 characters."
	case p.LabSlug != "" && !slugPattern.MatchString(p.LabSlug):
		return store.RecommendedSlideInput{}, "The lab slug must be lowercase letters, numbers and dashes."
	case p.Position != nil && (*p.Position < 0 || *p.Position > 10000):
		return store.RecommendedSlideInput{}, "Order must be between 0 and 10000."
	}

	active := true
	if p.IsActive != nil {
		active = *p.IsActive
	}

	return store.RecommendedSlideInput{
		Position: p.Position,
		LabSlug:  p.LabSlug,
		Eyebrow:  p.Eyebrow,
		Title:    p.Title,
		Body:     p.Body,
		ImageURL: p.ImageURL,
		ImageAlt: p.ImageAlt,
		CTALabel: p.CTALabel,
		IsActive: active,
	}, ""
}
