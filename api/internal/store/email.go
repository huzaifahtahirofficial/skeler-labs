package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// EmailVerificationTTL is how long an emailed link stays usable. A day covers
// a delayed inbox without leaving a token valid indefinitely.
const EmailVerificationTTL = 24 * time.Hour

// ErrVerificationInvalid covers missing, reused and expired links alike. The
// API deliberately does not tell a caller which one it hit.
var ErrVerificationInvalid = errors.New("verification link is invalid or expired")

func hashVerificationToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// CreateEmailVerificationToken issues a single-use link token. Any earlier
// unused token for the account is discarded so only the newest email works.
// The plaintext token is returned once; only its hash is stored.
func (s *Store) CreateEmailVerificationToken(ctx context.Context, userID string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("verification token: %w", err)
	}
	token := base64.RawURLEncoding.EncodeToString(raw)

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("begin verification token: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx,
		`delete from email_verification_tokens where user_id = $1::uuid`,
		userID,
	); err != nil {
		return "", fmt.Errorf("clear verification tokens: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		insert into email_verification_tokens (user_id, token_hash, expires_at)
		values ($1::uuid, $2, now() + make_interval(secs => $3))`,
		userID, hashVerificationToken(token), int(EmailVerificationTTL.Seconds()),
	); err != nil {
		return "", fmt.Errorf("create verification token: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("commit verification token: %w", err)
	}
	return token, nil
}

// MarkEmailVerified stamps an account whose address was proven by an external
// identity provider (Google) instead of an emailed link. It is idempotent and
// never clears an earlier verification.
func (s *Store) MarkEmailVerified(ctx context.Context, userID string) (User, error) {
	tag, err := s.pool.Exec(ctx, `
		update users set email_verified_at = coalesce(email_verified_at, now()), updated_at = now()
		 where id::text = $1`, userID)
	if err != nil {
		return User{}, fmt.Errorf("mark email verified: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, ErrNotFound
	}
	return s.UserByID(ctx, userID)
}

// VerifyEmail consumes a token and stamps the account as verified. Verification
// is idempotent for an already-verified account, but a token can only be used
// once.
func (s *Store) VerifyEmail(ctx context.Context, token string) (User, error) {
	token = strings.TrimSpace(token)
	if token == "" || len(token) > 200 {
		return User{}, ErrVerificationInvalid
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return User{}, fmt.Errorf("begin verify email: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID string
	var expiresAt time.Time
	var usedAt *time.Time
	err = tx.QueryRow(ctx, `
		select user_id::text, expires_at, used_at
		  from email_verification_tokens
		 where token_hash = $1
		 for update`, hashVerificationToken(token),
	).Scan(&userID, &expiresAt, &usedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrVerificationInvalid
	}
	if err != nil {
		return User{}, fmt.Errorf("lookup verification token: %w", err)
	}
	if usedAt != nil || !expiresAt.After(time.Now()) {
		return User{}, ErrVerificationInvalid
	}

	if _, err := tx.Exec(ctx,
		`update email_verification_tokens set used_at = now() where token_hash = $1`,
		hashVerificationToken(token),
	); err != nil {
		return User{}, fmt.Errorf("consume verification token: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		update users set email_verified_at = coalesce(email_verified_at, now()), updated_at = now()
		 where id::text = $1`, userID,
	); err != nil {
		return User{}, fmt.Errorf("mark email verified: %w", err)
	}
	// A verified address does not keep the other unused links alive.
	if _, err := tx.Exec(ctx, `
		delete from email_verification_tokens
		 where user_id::text = $1 and used_at is null`, userID,
	); err != nil {
		return User{}, fmt.Errorf("clear sibling verification tokens: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return User{}, fmt.Errorf("commit verify email: %w", err)
	}
	return s.UserByID(ctx, userID)
}
