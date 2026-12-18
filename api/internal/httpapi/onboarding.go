package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

type onboardingPayload struct {
	Position *int   `json:"position"`
	Title    string `json:"title"`
	Body     string `json:"body"`
	ImageURL string `json:"imageUrl"`
	ImageAlt string `json:"imageAlt"`
	CTALabel string `json:"ctaLabel"`
	CTAURL   string `json:"ctaUrl"`
	IsActive *bool  `json:"isActive"`
}

type onboardingMovePayload struct {
	Direction string `json:"direction"`
}

// handleOnboarding is the public deck. It returns active cards only, in the
// order an administrator arranged them.
func (a *API) handleOnboarding(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	cards, err := a.store.OnboardingCards(ctx, false)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": cards,
		"total": len(cards),
	})
}

func (a *API) handleAdminOnboarding(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	cards, err := a.store.OnboardingCards(ctx, true)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": cards,
		"total": len(cards),
	})
}

func (a *API) handleAdminCreateOnboarding(w http.ResponseWriter, r *http.Request) {
	payload, ok := decodeOnboardingPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildOnboardingInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_card", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	card, err := a.store.CreateOnboardingCard(ctx, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, card)
}

func (a *API) handleAdminUpdateOnboarding(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid card identifier.")
		return
	}
	payload, ok := decodeOnboardingPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildOnboardingInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_card", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	card, err := a.store.UpdateOnboardingCard(ctx, id, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, card)
}

func (a *API) handleAdminDeleteOnboarding(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid card identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.DeleteOnboardingCard(ctx, id); err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) handleAdminMoveOnboarding(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid card identifier.")
		return
	}

	var payload onboardingMovePayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send {direction: \"up\"|\"down\"}.")
		return
	}
	payload.Direction = strings.ToLower(strings.TrimSpace(payload.Direction))
	if payload.Direction != "up" && payload.Direction != "down" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_direction", "Direction must be up or down.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.MoveOnboardingCard(ctx, id, payload.Direction); err != nil {
		if errors.Is(err, store.ErrOnboardingEdge) {
			writeError(w, http.StatusUnprocessableEntity, "at_edge",
				"That card is already at the edge of the deck.")
			return
		}
		a.adminFail(w, err)
		return
	}
	cards, err := a.store.OnboardingCards(ctx, true)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": cards, "total": len(cards)})
}

func decodeOnboardingPayload(w http.ResponseWriter, r *http.Request) (onboardingPayload, bool) {
	var payload onboardingPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return payload, false
	}
	return payload, true
}

func buildOnboardingInput(p onboardingPayload) (store.OnboardingInput, string) {
	p.Title = strings.TrimSpace(p.Title)
	p.Body = strings.TrimSpace(p.Body)
	p.ImageURL = strings.TrimSpace(p.ImageURL)
	p.ImageAlt = strings.TrimSpace(p.ImageAlt)
	p.CTALabel = strings.TrimSpace(p.CTALabel)
	p.CTAURL = strings.TrimSpace(p.CTAURL)

	switch {
	case p.Title == "":
		return store.OnboardingInput{}, "A card needs a title."
	case len(p.Title) > 140:
		return store.OnboardingInput{}, "Titles are limited to 140 characters."
	case len(p.Body) > 8000:
		return store.OnboardingInput{}, "Card text is limited to 8000 characters."
	case len(p.ImageURL) > 2048:
		return store.OnboardingInput{}, "The image URL is too long."
	case p.ImageURL != "" && !isThumbnailURL(p.ImageURL):
		return store.OnboardingInput{}, "Image must be an http(s) URL or a site path starting with /."
	case len(p.ImageAlt) > 200:
		return store.OnboardingInput{}, "Alt text is limited to 200 characters."
	case len(p.CTALabel) > 40:
		return store.OnboardingInput{}, "The button label is limited to 40 characters."
	case len(p.CTAURL) > 1024:
		return store.OnboardingInput{}, "The button link is too long."
	case p.CTAURL != "" && !isThumbnailURL(p.CTAURL):
		return store.OnboardingInput{}, "Button links must be an http(s) URL or a site path starting with /."
	case (p.CTALabel == "") != (p.CTAURL == ""):
		return store.OnboardingInput{}, "A call to action needs both a label and a link."
	case p.Position != nil && (*p.Position < 0 || *p.Position > 10000):
		return store.OnboardingInput{}, "Order must be between 0 and 10000."
	}

	active := true
	if p.IsActive != nil {
		active = *p.IsActive
	}

	return store.OnboardingInput{
		Position: p.Position,
		Title:    p.Title,
		Body:     p.Body,
		ImageURL: p.ImageURL,
		ImageAlt: p.ImageAlt,
		CTALabel: p.CTALabel,
		CTAURL:   p.CTAURL,
		IsActive: active,
	}, ""
}
