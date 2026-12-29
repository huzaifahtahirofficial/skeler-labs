package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

const (
	maxExamReportBytes = 20 << 20 // 20 MB
	maxExamUploadBody  = 21 << 20
	maxExamFlagTokens  = 50
	maxExamFlagLength  = 200
)

var (
	errExamHostUnavailable = errors.New("paid lab hosting is not configured")
	errExamVPNUnavailable  = errors.New("vpn hub is not configured")
	errExamBudgetReached   = errors.New("paid pool monthly budget reached")

	examStatuses = map[string]bool{
		"pending": true, "approved": true, "rejected": true, "completed": true, "expired": true,
	}

	examCodePattern = regexp.MustCompile(`^[A-Z0-9][A-Z0-9-]{0,11}$`)
)

// --------------------------------------------------------------------------
// public catalog and candidate portal

func (a *API) handleExams(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	_, _ = a.store.ExpireExamEnrollments(ctx)
	_, _ = a.store.PurgeExamArtifactsIfDue(ctx)

	items, err := a.store.ActiveExams(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	needsPaths := false
	for _, exam := range items {
		if exam.PrerequisitePath != "" {
			needsPaths = true
			break
		}
	}
	if needsPaths {
		if paths, perr := a.store.Paths(ctx, clientID(r)); perr == nil {
			attachExamPrerequisites(items, paths)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":                items,
		"reportRetentionDays":  store.ExamReportRetentionDays,
		"receiptRetentionDays": store.ExamReceiptRetentionBusinessDays,
	})
}

// handleCreateExamEnrollment records a manual payment registration for an exam.
// The amount is taken from the exam row; the candidate uploads the receipt the
// admin reviews before the exam starts.
func (a *API) handleCreateExamEnrollment(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to enroll in an exam.")
		return
	}
	if user.EmailVerifiedAt == nil {
		writeError(w, http.StatusForbidden, "email_unverified",
			"Verify your email address before enrolling in an exam. Open Account → Email verification to send a confirmation link.")
		return
	}
	if ok, retry := a.limiter.allow("exam-enroll:"+user.ID, 5, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"Too many exam enrollment attempts. Wait before trying again.")
		return
	}

	slug := strings.ToLower(strings.TrimSpace(r.PathValue("slug")))
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid exam slug.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	exam, err := a.store.ExamBySlug(ctx, slug)
	switch {
	case errors.Is(err, store.ErrExamNotFound):
		writeError(w, http.StatusNotFound, "exam_not_found", "That exam is not available.")
		return
	case err != nil:
		a.fail(w, err)
		return
	}
	if err := a.ensureExamPrerequisite(ctx, user.ClientID, exam); err != nil {
		if errors.Is(err, store.ErrExamPathIncomplete) {
			writeError(w, http.StatusUnprocessableEntity, "path_incomplete",
				"Complete every lab in the "+exam.PrerequisitePath+" learning path before requesting a voucher for this exam.")
			return
		}
		a.fail(w, err)
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUpgradeBody)
	if err := r.ParseMultipartForm(maxUpgradeBody); err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large",
			"Receipts must be a single image under 5 MB.")
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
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

	enrollment, err := a.store.CreateExamEnrollment(ctx, user.ID, slug, method, reference, note, mime, data)
	switch {
	case errors.Is(err, store.ErrExamNotFound):
		writeError(w, http.StatusNotFound, "exam_not_found", "That exam is not available.")
		return
	case errors.Is(err, store.ErrExamClosed):
		writeError(w, http.StatusUnprocessableEntity, "exam_closed", "This exam is not open for enrollment.")
		return
	case errors.Is(err, store.ErrExamEnrollmentExists):
		writeError(w, http.StatusConflict, "already_enrolled",
			"You already have an open enrollment for this exam. Track it under My exams.")
		return
	case err != nil:
		a.fail(w, err)
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"enrollment":          enrollment,
		"message":             "Enrollment submitted. Once approved, you can start the exam whenever you are ready.",
		"reportRetentionDays": store.ExamReportRetentionDays,
	})
}

// handleRedeemExamVoucher consumes an admin-issued exam code and creates an
// approved enrollment ready for the candidate to start, skipping the payment
// review queue. Every candidate and hosting gate is checked before the code is
// consumed so a failed redeem never burns the voucher.
func (a *API) handleRedeemExamVoucher(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to redeem an exam voucher.")
		return
	}
	if user.EmailVerifiedAt == nil {
		writeError(w, http.StatusForbidden, "email_unverified",
			"Verify your email address before redeeming an exam voucher. Open Account → Email verification to send a confirmation link.")
		return
	}
	if ok, retry := a.limiter.allow("exam-voucher:"+user.ID, 8, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"Too many exam voucher attempts. Try again in a few minutes.")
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
	code := strings.ToUpper(strings.TrimSpace(body.Code))
	if code == "" || len(code) > 40 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_code", "Enter a valid exam voucher code.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	_, _ = a.store.ExpireExamEnrollments(ctx)

	voucher, err := a.store.ExamVoucherByCode(ctx, code)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusUnprocessableEntity, "voucher_invalid",
			"That code is not valid, already used, or has reached its limit.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	if !voucher.IsActive || voucher.Redeemed >= voucher.MaxRedemptions ||
		(voucher.ExpiresAt != nil && !time.Now().UTC().Before(*voucher.ExpiresAt)) {
		writeError(w, http.StatusUnprocessableEntity, "voucher_invalid",
			"That code is not valid, already used, or has reached its limit.")
		return
	}

	exam, err := a.store.ExamByID(ctx, voucher.ExamID)
	if errors.Is(err, store.ErrExamNotFound) || (err == nil && !exam.IsActive) {
		writeError(w, http.StatusUnprocessableEntity, "exam_closed", "This exam is not open for enrollment.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	if err := a.ensureExamPrerequisite(ctx, user.ClientID, exam); err != nil {
		if errors.Is(err, store.ErrExamPathIncomplete) {
			writeError(w, http.StatusUnprocessableEntity, "path_incomplete",
				"Complete every lab in the "+exam.PrerequisitePath+" learning path before redeeming a voucher for this exam.")
			return
		}
		a.fail(w, err)
		return
	}
	if len(exam.Machines) == 0 {
		writeError(w, http.StatusUnprocessableEntity, "no_machines",
			"This exam has no machines configured yet. Contact the operator.")
		return
	}
	if err := a.examHostReady(ctx); err != nil {
		a.writeExamHostError(w, err)
		return
	}
	for _, machine := range exam.Machines {
		if _, err := a.store.ExamLabBySlug(ctx, machine.LabSlug); err != nil {
			label := machine.Title
			if label == "" {
				label = machine.LabTitle
			}
			if label == "" {
				label = machine.LabSlug
			}
			writeError(w, http.StatusUnprocessableEntity, "lab_not_runnable",
				fmt.Sprintf("Machine %q is not runnable right now. Contact the operator.", label))
			return
		}
	}

	enrollment, err := a.store.RedeemExamVoucher(ctx, user.ID, code)
	switch {
	case errors.Is(err, store.ErrExamVoucherInvalid):
		writeError(w, http.StatusUnprocessableEntity, "voucher_invalid",
			"That code is not valid, already used, or has reached its limit.")
		return
	case errors.Is(err, store.ErrExamNotFound), errors.Is(err, store.ErrExamClosed):
		writeError(w, http.StatusUnprocessableEntity, "exam_closed", "This exam is not open for enrollment.")
		return
	case errors.Is(err, store.ErrExamEnrollmentExists):
		writeError(w, http.StatusConflict, "already_enrolled",
			"You already have an open enrollment for this exam. Track it under My exams.")
		return
	case errors.Is(err, store.ErrExamNoMachines):
		writeError(w, http.StatusUnprocessableEntity, "no_machines",
			"This exam has no machines configured yet. Contact the operator.")
		return
	case err != nil:
		a.fail(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"enrollment":          a.presentEnrollment(ctx, enrollment, true),
		"message":             "Exam voucher redeemed. Start the exam when you are ready.",
		"reportRetentionDays": store.ExamReportRetentionDays,
	})
}

