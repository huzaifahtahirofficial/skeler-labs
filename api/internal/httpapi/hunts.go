package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

var certificateCodePattern = regexp.MustCompile(`^MH-[A-Z0-9]{4}-[A-Z0-9]{4}$`)

type huntEventPayload struct {
	Title           string `json:"title"`
	LabSlug         string `json:"labSlug"`
	Tagline         string `json:"tagline"`
	Description     string `json:"description"`
	PricePKR        int    `json:"pricePkr"`
	PriceUSD        int    `json:"priceUsd"`
	DurationMinutes int    `json:"durationMinutes"`
	IsActive        *bool  `json:"isActive"`
}

/* ------------------------------------------------------------------ public */

// handleHunts lists the active Machine Hunt events. A seat is a fixed-price
// two-hour live hunt with its own lab machine and a certificate on solve.
func (a *API) handleHunts(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.HuntEvents(ctx, true)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

// handleHuntCertificate resolves a certificate code publicly. The certificate
// only reads as completed once the holder has a recorded solve for the lab.
func (a *API) handleHuntCertificate(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	if !certificateCodePattern.MatchString(code) {
		writeError(w, http.StatusNotFound, "not_found", "No certificate matches that code.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	cert, err := a.store.HuntCertificate(ctx, code)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "No certificate matches that code.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"certificate": cert})
}

/* ------------------------------------------------------------- attendee */

// handleMyHuntSeats lists the signed-in account's hunt bookings.
func (a *API) handleMyHuntSeats(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to view your hunt seats.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, _ = a.store.PurgeHuntReceiptsIfDue(ctx)

	items, err := a.store.UserHuntSeats(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// handleCreateHuntSeat books one seat for an event with a payment receipt.
// The price always comes from the event row.
func (a *API) handleCreateHuntSeat(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to book a hunt seat.")
		return
	}
	if user.EmailVerifiedAt == nil {
		writeError(w, http.StatusForbidden, "email_unverified",
			"Verify your email address before booking a hunt seat.")
		return
	}
	eventID := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(eventID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid hunt event identifier.")
		return
	}
	if ok, retry := a.limiter.allow("hunt-seat:"+user.ID, 5, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many hunt bookings. Wait before trying again.")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUpgradeBody)
	if err := r.ParseMultipartForm(maxUpgradeBody); err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large",
			"Receipts must be a single image under 5 MB.")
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
		writeError(w, http.StatusUnprocessableEntity, "invalid_image", "Receipts must be a PNG, JPEG or WebP image.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	event, err := a.store.HuntEventByID(ctx, eventID)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !event.IsActive) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_event", "That hunt event is not open for booking.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	seat, err := a.store.CreateHuntSeat(ctx, event.ID, user.ID, event.PricePKR, event.PriceUSD,
		method, reference, note, mime, data)
	if errors.Is(err, store.ErrHuntSeatOpen) {
		writeError(w, http.StatusConflict, "seat_already_open",
			"You already have a pending or approved seat for this hunt.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"seat":    seat,
		"message": "Seat request received. Your hunt opens once an administrator verifies the payment.",
		"retention": map[string]any{
			"receiptPurgeAfter":     seat.PurgeAfter,
			"retentionBusinessDays": store.ReceiptRetentionBusinessDays,
		},
	})
}

/* ------------------------------------------------------------- admin: hunts */

func (a *API) handleAdminHunts(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.HuntEvents(ctx, false)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) handleAdminCreateHunt(w http.ResponseWriter, r *http.Request) {
	payload, ok := decodeHuntEventPayload(w, r)
	if !ok {
		return
	}
	input, msg := a.buildHuntEventInput(r, payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_hunt", msg)
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	event, err := a.store.AdminCreateHuntEvent(ctx, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, event)
}

func (a *API) handleAdminUpdateHunt(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid hunt event identifier.")
		return
	}
	payload, ok := decodeHuntEventPayload(w, r)
	if !ok {
		return
	}
	input, msg := a.buildHuntEventInput(r, payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_hunt", msg)
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	event, err := a.store.AdminUpdateHuntEvent(ctx, id, input)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, event)
}

func (a *API) handleAdminDeleteHunt(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid hunt event identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	err := a.store.AdminDeleteHuntEvent(ctx, id)
	if errors.Is(err, store.ErrHuntEventInUse) {
		writeError(w, http.StatusConflict, "event_in_use",
			"This hunt already has bookings. Deactivate it instead of deleting it.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) handleAdminHuntSeats(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, _ = a.store.PurgeHuntReceiptsIfDue(ctx)

	items, err := a.store.AdminHuntSeats(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) handleAdminHuntReceipt(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid hunt seat identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, _ = a.store.PurgeHuntReceiptsIfDue(ctx)

	mime, data, err := a.store.HuntSeatReceipt(ctx, id)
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

func (a *API) handleAdminApproveHuntSeat(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid hunt seat identifier.")
		return
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	seat, err := a.store.ApproveHuntSeat(ctx, id, reviewer)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This hunt seat has already been reviewed.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"seat":    seat,
		"message": "Hunt seat approved and certificate code issued.",
	})
}

func (a *API) handleAdminRejectHuntSeat(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid hunt seat identifier.")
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

	seat, err := a.store.RejectHuntSeat(ctx, id, reviewer, body.Note)
	if errors.Is(err, store.ErrAlreadyReviewed) {
		writeError(w, http.StatusConflict, "already_reviewed", "This hunt seat has already been reviewed.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"seat": seat, "message": "Hunt seat rejected."})
}

func (a *API) handleAdminPurgeHuntSeats(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	removed, err := a.store.PurgeHuntReceipts(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"purged":                removed,
		"retentionBusinessDays": store.ReceiptRetentionBusinessDays,
	})
}

func decodeHuntEventPayload(w http.ResponseWriter, r *http.Request) (huntEventPayload, bool) {
	var payload huntEventPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return payload, false
	}
	return payload, true
}

func (a *API) buildHuntEventInput(r *http.Request, p huntEventPayload) (store.HuntEventInput, string) {
	p.Title = strings.TrimSpace(p.Title)
	p.LabSlug = strings.TrimSpace(p.LabSlug)
	p.Tagline = strings.TrimSpace(p.Tagline)
	p.Description = strings.TrimSpace(p.Description)
	if p.PricePKR == 0 {
		p.PricePKR = 500
	}
	if p.PriceUSD == 0 {
		p.PriceUSD = 5
	}
	if p.DurationMinutes == 0 {
		p.DurationMinutes = 120
	}
	active := true
	if p.IsActive != nil {
		active = *p.IsActive
	}
	switch {
	case len(p.Title) < 2 || len(p.Title) > 120:
		return store.HuntEventInput{}, "Title must be between 2 and 120 characters."
	case !slugPattern.MatchString(p.LabSlug):
		return store.HuntEventInput{}, "Choose the lab that this hunt runs on."
	case len(p.Tagline) > 160:
		return store.HuntEventInput{}, "Tagline is limited to 160 characters."
	case len(p.Description) > 1500:
		return store.HuntEventInput{}, "Description is limited to 1500 characters."
	case p.PricePKR < 0 || p.PricePKR > 1_000_000:
		return store.HuntEventInput{}, "PKR price must be between 0 and 1,000,000."
	case p.PriceUSD < 0 || p.PriceUSD > 1_000_000:
		return store.HuntEventInput{}, "USD price must be between 0 and 1,000,000."
	case p.DurationMinutes < 15 || p.DurationMinutes > 480:
		return store.HuntEventInput{}, "Duration must be between 15 and 480 minutes."
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()
	if _, err := a.store.GetLab(ctx, p.LabSlug, "", true); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.HuntEventInput{}, "That lab slug does not exist in the catalog."
		}
		return store.HuntEventInput{}, "Could not validate the lab slug."
	}
	return store.HuntEventInput{
		Title:           p.Title,
		LabSlug:         p.LabSlug,
		Tagline:         p.Tagline,
		Description:     p.Description,
		PricePKR:        p.PricePKR,
		PriceUSD:        p.PriceUSD,
		DurationMinutes: p.DurationMinutes,
		IsActive:        active,
	}, ""
}
