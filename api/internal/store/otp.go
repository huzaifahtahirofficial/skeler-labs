package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	// ErrPhoneTaken means another account already verified this number.
	ErrPhoneTaken = errors.New("phone number already verified on another account")
	// ErrOTPInvalid covers a missing, expired or wrong one-time code.
	ErrOTPInvalid = errors.New("one-time code invalid or expired")
)

// PhoneOTPTTL is how long a one-time code stays usable.
const PhoneOTPTTL = 10 * time.Minute

// NormalizePhone reduces a typed number to E.164 form (+ and 8-15 digits).
// Spaces, dashes, dots, parentheses and a leading 00 are accepted so common
// local formats do not bounce.
func NormalizePhone(raw string) (string, bool) {
	digits := make([]rune, 0, 16)
	for _, r := range strings.TrimSpace(raw) {
		switch {
		case r >= '0' && r <= '9':
			digits = append(digits, r)
		case r == '+', r == ' ', r == '-', r == '.', r == '(', r == ')':
		default:
			return "", false
		}
	}
	value := strings.TrimPrefix(string(digits), "00")
	if len(value) < 8 || len(value) > 15 {
		return "", false
	}
	return "+" + value, true
}

// MaskPhone renders a number for UI copy without exposing every digit.
func MaskPhone(phone string) string {
	if len(phone) < 5 {
		return phone
	}
	return phone[:3] + strings.Repeat("•", len(phone)-5) + phone[len(phone)-2:]
}

// IsNorthAmericanPhone reports whether a normalized number falls in the +1
// NANP range. Pingram, the SMS provider, only delivers there.
func IsNorthAmericanPhone(phone string) bool {
	return strings.HasPrefix(phone, "+1") && len(phone) == 12
}

// SetPhoneOTP stores a new challenge. A number already verified elsewhere is
// refused; an unverified claim on another account is released, so a stale or
// malicious claim cannot block the real owner.
func (s *Store) SetPhoneOTP(ctx context.Context, userID, phone, hash string, expires time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin phone otp: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var verifiedElsewhere bool
	err = tx.QueryRow(ctx, `
		select exists (
			select 1 from users
			 where phone_number = $1 and is_phone_verified and id::text <> $2
		)`, phone, userID).Scan(&verifiedElsewhere)
	if err != nil {
		return fmt.Errorf("phone owner check: %w", err)
	}
	if verifiedElsewhere {
		return ErrPhoneTaken
	}

	if _, err := tx.Exec(ctx, `
		update users
		   set phone_number = null, otp_hash = null, otp_expires_at = null, updated_at = now()
		 where phone_number = $1 and not is_phone_verified and id::text <> $2`,
		phone, userID); err != nil {
		return fmt.Errorf("release stale phone claim: %w", err)
	}

	tag, err := tx.Exec(ctx, `
		update users
		   set phone_number = $2, is_phone_verified = false,
		       otp_hash = $3, otp_expires_at = $4, updated_at = now()
		 where id::text = $1`,
		userID, phone, hash, expires)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return ErrPhoneTaken
		}
		return fmt.Errorf("store phone otp: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit phone otp: %w", err)
	}
	return nil
}

// PhoneChallenge returns the pending number, code hash and expiry for one
// account. An empty hash means no code was requested.
func (s *Store) PhoneChallenge(ctx context.Context, userID string) (string, string, time.Time, error) {
	var phone, hash string
	var expires time.Time
	err := s.pool.QueryRow(ctx, `
		select coalesce(phone_number, ''), coalesce(otp_hash, ''),
		       coalesce(otp_expires_at, to_timestamp(0))
		  from users where id::text = $1`, userID).Scan(&phone, &hash, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", time.Time{}, ErrNotFound
	}
	if err != nil {
		return "", "", time.Time{}, fmt.Errorf("phone challenge: %w", err)
	}
	return phone, hash, expires, nil
}

// PhoneTrialDays is the free Pro window a verified US/Canada number adds.
const PhoneTrialDays = 7

// ConfirmPhone marks the pending number verified and clears the code. A
// verified number grants a free week of Pro unless the account already has
// paid time, in which case the paid window is left alone. The partial unique
// index is the final guard against two accounts confirming the same number at
// once.
func (s *Store) ConfirmPhone(ctx context.Context, userID string) (User, error) {
	// Every CASE reads the pre-update row, so the "already paid" test is
	// consistent across the columns it guards.
	const paidFor = `plan_tier in ('pro', 'squad', 'advance')
		and (subscription_ends_at is null or subscription_ends_at > now())`
	tag, err := s.pool.Exec(ctx, `
		update users set
			is_phone_verified = true, otp_hash = null, otp_expires_at = null,
			plan_tier = case when `+paidFor+` then plan_tier else 'pro' end,
			subscription_ends_at = case when `+paidFor+` then subscription_ends_at
				else now() + make_interval(days => $2) end,
			plan = case when `+paidFor+` then plan else 'premium' end,
			plan_expires_at = case when `+paidFor+` then plan_expires_at
				else now() + make_interval(days => $2) end,
			payment_status = case when `+paidFor+` then payment_status else 'active' end,
			updated_at = now()
		 where id::text = $1 and phone_number is not null and otp_hash is not null`,
		userID, PhoneTrialDays)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return User{}, ErrPhoneTaken
		}
		return User{}, fmt.Errorf("confirm phone: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, ErrOTPInvalid
	}
	return s.UserByID(ctx, userID)
}
