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

// PasswordResetTTL is how long an emailed reset link stays usable. Shorter than
// a verification link: it grants control of the account, not just a badge.
const PasswordResetTTL = 60 * time.Minute

// ErrResetInvalid covers missing, reused and expired links alike. The API
// deliberately does not tell a caller which one it hit.
var ErrResetInvalid = errors.New("password reset link is invalid or expired")

func hashResetToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// CreatePasswordResetToken issues a single-use link token. Any earlier pending
// token for the account is discarded so only the newest email works. The
// plaintext token is returned once; only its hash is stored.
func (s *Store) CreatePasswordResetToken(ctx context.Context, userID string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("password reset token: %w", err)
	}
	token := base64.RawURLEncoding.EncodeToString(raw)

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("begin password reset token: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx,
		`delete from password_reset_tokens where user_id = $1::uuid`,
		userID,
	); err != nil {
		return "", fmt.Errorf("clear password reset tokens: %w", err)
	}
	// Expired rows from inactive accounts are never revisited otherwise.
	if _, err := tx.Exec(ctx,
		`delete from password_reset_tokens where expires_at < now()`,
	); err != nil {
		return "", fmt.Errorf("prune password reset tokens: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		insert into password_reset_tokens (user_id, token_hash, expires_at)
		values ($1::uuid, $2, now() + make_interval(secs => $3))`,
		userID, hashResetToken(token), int(PasswordResetTTL.Seconds()),
	); err != nil {
		return "", fmt.Errorf("create password reset token: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("commit password reset token: %w", err)
	}
	return token, nil
}

// ResetPassword consumes a token and replaces the account password. The token
// is single-use, every other pending reset link is discarded, and all sessions
// are revoked so anyone already signed in with the old password is pushed out.
func (s *Store) ResetPassword(ctx context.Context, token, passwordHash string) (User, error) {
	token = strings.TrimSpace(token)
	if token == "" || len(token) > 200 {
		return User{}, ErrResetInvalid
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return User{}, fmt.Errorf("begin reset password: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID, status string
	var expiresAt time.Time
	var usedAt *time.Time
	err = tx.QueryRow(ctx, `
		select t.user_id::text, u.status, t.expires_at, t.used_at
		  from password_reset_tokens t
		  join users u on u.id = t.user_id
		 where t.token_hash = $1
		 for update of t`, hashResetToken(token),
	).Scan(&userID, &status, &expiresAt, &usedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrResetInvalid
	}
	if err != nil {
		return User{}, fmt.Errorf("lookup password reset token: %w", err)
	}
	if usedAt != nil || !expiresAt.After(time.Now()) || status != "active" {
		return User{}, ErrResetInvalid
	}

	if _, err := tx.Exec(ctx,
		`update password_reset_tokens set used_at = now() where token_hash = $1`,
		hashResetToken(token),
	); err != nil {
		return User{}, fmt.Errorf("consume password reset token: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		update users set password_hash = $2, updated_at = now()
		 where id::text = $1`, userID, passwordHash,
	); err != nil {
		return User{}, fmt.Errorf("set new password: %w", err)
	}
	if _, err := tx.Exec(ctx,
		`delete from password_reset_tokens where user_id::text = $1`, userID,
	); err != nil {
		return User{}, fmt.Errorf("clear sibling reset tokens: %w", err)
	}
	if _, err := tx.Exec(ctx,
		`delete from sessions where user_id::text = $1`, userID,
	); err != nil {
		return User{}, fmt.Errorf("revoke sessions after reset: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return User{}, fmt.Errorf("commit reset password: %w", err)
	}
	return s.UserByID(ctx, userID)
}
