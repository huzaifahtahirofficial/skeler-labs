package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

const (
	// maxUpgradeScreenshot matches the legacy receipt limit.
	maxUpgradeScreenshot  = 5 << 20
	maxUpgradeRequestBody = 6 << 20
	// upgradeMonthsMax bounds a single manual grant so a typo cannot buy years.
	upgradeMonthsMax = 24
)

// handleRequestUpgrade accepts a manual upgrade request. It reads either a
// multipart upload (the browser flow) or JSON carrying a hosted screenshot
// URL, and records the tier the account wants. The tier only changes when an
// administrator approves the request.
func (a *API) handleRequestUpgrade(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to request an upgrade.")
		return
	}
	if user.EmailVerifiedAt == nil && user.Role != "admin" {
		writeError(w, http.StatusForbidden, "email_unverified",
			"Verify your email address before requesting an upgrade. Use Account → Email verification to send a link.")
		return
	}
	if ok, retry := a.limiter.allow("upgrade-request:"+user.ID, 4, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"Too many upgrade requests. Wait before submitting another receipt.")
		return
	}

	input := store.SubscriptionRequestInput{UserID: user.ID}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		if !parseUpgradeUpload(w, r, &input) {
			return
		}
	} else if !parseUpgradeJSON(w, r, &input) {
		return
	}

	input.PlanTier = strings.ToLower(strings.TrimSpace(input.PlanTier))
	switch {
	case input.PlanTier != "pro" && input.PlanTier != "squad" && input.PlanTier != "advance":
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", "Choose the Pro, Squad or Advance Labs plan.")
		return
	case input.Months < 1 || input.Months > upgradeMonthsMax:
		writeError(w, http.StatusUnprocessableEntity, "invalid_months", "Choose between 1 and 24 months.")
		return
	case input.Method == "":
		input.Method = "qr"
	case !validPayMethods[input.Method]:
		writeError(w, http.StatusUnprocessableEntity, "invalid_method", "Choose QR, till, transfer or other.")
		return
	case len(input.Reference) > 120:
		writeError(w, http.StatusUnprocessableEntity, "invalid_reference", "Reference must be 120 characters or fewer.")
		return
	case len(input.Note) > 500:
		writeError(w, http.StatusUnprocessableEntity, "invalid_note", "Note must be 500 characters or fewer.")
		return
	case input.ScreenshotURL != "" && !validScreenshotURL(input.ScreenshotURL):
		writeError(w, http.StatusUnprocessableEntity, "invalid_screenshot_url",
			"Show a screenshot by uploading an image or linking an https image URL.")
		return
	case len(input.Image) == 0 && input.ScreenshotURL == "":
		writeError(w, http.StatusUnprocessableEntity, "missing_screenshot",
			"Attach a screenshot of the payment receipt or link one.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	plan, err := a.store.PlanBySlug(ctx, input.PlanTier)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !plan.IsActive) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", "That membership plan is not available.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	// The amount is always recomputed from the catalogue so a client cannot
	// ask for a cheaper grant.
	input.AmountPKR = plan.PricePKR * input.Months

	request, err := a.store.CreateSubscriptionRequest(ctx, input)
	if errors.Is(err, store.ErrUpgradePending) {
		writeError(w, http.StatusConflict, "upgrade_pending",
			"You already have an upgrade request waiting for review. Wait for an administrator to approve or reject it.")
		return
	}
	if errors.Is(err, store.ErrDiscountInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "discount_invalid",
			"That discount code is no longer valid. Remove it and submit the receipt again.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"request": request,
		"message": "Receipt received. Your plan changes once an administrator verifies the payment.",
		"retention": map[string]any{
			"screenshotPurgeAfter":  request.PurgeAfter,
			"retentionBusinessDays": store.ReceiptRetentionBusinessDays,
		},
	})
}

func parseUpgradeUpload(w http.ResponseWriter, r *http.Request, input *store.SubscriptionRequestInput) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxUpgradeRequestBody)
	if err := r.ParseMultipartForm(maxUpgradeRequestBody); err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large",
			"Receipts must be a single image under 5 MB.")
		return false
	}
	input.PlanTier = firstValue(r.FormValue("planTier"), r.FormValue("plan_tier"))
	input.Method = strings.ToLower(strings.TrimSpace(r.FormValue("method")))
	input.Reference = strings.TrimSpace(r.FormValue("reference"))
	input.Note = strings.TrimSpace(r.FormValue("note"))
	input.ScreenshotURL = strings.TrimSpace(firstValue(r.FormValue("screenshotUrl"), r.FormValue("screenshot_url")))
	input.DiscountCode = strings.ToUpper(strings.TrimSpace(firstValue(r.FormValue("discount"), r.FormValue("discountCode"))))
	if months, ok := parseInt(r.FormValue("months"), 1); ok {
		input.Months = months
	}

	file, header, err := r.FormFile("screenshot")
	if err != nil {
		if input.ScreenshotURL != "" {
			return true
		}
		writeError(w, http.StatusUnprocessableEntity, "missing_screenshot",
			"Attach a screenshot of the payment receipt.")
		return false
	}
	defer file.Close()
	if header.Size > maxUpgradeScreenshot {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large", "Receipts must be 5 MB or smaller.")
		return false
	}
	data, err := io.ReadAll(io.LimitReader(file, maxUpgradeScreenshot+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, "upload_failed", "The receipt could not be read. Try again.")
		return false
	}
	if len(data) == 0 {
		writeError(w, http.StatusUnprocessableEntity, "empty_screenshot", "The attached image is empty.")
		return false
	}
	if len(data) > maxUpgradeScreenshot {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large", "Receipts must be 5 MB or smaller.")
		return false
	}
	mime, ok := receiptMIME(data)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, "invalid_image", "Receipts must be a PNG, JPEG or WebP image.")
		return false
	}
	input.Mime = mime
	input.Image = data
	return true
}

