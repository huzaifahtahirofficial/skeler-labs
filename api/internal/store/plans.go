package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

const planColumns = `
    slug, name, tagline, price_pkr, price_usd, period_days, features,
    payment_till, payment_qr_url, payment_note, is_active`

func scanPlan(row scanner) (Plan, error) {
	var p Plan
	err := row.Scan(&p.Slug, &p.Name, &p.Tagline, &p.PricePKR, &p.PriceUSD, &p.PeriodDays, &p.Features,
		&p.PaymentTill, &p.PaymentQR, &p.PaymentNote, &p.IsActive)
	return p, err
}

// PlanBySlug resolves one entry, active or retired.
func (s *Store) PlanBySlug(ctx context.Context, slug string) (Plan, error) {
	p, err := scanPlan(s.pool.QueryRow(ctx,
		`select `+planColumns+` from plans where slug = $1`, slug))
	if errors.Is(err, pgx.ErrNoRows) {
		return Plan{}, ErrNotFound
	}
	if err != nil {
		return Plan{}, fmt.Errorf("plan by slug: %w", err)
	}
	return p, nil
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

// AdminUpdatePlan edits the public price, period, benefits and payment route.
func (s *Store) AdminUpdatePlan(ctx context.Context, slug string, in PlanInput) (Plan, error) {
	p, err := scanPlan(s.pool.QueryRow(ctx, `
		update plans set
			name = $2, tagline = $3, price_pkr = $4, price_usd = $5, period_days = $6,
			features = $7, payment_till = $8, payment_qr_url = $9,
			payment_note = $10, is_active = $11, updated_at = now()
		where slug = $1
		returning `+planColumns,
		slug, in.Name, in.Tagline, in.PricePKR, in.PriceUSD, in.PeriodDays, in.Features,
		in.PaymentTill, in.PaymentQR, in.PaymentNote, in.IsActive,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return Plan{}, ErrNotFound
	}
	if err != nil {
		return Plan{}, fmt.Errorf("update plan: %w", err)
	}
	return p, nil
}