// handleMyExamEnrollments lists the signed-in candidate's attempts with their
// machines, sessions and flag/report progress.
func (a *API) handleMyExamEnrollments(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to view your exams.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	_, _ = a.store.ExpireExamEnrollments(ctx)
	_, _ = a.store.PurgeExamArtifactsIfDue(ctx)

	items, err := a.store.UserExamEnrollments(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	for i := range items {
		items[i] = a.presentEnrollment(ctx, items[i], true)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":               items,
		"reportRetentionDays": store.ExamReportRetentionDays,
	})
}

// handleStartExamEnrollment lets the candidate begin an approved attempt. It
// fixes the exam clock on the first call and provisions every machine; retrying
// an already-started attempt returns it unchanged.
func (a *API) handleStartExamEnrollment(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
		return
	}
	if ok, retry := a.limiter.allow("exam-start:"+user.ID, 10, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"You are starting exams too quickly. Wait a moment and try again.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	_, _ = a.store.ExpireExamEnrollments(ctx)

	enrollment, err := a.store.ExamEnrollmentByIDForUser(ctx, id, user.ID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	switch enrollment.Status {
	case "completed":
		writeError(w, http.StatusConflict, "exam_completed", "This exam attempt is already completed.")
		return
	case "expired":
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case "approved":
	default:
		message := "Your enrollment is awaiting payment approval."
		if enrollment.Status == "rejected" {
			message = "This enrollment was not approved."
		}
		writeError(w, http.StatusConflict, "exam_not_approved", message)
		return
	}
	if enrollment.StartedAt == nil {
		if len(enrollment.Machines) == 0 {
			writeError(w, http.StatusUnprocessableEntity, "no_machines",
				"This exam has no machines configured yet. Contact the operator.")
			return
		}
		if err := a.examHostReady(ctx); err != nil {
			a.writeExamHostError(w, err)
			return
		}
		for _, machine := range enrollment.Machines {
			if _, err := a.store.ExamLabBySlug(ctx, machine.LabSlug); err != nil {
				label := machine.Title
				if label == "" {
					label = machine.LabTitle
				}
				if label == "" {
					label = machine.LabSlug
				}
				writeError(w, http.StatusUnprocessableEntity, "lab_not_runnable",
					fmt.Sprintf("Machine %q is not runnable right now. Contact the operator.", label))
				return
			}
		}
	}

	wasStarted := enrollment.StartedAt != nil
	started, err := a.store.StartExamEnrollment(ctx, id, user.ID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	case errors.Is(err, store.ErrExamCompleted):
		writeError(w, http.StatusConflict, "exam_completed", "This exam attempt is already completed.")
		return
	case errors.Is(err, store.ErrExamNotApproved):
		writeError(w, http.StatusConflict, "exam_not_approved", "Your enrollment is awaiting payment approval.")
		return
	case errors.Is(err, store.ErrExamExpired):
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case errors.Is(err, store.ErrExamNoMachines):
		writeError(w, http.StatusUnprocessableEntity, "no_machines",
			"This exam has no machines configured yet. Contact the operator.")
		return
	case err != nil:
		a.fail(w, err)
		return
	}

	if !wasStarted {
		a.startExamMachines(ctx, started)
	}

	final, err := a.store.ExamEnrollmentByID(ctx, id)
	if err != nil {
		final = started
	}
	message := "Exam started. The clock is running and machines are being provisioned."
	if wasStarted {
		message = "This exam is already running."
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enrollment":          a.presentEnrollment(ctx, final, true),
		"message":             message,
		"reportRetentionDays": store.ExamReportRetentionDays,
	})
}

