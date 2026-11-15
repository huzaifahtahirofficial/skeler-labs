package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// GrantSubscription gives an account Pro access for a number of calendar
// months. Extending an active membership stacks the new months on top of the
// existing expiry instead of restarting it.
func (s *Store) GrantSubscription(ctx context.Context, userID string, months int) (User, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		update users
		   set plan = 'premium',
		       plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
		           + make_interval(months => $2),
		       updated_at = now()
		 where id::text = $1
		returning id::text`,
		userID, months,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, fmt.Errorf("grant subscription: %w", err)
	}
	return s.UserByID(ctx, id)
}

// RevokeSubscription returns an account to the free plan immediately.
func (s *Store) RevokeSubscription(ctx context.Context, userID string) (User, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		update users
		   set plan = 'free', plan_expires_at = null, updated_at = now()
		 where id::text = $1
		returning id::text`,
		userID,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, fmt.Errorf("revoke subscription: %w", err)
	}
	return s.UserByID(ctx, id)
}
