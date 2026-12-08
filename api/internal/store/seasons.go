package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var ErrSeasonSlugTaken = errors.New("season slug already exists")

const seasonColumns = `
    s.id::text, s.slug, s.name, s.tagline, s.thumbnail_url, s.starts_at, s.ends_at,
    s.early_access_days, s.is_active`

func scanSeason(row scanner) (Season, error) {
	var se Season
	err := row.Scan(
		&se.ID, &se.Slug, &se.Name, &se.Tagline, &se.Thumbnail, &se.StartsAt, &se.EndsAt,
		&se.EarlyAccessDays, &se.IsActive, &se.LabCount,
	)
	return se, err
}

// Seasons lists public seasons with the number of released labs in each.
func (s *Store) Seasons(ctx context.Context) ([]Season, error) {
	return s.seasons(ctx, true)
}

// AdminSeasons lists every season, drafts included.
func (s *Store) AdminSeasons(ctx context.Context) ([]Season, error) {
	return s.seasons(ctx, false)
}

func (s *Store) seasons(ctx context.Context, publicOnly bool) ([]Season, error) {
	labFilter := ""
	if publicOnly {
		labFilter = " and l.is_active and not l.admin_only and (l.release_at <= now() or l.public_open)"
	}
	rows, err := s.pool.Query(ctx, `
		select `+seasonColumns+`,
			(select count(*)::int from labs l where l.season_id = s.id`+labFilter+`)
		from seasons s
		order by s.is_active desc, s.starts_at desc nulls last, s.name asc`)
	if err != nil {
		return nil, fmt.Errorf("seasons: %w", err)
	}
	defer rows.Close()

	seasons := make([]Season, 0, 8)
	for rows.Next() {
		se, err := scanSeason(rows)
		if err != nil {
			return nil, fmt.Errorf("scan season: %w", err)
		}
		seasons = append(seasons, se)
	}
	return seasons, rows.Err()
}

// AdminCreateSeason inserts a season. Activating one deactivates the previous
// active season in the same transaction.
func (s *Store) AdminCreateSeason(ctx context.Context, in SeasonInput) (Season, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Season{}, fmt.Errorf("begin create season: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if in.IsActive {
		if _, err := tx.Exec(ctx, `update seasons set is_active = false where is_active`); err != nil {
			return Season{}, fmt.Errorf("deactivate seasons: %w", err)
		}
	}

	var id string
	err = tx.QueryRow(ctx, `
		insert into seasons (slug, name, tagline, thumbnail_url, starts_at, ends_at, early_access_days, is_active)
		values ($1, $2, $3, $4, $5, $6, $7, $8)
		returning id::text`,
		in.Slug, in.Name, in.Tagline, in.Thumbnail, in.StartsAt, in.EndsAt, in.EarlyAccessDays, in.IsActive,
	).Scan(&id)
	if err != nil {
		return Season{}, wrapSeasonErr(err, "insert season")
	}
	if err := tx.Commit(ctx); err != nil {
		return Season{}, fmt.Errorf("commit create season: %w", err)
	}
	return s.adminSeasonByID(ctx, id)
}

// AdminUpdateSeason replaces a season and its access window.
func (s *Store) AdminUpdateSeason(ctx context.Context, id string, in SeasonInput) (Season, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Season{}, fmt.Errorf("begin update season: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if in.IsActive {
		if _, err := tx.Exec(ctx,
			`update seasons set is_active = false where is_active and id::text <> $1`, id,
		); err != nil {
			return Season{}, fmt.Errorf("deactivate seasons: %w", err)
		}
	}

	tag, err := tx.Exec(ctx, `
		update seasons set
			slug = $2, name = $3, tagline = $4, thumbnail_url = $5, starts_at = $6, ends_at = $7,
			early_access_days = $8, is_active = $9, updated_at = now()
		where id::text = $1`,
		id, in.Slug, in.Name, in.Tagline, in.Thumbnail, in.StartsAt, in.EndsAt, in.EarlyAccessDays, in.IsActive,
	)
	if err != nil {
		return Season{}, wrapSeasonErr(err, "update season")
	}
	if tag.RowsAffected() == 0 {
		return Season{}, ErrNotFound
	}
	if err := tx.Commit(ctx); err != nil {
		return Season{}, fmt.Errorf("commit update season: %w", err)
	}
	return s.adminSeasonByID(ctx, id)
}

// AdminDeleteSeason removes a season. Attached labs stay in the catalog and
// simply become unassigned.
func (s *Store) AdminDeleteSeason(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from seasons where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete season: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) adminSeasonByID(ctx context.Context, id string) (Season, error) {
	row := s.pool.QueryRow(ctx, `
		select `+seasonColumns+`,
			(select count(*)::int from labs l where l.season_id = s.id)
		from seasons s where s.id::text = $1`, id)
	se, err := scanSeason(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return Season{}, ErrNotFound
	}
	if err != nil {
		return Season{}, fmt.Errorf("season by id: %w", err)
	}
	return se, nil
}

func wrapSeasonErr(err error, op string) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrSeasonSlugTaken
	}
	return fmt.Errorf("%s: %w", op, err)
}
