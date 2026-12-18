package store

import (
	"context"
	"fmt"
)

// CommunitySettings drives the two dashboard cards under "New here". Empty
// artwork falls back to the built-in glyphs on the client.
type CommunitySettings struct {
	DiscordURL      string `json:"discordUrl"`
	DiscordLogo     string `json:"discordLogo"`
	InviteIcon      string `json:"inviteIcon"`
	InvitePopupIcon string `json:"invitePopupIcon"`
}

const communityKeys = `
	'community_discord_url',
	'community_discord_logo',
	'community_invite_icon',
	'community_invite_popup_icon'`

// CommunitySettings loads the dashboard card configuration. Missing rows read
// as empty strings so a fresh database still renders the cards.
func (s *Store) CommunitySettings(ctx context.Context) (CommunitySettings, error) {
	rows, err := s.pool.Query(ctx,
		`select key, value from app_settings where key in (`+communityKeys+`)`)
	if err != nil {
		return CommunitySettings{}, fmt.Errorf("community settings: %w", err)
	}
	defer rows.Close()

	var out CommunitySettings
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return CommunitySettings{}, fmt.Errorf("scan community setting: %w", err)
		}
		switch key {
		case "community_discord_url":
			out.DiscordURL = value
		case "community_discord_logo":
			out.DiscordLogo = value
		case "community_invite_icon":
			out.InviteIcon = value
		case "community_invite_popup_icon":
			out.InvitePopupIcon = value
		}
	}
	return out, rows.Err()
}

// SaveCommunitySettings upserts all four card fields in one transaction.
func (s *Store) SaveCommunitySettings(ctx context.Context, in CommunitySettings) (CommunitySettings, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return CommunitySettings{}, fmt.Errorf("begin community settings: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	entries := []struct {
		key   string
		value string
	}{
		{"community_discord_url", in.DiscordURL},
		{"community_discord_logo", in.DiscordLogo},
		{"community_invite_icon", in.InviteIcon},
		{"community_invite_popup_icon", in.InvitePopupIcon},
	}
	for _, entry := range entries {
		if _, err := tx.Exec(ctx, `
			insert into app_settings (key, value, updated_at)
			values ($1, $2, now())
			on conflict (key) do update
			   set value = excluded.value, updated_at = now()`, entry.key, entry.value); err != nil {
			return CommunitySettings{}, fmt.Errorf("save community setting %s: %w", entry.key, err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return CommunitySettings{}, fmt.Errorf("commit community settings: %w", err)
	}
	return in, nil
}
