package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// LabRating is the community verdict for one lab after a rate request.
type LabRating struct {
	Rating   float64 `json:"rating"`
	Count    int     `json:"count"`
	MyRating int     `json:"myRating"`
}

// RateLab records one account's rating and refreshes the catalog average.
// labs.rating stays the single value the catalog sorts on; the per-account
// rows are authoritative whenever at least one operator has rated the lab.
func (s *Store) RateLab(ctx context.Context, slug, clientID string, stars int) (LabRating, error) {
	var labID string
	err := s.pool.QueryRow(ctx,
		`select id::text from labs where slug = $1 and is_active and not admin_only and not exam_exclusive and (release_at <= now() or public_open)`, slug,
	).Scan(&labID)
	if errors.Is(err, pgx.ErrNoRows) {
		return LabRating{}, ErrNotFound
	}
	if err != nil {
		return LabRating{}, fmt.Errorf("rating lab lookup: %w", err)
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return LabRating{}, fmt.Errorf("begin rating: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		insert into lab_ratings (client_id, lab_id, stars)
		values ($1, $2, $3)
		on conflict (client_id, lab_id) do update
		   set stars = excluded.stars, updated_at = now()`, clientID, labID, stars); err != nil {
		return LabRating{}, fmt.Errorf("save rating: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		update labs l
		   set rating = coalesce((
		           select round(avg(r.stars)::numeric, 1) from lab_ratings r where r.lab_id = l.id
		       ), l.rating)
		 where l.id = $1`, labID); err != nil {
		return LabRating{}, fmt.Errorf("refresh rating: %w", err)
	}

	out := LabRating{MyRating: stars}
	if err := tx.QueryRow(ctx, `
		select l.rating::float8,
		       (select count(*)::int from lab_ratings r where r.lab_id = l.id)
		from labs l where l.id = $1`, labID,
	).Scan(&out.Rating, &out.Count); err != nil {
		return LabRating{}, fmt.Errorf("read rating: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return LabRating{}, fmt.Errorf("commit rating: %w", err)
	}
	return out, nil
}
