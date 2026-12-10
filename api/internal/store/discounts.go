package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	// ErrDiscountInvalid covers paused, expired, exhausted and plan-mismatched
	// codes. The message deliberately does not reveal which rule failed.
	ErrDiscountInvalid = errors.New("discount code invalid")
	// ErrDiscountExists means the code is already in use.
	ErrDiscountExists = errors.New("discount code already exists")
)

// DiscountCode is an operator-issued code that lowers the amount owed on a
// manual Pro or Squad purchase.
type DiscountCode struct {
	ID           string     `json:"id"`
	Code         string     `json:"code"`
	Label        string     `json:"label"`
	Kind         string     `json:"kind"`
	PercentOff   int        `json:"percentOff"`
	AmountOffPKR int        `json:"amountOffPkr"`
	PlanTier     string     `json:"planTier"`
	MaxUses      int        `json:"maxUses"`
	TimesUsed    int        `json:"timesUsed"`
	ExpiresAt    *time.Time `json:"expiresAt,omitempty"`
	IsActive     bool       `json:"isActive"`
	CreatedAt    time.Time  `json:"createdAt"`
}

// DiscountInput is the validated admin payload for a new code.
type DiscountInput struct {
	Code         string
	Label        string
	Kind         string
	PercentOff   int
	AmountOffPKR int
	PlanTier     string
	MaxUses      int
	ExpiresAt    *time.Time
}

// DiscountQuote is the price arithmetic for one plan and month count.
type DiscountQuote struct {
	Code         string `json:"code"`
	Label        string `json:"label"`
	Kind         string `json:"kind"`
	PercentOff   int    `json:"percentOff"`
	AmountOffPKR int    `json:"amountOffPkr"`
	PlanTier     string `json:"planTier"`
	Months       int    `json:"months"`
	BasePKR      int    `json:"basePkr"`
	DiscountPKR  int    `json:"discountPkr"`
	TotalPKR     int    `json:"totalPkr"`
}

const discountColumns = `
    d.id::text, d.code, d.label, d.kind, d.percent_off, d.amount_off_pkr,
    d.plan_tier, d.max_uses, d.times_used, d.expires_at, d.is_active, d.created_at`

func scanDiscount(row scanner) (DiscountCode, error) {
	var d DiscountCode
	err := row.Scan(&d.ID, &d.Code, &d.Label, &d.Kind, &d.PercentOff,
		&d.AmountOffPKR, &d.PlanTier, &d.MaxUses, &d.TimesUsed,
		&d.ExpiresAt, &d.IsActive, &d.CreatedAt)
	return d, err
}

func (d DiscountCode) usable(planTier string, now time.Time) bool {
	if !d.IsActive {
		return false
	}
	if d.ExpiresAt != nil && !now.Before(*d.ExpiresAt) {
		return false
	}
	if d.MaxUses > 0 && d.TimesUsed >= d.MaxUses {
		return false
	}
	if d.PlanTier != "" && !strings.EqualFold(d.PlanTier, planTier) {
		return false
	}
	return true
}

// quote prices the discount against a base amount. A purchase always keeps at
// least one PKR due so a manual receipt still proves the transfer.
func (d DiscountCode) quote(basePKR, months int) DiscountQuote {
	q := DiscountQuote{
		Code:         d.Code,
		Label:        d.Label,
		Kind:         d.Kind,
		PercentOff:   d.PercentOff,
		AmountOffPKR: d.AmountOffPKR,
		PlanTier:     d.PlanTier,
		Months:       months,
		BasePKR:      basePKR,
	}
	if basePKR <= 0 {
		return q
	}
	discount := d.AmountOffPKR
	if d.Kind == "percent" {
		discount = basePKR * d.PercentOff / 100
	}
	if discount > basePKR-1 {
		discount = basePKR - 1
	}
	if discount < 0 {
		discount = 0
	}
	q.DiscountPKR = discount
	q.TotalPKR = basePKR - discount
	return q
}

// AdminDiscountCodes lists every code, newest first.
func (s *Store) AdminDiscountCodes(ctx context.Context) ([]DiscountCode, error) {
	rows, err := s.pool.Query(ctx,
		`select `+discountColumns+` from discount_codes d order by d.created_at desc`)
	if err != nil {
		return nil, fmt.Errorf("discount codes: %w", err)
	}
	defer rows.Close()

	items := make([]DiscountCode, 0, 16)
	for rows.Next() {
		d, err := scanDiscount(rows)
		if err != nil {
			return nil, fmt.Errorf("scan discount code: %w", err)
		}
		items = append(items, d)
	}
	return items, rows.Err()
}

