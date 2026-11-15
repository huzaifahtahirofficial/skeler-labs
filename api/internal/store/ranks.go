package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrUnknownRank is returned when a rank name does not exist on the ladder.
var ErrUnknownRank = errors.New("unknown rank")

// RankIcon is one rung of the operator ladder together with the artwork an
// administrator assigned to it. Milestones are levels I, II and III.
type RankIcon struct {
	Rank       string     `json:"rank"`
	Milestones [3]int     `json:"milestones"`
	IconURL    string     `json:"iconUrl,omitempty"`
	UpdatedAt  *time.Time `json:"updatedAt,omitempty"`
}

// CanonicalRank resolves a user-supplied rank name to its ladder spelling so
// stored rows and URL segments stay consistent.
func CanonicalRank(raw string) (string, bool) {
	name := strings.TrimSpace(raw)
	for _, band := range rankBands {
		if strings.EqualFold(band.Name, name) {
			return band.Name, true
		}
	}
	return "", false
}

func rankMilestones(rank string) [3]int {
	for _, band := range rankBands {
		if band.Name == rank {
			return band.Milestones
		}
	}
	return [3]int{}
}

// RankIcons returns every rung in ladder order with stored overrides applied.
// Ranks without an override come back with an empty IconURL and nil UpdatedAt.
func (s *Store) RankIcons(ctx context.Context) ([]RankIcon, error) {
	rows, err := s.pool.Query(ctx, `select rank, icon_url, updated_at from rank_icons`)
	if err != nil {
		return nil, fmt.Errorf("rank icons: %w", err)
	}
	defer rows.Close()

	stored := make(map[string]RankIcon, len(rankBands))
	for rows.Next() {
		var item RankIcon
		var updated time.Time
		if err := rows.Scan(&item.Rank, &item.IconURL, &updated); err != nil {
			return nil, fmt.Errorf("scan rank icon: %w", err)
		}
		item.UpdatedAt = &updated
		stored[item.Rank] = item
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	items := make([]RankIcon, 0, len(rankBands))
	for _, band := range rankBands {
		item := RankIcon{Rank: band.Name, Milestones: band.Milestones}
		if saved, ok := stored[band.Name]; ok {
			item.IconURL = saved.IconURL
			item.UpdatedAt = saved.UpdatedAt
		}
		items = append(items, item)
	}
	return items, nil
}

// rankIconMap is the lookup used when assembling profiles and the leaderboard,
// where only the URL matters.
func (s *Store) rankIconMap(ctx context.Context) (map[string]string, error) {
	rows, err := s.pool.Query(ctx, `select rank, icon_url from rank_icons`)
	if err != nil {
		return nil, fmt.Errorf("rank icon map: %w", err)
	}
	defer rows.Close()

	icons := make(map[string]string, len(rankBands))
	for rows.Next() {
		var rank, url string
		if err := rows.Scan(&rank, &url); err != nil {
			return nil, fmt.Errorf("scan rank icon: %w", err)
		}
		icons[rank] = url
	}
	return icons, rows.Err()
}

// SetRankIcon stores or replaces the artwork for one rank.
func (s *Store) SetRankIcon(ctx context.Context, rank, iconURL string) (RankIcon, error) {
	name, ok := CanonicalRank(rank)
	if !ok {
		return RankIcon{}, ErrUnknownRank
	}

	var item RankIcon
	var updated time.Time
	err := s.pool.QueryRow(ctx, `
		insert into rank_icons (rank, icon_url)
		values ($1, $2)
		on conflict (rank) do update
		   set icon_url = excluded.icon_url, updated_at = now()
		returning rank, icon_url, updated_at`, name, iconURL,
	).Scan(&item.Rank, &item.IconURL, &updated)
	if err != nil {
		return RankIcon{}, fmt.Errorf("set rank icon: %w", err)
	}
	item.Milestones = rankMilestones(name)
	item.UpdatedAt = &updated
	return item, nil
}

// ClearRankIcon removes the override so the default insignia renders again.
// Clearing a rank that has no override is a no-op.
func (s *Store) ClearRankIcon(ctx context.Context, rank string) error {
	name, ok := CanonicalRank(rank)
	if !ok {
		return ErrUnknownRank
	}
	if _, err := s.pool.Exec(ctx, `delete from rank_icons where rank = $1`, name); err != nil {
		return fmt.Errorf("clear rank icon: %w", err)
	}
	return nil
}
