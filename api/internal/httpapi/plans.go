package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// handlePlans lists the active membership catalogue. Pricing is public so the
// upgrade CTAs can always quote the current amount.
func (a *API) handlePlans(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	plans, err := a.store.Plans(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": plans})
}

func (a *API) handleAdminPlans(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	plans, err := a.store.AdminPlans(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": plans})
}

type planPayload struct {
	Name       string   `json:"name"`
	Tagline    string   `json:"tagline"`
	PricePKR   int      `json:"pricePkr"`
	PeriodDays int      `json:"periodDays"`
	Features   []string `json:"features"`
	IsActive   bool     `json:"isActive"`
}

func (a *API) handleAdminUpdatePlan(w http.ResponseWriter, r *http.Request) {
	slug := strings.ToLower(strings.TrimSpace(r.PathValue("slug")))
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid plan slug.")
		return
	}

	var p planPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}

	input, msg := buildPlanInput(p)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	plan, err := a.store.AdminUpdatePlan(ctx, slug, input)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Plan not found.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

func buildPlanInput(p planPayload) (store.PlanInput, string) {
	p.Name = strings.TrimSpace(p.Name)
	p.Tagline = strings.TrimSpace(p.Tagline)

	features := make([]string, 0, len(p.Features))
	for _, feature := range p.Features {
		feature = strings.TrimSpace(feature)
		if feature == "" {
			continue
		}
		if len(feature) > 160 {
			return store.PlanInput{}, "Each benefit must be 160 characters or fewer."
		}
		features = append(features, feature)
	}

	switch {
	case p.Name == "":
		return store.PlanInput{}, "Plan name is required."
	case len(p.Name) > 80:
		return store.PlanInput{}, "Plan name must be 80 characters or fewer."
	case len(p.Tagline) > 240:
		return store.PlanInput{}, "Tagline must be 240 characters or fewer."
	case p.PricePKR < 0 || p.PricePKR > 10_000_000:
		return store.PlanInput{}, "Price must be between 0 and 10,000,000 PKR."
	case p.PeriodDays < 1 || p.PeriodDays > 365:
		return store.PlanInput{}, "Billing period must be between 1 and 365 days."
	case len(features) > 12:
		return store.PlanInput{}, "A plan can list at most 12 benefits."
	}

	return store.PlanInput{
		Name:       p.Name,
		Tagline:    p.Tagline,
		PricePKR:   p.PricePKR,
		PeriodDays: p.PeriodDays,
		Features:   features,
		IsActive:   p.IsActive,
	}, ""
}