// CreateDiscountCode stores an operator-defined code.
func (s *Store) CreateDiscountCode(ctx context.Context, adminID string, in DiscountInput) (DiscountCode, error) {
	d, err := scanDiscount(s.pool.QueryRow(ctx, `
		insert into discount_codes as d
			(code, label, kind, percent_off, amount_off_pkr, plan_tier, max_uses, expires_at, created_by)
		values ($1, $2, $3, $4, $5, $6, $7, $8, nullif($9, '')::uuid)
		returning `+discountColumns,
		strings.ToUpper(in.Code), in.Label, in.Kind, in.PercentOff, in.AmountOffPKR,
		in.PlanTier, in.MaxUses, in.ExpiresAt, adminID))
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return DiscountCode{}, ErrDiscountExists
		}
		return DiscountCode{}, fmt.Errorf("create discount code: %w", err)
	}
	return d, nil
}

// SetDiscountCodeActive enables or pauses a code.
func (s *Store) SetDiscountCodeActive(ctx context.Context, id string, active bool) (DiscountCode, error) {
	d, err := scanDiscount(s.pool.QueryRow(ctx, `
		update discount_codes d set is_active = $2, updated_at = now()
		 where d.id::text = $1 returning `+discountColumns, id, active))
	if errors.Is(err, pgx.ErrNoRows) {
		return DiscountCode{}, ErrNotFound
	}
	if err != nil {
		return DiscountCode{}, fmt.Errorf("update discount code: %w", err)
	}
	return d, nil
}

// DeleteDiscountCode removes a code. Submitted requests keep its code and
// discount amount for accounting.
func (s *Store) DeleteDiscountCode(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from discount_codes where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete discount code: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// QuoteDiscount prices a code without consuming it, for the upgrade preview.
func (s *Store) QuoteDiscount(ctx context.Context, code, planTier string, months, basePKR int) (DiscountQuote, error) {
	d, err := scanDiscount(s.pool.QueryRow(ctx,
		`select `+discountColumns+` from discount_codes d where d.code = $1`,
		strings.ToUpper(strings.TrimSpace(code))))
	if errors.Is(err, pgx.ErrNoRows) {
		return DiscountQuote{}, ErrDiscountInvalid
	}
	if err != nil {
		return DiscountQuote{}, fmt.Errorf("discount lookup: %w", err)
	}
	if !d.usable(planTier, time.Now().UTC()) {
		return DiscountQuote{}, ErrDiscountInvalid
	}
	return d.quote(basePKR, months), nil
}

// consumeDiscount locks the row, re-checks every rule and reserves one use. It
// runs inside the caller's transaction so a failed insert leaves no use behind.
func consumeDiscount(ctx context.Context, tx pgx.Tx, code, planTier string, months, basePKR int) (DiscountQuote, error) {
	d, err := scanDiscount(tx.QueryRow(ctx,
		`select `+discountColumns+` from discount_codes d
		  where d.code = $1 for update`,
		strings.ToUpper(strings.TrimSpace(code))))
	if errors.Is(err, pgx.ErrNoRows) {
		return DiscountQuote{}, ErrDiscountInvalid
	}
	if err != nil {
		return DiscountQuote{}, fmt.Errorf("lock discount code: %w", err)
	}
	if !d.usable(planTier, time.Now().UTC()) {
		return DiscountQuote{}, ErrDiscountInvalid
	}
	if _, err := tx.Exec(ctx, `
		update discount_codes set times_used = times_used + 1, updated_at = now()
		 where id::text = $1`, d.ID); err != nil {
		return DiscountQuote{}, fmt.Errorf("reserve discount use: %w", err)
	}
	return d.quote(basePKR, months), nil
}

// releaseDiscount returns a reserved use when a receipt is rejected.
func releaseDiscount(ctx context.Context, tx pgx.Tx, code string) error {
	if strings.TrimSpace(code) == "" {
		return nil
	}
	if _, err := tx.Exec(ctx, `
		update discount_codes set times_used = greatest(times_used - 1, 0), updated_at = now()
		 where code = $1`, strings.ToUpper(strings.TrimSpace(code))); err != nil {
		return fmt.Errorf("release discount use: %w", err)
	}
	return nil
}
