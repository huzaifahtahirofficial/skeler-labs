package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// SettingForceNorthflankLabs routes every lab session to Northflank. It is
// flipped from the admin portal for events, where the Fly queue would be too
// slow for a room full of users.
const SettingForceNorthflankLabs = "force_northflank_labs"

// SystemSetting is one runtime switch.
type SystemSetting struct {
	Key       string    `json:"key"`
	Value     string    `json:"value"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// SystemSettings returns every setting as a key/value map.
func (s *Store) SystemSettings(ctx context.Context) (map[string]string, error) {
	rows, err := s.pool.Query(ctx, `select key, value from system_settings`)
	if err != nil {
		return nil, fmt.Errorf("list system settings: %w", err)
	}
	defer rows.Close()

	out := map[string]string{}
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return nil, fmt.Errorf("scan system setting: %w", err)
		}
		out[key] = value
	}
	return out, rows.Err()
}

// SystemSetting reads one setting. An absent row maps to ErrNotFound.
func (s *Store) SystemSetting(ctx context.Context, key string) (string, error) {
	var value string
	err := s.pool.QueryRow(ctx,
		`select value from system_settings where key = $1`, key).Scan(&value)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("read system setting %q: %w", key, err)
	}
	return value, nil
}

// SetSystemSetting upserts one setting.
func (s *Store) SetSystemSetting(ctx context.Context, key, value string) error {
	if _, err := s.pool.Exec(ctx, `
		insert into system_settings (key, value)
		values ($1, $2)
		on conflict (key) do update
		   set value = excluded.value, updated_at = now()`, key, value); err != nil {
		return fmt.Errorf("write system setting %q: %w", key, err)
	}
	return nil
}
