package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

var discountCodePattern = regexp.MustCompile(`^[A-Z0-9][A-Z0-9-]{2,39}$`)

// handleQuoteDiscount prices a code for the chosen plan and months. It is a
// read-only preview; the amount is recomputed again when the receipt arrives.
func (a *API) handleQuoteDiscount(w http.ResponseWriter, r *http.Request) {
	if ok, retry := a.limiter.allow("discount:"+clientIP(r), 20, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many code checks. Try again in a few minutes.")
		return
	}

	var body struct {
		Code     string `json:"code"`
		PlanTier string `json:"planTier"`
		Months   int    `json:"months"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with the code.")
		return
	}

	code := strings.ToUpper(strings.TrimSpace(body.Code))
	if !discountCodePattern.MatchString(code) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_code", "Enter a valid discount code.")
		return
	}
	tier := strings.ToLower(strings.TrimSpace(body.PlanTier))
	if tier != "pro" && tier != "squad" && tier != "advance" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", "Choose the Pro, Squad or Advance Labs plan.")
		return
	}
	months := body.Months
	if months == 0 {
		months = 1
	}
	if months < 1 || months > upgradeMonthsMax {
		writeError(w, http.StatusUnprocessableEntity, "invalid_months", "Choose between 1 and 24 months.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	plan, err := a.store.PlanBySlug(ctx, tier)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !plan.IsActive) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", "That membership plan is not available.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	quote, err := a.store.QuoteDiscount(ctx, code, tier, months, plan.PricePKR*months)
	if errors.Is(err, store.ErrDiscountInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "discount_invalid",
			"That code is not valid for this plan.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"quote": quote})
}

// admin discount codes

func (a *API) handleAdminDiscounts(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.AdminDiscountCodes(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) handleAdminCreateDiscount(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Code         string `json:"code"`
		Label        string `json:"label"`
		Kind         string `json:"kind"`
		PercentOff   int    `json:"percentOff"`
		AmountOffPKR int    `json:"amountOffPkr"`
		PlanTier     string `json:"planTier"`
		MaxUses      int    `json:"maxUses"`
		ExpiresAt    string `json:"expiresAt"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}

	code := strings.ToUpper(strings.TrimSpace(body.Code))
	label := strings.TrimSpace(body.Label)
	kind := strings.ToLower(strings.TrimSpace(body.Kind))
	tier := strings.ToLower(strings.TrimSpace(body.PlanTier))

	switch {
	case !discountCodePattern.MatchString(code):
		writeError(w, http.StatusUnprocessableEntity, "invalid_code",
			"Use 3–40 letters, digits or dashes, starting with a letter or digit.")
		return
	case len(label) > 80:
		writeError(w, http.StatusUnprocessableEntity, "invalid_label", "Label must be 80 characters or fewer.")
		return
	case kind == "":
		kind = "percent"
	case kind != "percent" && kind != "flat":
		writeError(w, http.StatusUnprocessableEntity, "invalid_kind", "Choose a percentage or flat discount.")
		return
	case tier != "" && tier != "pro" && tier != "squad" && tier != "advance":
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", "Choose all plans, Pro, Squad or Advance Labs.")
		return
	case body.MaxUses < 0 || body.MaxUses > 100000:
		writeError(w, http.StatusUnprocessableEntity, "invalid_limit", "Max uses must be between 0 and 100000.")
		return
	}

	if kind == "percent" {
		body.AmountOffPKR = 0
		if body.PercentOff < 1 || body.PercentOff > 90 {
			writeError(w, http.StatusUnprocessableEntity, "invalid_percent", "Percentage must be between 1 and 90.")
			return
		}
	} else {
		body.PercentOff = 0
		if body.AmountOffPKR < 1 || body.AmountOffPKR > 1000000 {
			writeError(w, http.StatusUnprocessableEntity, "invalid_amount", "Flat discount must be between 1 and 1,000,000 PKR.")
			return
		}
	}

	var expires *time.Time
	if raw := strings.TrimSpace(body.ExpiresAt); raw != "" {
		parsed, err := time.Parse(time.RFC3339, raw)
		dateOnly := false
		if err != nil {
			parsed, err = time.Parse("2006-01-02", raw)
			dateOnly = true
		}
		if err != nil {
			writeError(w, http.StatusUnprocessableEntity, "invalid_expiry", "Expiry must be a date or RFC3339 timestamp.")
			return
		}
		utc := parsed.UTC()
		// A date picker names a day, not an instant: keep the code live through it.
		if dateOnly {
			utc = utc.Add(24*time.Hour - time.Second)
		}
		expires = &utc
	}

	adminID := ""
	if user := userFrom(r); user != nil {
		adminID = user.ID
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	created, err := a.store.CreateDiscountCode(ctx, adminID, store.DiscountInput{
		Code:         code,
		Label:        label,
		Kind:         kind,
		PercentOff:   body.PercentOff,
		AmountOffPKR: body.AmountOffPKR,
		PlanTier:     tier,
		MaxUses:      body.MaxUses,
		ExpiresAt:    expires,
	})
	if errors.Is(err, store.ErrDiscountExists) {
		writeError(w, http.StatusConflict, "code_exists", "That discount code already exists.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (a *API) handleAdminUpdateDiscount(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid discount identifier.")
		return
	}

	var body struct {
		IsActive *bool `json:"isActive"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil || body.IsActive == nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send {\"isActive\": true|false}.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	code, err := a.store.SetDiscountCodeActive(ctx, id, *body.IsActive)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, code)
}

func (a *API) handleAdminDeleteDiscount(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid discount identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.DeleteDiscountCode(ctx, id); err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}
