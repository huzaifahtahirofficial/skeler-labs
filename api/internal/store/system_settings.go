package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// SettingEventPaidOverrideUntil stores the RFC3339 expiry of the temporary
// event override. An empty value (or a past timestamp) means premium-only
// routing on the paid Fly pool.
const SettingEventPaidOverrideUntil = "event_paid_override_until"

// GetSystemSetting returns the stored value for key, or an empty string when
// the key has no row yet.
func (s *Store) GetSystemSetting(ctx context.Context, key string) (string, error) {
	var value string
	err := s.pool.QueryRow(ctx, `
		select value from system_settings where key = $1`, key).Scan(&value)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("get system setting %q: %w", key, err)
	}
	return value, nil
}

// SetSystemSetting upserts one runtime setting. An empty value is stored as an
// empty string rather than deleting the row.
func (s *Store) SetSystemSetting(ctx context.Context, key, value string) error {
	_, err := s.pool.Exec(ctx, `
		insert into system_settings (key, value, updated_at)
		values ($1, $2, now())
		on conflict (key) do update
		   set value = excluded.value, updated_at = now()`, key, value)
	if err != nil {
		return fmt.Errorf("set system setting %q: %w", key, err)
	}
	return nil
}

// EventPaidOverrideUntil returns the stored override expiry. A missing or
// malformed value reads as the zero time, which callers treat as inactive so a
// bad row can never open the paid pool by accident.
func (s *Store) EventPaidOverrideUntil(ctx context.Context) (time.Time, error) {
	raw, err := s.GetSystemSetting(ctx, SettingEventPaidOverrideUntil)
	if err != nil {
		return time.Time{}, err
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, nil
	}
	until, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, nil
	}
	return until.UTC(), nil
}

// SetEventPaidOverrideUntil stores the override expiry, or clears it when until
// is the zero time.
func (s *Store) SetEventPaidOverrideUntil(ctx context.Context, until time.Time) error {
	value := ""
	if !until.IsZero() {
		value = until.UTC().Format(time.RFC3339Nano)
	}
	return s.SetSystemSetting(ctx, SettingEventPaidOverrideUntil, value)
}
