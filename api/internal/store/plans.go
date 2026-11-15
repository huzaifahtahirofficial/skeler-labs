package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

const planColumns = `
    slug, name, tagline, price_pkr, period_days, features, is_active`

func scanPlan(row scanner) (Plan, error) {
	var p Plan
	err := row.Scan(&p.Slug, &p.Name, &p.Tagline, &p.PricePKR, &p.PeriodDays, &p.Features, &p.IsActive)
	return p, err
}

// Plans lists the public membership catalogue.
func (s *Store) Plans(ctx context.Context) ([]Plan, error) {
	return s.plans(ctx, true)
}

// AdminPlans lists every plan, retired ones included.
func (s *Store) AdminPlans(ctx context.Context) ([]Plan, error) {
	return s.plans(ctx, false)
}

func (s *Store) plans(ctx context.Context, publicOnly bool) ([]Plan, error) {
	filter := ""
	if publicOnly {
		filter = " where is_active"
	}
	rows, err := s.pool.Query(ctx, `
		select `+planColumns+` from plans`+filter+` order by price_pkr asc, slug asc`)
	if err != nil {
		return nil, fmt.Errorf("plans: %w", err)
	}
	defer rows.Close()

	items := make([]Plan, 0, 4)
	for rows.Next() {
		p, err := scanPlan(rows)
		if err != nil {
			return nil, fmt.Errorf("scan plan: %w", err)
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

// AdminUpdatePlan edits the public price, period and benefits of a plan.
func (s *Store) AdminUpdatePlan(ctx context.Context, slug string, in PlanInput) (Plan, error) {
	p, err := scanPlan(s.pool.QueryRow(ctx, `
		update plans set
			name = $2, tagline = $3, price_pkr = $4, period_days = $5,
			features = $6, is_active = $7, updated_at = now()
		where slug = $1
		returning `+planColumns,
		slug, in.Name, in.Tagline, in.PricePKR, in.PeriodDays, in.Features, in.IsActive,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return Plan{}, ErrNotFound
	}
	if err != nil {
		return Plan{}, fmt.Errorf("update plan: %w", err)
	}
	return p, nil
}
