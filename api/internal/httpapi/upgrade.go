package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

const (
	maxReceiptBytes = 5 << 20 // 5 MB
	maxUpgradeBody  = 6 << 20
)

var validPayMethods = map[string]bool{
	"qr": true, "till": true, "transfer": true, "other": true,
}

// handleRedeemVoucher applies a code to the signed-in account. Redemptions are
// rate limited per account so a stolen code cannot be brute-forced.
func (a *API) handleRedeemVoucher(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to redeem a voucher.")
		return
	}
	if ok, retry := a.limiter.allow("voucher:"+user.ID, 8, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many voucher attempts. Try again in a few minutes.")
		return
	}

	var body struct {
		Code string `json:"code"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with the voucher code.")
		return
	}
	body.Code = strings.ToUpper(strings.TrimSpace(body.Code))
	if body.Code == "" || len(body.Code) > 40 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_code", "Enter a valid voucher code.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	updated, voucher, err := a.store.RedeemVoucher(ctx, user.ID, body.Code)
	if errors.Is(err, store.ErrVoucherInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "voucher_invalid",
			"That code is not valid, already used, or has reached its limit.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"user":    updated,
		"voucher": voucher,
		"message": "Voucher redeemed. Pro access is active on this account.",
	})
}

// handleCreatePayment accepts a multipart receipt upload. Only the screenshot
// and the payment metadata are trusted; the amount is recomputed from the plan
// so a client cannot ask for a cheaper grant.
func (a *API) handleCreatePayment(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to submit a payment.")
		return
	}
	// A receipt can grant months of access and carries refund instructions. The
	// address must be confirmed first, or a typo sends both to a stranger.
	if user.EmailVerifiedAt == nil {
		writeError(w, http.StatusForbidden, "email_unverified",
			"Verify your email address before submitting a payment. Open Account → Email verification to send a confirmation link.")
		return
	}
	if ok, retry := a.limiter.allow("payment:"+user.ID, 5, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many payment uploads. Wait before trying again.")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUpgradeBody)
	if err := r.ParseMultipartForm(maxUpgradeBody); err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large",
			"Receipts must be a single image under 5 MB.")
		return
	}

	planSlug := strings.ToLower(strings.TrimSpace(r.FormValue("plan")))
	if planSlug == "" {
		planSlug = "pro"
	}
	if !slugPattern.MatchString(planSlug) {
		writeError(w, http.StatusBadRequest, "invalid_plan", "Unknown membership plan.")
		return
	}

	months, ok := parseInt(r.FormValue("months"), 1)
	if !ok || months < 1 || months > 24 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_months", "Choose between 1 and 24 months.")
		return
	}

	method := strings.ToLower(strings.TrimSpace(r.FormValue("method")))
	if method == "" {
		method = "qr"
	}
	if !validPayMethods[method] {
		writeError(w, http.StatusUnprocessableEntity, "invalid_method", "Choose QR, till, transfer or other.")
		return
	}

	reference := strings.TrimSpace(r.FormValue("reference"))
	note := strings.TrimSpace(r.FormValue("note"))
	switch {
	case len(reference) > 120:
		writeError(w, http.StatusUnprocessableEntity, "invalid_reference", "Reference must be 120 characters or fewer.")
		return
	case len(note) > 500:
		writeError(w, http.StatusUnprocessableEntity, "invalid_note", "Note must be 500 characters or fewer.")
		return
	}

	file, header, err := r.FormFile("screenshot")
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "missing_screenshot", "Attach a screenshot of the payment receipt.")
		return
	}
	defer file.Close()
	if header.Size > maxReceiptBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large", "Receipts must be 5 MB or smaller.")
		return
	}
	data, err := io.ReadAll(io.LimitReader(file, maxReceiptBytes+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, "upload_failed", "The receipt could not be read. Try again.")
		return
	}
	if len(data) == 0 {
		writeError(w, http.StatusUnprocessableEntity, "empty_screenshot", "The attached image is empty.")
		return
	}
	if len(data) > maxReceiptBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large", "Receipts must be 5 MB or smaller.")
		return
	}
	mime, ok := receiptMIME(data)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, "invalid_image",
			"Receipts must be a PNG, JPEG or WebP image.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	plan, err := a.store.PlanBySlug(ctx, planSlug)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !plan.IsActive) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_plan", "That membership plan is not available.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	proof, err := a.store.CreatePaymentProof(ctx, user.ID, plan.Slug, months,
		plan.PricePKR*months, method, reference, note, mime, data)
	if err != nil {
		a.fail(w, err)
		return
	}

	a.sendPaymentReceived(*user, plan, proof)
	a.sendPaymentAlert(plan, proof)

	writeJSON(w, http.StatusCreated, map[string]any{
		"payment": proof,
		"message": "Receipt received. Access is granted once an administrator verifies the payment.",
		"retention": map[string]any{
			"screenshotPurgeAfter":  proof.PurgeAfter,
			"retentionBusinessDays": store.ReceiptRetentionBusinessDays,
			"refundWindowHours":     store.RefundWindowHours,
			"refundDeadline":        proof.RefundDeadline,
		},
	})
}

// handleUserPayments lists the signed-in account's own submissions.
func (a *API) handleUserPayments(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to view your payments.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	// Sweep expired receipts opportunistically so the retention window is
	// honoured even when nobody opens the admin queue.
	_, _ = a.store.PurgePaymentReceiptsIfDue(ctx)

	items, err := a.store.UserPayments(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// --------------------------------------------------------------------------
// admin vouchers

func (a *API) handleAdminVouchers(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.AdminVouchers(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) handleAdminCreateVoucher(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label          string `json:"label"`
		Months         int    `json:"months"`
		MaxRedemptions int    `json:"maxRedemptions"`
		ExpiresAt      string `json:"expiresAt"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}

	body.Label = strings.TrimSpace(body.Label)
	if len(body.Label) > 80 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_label", "Label must be 80 characters or fewer.")
		return
	}
	if body.Months < 1 || body.Months > 24 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_months", "Grant between 1 and 24 months.")
		return
	}
	if body.MaxRedemptions == 0 {
		body.MaxRedemptions = 1
	}
	if body.MaxRedemptions < 1 || body.MaxRedemptions > 500 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_limit", "Max redemptions must be between 1 and 500.")
		return
	}

	var expires *time.Time
	if raw := strings.TrimSpace(body.ExpiresAt); raw != "" {
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			parsed, err = time.Parse("2006-01-02", raw)
		}
		if err != nil {
			writeError(w, http.StatusUnprocessableEntity, "invalid_expiry", "Expiry must be a date or RFC3339 timestamp.")
			return
		}
		utc := parsed.UTC()
		expires = &utc
	}

	adminID := ""
	if user := userFrom(r); user != nil {
		adminID = user.ID
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	voucher, err := a.store.CreateVoucher(ctx, adminID, store.VoucherInput{
		Label:          body.Label,
		Months:         body.Months,
		MaxRedemptions: body.MaxRedemptions,
		ExpiresAt:      expires,
	})
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, voucher)
}

