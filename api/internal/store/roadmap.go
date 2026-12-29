package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// Month is one calendar chapter of the roadmap with released-lab totals.
type Month struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	LabCount int    `json:"labCount"`
	Points   int    `json:"points"`
}

// Months lists calendar months that already have at least one public machine.
func (s *Store) Months(ctx context.Context) ([]Month, error) {
	rows, err := s.pool.Query(ctx, `
		select to_char(date_trunc('month', l.release_at at time zone 'UTC'), 'YYYY-MM'),
		       to_char(date_trunc('month', l.release_at at time zone 'UTC'), 'FMMonth YYYY'),
		       count(*)::int, coalesce(sum(l.points), 0)::int
		from labs l
		where l.is_active and not l.admin_only and not l.exam_exclusive and (l.release_at <= now() or l.public_open)
		group by 1, 2
		order by 1 desc`)
	if err != nil {
		return nil, fmt.Errorf("months: %w", err)
	}
	defer rows.Close()

	months := make([]Month, 0, 12)
	for rows.Next() {
		var m Month
		if err := rows.Scan(&m.Key, &m.Label, &m.LabCount, &m.Points); err != nil {
			return nil, fmt.Errorf("scan month: %w", err)
		}
		months = append(months, m)
	}
	return months, rows.Err()
}

// Roadmap returns every published machine in drop order, including machines
// whose release time is still in the future so the roadmap can show what is
// coming next. Drafts never appear; admin-only machines appear only to admins.
func (s *Store) Roadmap(ctx context.Context, clientID, plan string, admin bool) ([]Lab, error) {
	visibility := "l.is_active and not l.admin_only and not l.exam_exclusive"
	if admin {
		visibility = "l.is_active and not l.exam_exclusive"
	}
	rows, err := s.pool.Query(ctx, `
		select `+labColumns+`
		from labs l
		where `+visibility+`
		order by l.release_at asc, l.id asc`)
	if err != nil {
		return nil, fmt.Errorf("roadmap: %w", err)
	}
	defer rows.Close()

	now := time.Now().UTC()
	labs := make([]Lab, 0, 64)
	for rows.Next() {
		lab, err := scanLab(rows)
		if err != nil {
			return nil, fmt.Errorf("scan roadmap lab: %w", err)
		}
		lab.ApplyAccess(now, plan, admin)
		labs = append(labs, lab)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if clientID != "" {
		solved, err := s.solvedSlugs(ctx, clientID)
		if err != nil {
			return nil, err
		}
		for i := range labs {
			labs[i].Solved = solved[labs[i].Slug]
		}
	}
	return labs, nil
}

// PublicProfileByHandle loads the signed-out, shareable view of an active
// account. Suspended and unknown handles both resolve to ErrNotFound.
func (s *Store) PublicProfileByHandle(ctx context.Context, handle string) (PublicProfile, error) {
	var p PublicProfile
	var clientID, avatarID string
	err := s.pool.QueryRow(ctx, `
		select u.client_id, u.handle, u.created_at, coalesce(u.avatar_id::text, ''),
		       coalesce((select av.name from avatar_options av where av.id = u.avatar_id), ''),
		       coalesce((select av.image_url from avatar_options av where av.id = u.avatar_id), '')
		from users u
		where lower(u.handle) = lower($1) and u.status = 'active'`, handle,
	).Scan(&clientID, &p.Handle, &p.MemberSince, &avatarID, &p.AvatarName, &p.AvatarURL)
	if errors.Is(err, pgx.ErrNoRows) {
		return PublicProfile{}, ErrNotFound
	}
	if err != nil {
		return PublicProfile{}, fmt.Errorf("public profile: %w", err)
	}
	p.SolvedLabs = []Solve{}

	rows, err := s.pool.Query(ctx, `
		select l.slug, l.title, l.lab_type, coalesce(l.thumbnail_url, ''), s.points, s.solved_at
		from solves s
		join labs l on l.id = s.lab_id
		where s.client_id = $1
		order by s.solved_at desc`, clientID)
	if err != nil {
		return PublicProfile{}, fmt.Errorf("public profile solves: %w", err)
	}
	defer rows.Close()

	times := make([]time.Time, 0, 8)
	for rows.Next() {
		var sv Solve
		if err := rows.Scan(&sv.Slug, &sv.Title, &sv.LabType, &sv.Thumbnail, &sv.Points, &sv.SolvedAt); err != nil {
			return PublicProfile{}, fmt.Errorf("scan public solve: %w", err)
		}
		p.XP += sv.Points
		p.Solves++
		p.SolvedLabs = append(p.SolvedLabs, sv)
		times = append(times, sv.SolvedAt)
		switch sv.LabType {
		case "download":
			p.Downloads++
		case "hosted":
			p.Hosted++
		case "challenge":
			p.Challenge++
		}
	}
	if err := rows.Err(); err != nil {
		return PublicProfile{}, err
	}

	p.Level, p.Rank, p.RankGrade, p.XPIntoLevel, p.XPForNext = levelForXP(p.XP)
	p.RankLabel = rankLabel(p.Rank, p.RankGrade)
	p.LevelStart = p.XP - p.XPIntoLevel
	p.LevelEnd = p.LevelStart + p.XPForNext
	p.StreakWeeks = streakWeeks(times)

	icons, err := s.rankIconMap(ctx)
	if err != nil {
		return PublicProfile{}, err
	}
	p.RankIcon = icons[p.Rank]

	if p.Rank == "Elite" {
		position, err := s.globalPosition(ctx, clientID)
		if err != nil {
			return PublicProfile{}, err
		}
		p.RankPosition = position
	}

	org, err := s.OrganizationForClient(ctx, clientID)
	if err != nil {
		return PublicProfile{}, err
	}
	p.Organization = org
	return p, nil
}