// handleStartExamMachine leases one machine of a started attempt on the paid
// pool and launches it asynchronously. Every machine shares the enrollment's
// fixed expiry, so restarting a machine never extends the time window.
func (a *API) handleStartExamMachine(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	machineID := strings.TrimSpace(r.PathValue("machineId"))
	if !uuidPattern.MatchString(id) || !uuidPattern.MatchString(machineID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam or machine identifier.")
		return
	}
	if ok, retry := a.limiter.allow("exam-machine:"+user.ID, 12, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"You are starting exam machines too quickly. Wait a moment and try again.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	_, _ = a.store.ExpireExamEnrollments(ctx)

	enrollment, err := a.store.ExamEnrollmentByIDForUser(ctx, id, user.ID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	switch enrollment.Status {
	case "completed":
		writeError(w, http.StatusConflict, "exam_completed", "This exam attempt is already completed.")
		return
	case "expired":
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case "approved":
	default:
		message := "Your enrollment is awaiting payment approval."
		if enrollment.Status == "rejected" {
			message = "This enrollment was not approved."
		}
		writeError(w, http.StatusConflict, "exam_not_approved", message)
		return
	}
	if enrollment.ExpiresAt == nil {
		writeError(w, http.StatusConflict, "exam_not_started", "Start the exam first to begin the clock and provision machines.")
		return
	}
	if !enrollment.ExpiresAt.After(time.Now().UTC()) {
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	}

	var machine *store.ExamMachineState
	for i := range enrollment.Machines {
		if enrollment.Machines[i].ID == machineID {
			machine = &enrollment.Machines[i]
			break
		}
	}
	if machine == nil {
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	}

	if err := a.examHostReady(ctx); err != nil {
		a.writeExamHostError(w, err)
		return
	}
	pool, _ := a.cfg.FlyPool(config.ProviderFlyPaid)

	lab, err := a.store.ExamLabBySlug(ctx, machine.LabSlug)
	if errors.Is(err, store.ErrExamLabNotFound) {
		writeError(w, http.StatusUnprocessableEntity, "lab_not_runnable",
			"This exam machine is not runnable right now. Contact the operator.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	session, err := a.store.LeaseExamLabSession(ctx, store.ExamLeaseInput{
		EnrollmentID:  enrollment.ID,
		ExamMachineID: machine.ID,
		UserID:        user.ID,
		LabID:         lab.ID,
		Slug:          lab.Slug,
		Provider:      config.ProviderFlyPaid,
		Region:        pool.Region,
	}, pool.Slots)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	case errors.Is(err, store.ErrExamCompleted):
		writeError(w, http.StatusConflict, "exam_completed", "This exam attempt is already completed.")
		return
	case errors.Is(err, store.ErrExamNotApproved):
		writeError(w, http.StatusConflict, "exam_not_approved", "Your enrollment is awaiting payment approval.")
		return
	case errors.Is(err, store.ErrExamNotStarted):
		writeError(w, http.StatusConflict, "exam_not_started", "Start the exam first to begin the clock and provision machines.")
		return
	case errors.Is(err, store.ErrExamExpired):
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case errors.Is(err, store.ErrExamMachineNotFound):
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	case err != nil:
		slog.Error("lease exam machine", "enrollment", enrollment.ID, "machine", machine.ID, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not reserve a lab slot.")
		return
	}

	a.wakeLabWorkers()
	if session.Status == "starting" && !session.Launched() {
		a.launchSessionAsync(session, a.examLabImage(lab))
	}
	a.writeLabSession(w, session)
}

// handleStopExamMachine destroys one live machine session of the candidate's
// own enrollment and releases its slot immediately. The exam clock keeps
// running and the machine can be started again until the attempt expires.
func (a *API) handleStopExamMachine(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	machineID := strings.TrimSpace(r.PathValue("machineId"))
	if !uuidPattern.MatchString(id) || !uuidPattern.MatchString(machineID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam or machine identifier.")
		return
	}
	if ok, retry := a.limiter.allow("exam-machine-stop:"+user.ID, 20, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"You are stopping exam machines too quickly. Wait a moment and try again.")
		return
	}

	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()

	enrollment, err := a.store.ExamEnrollmentByIDForUser(ctx, id, user.ID)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	belongs := false
	for _, machine := range enrollment.Machines {
		if machine.ID == machineID {
			belongs = true
			break
		}
	}
	if !belongs {
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	}

	sessions, err := a.store.ExamEnrollmentSessions(ctx, id)
	if err != nil {
		a.fail(w, err)
		return
	}
	stopped := 0
	for _, session := range sessions {
		if session.ExamMachineID != machineID || !session.Live() {
			continue
		}
		if err := a.destroySession(ctx, session); err != nil {
			slog.Error("stop exam machine",
				"enrollment", id, "machine", machineID, "session", session.ID, "err", err)
			writeError(w, http.StatusBadGateway, "lab_stop_failed",
				"Could not stop the machine. It will still expire automatically.")
			return
		}
		if err := a.store.CloseLabSession(ctx, session.ID, "stopped"); err != nil {
			slog.Error("close exam machine session", "session", session.ID, "err", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not close the machine session.")
			return
		}
		stopped++
	}
	if stopped > 0 {
		a.wakeLabWorkers()
	}

	final, err := a.store.ExamEnrollmentByID(ctx, id)
	if err != nil {
		final = enrollment
	}
	message := "Exam machine stopped."
	if stopped == 0 {
		message = "The machine was not running."
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enrollment": a.presentEnrollment(ctx, final, true),
		"message":    message,
	})
}

// handleSubmitExamFlags accepts every collected flag in one field. All machine
// flags must match for the submission to be accepted.
func (a *API) handleSubmitExamFlags(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
		return
	}
	if ok, retry := a.limiter.allow("exam-flags:"+user.ID, 20, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"You are submitting flags too quickly. Wait a moment and try again.")
		return
	}

	var body struct {
		Flags string `json:"flags"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with a flags field.")
		return
	}
	tokens := splitExamFlags(body.Flags)
	if len(tokens) == 0 {
		writeError(w, http.StatusUnprocessableEntity, "flags_required",
			"Paste all collected flags in the single flags field.")
		return
	}
	if len(tokens) > maxExamFlagTokens {
		writeError(w, http.StatusUnprocessableEntity, "too_many_flags",
			fmt.Sprintf("Submit no more than %d flags at once.", maxExamFlagTokens))
		return
	}
	for _, token := range tokens {
		if len(token) > maxExamFlagLength {
			writeError(w, http.StatusUnprocessableEntity, "invalid_flag",
				"One of the submitted values is too long to be a flag.")
			return
		}
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()
	_, _ = a.store.ExpireExamEnrollments(ctx)

	sub, err := a.store.SubmitExamFlags(ctx, id, user.ID, tokens)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	case errors.Is(err, store.ErrExamCompleted):
		writeError(w, http.StatusConflict, "exam_completed", "This exam attempt is already completed.")
		return
	case errors.Is(err, store.ErrExamNotApproved):
		writeError(w, http.StatusConflict, "exam_not_approved", "Your enrollment is awaiting payment approval.")
		return
	case errors.Is(err, store.ErrExamNotStarted):
		writeError(w, http.StatusConflict, "exam_not_started", "Start the exam before submitting flags.")
		return
	case errors.Is(err, store.ErrExamExpired):
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case errors.Is(err, store.ErrExamNoMachines):
		writeError(w, http.StatusUnprocessableEntity, "no_machines", "This exam has no machines configured.")
		return
	case errors.Is(err, store.ErrExamMachineNotReady):
		writeError(w, http.StatusConflict, "machines_not_ready",
			"Every exam machine must be running before flags can be verified.")
		return
	case err != nil:
		a.fail(w, err)
		return
	}

	if !sub.FlagsAccepted {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error": "flags_incomplete",
			"message": fmt.Sprintf("%d of %d flags matched. Collect every machine's flag and submit all of them again.",
				sub.FlagsMatched, sub.FlagsTotal),
			"submission": sub,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"submission": sub,
		"message":    "All flags accepted.",
	})
}

// handleSubmitExamReport stores the written report and completes the attempt.
// The report can be submitted without all flags accepted; it stays downloadable
// for seven days from submission.
func (a *API) handleSubmitExamReport(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
		return
	}
	if ok, retry := a.limiter.allow("exam-report:"+user.ID, 6, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"Too many report uploads. Wait before trying again.")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxExamUploadBody)
	if err := r.ParseMultipartForm(maxExamUploadBody); err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large",
			"The report must be a PDF or DOCX file under 20 MB.")
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}

	file, header, err := r.FormFile("report")
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "missing_report", "Attach your report as a PDF or DOCX file.")
		return
	}
	defer file.Close()
	if header.Size > maxExamReportBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large", "The report must be 20 MB or smaller.")
		return
	}
	data, err := io.ReadAll(io.LimitReader(file, maxExamReportBytes+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, "upload_failed", "The report could not be read. Try again.")
		return
	}
	if len(data) == 0 {
		writeError(w, http.StatusUnprocessableEntity, "empty_report", "The attached report file is empty.")
		return
	}
	if len(data) > maxExamReportBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "upload_too_large", "The report must be 20 MB or smaller.")
		return
	}
	mime, ok := examReportMIME(data)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, "invalid_report",
			"Reports must be a PDF (.pdf) or Word (.docx) document.")
		return
	}
	filename := sanitizeExamFilename(header.Filename, examReportExt(mime))

	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	_, _ = a.store.ExpireExamEnrollments(ctx)

	sub, err := a.store.SubmitExamReport(ctx, id, user.ID, filename, mime, data)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	case errors.Is(err, store.ErrExamReportExists):
		writeError(w, http.StatusConflict, "report_exists", "A report has already been submitted for this attempt.")
		return
	case errors.Is(err, store.ErrExamNotApproved):
		writeError(w, http.StatusConflict, "exam_not_approved", "Your enrollment is awaiting payment approval.")
		return
	case errors.Is(err, store.ErrExamNotStarted):
		writeError(w, http.StatusConflict, "exam_not_started", "Start the exam before submitting the report.")
		return
	case errors.Is(err, store.ErrExamExpired):
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case err != nil:
		a.fail(w, err)
		return
	}

	// The attempt is complete: tear down every live exam machine so it stops
	// billing and the seats return to the pool.
	a.closeExamSessions(ctx, id)

	writeJSON(w, http.StatusOK, map[string]any{
		"submission":    sub,
		"message":       "Report submitted. The exam attempt is complete.",
		"retentionDays": store.ExamReportRetentionDays,
	})
}

// handleDownloadExamReport lets a candidate download their own report while the
// seven-day retention window is open.
func (a *API) handleDownloadExamReport(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()
	_, _ = a.store.PurgeExamArtifactsIfDue(ctx)

	filename, mime, data, err := a.store.ExamReportForUser(ctx, id, user.ID)
	if errors.Is(err, store.ErrExamReportUnavailable) {
		writeError(w, http.StatusNotFound, "report_unavailable",
			"Report not found, or its 7-day retention window has passed.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}
	writeExamReportDownload(w, filename, mime, data)
}

// --------------------------------------------------------------------------
// helpers

func (a *API) examLabImage(lab store.ExamLab) string {
	if lab.RuntimeImage != "" {
		return lab.RuntimeImage
	}
	if pool, ok := a.cfg.FlyPool(config.ProviderFlyPaid); ok {
		return pool.Image
	}
	return ""
}

// examHostReady fails closed when the paid pool, the shared hub or the monthly
// pool budget cannot host exam machines.
func (a *API) examHostReady(ctx context.Context) error {
	if _, ok := a.cfg.FlyPool(config.ProviderFlyPaid); !ok {
		return errExamHostUnavailable
	}
	client := a.flyClient(config.ProviderFlyPaid)
	if client == nil || !client.Enabled() {
		return errExamHostUnavailable
	}
	if a.vpnHub == nil || !a.vpnHub.Enabled() || !a.cfg.VPNHubEnabled() {
		return errExamVPNUnavailable
	}
	used, limit, reached, err := a.paidPoolBudget(ctx)
	if err != nil {
		slog.Error("read paid pool monthly usage for exam", "err", err)
		return err
	}
	if reached {
		slog.Warn("paid pool monthly budget reached; exam launch blocked",
			"used_seconds", used, "limit_seconds", limit)
		return errExamBudgetReached
	}
	return nil
}

func (a *API) writeExamHostError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errExamHostUnavailable):
		writeError(w, http.StatusServiceUnavailable, "lab_hosting_unavailable",
			"Paid lab hosting is not configured on this deployment yet.")
	case errors.Is(err, errExamVPNUnavailable):
		writeError(w, http.StatusServiceUnavailable, "vpn_hub_unavailable",
			"VPN lab hosting is not configured on this deployment yet.")
	case errors.Is(err, errExamBudgetReached):
		writeError(w, http.StatusServiceUnavailable, "paid_pool_budget_reached",
			"Paid lab capacity has reached its monthly safety budget. Try again next month or contact the operator.")
	default:
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not check exam lab capacity.")
	}
}

// presentEnrollment renders each machine's current session for a response.
// Admin views pass withHealth=false, which also strips VPN key material.
func (a *API) presentEnrollment(ctx context.Context, en store.ExamEnrollment, withHealth bool) store.ExamEnrollment {
	now := time.Now().UTC()
	for i := range en.Machines {
		if en.Machines[i].Session == nil {
			continue
		}
		sess := *en.Machines[i].Session
		if sess.Live() && !sess.ExpiresAt.After(now) {
			sess.Status = "expired"
		}
		sess = a.presentLabSession(sess)
		if !withHealth {
			sess.VPNConf = ""
			sess.VPNRelayConf = ""
			sess.VPNRelayEndpoint = ""
			sess.VPNRelayToken = ""
			sess.VPNRelay = nil
			sess.VPNHealth = nil
			sess.Transport = ""
		} else if sess.Status == "running" && sess.Provider == config.ProviderFlyPaid && sess.VPNConf != "" {
			a.attachVPNHealth(ctx, &sess)
		}
		en.Machines[i].Session = &sess
	}
	return en
}

// startExamMachines leases and launches every machine that is not already
// running for an approved attempt. It is safe to call again after a partial
// failure: live machines are skipped and missing ones are retried.
func (a *API) startExamMachines(ctx context.Context, en store.ExamEnrollment) {
	pool, ok := a.cfg.FlyPool(config.ProviderFlyPaid)
	if !ok || len(en.Machines) == 0 {
		return
	}
	now := time.Now().UTC()
	for _, machine := range en.Machines {
		if machine.Session != nil && machine.Session.Live() && machine.Session.ExpiresAt.After(now) {
			if machine.Session.Status == "starting" && !machine.Session.Launched() {
				if lab, err := a.store.ExamLabBySlug(ctx, machine.LabSlug); err == nil {
					a.launchSessionAsync(*machine.Session, a.examLabImage(lab))
				}
			}
			continue
		}
		lab, err := a.store.ExamLabBySlug(ctx, machine.LabSlug)
		if err != nil {
			slog.Error("exam machine lab lookup", "enrollment", en.ID, "lab", machine.LabSlug, "err", err)
			continue
		}
		session, err := a.store.LeaseExamLabSession(ctx, store.ExamLeaseInput{
			EnrollmentID:  en.ID,
			ExamMachineID: machine.ID,
			UserID:        en.UserID,
			LabID:         lab.ID,
			Slug:          lab.Slug,
			Provider:      config.ProviderFlyPaid,
			Region:        pool.Region,
		}, pool.Slots)
		if err != nil {
			slog.Error("lease exam machine", "enrollment", en.ID, "machine", machine.ID, "err", err)
			continue
		}
		a.wakeLabWorkers()
		if session.Status == "starting" && !session.Launched() {
			a.launchSessionAsync(session, a.examLabImage(lab))
		}
	}
}

// closeExamSessions destroys every live machine of a completed attempt. A
// failed teardown is logged and retried by the reaper when the fixed expiry
// passes.
func (a *API) closeExamSessions(ctx context.Context, enrollmentID string) {
	sessions, err := a.store.ExamEnrollmentSessions(ctx, enrollmentID)
	if err != nil {
		slog.Error("exam sessions lookup", "enrollment", enrollmentID, "err", err)
		return
	}
	closed := false
	for _, session := range sessions {
		if !session.Live() {
			continue
		}
		closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
		if err := a.destroySession(closeCtx, session); err != nil {
			slog.Error("destroy exam session", "session", session.ID, "provider", session.Provider, "err", err)
			cancel()
			continue
		}
		if err := a.store.CloseLabSession(closeCtx, session.ID, "stopped"); err != nil {
			slog.Error("close exam session", "session", session.ID, "err", err)
			cancel()
			continue
		}
		cancel()
		closed = true
	}
	if closed {
		a.wakeLabWorkers()
	}
}

// --------------------------------------------------------------------------
// admin exam management

func (a *API) handleAdminExams(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.AllExams(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	machineIDs := make([]string, 0, 8)
	for i := range items {
		for j := range items[i].Machines {
			machineIDs = append(machineIDs, items[i].Machines[j].ID)
		}
	}
	sessions, err := a.store.LiveAdminExamMachineSessions(ctx, machineIDs)
	if err != nil {
		slog.Error("admin exam test sessions", "err", err)
	} else {
		for i := range items {
			for j := range items[i].Machines {
				if sess, ok := sessions[items[i].Machines[j].ID]; ok {
					presented := a.presentAdminTestSession(sess)
					items[i].Machines[j].TestSession = &presented
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) handleAdminCreateExam(w http.ResponseWriter, r *http.Request) {
	var body examBody
	if err := decodeExamBody(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with the exam fields.")
		return
	}
	in, problem := validateExamInput(body, true)
	if problem != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_exam", problem)
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	exam, err := a.store.CreateExam(ctx, in)
	if errors.Is(err, store.ErrExamSlugTaken) {
		writeError(w, http.StatusConflict, "slug_taken", "That exam slug is already in use. Pick another.")
		return
	}
	if errors.Is(err, store.ErrExamPathNotFound) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_path",
			"That learning path does not exist. Pick an existing path or leave the field empty.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"exam": exam})
}

func (a *API) handleAdminUpdateExam(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam identifier.")
		return
	}
	var body examBody
	if err := decodeExamBody(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with the exam fields.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	existing, err := a.store.ExamByID(ctx, id)
	if errors.Is(err, store.ErrExamNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Exam not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	in, problem := validateExamInput(body, existing.IsActive)
	if problem != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_exam", problem)
		return
	}
	exam, err := a.store.UpdateExam(ctx, id, in)
	switch {
	case errors.Is(err, store.ErrExamNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Exam not found.")
		return
	case errors.Is(err, store.ErrExamSlugTaken):
		writeError(w, http.StatusConflict, "slug_taken", "That exam slug is already in use. Pick another.")
		return
	case errors.Is(err, store.ErrExamPathNotFound):
		writeError(w, http.StatusUnprocessableEntity, "invalid_path",
			"That learning path does not exist. Pick an existing path or leave the field empty.")
		return
	case err != nil:
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"exam": exam})
}

func (a *API) handleAdminDeleteExam(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	err := a.store.DeleteExam(ctx, id)
	switch {
	case errors.Is(err, store.ErrExamNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Exam not found.")
		return
	case errors.Is(err, store.ErrExamInUse):
		writeError(w, http.StatusConflict, "exam_in_use",
			"Exams with enrollments cannot be deleted. Deactivate the exam instead.")
		return
	case errors.Is(err, store.ErrExamMachineTestLive):
		writeError(w, http.StatusConflict, "test_machine_live",
			"Stop the live admin test machine on this exam before deleting it.")
		return
	case err != nil:
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true, "message": "Exam deleted."})
}

func (a *API) handleAdminAddExamMachine(w http.ResponseWriter, r *http.Request) {
	examID := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(examID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam identifier.")
		return
	}
	var body struct {
		LabSlug     string `json:"labSlug"`
		Title       string `json:"title"`
		Description string `json:"description"`
		Position    int    `json:"position"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON body with the machine fields.")
		return
	}
	in := store.ExamMachineInput{
		LabSlug:     strings.ToLower(strings.TrimSpace(body.LabSlug)),
		Title:       strings.TrimSpace(body.Title),
		Description: strings.TrimSpace(body.Description),
		Position:    body.Position,
	}
	switch {
	case !slugPattern.MatchString(in.LabSlug):
		writeError(w, http.StatusUnprocessableEntity, "invalid_lab", "Choose a runnable lab for this machine.")
		return
	case len([]rune(in.Title)) > 120:
		writeError(w, http.StatusUnprocessableEntity, "invalid_title", "Machine title must be 120 characters or fewer.")
		return
	case len([]rune(in.Description)) > 1000:
		writeError(w, http.StatusUnprocessableEntity, "invalid_description",
			"Machine description must be 1000 characters or fewer.")
		return
	case in.Position < 0 || in.Position > 1000:
		writeError(w, http.StatusUnprocessableEntity, "invalid_position", "Position must be between 0 and 1000.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	machine, err := a.store.AddExamMachine(ctx, examID, in)
	switch {
	case errors.Is(err, store.ErrExamNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Exam not found.")
		return
	case errors.Is(err, store.ErrExamInUse):
		writeError(w, http.StatusConflict, "exam_in_use",
			"Machines are locked once candidates have enrolled in this exam.")
		return
	case errors.Is(err, store.ErrExamLabNotFound):
		writeError(w, http.StatusUnprocessableEntity, "lab_not_runnable",
			"That lab is not an active runnable lab.")
		return
	case err != nil:
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"machine": machine})
}

func (a *API) handleAdminRemoveExamMachine(w http.ResponseWriter, r *http.Request) {
	examID := strings.TrimSpace(r.PathValue("id"))
	machineID := strings.TrimSpace(r.PathValue("machineId"))
	if !uuidPattern.MatchString(examID) || !uuidPattern.MatchString(machineID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam or machine identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	err := a.store.DeleteExamMachine(ctx, examID, machineID)
	switch {
	case errors.Is(err, store.ErrExamNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Exam not found.")
		return
	case errors.Is(err, store.ErrExamMachineNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Machine not found.")
		return
	case errors.Is(err, store.ErrExamInUse):
		writeError(w, http.StatusConflict, "exam_in_use",
			"Machines are locked once candidates have enrolled in this exam.")
		return
	case errors.Is(err, store.ErrExamMachineTestLive):
		writeError(w, http.StatusConflict, "test_machine_live",
			"Stop the live admin test session on this machine before removing it.")
		return
	case err != nil:
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true, "message": "Machine removed."})
}

func (a *API) handleAdminExamVouchers(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.AdminExamVouchers(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) handleAdminCreateExamVoucher(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ExamID         string `json:"examId"`
		Label          string `json:"label"`
		MaxRedemptions int    `json:"maxRedemptions"`
		ExpiresAt      string `json:"expiresAt"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}

	body.ExamID = strings.TrimSpace(body.ExamID)
	body.Label = strings.TrimSpace(body.Label)
	switch {
	case !uuidPattern.MatchString(body.ExamID):
		writeError(w, http.StatusBadRequest, "invalid_exam", "Choose an exam for this voucher code.")
		return
	case len([]rune(body.Label)) > 80:
		writeError(w, http.StatusUnprocessableEntity, "invalid_label", "Label must be 80 characters or fewer.")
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

	voucher, err := a.store.CreateExamVoucher(ctx, adminID, store.ExamVoucherInput{
		ExamID:         body.ExamID,
		Label:          body.Label,
		MaxRedemptions: body.MaxRedemptions,
		ExpiresAt:      expires,
	})
	if errors.Is(err, store.ErrExamNotFound) {
		writeError(w, http.StatusNotFound, "exam_not_found", "That exam is not available.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, voucher)
}

func (a *API) handleAdminUpdateExamVoucher(w http.ResponseWriter, r *http.Request) {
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

	voucher, err := a.store.SetExamVoucherActive(ctx, id, *body.IsActive)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Exam voucher not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, voucher)
}

func (a *API) handleAdminDeleteExamVoucher(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid voucher identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.DeleteExamVoucher(ctx, id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "Exam voucher not found.")
			return
		}
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (a *API) handleAdminExamLabs(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.ExamLabs(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) handleAdminExamPaths(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	paths, err := a.store.Paths(ctx, "")
	if err != nil {
		a.adminFail(w, err)
		return
	}
	items := make([]map[string]any, 0, len(paths))
	for _, p := range paths {
		items = append(items, map[string]any{
			"slug":     p.Slug,
			"title":    p.Title,
			"tagline":  p.Tagline,
			"labCount": p.LabCount,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// handleAdminPurgeExams expires elapsed attempts and deletes report/receipt
// bytes past their retention windows. The scheduled maintenance job calls it.
func (a *API) handleAdminPurgeExams(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	expired, err := a.store.ExpireExamEnrollments(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	reports, receipts, err := a.store.PurgeExamArtifacts(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enrollmentsExpired":           expired,
		"reportsPurged":                reports,
		"receiptsPurged":               receipts,
		"reportRetentionDays":          store.ExamReportRetentionDays,
		"receiptRetentionBusinessDays": store.ExamReceiptRetentionBusinessDays,
	})
}

func (a *API) handleAdminExamEnrollments(w http.ResponseWriter, r *http.Request) {
	examID := strings.TrimSpace(r.URL.Query().Get("exam"))
	if examID != "" && !uuidPattern.MatchString(examID) {
		writeError(w, http.StatusBadRequest, "invalid_exam", "Invalid exam filter.")
		return
	}
	status := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("status")))
	if status != "" && !examStatuses[status] {
		writeError(w, http.StatusBadRequest, "invalid_status", "Unknown enrollment status filter.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	_, _ = a.store.ExpireExamEnrollments(ctx)
	_, _ = a.store.PurgeExamArtifactsIfDue(ctx)

	items, err := a.store.AdminExamEnrollments(ctx, examID, status)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	for i := range items {
		items[i] = a.presentEnrollment(ctx, items[i], false)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":               items,
		"reportRetentionDays": store.ExamReportRetentionDays,
	})
}

func (a *API) handleAdminExamReceipt(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()
	_, _ = a.store.PurgeExamArtifactsIfDue(ctx)

	mime, data, err := a.store.ExamEnrollmentReceipt(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found",
			"Receipt not found, or it was deleted after the 3-business-day retention window.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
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

func (a *API) handleAdminExamReport(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
		return
	}
	ctx, cancel := a.requestContext(r)
	defer cancel()
	_, _ = a.store.PurgeExamArtifactsIfDue(ctx)

	filename, mime, data, err := a.store.ExamReportAdmin(ctx, id)
	if errors.Is(err, store.ErrExamReportUnavailable) {
		writeError(w, http.StatusNotFound, "report_unavailable",
			"Report not found, or its 7-day retention window has passed.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeExamReportDownload(w, filename, mime, data)
}

// handleAdminApproveExamEnrollment verifies payment manually. Approval does
// not start the exam clock or provision machines; the candidate starts the
// exam when they choose to.
func (a *API) handleAdminApproveExamEnrollment(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
		return
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	_, _ = a.store.ExpireExamEnrollments(ctx)

	enrollment, err := a.store.ExamEnrollmentByID(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	if enrollment.Status != "pending" && enrollment.Status != "approved" {
		writeError(w, http.StatusConflict, "already_reviewed",
			"This enrollment has already been reviewed.")
		return
	}
	if len(enrollment.Machines) == 0 {
		writeError(w, http.StatusUnprocessableEntity, "no_machines",
			"Add at least one machine to this exam before approving enrollment.")
		return
	}

	approved, err := a.store.ApproveExamEnrollment(ctx, id, reviewer)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	case errors.Is(err, store.ErrExamAlreadyReviewed):
		writeError(w, http.StatusConflict, "already_reviewed",
			"This enrollment has already been reviewed.")
		return
	case errors.Is(err, store.ErrExamNoMachines):
		writeError(w, http.StatusUnprocessableEntity, "no_machines",
			"Add at least one machine to this exam before approving enrollment.")
		return
	case err != nil:
		a.adminFail(w, err)
		return
	}

	final, err := a.store.ExamEnrollmentByID(ctx, id)
	if err != nil {
		final = approved
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enrollment": a.presentEnrollment(ctx, final, false),
		"message":    "Enrollment approved. The candidate can start the exam when ready.",
	})
}

func (a *API) handleAdminRejectExamEnrollment(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid enrollment identifier.")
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
		body.Note = "The payment could not be verified."
	}
	reviewer := ""
	if user := userFrom(r); user != nil {
		reviewer = user.ID
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	enrollment, err := a.store.RejectExamEnrollment(ctx, id, reviewer, body.Note)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	case errors.Is(err, store.ErrExamAlreadyReviewed):
		writeError(w, http.StatusConflict, "already_reviewed",
			"This enrollment has already been reviewed.")
		return
	case err != nil:
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enrollment": enrollment,
		"message":    "Enrollment rejected.",
	})
}

// handleAdminStartExamMachine lets an operator start one machine of an
// approved attempt. It mirrors the candidate's start endpoint but is scoped
// to the enrollment owner and the fixed exam clock.
func (a *API) handleAdminStartExamMachine(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	machineID := strings.TrimSpace(r.PathValue("machineId"))
	if !uuidPattern.MatchString(id) || !uuidPattern.MatchString(machineID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam or machine identifier.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	_, _ = a.store.ExpireExamEnrollments(ctx)

	enrollment, err := a.store.ExamEnrollmentByID(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	switch enrollment.Status {
	case "approved":
	case "completed":
		writeError(w, http.StatusConflict, "exam_completed", "This exam attempt is already completed.")
		return
	case "expired":
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case "rejected":
		writeError(w, http.StatusConflict, "exam_not_approved", "This enrollment was rejected.")
		return
	default:
		writeError(w, http.StatusConflict, "exam_not_approved",
			"Approve the enrollment before starting its machines.")
		return
	}
	if enrollment.ExpiresAt == nil {
		writeError(w, http.StatusConflict, "exam_not_started",
			"The candidate has not started this exam yet.")
		return
	}
	if !enrollment.ExpiresAt.After(time.Now().UTC()) {
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	}

	var machine *store.ExamMachineState
	for i := range enrollment.Machines {
		if enrollment.Machines[i].ID == machineID {
			machine = &enrollment.Machines[i]
			break
		}
	}
	if machine == nil {
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	}

	if err := a.examHostReady(ctx); err != nil {
		a.writeExamHostError(w, err)
		return
	}
	pool, _ := a.cfg.FlyPool(config.ProviderFlyPaid)

	lab, err := a.store.ExamLabBySlug(ctx, machine.LabSlug)
	if errors.Is(err, store.ErrExamLabNotFound) {
		writeError(w, http.StatusUnprocessableEntity, "lab_not_runnable",
			"This exam machine is not runnable right now. Contact the operator.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}

	session, err := a.store.LeaseExamLabSession(ctx, store.ExamLeaseInput{
		EnrollmentID:  enrollment.ID,
		ExamMachineID: machine.ID,
		UserID:        enrollment.UserID,
		LabID:         lab.ID,
		Slug:          lab.Slug,
		Provider:      config.ProviderFlyPaid,
		Region:        pool.Region,
	}, pool.Slots)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	case errors.Is(err, store.ErrExamCompleted):
		writeError(w, http.StatusConflict, "exam_completed", "This exam attempt is already completed.")
		return
	case errors.Is(err, store.ErrExamNotApproved):
		writeError(w, http.StatusConflict, "exam_not_approved", "Approve the enrollment before starting its machines.")
		return
	case errors.Is(err, store.ErrExamNotStarted):
		writeError(w, http.StatusConflict, "exam_not_started",
			"The candidate has not started this exam yet.")
		return
	case errors.Is(err, store.ErrExamExpired):
		writeError(w, http.StatusConflict, "exam_expired", "The time window for this exam has ended.")
		return
	case errors.Is(err, store.ErrExamMachineNotFound):
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	case err != nil:
		slog.Error("lease exam machine", "enrollment", enrollment.ID, "machine", machine.ID, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not reserve a lab slot.")
		return
	}

	a.wakeLabWorkers()
	if session.Status == "starting" && !session.Launched() {
		a.launchSessionAsync(session, a.examLabImage(lab))
	}

	final, err := a.store.ExamEnrollmentByID(ctx, id)
	if err != nil {
		final = enrollment
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enrollment": a.presentEnrollment(ctx, final, false),
		"message":    "Exam machine reserved. Provisioning started.",
	})
}

// handleAdminStopExamMachine destroys one machine's live session and releases
// its slot immediately. The exam clock keeps running and the machine can be
// started again until the attempt expires.
func (a *API) handleAdminStopExamMachine(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	machineID := strings.TrimSpace(r.PathValue("machineId"))
	if !uuidPattern.MatchString(id) || !uuidPattern.MatchString(machineID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam or machine identifier.")
		return
	}

	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()

	enrollment, err := a.store.ExamEnrollmentByID(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Enrollment not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	belongs := false
	for _, machine := range enrollment.Machines {
		if machine.ID == machineID {
			belongs = true
			break
		}
	}
	if !belongs {
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	}

	sessions, err := a.store.ExamEnrollmentSessions(ctx, id)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	stopped := 0
	for _, session := range sessions {
		if session.ExamMachineID != machineID || !session.Live() {
			continue
		}
		if err := a.destroySession(ctx, session); err != nil {
			slog.Error("admin stop exam machine",
				"enrollment", id, "machine", machineID, "session", session.ID, "err", err)
			writeError(w, http.StatusBadGateway, "lab_stop_failed",
				"Could not stop the machine. It will still expire automatically.")
			return
		}
		if err := a.store.CloseLabSession(ctx, session.ID, "stopped"); err != nil {
			slog.Error("close exam machine session", "session", session.ID, "err", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not close the machine session.")
			return
		}
		stopped++
	}
	if stopped > 0 {
		a.wakeLabWorkers()
	}

	final, err := a.store.ExamEnrollmentByID(ctx, id)
	if err != nil {
		final = enrollment
	}
	message := "Exam machine stopped."
	if stopped == 0 {
		message = "The machine was not running."
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enrollment": a.presentEnrollment(ctx, final, false),
		"message":    message,
	})
}

// --------------------------------------------------------------------------
// admin direct exam machine tests

// presentAdminTestSession renders an admin-only test session the same way an
// enrollment session is rendered for admins: expired rows are marked expired
// and VPN key material is stripped.
func (a *API) presentAdminTestSession(sess store.LabSession) store.LabSession {
	now := time.Now().UTC()
	if sess.Live() && !sess.ExpiresAt.After(now) {
		sess.Status = "expired"
	}
	sess = a.presentLabSession(sess)
	sess.VPNConf = ""
	sess.VPNRelayConf = ""
	sess.VPNRelayEndpoint = ""
	sess.VPNRelayToken = ""
	sess.VPNRelay = nil
	sess.VPNHealth = nil
	sess.Transport = ""
	return sess
}

// adminTestOwnerID picks the user row that owns admin-only artifacts. Signed-in
// administrators own their own; shared-token requests fall back to the primary
// admin account.
func (a *API) adminTestOwnerID(ctx context.Context, r *http.Request) (string, error) {
	if user := userFrom(r); user != nil {
		return user.ID, nil
	}
	return a.store.AdminOwnerID(ctx)
}

// handleAdminStartExamMachineTest boots any exam machine directly, without a
// candidate enrollment, so operators can verify the exact student challenge.
func (a *API) handleAdminStartExamMachineTest(w http.ResponseWriter, r *http.Request) {
	examID := strings.TrimSpace(r.PathValue("id"))
	machineID := strings.TrimSpace(r.PathValue("machineId"))
	if !uuidPattern.MatchString(examID) || !uuidPattern.MatchString(machineID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam or machine identifier.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	exam, err := a.store.ExamByID(ctx, examID)
	if errors.Is(err, store.ErrExamNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Exam not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	var machine *store.ExamMachine
	for i := range exam.Machines {
		if exam.Machines[i].ID == machineID {
			machine = &exam.Machines[i]
			break
		}
	}
	if machine == nil {
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	}

	ownerID, err := a.adminTestOwnerID(ctx, r)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusForbidden, "admin_account_required",
			"Sign in with an administrator account before launching test machines.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}

	if err := a.examHostReady(ctx); err != nil {
		a.writeExamHostError(w, err)
		return
	}
	pool, _ := a.cfg.FlyPool(config.ProviderFlyPaid)

	lab, err := a.store.ExamLabBySlug(ctx, machine.LabSlug)
	if errors.Is(err, store.ErrExamLabNotFound) {
		writeError(w, http.StatusUnprocessableEntity, "lab_not_runnable",
			"This exam machine is not runnable right now.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}

	session, err := a.store.LeaseAdminExamMachineSession(ctx, store.AdminExamLeaseInput{
		ExamID:        exam.ID,
		ExamMachineID: machine.ID,
		UserID:        ownerID,
		LabID:         lab.ID,
		Slug:          lab.Slug,
		Provider:      config.ProviderFlyPaid,
		Region:        pool.Region,
		TTL:           pool.TTL,
	}, pool.Slots)
	switch {
	case errors.Is(err, store.ErrExamMachineNotFound):
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	case err != nil:
		slog.Error("lease admin exam test", "exam", examID, "machine", machineID, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not reserve a lab slot.")
		return
	}

	a.wakeLabWorkers()
	if session.Status == "starting" && !session.Launched() {
		a.launchSessionAsync(session, a.examLabImage(lab))
	}

	message := "Test machine reserved. Provisioning started."
	switch session.Status {
	case "queued":
		message = "Test machine queued. It will provision as soon as a slot frees up."
	case "running":
		message = "Test machine is already running."
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"session": a.presentAdminTestSession(session),
		"message": message,
	})
}

// handleAdminStopExamMachineTest destroys any live admin test session on one
// exam machine and releases its slot immediately.
func (a *API) handleAdminStopExamMachineTest(w http.ResponseWriter, r *http.Request) {
	examID := strings.TrimSpace(r.PathValue("id"))
	machineID := strings.TrimSpace(r.PathValue("machineId"))
	if !uuidPattern.MatchString(examID) || !uuidPattern.MatchString(machineID) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid exam or machine identifier.")
		return
	}

	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Second)
	defer cancel()

	exam, err := a.store.ExamByID(ctx, examID)
	if errors.Is(err, store.ErrExamNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Exam not found.")
		return
	}
	if err != nil {
		a.adminFail(w, err)
		return
	}
	belongs := false
	for _, machine := range exam.Machines {
		if machine.ID == machineID {
			belongs = true
			break
		}
	}
	if !belongs {
		writeError(w, http.StatusNotFound, "machine_not_found", "Machine not found in this exam.")
		return
	}

	sessions, err := a.store.AdminExamMachineLiveSessions(ctx, machineID)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	stopped := 0
	for _, session := range sessions {
		if !session.Live() {
			continue
		}
		if err := a.destroySession(ctx, session); err != nil {
			slog.Error("admin stop exam test machine",
				"exam", examID, "machine", machineID, "session", session.ID, "err", err)
			writeError(w, http.StatusBadGateway, "lab_stop_failed",
				"Could not stop the test machine. It will still expire automatically.")
			return
		}
		if err := a.store.CloseLabSession(ctx, session.ID, "stopped"); err != nil {
			slog.Error("close admin exam test session", "session", session.ID, "err", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not close the test session.")
			return
		}
		stopped++
	}
	if stopped > 0 {
		a.wakeLabWorkers()
	}

	message := "Test machine stopped."
	if stopped == 0 {
		message = "No test machine was running."
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"stopped": stopped > 0,
		"message": message,
	})
}

// --------------------------------------------------------------------------
// validation, parsing and report helpers

type examDifferentiatorBody struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

type examReportSectionBody struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

type examBody struct {
	Slug               string                   `json:"slug"`
	Title              string                   `json:"title"`
	Tagline            string                   `json:"tagline"`
	Description        string                   `json:"description"`
	Code               string                   `json:"code"`
	ArtworkURL         string                   `json:"artworkUrl"`
	PrerequisitePath   string                   `json:"prerequisitePath"`
	Audience           string                   `json:"audience"`
	PricePKR           int                      `json:"pricePkr"`
	DurationMinutes    int                      `json:"durationMinutes"`
	IsActive           *bool                    `json:"isActive"`
	Differentiators    []examDifferentiatorBody `json:"differentiators"`
	ReportTemplateName string                   `json:"reportTemplateName"`
	ReportTemplateURL  string                   `json:"reportTemplateUrl"`
	ReportSections     []examReportSectionBody  `json:"reportSections"`
}

func decodeExamBody(w http.ResponseWriter, r *http.Request, dst *examBody) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

func validExamArtworkURL(raw string) bool {
	lower := strings.ToLower(raw)
	if strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "http://") {
		return true
	}
	return strings.HasPrefix(raw, "/") && !strings.HasPrefix(raw, "//")
}

func validateExamInput(body examBody, defaultActive bool) (store.ExamInput, string) {
	in := store.ExamInput{
		Slug:               strings.ToLower(strings.TrimSpace(body.Slug)),
		Title:              strings.TrimSpace(body.Title),
		Tagline:            strings.TrimSpace(body.Tagline),
		Description:        strings.TrimSpace(body.Description),
		Code:               strings.ToUpper(strings.TrimSpace(body.Code)),
		ArtworkURL:         strings.TrimSpace(body.ArtworkURL),
		PrerequisitePath:   strings.ToLower(strings.TrimSpace(body.PrerequisitePath)),
		Audience:           strings.TrimSpace(body.Audience),
		ReportTemplateName: strings.TrimSpace(body.ReportTemplateName),
		ReportTemplateURL:  strings.TrimSpace(body.ReportTemplateURL),
		PricePKR:           body.PricePKR,
		DurationMinutes:    body.DurationMinutes,
		IsActive:           defaultActive,
	}
	if body.IsActive != nil {
		in.IsActive = *body.IsActive
	}
	switch {
	case !slugPattern.MatchString(in.Slug):
		return store.ExamInput{}, "Use a lowercase slug of letters, digits and hyphens (at least 2 characters)."
	case in.Title == "" || len([]rune(in.Title)) > 120:
		return store.ExamInput{}, "Title is required and must be 120 characters or fewer."
	case len([]rune(in.Tagline)) > 160:
		return store.ExamInput{}, "Tagline must be 160 characters or fewer."
	case len([]rune(in.Description)) > 4000:
		return store.ExamInput{}, "Description must be 4000 characters or fewer."
	case in.Code != "" && !examCodePattern.MatchString(in.Code):
		return store.ExamInput{}, "Code must be 1–12 uppercase letters, digits or hyphens (for example SOC-L1)."
	case len([]rune(in.ArtworkURL)) > 500:
		return store.ExamInput{}, "Artwork URL must be 500 characters or fewer."
	case in.ArtworkURL != "" && !validExamArtworkURL(in.ArtworkURL):
		return store.ExamInput{}, "Artwork must be a full http(s) URL or a root-relative path like /assets/img/art.png."
	case in.PrerequisitePath != "" && !slugPattern.MatchString(in.PrerequisitePath):
		return store.ExamInput{}, "Prerequisite path must be a lowercase path slug."
	case len([]rune(in.Audience)) > 2000:
		return store.ExamInput{}, "Audience must be 2000 characters or fewer."
	case len([]rune(in.ReportTemplateName)) > 120:
		return store.ExamInput{}, "Report template name must be 120 characters or fewer."
	case len([]rune(in.ReportTemplateURL)) > 500:
		return store.ExamInput{}, "Report template URL must be 500 characters or fewer."
	case in.ReportTemplateURL != "" && !validExamArtworkURL(in.ReportTemplateURL):
		return store.ExamInput{}, "Report template must be a full http(s) URL or a root-relative path like /assets/downloads/template.docx."
	case len(body.ReportSections) > 8:
		return store.ExamInput{}, "List at most 8 report sections."
	case in.PricePKR < 0 || in.PricePKR > 1000000:
		return store.ExamInput{}, "Price must be between 0 and 1,000,000 PKR."
	case in.DurationMinutes < 15:
		return store.ExamInput{}, "Duration must be at least 15 minutes."
	case len(body.Differentiators) > 8:
		return store.ExamInput{}, "List at most 8 key differentiators."
	}
	in.Differentiators = make([]store.ExamDifferentiator, 0, len(body.Differentiators))
	for _, d := range body.Differentiators {
		title := strings.TrimSpace(d.Title)
		text := strings.TrimSpace(d.Body)
		if title == "" && text == "" {
			continue
		}
		if title == "" || len([]rune(title)) > 80 {
			return store.ExamInput{}, "Each differentiator needs a title of 80 characters or fewer."
		}
		if text == "" || len([]rune(text)) > 400 {
			return store.ExamInput{}, "Each differentiator needs body text of 400 characters or fewer."
		}
		in.Differentiators = append(in.Differentiators, store.ExamDifferentiator{Title: title, Body: text})
	}
	in.ReportSections = make([]store.ExamReportSection, 0, len(body.ReportSections))
	for _, s := range body.ReportSections {
		title := strings.TrimSpace(s.Title)
		text := strings.TrimSpace(s.Body)
		if title == "" && text == "" {
			continue
		}
		if title == "" || len([]rune(title)) > 80 {
			return store.ExamInput{}, "Each report section needs a title of 80 characters or fewer."
		}
		if text == "" || len([]rune(text)) > 400 {
			return store.ExamInput{}, "Each report section needs a description of 400 characters or fewer."
		}
		in.ReportSections = append(in.ReportSections, store.ExamReportSection{Title: title, Body: text})
	}
	return in, ""
}

// attachExamPrerequisites resolves each exam's gating learning path against the
// viewer's path progress so the catalog and detail page can show a completion
// ring before a voucher is requested.
func attachExamPrerequisites(exams []store.Exam, paths []store.LabPath) {
	bySlug := make(map[string]store.LabPath, len(paths))
	for _, p := range paths {
		bySlug[p.Slug] = p
	}
	for i := range exams {
		slug := exams[i].PrerequisitePath
		if slug == "" {
			continue
		}
		p, ok := bySlug[slug]
		if !ok {
			continue
		}
		exams[i].Prerequisite = &store.ExamPrerequisite{
			Slug:        p.Slug,
			Title:       p.Title,
			Tagline:     p.Tagline,
			LabCount:    p.LabCount,
			SolvedCount: p.SolvedCount,
			Completed:   p.LabCount > 0 && p.SolvedCount >= p.LabCount,
		}
	}
}

// ensureExamPrerequisite blocks voucher requests until every lab in the exam's
// gating learning path is solved. A missing or empty path leaves the exam open.
func (a *API) ensureExamPrerequisite(ctx context.Context, cid string, exam store.Exam) error {
	if exam.PrerequisitePath == "" {
		return nil
	}
	paths, err := a.store.Paths(ctx, cid)
	if err != nil {
		return err
	}
	for _, p := range paths {
		if p.Slug != exam.PrerequisitePath {
			continue
		}
		if p.LabCount > 0 && p.SolvedCount >= p.LabCount {
			return nil
		}
		return store.ErrExamPathIncomplete
	}
	return nil
}

// splitExamFlags turns the single flags field into individual tokens. Flags are
// separated by newlines, spaces, commas, semicolons or pipes; duplicates are
// dropped before hashing.
func splitExamFlags(raw string) []string {
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		switch r {
		case ' ', '\t', '\n', '\r', ',', ';', '|':
			return true
		}
		return false
	})
	out := make([]string, 0, len(fields))
	seen := map[string]bool{}
	for _, field := range fields {
		field = strings.TrimSpace(field)
		if field == "" || seen[field] {
			continue
		}
		seen[field] = true
		out = append(out, field)
	}
	return out
}

// examReportMIME detects the two accepted report formats from file content:
// PDF by its header and DOCX by the OOXML word/document.xml entry inside the
// ZIP container. The client-supplied filename and content type are ignored.
func examReportMIME(data []byte) (string, bool) {
	if len(data) >= 5 && bytes.Equal(data[:5], []byte("%PDF-")) {
		return "application/pdf", true
	}
	if len(data) >= 4 && data[0] == 'P' && data[1] == 'K' &&
		(data[2] == 3 || data[2] == 5 || data[2] == 7) &&
		(data[3] == 4 || data[3] == 6 || data[3] == 8) {
		zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if err == nil {
			for i, entry := range zr.File {
				if i >= 2000 {
					break
				}
				if strings.EqualFold(entry.Name, "word/document.xml") {
					return "application/vnd.openxmlformats-officedocument.wordprocessingml.document", true
				}
			}
		}
	}
	return "", false
}

func examReportExt(mime string) string {
	if mime == "application/pdf" {
		return ".pdf"
	}
	return ".docx"
}

// sanitizeExamFilename keeps a short ASCII basename with the extension that
// matches the detected report format, so Content-Disposition is always safe.
func sanitizeExamFilename(raw, ext string) string {
	raw = strings.ReplaceAll(raw, "\\", "/")
	raw = filepath.Base(raw)
	var b strings.Builder
	for _, r := range raw {
		if b.Len() >= 100 {
			break
		}
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9',
			r == '.', r == '-', r == '_', r == ' ':
			b.WriteRune(r)
		}
	}
	name := strings.Trim(strings.TrimSpace(b.String()), ".")
	lower := strings.ToLower(name)
	for _, known := range []string{".pdf", ".docx", ".doc"} {
		if strings.HasSuffix(lower, known) {
			name = strings.TrimSpace(name[:len(name)-len(known)])
			break
		}
	}
	if name == "" {
		name = "exam-report"
	}
	return name + ext
}

func writeExamReportDownload(w http.ResponseWriter, filename, mime string, data []byte) {
	if mime != "application/pdf" &&
		mime != "application/vnd.openxmlformats-officedocument.wordprocessingml.document" {
		mime = "application/octet-stream"
	}
	safe := sanitizeExamFilename(filename, examReportExt(mime))
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, safe))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}