func (a *API) handleAdminUpdateVoucher(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid voucher identifier.")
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

	voucher, err := a.store.SetVoucherActive(ctx, id, *body.IsActive)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, voucher)
}

func (a *API) handleAdminDeleteVoucher(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid voucher identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.DeleteVoucher(ctx, id); err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

// --------------------------------------------------------------------------
// admin payments

func (a *API) handleAdminPayments(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	// Keep the queue honest: expired screenshots are swept before the list is
	// built, so the thumbnail state matches the retention policy.
	_, _ = a.store.PurgePaymentReceiptsIfDue(ctx)

	// Opening the billing queue also flushes any payment mail that is waiting
	// for a retry, so a relay outage does not need a separate operator action.
	a.triggerMailDrain()

	items, err := a.store.AdminPayments(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// handleAdminPurgePayments deletes every receipt past its retention window.
// The keep-warm workflow calls it on a schedule so deletion does not depend on
// anyone opening the portal.
func (a *API) handleAdminPurgePayments(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	removed, err := a.store.PurgePaymentReceipts(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"purged":                removed,
		"retentionBusinessDays": store.ReceiptRetentionBusinessDays,
		"refundWindowHours":     store.RefundWindowHours,
	})
}

// handleAdminPaymentImage streams the stored receipt. Receipts can contain
// personal data, so the response is private and never cached.
func (a *API) handleAdminPaymentImage(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid payment identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, _ = a.store.PurgePaymentReceiptsIfDue(ctx)

	mime, data, err := a.store.PaymentImage(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found",
			"Receipt not found, or it was deleted after the 3-business-day retention window.")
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

func (a *API) handleAdminApprovePayment(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid payment identifier.")
		return
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	proof, user, err := a.store.ApprovePayment(ctx, id, reviewer)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This payment has already been reviewed.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	a.sendPaymentApproved(user, proof.PlanSlug, proof)
	writeJSON(w, http.StatusOK, map[string]any{
		"payment": proof,
		"user":    user,
		"message": "Payment approved and access granted.",
	})
}

func (a *API) handleAdminRejectPayment(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid payment identifier.")
		return
	}

	var body struct {
		Note string `json:"note"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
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

	proof, err := a.store.RejectPayment(ctx, id, reviewer, body.Note)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This payment has already been reviewed.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	a.sendPaymentRejected(proof, body.Note)
	writeJSON(w, http.StatusOK, map[string]any{
		"payment": proof,
		"message": "Payment rejected.",
	})
}

// --------------------------------------------------------------------------
// helpers

func receiptMIME(data []byte) (string, bool) {
	switch http.DetectContentType(data) {
	case "image/png":
		return "image/png", true
	case "image/jpeg":
		return "image/jpeg", true
	case "image/webp":
		return "image/webp", true
	default:
		return "", false
	}
}

func parseInt(raw string, fallback int) (int, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fallback, true
	}
	n := 0
	for _, c := range raw {
		if c < '0' || c > '9' {
			return 0, false
		}
		n = n*10 + int(c-'0')
		if n > 100000 {
			return 0, false
		}
	}
	return n, true
}