func parseUpgradeJSON(w http.ResponseWriter, r *http.Request, input *store.SubscriptionRequestInput) bool {
	var body struct {
		PlanTier      string `json:"planTier"`
		PlanTierSnake string `json:"plan_tier"`
		Months        int    `json:"months"`
		Method        string `json:"method"`
		Reference     string `json:"reference"`
		Note          string `json:"note"`
		ScreenshotURL string `json:"screenshotUrl"`
		ScreenshotRaw string `json:"screenshot_url"`
		Discount      string `json:"discount"`
		DiscountCode  string `json:"discountCode"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body",
			"Send a JSON body with planTier and screenshotUrl, or upload a screenshot.")
		return false
	}
	input.PlanTier = firstValue(body.PlanTier, body.PlanTierSnake)
	input.Months = body.Months
	if input.Months == 0 {
		input.Months = 1
	}
	input.Method = strings.ToLower(strings.TrimSpace(body.Method))
	input.Reference = strings.TrimSpace(body.Reference)
	input.Note = strings.TrimSpace(body.Note)
	input.ScreenshotURL = strings.TrimSpace(firstValue(body.ScreenshotURL, body.ScreenshotRaw))
	input.DiscountCode = strings.ToUpper(strings.TrimSpace(firstValue(body.Discount, body.DiscountCode)))
	return true
}

func validScreenshotURL(raw string) bool {
	if len(raw) > 500 {
		return false
	}
	parsed, err := url.Parse(raw)
	return err == nil && parsed.Scheme == "https" && parsed.Host != ""
}

func firstValue(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// handleMyUpgradeRequests lists the account's own submissions and tier state.
func (a *API) handleMyUpgradeRequests(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to view your upgrade requests.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, _ = a.store.PurgeSubscriptionScreenshotsIfDue(ctx)

	items, err := a.store.MySubscriptionRequests(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	invites, err := a.store.SquadInvites(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	now := time.Now().UTC()
	writeJSON(w, http.StatusOK, map[string]any{
		"items":              items,
		"tier":               user.Tier(now),
		"paymentStatus":      user.PaymentStatus,
		"squadInvites":       invites,
		"subscriptionEndsAt": user.SubscriptionEndsAt,
	})
}

// handleSquadInvites lists the friend codes minted for the signed-in owner.
func (a *API) handleSquadInvites(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to view your squad codes.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.SquadInvites(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// --------------------------------------------------------------------------
// admin

func (a *API) handleAdminSubscriptionRequests(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, _ = a.store.PurgeSubscriptionScreenshotsIfDue(ctx)

	items, err := a.store.AdminSubscriptionRequests(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) handleAdminSubscriptionImage(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid request identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	mime, data, err := a.store.SubscriptionScreenshot(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found",
			"Screenshot not found, or it was deleted after the 3-business-day retention window.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	w.Header().Set("Content-Type", mime)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", "inline")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

// handleAdminApproveUpgrade grants the requested tier and, for Squad, returns
// the two friend codes it minted.
func (a *API) handleAdminApproveUpgrade(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RequestID      string `json:"requestId"`
		RequestIDSnake string `json:"request_id"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send {\"requestId\": \"...\"}.")
		return
	}
	id := strings.TrimSpace(firstValue(body.RequestID, body.RequestIDSnake))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid request identifier.")
		return
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	request, user, codes, err := a.store.ApproveSubscription(ctx, id, reviewer)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This request has already been reviewed.")
		return
	}
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Upgrade request not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"request":      request,
		"user":         user,
		"squadInvites": codes,
		"message":      "Upgrade approved.",
	})
}

func (a *API) handleAdminRejectUpgrade(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid request identifier.")
		return
	}
	var body struct {
		Note string `json:"note"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with an optional note.")
		return
	}
	body.Note = strings.TrimSpace(body.Note)
	if len(body.Note) > 500 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_note", "Note must be 500 characters or fewer.")
		return
	}
	if body.Note == "" {
		body.Note = "The receipt could not be verified."
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	request, err := a.store.RejectSubscription(ctx, id, reviewer, body.Note)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This request has already been reviewed.")
		return
	}
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Upgrade request not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"request": request,
		"message": "Upgrade request rejected.",
	})
}
