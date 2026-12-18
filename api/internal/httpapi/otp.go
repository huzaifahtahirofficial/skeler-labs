package httpapi

import (
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// handleSendOTP issues a six-digit code for the signed-in account's phone.
// The code is stored as a bcrypt hash with a ten-minute lifetime; only the
// recipient ever sees the plaintext.
func (a *API) handleSendOTP(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to verify your phone.")
		return
	}

	var body struct {
		Phone string `json:"phone"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	phone, ok := store.NormalizePhone(body.Phone)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, "invalid_phone",
			"Enter a valid phone number in international format, for example +14155550123.")
		return
	}
	// Pingram only delivers to the US and Canada, so any other number would
	// fail after the request was already accepted.
	if !store.IsNorthAmericanPhone(phone) {
		writeError(w, http.StatusUnprocessableEntity, "phone_region_unsupported",
			"Phone verification is available for US and Canada numbers only.")
		return
	}

	if user.PhoneVerified && user.PhoneNumber == phone {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":              true,
			"alreadyVerified": true,
			"phone":           store.MaskPhone(phone),
			"user":            user,
			"message":         "This phone number is already verified.",
		})
		return
	}

	if ok, retry := a.limiter.allow("otp-send:"+user.ID, 5, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many codes requested. Wait a few minutes before trying again.")
		return
	}
	if ok, retry := a.limiter.allow("otp-send-ip:"+clientIP(r), 15, time.Hour); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many codes requested from this network. Try again later.")
		return
	}

	code, err := newOTPCode()
	if err != nil {
		a.fail(w, err)
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(code), bcrypt.DefaultCost)
	if err != nil {
		a.fail(w, err)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	expires := time.Now().UTC().Add(store.PhoneOTPTTL)
	if err := a.store.SetPhoneOTP(ctx, user.ID, phone, string(hash), expires); err != nil {
		if errors.Is(err, store.ErrPhoneTaken) {
			writeError(w, http.StatusConflict, "phone_taken",
				"That phone number is already verified on another account.")
			return
		}
		a.fail(w, err)
		return
	}

	message := fmt.Sprintf(
		"Skeler Labs: your verification code is %s. It expires in %d minutes. Never share this code.",
		code, int(store.PhoneOTPTTL.Minutes()))

	if !a.pingram.Enabled() {
		if a.cfg.Environment != "production" {
			// Local development has no SMS credentials. The code goes to the
			// server log so the flow can still be exercised end to end.
			slog.Warn("sms delivery disabled; development one-time code issued",
				"user", user.ID, "phone", store.MaskPhone(phone), "code", code)
		} else {
			writeError(w, http.StatusServiceUnavailable, "sms_unavailable",
				"Phone verification is not configured on this deployment yet. Contact support.")
			return
		}
	} else if err := a.pingram.Send(ctx, phone, message); err != nil {
		slog.Error("send phone otp", "user", user.ID, "err", err)
		writeError(w, http.StatusBadGateway, "sms_failed",
			"The verification message could not be delivered. Check the number and try again.")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"phone":     store.MaskPhone(phone),
		"expiresIn": int(store.PhoneOTPTTL.Seconds()),
		"message":   "Verification code sent. Check your messages.",
	})
}

// handleVerifyOTP checks the code and marks the number verified.
func (a *API) handleVerifyOTP(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to verify your phone.")
		return
	}
	if user.PhoneVerified {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"already": true,
			"user":    user,
			"message": "This phone number is already verified.",
		})
		return
	}

	var body struct {
		Code string `json:"code"`
	}
	if !decodeAuthBody(w, r, &body) {
		return
	}
	body.Code = strings.TrimSpace(body.Code)
	if len(body.Code) != 6 {
		writeError(w, http.StatusUnprocessableEntity, "otp_invalid", "Enter the six-digit code from the message.")
		return
	}

	if ok, retry := a.limiter.allow("otp-verify:"+user.ID, 8, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many attempts. Wait a few minutes, then request a new code.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	phone, hash, expiresAt, err := a.store.PhoneChallenge(ctx, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	if phone == "" || hash == "" {
		writeError(w, http.StatusUnprocessableEntity, "otp_missing",
			"Request a code first, then enter the six digits from the message.")
		return
	}
	if time.Now().UTC().After(expiresAt) {
		writeError(w, http.StatusUnprocessableEntity, "otp_expired",
			"That code has expired. Request a new one.")
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(body.Code)) != nil {
		writeError(w, http.StatusUnprocessableEntity, "otp_invalid",
			"That code is not correct. Check the message and try again.")
		return
	}

	updated, err := a.store.ConfirmPhone(ctx, user.ID)
	if errors.Is(err, store.ErrPhoneTaken) {
		writeError(w, http.StatusConflict, "phone_taken",
			"That phone number is already verified on another account.")
		return
	}
	if errors.Is(err, store.ErrOTPInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "otp_invalid",
			"That code is no longer valid. Request a new one.")
		return
	}
	if err != nil {
		a.fail(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"user":    updated,
		"message": "Phone verified.",
	})
}

// newOTPCode returns a uniformly random six-digit code, zero padded.
func newOTPCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}
