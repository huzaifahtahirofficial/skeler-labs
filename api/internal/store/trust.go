package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrTrustPending means the account already has a pending Trust application.
var ErrTrustPending = errors.New("trust application already pending")

// TrustApplication is a request for a sponsored seat on the Muhammad SAW
// Trust. Approved applications grant plan months the same way a voucher does.
type TrustApplication struct {
	ID            string     `json:"id"`
	UserID        string     `json:"userId"`
	Email         string     `json:"email"`
	Handle        string     `json:"handle,omitempty"`
	FullName      string     `json:"fullName"`
	Country       string     `json:"country"`
	Reason        string     `json:"reason"`
	Status        string     `json:"status"`
	GrantedTier   string     `json:"grantedTier"`
	GrantedMonths int        `json:"grantedMonths"`
	ReviewNote    string     `json:"reviewNote"`
	ReviewedAt    *time.Time `json:"reviewedAt,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
}

const trustApplicationColumns = `
    t.id::text, t.user_id::text, u.email, u.handle, t.full_name, t.country, t.reason,
    t.status, t.granted_tier, t.granted_months, t.review_note, t.reviewed_at,
    t.created_at, t.updated_at`

func scanTrustApplication(row scanner) (TrustApplication, error) {
	var a TrustApplication
	err := row.Scan(&a.ID, &a.UserID, &a.Email, &a.Handle, &a.FullName, &a.Country, &a.Reason,
		&a.Status, &a.GrantedTier, &a.GrantedMonths, &a.ReviewNote, &a.ReviewedAt,
		&a.CreatedAt, &a.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return TrustApplication{}, ErrNotFound
	}
	if err != nil {
		return TrustApplication{}, fmt.Errorf("scan trust application: %w", err)
	}
	return a, nil
}

// CreateTrustApplication records one short application. The partial unique
// index allows a new request after a rejection but not two open requests.
func (s *Store) CreateTrustApplication(ctx context.Context, userID, fullName, country, reason string) (TrustApplication, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		insert into charity_applications (user_id, full_name, country, reason)
		values ($1::uuid, $2, $3, $4)
		returning id::text`, userID, fullName, country, reason).Scan(&id)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return TrustApplication{}, ErrTrustPending
		}
		return TrustApplication{}, fmt.Errorf("create trust application: %w", err)
	}
	return s.trustApplicationByID(ctx, id)
}

func (s *Store) trustApplicationByID(ctx context.Context, id string) (TrustApplication, error) {
	return scanTrustApplication(s.pool.QueryRow(ctx, `
		select `+trustApplicationColumns+`
		  from charity_applications t
		  join users u on u.id = t.user_id
		 where t.id::text = $1`, id))
}

// UserTrustApplication returns the account's newest application, or nil when
// the account has never applied.
func (s *Store) UserTrustApplication(ctx context.Context, userID string) (*TrustApplication, error) {
	item, err := scanTrustApplication(s.pool.QueryRow(ctx, `
		select `+trustApplicationColumns+`
		  from charity_applications t
		  join users u on u.id = t.user_id
		 where t.user_id = $1::uuid
		 order by t.created_at desc
		 limit 1`, userID))
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

// AdminTrustApplications lists every application, pending first.
func (s *Store) AdminTrustApplications(ctx context.Context) ([]TrustApplication, error) {
	rows, err := s.pool.Query(ctx, `
		select `+trustApplicationColumns+`
		  from charity_applications t
		  join users u on u.id = t.user_id
		 order by (t.status = 'pending') desc, t.created_at desc
		 limit 300`)
	if err != nil {
		return nil, fmt.Errorf("admin trust applications: %w", err)
	}
	defer rows.Close()

	items := make([]TrustApplication, 0, 16)
	for rows.Next() {
		item, err := scanTrustApplication(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// ApproveTrustApplication marks the application approved and grants the chosen
// number of months. An active Advance Labs account keeps its tier while the
// gifted months stack on top; every other account receives the granted tier.
func (s *Store) ApproveTrustApplication(ctx context.Context, id, reviewerID, tier string, months int) (TrustApplication, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return TrustApplication{}, fmt.Errorf("begin approve trust: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID, status string
	err = tx.QueryRow(ctx, `
		select user_id::text, status from charity_applications
		 where id::text = $1 for update`, id,
	).Scan(&userID, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return TrustApplication{}, ErrNotFound
	}
	if err != nil {
		return TrustApplication{}, fmt.Errorf("lock trust application: %w", err)
	}
	if status != "pending" {
		return TrustApplication{}, ErrAlreadyReviewed
	}

	if _, err := tx.Exec(ctx, `
		update charity_applications set
			status = 'approved', granted_tier = $2, granted_months = $3,
			reviewed_by = nullif($4, '')::uuid, reviewed_at = now(),
			review_note = '', updated_at = now()
		where id::text = $1`, id, tier, months, reviewerID); err != nil {
		return TrustApplication{}, fmt.Errorf("approve trust application: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		update users set
			plan = 'premium',
			plan_tier = case
				when plan_tier = 'advance' and plan_expires_at is not null and plan_expires_at > now()
				then 'advance'
				else $3
			end,
			payment_status = 'active',
			plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
				+ make_interval(months => $2),
			subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
				+ make_interval(months => $2),
			updated_at = now()
		where id::text = $1`, userID, months, tier); err != nil {
		return TrustApplication{}, fmt.Errorf("grant trust access: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return TrustApplication{}, fmt.Errorf("commit trust approval: %w", err)
	}
	return s.trustApplicationByID(ctx, id)
}

// RejectTrustApplication closes an open application with an optional note.
func (s *Store) RejectTrustApplication(ctx context.Context, id, reviewerID, note string) (TrustApplication, error) {
	var status string
	err := s.pool.QueryRow(ctx,
		`select status from charity_applications where id::text = $1`, id,
	).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return TrustApplication{}, ErrNotFound
	}
	if err != nil {
		return TrustApplication{}, fmt.Errorf("trust status: %w", err)
	}
	if status != "pending" {
		return TrustApplication{}, ErrAlreadyReviewed
	}
	_, err = s.pool.Exec(ctx, `
		update charity_applications set
			status = 'rejected', reviewed_by = nullif($2, '')::uuid,
			reviewed_at = now(), review_note = $3, updated_at = now()
		where id::text = $1`, id, reviewerID, note)
	if err != nil {
		return TrustApplication{}, fmt.Errorf("reject trust application: %w", err)
	}
	return s.trustApplicationByID(ctx, id)
}
