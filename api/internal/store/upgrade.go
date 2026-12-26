package store

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var (
	ErrVoucherInvalid  = errors.New("voucher invalid")
	ErrAlreadyReviewed = errors.New("payment already reviewed")
)

// Voucher is an operator-issued code that grants Pro months.
type Voucher struct {
	ID             string     `json:"id"`
	Code           string     `json:"code"`
	Label          string     `json:"label"`
	PlanSlug       string     `json:"planSlug"`
	Months         int        `json:"months"`
	MaxRedemptions int        `json:"maxRedemptions"`
	Redeemed       int        `json:"redeemed"`
	ExpiresAt      *time.Time `json:"expiresAt,omitempty"`
	IsActive       bool       `json:"isActive"`
	CreatedAt      time.Time  `json:"createdAt"`
}

// VoucherInput is the validated admin payload for a new voucher.
type VoucherInput struct {
	Label          string
	Months         int
	MaxRedemptions int
	ExpiresAt      *time.Time
}

// PaymentProof is one manual payment submission. The screenshot lives in a
// separate query so list responses stay small. Screenshots are deleted after
// three business days; the row itself is kept for accounting and audit.
type PaymentProof struct {
	ID         string     `json:"id"`
	UserID     string     `json:"userId"`
	Email      string     `json:"email"`
	Handle     string     `json:"handle"`
	PlanSlug   string     `json:"planSlug"`
	Months     int        `json:"months"`
	AmountPKR  int        `json:"amountPkr"`
	Method     string     `json:"method"`
	Reference  string     `json:"reference"`
	Note       string     `json:"note"`
	Status     string     `json:"status"`
	ReviewNote string     `json:"reviewNote"`
	ReviewedAt *time.Time `json:"reviewedAt,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
	PurgeAfter time.Time  `json:"purgeAfter"`
	PurgedAt   *time.Time `json:"purgedAt,omitempty"`
	// RefundDeadline closes 48 hours after the payment was submitted. RefundOpen
	// is evaluated when the receipt is read, so the admin queue can show it live.
	RefundDeadline time.Time `json:"refundDeadline"`
	RefundOpen     bool      `json:"refundOpen"`
}

const (
	// ReceiptRetentionBusinessDays is how long a payment screenshot is kept.
	ReceiptRetentionBusinessDays = 3
	// RefundWindowHours is the only window in which a refund can be requested.
	RefundWindowHours = 48
	// receiptPurgeInterval throttles opportunistic purges during reads.
	receiptPurgeInterval = 10 * time.Minute
)

const voucherColumns = `
    v.id::text, v.code, v.label, v.plan_slug, v.months, v.max_redemptions,
    (select count(*)::int from voucher_redemptions r where r.voucher_id = v.id),
    v.expires_at, v.is_active, v.created_at`

func scanVoucher(row scanner) (Voucher, error) {
	var v Voucher
	err := row.Scan(&v.ID, &v.Code, &v.Label, &v.PlanSlug, &v.Months, &v.MaxRedemptions,
		&v.Redeemed, &v.ExpiresAt, &v.IsActive, &v.CreatedAt)
	return v, err
}

func newVoucherCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("SKELER-")
	for i, raw := range buf {
		if i == 4 {
			b.WriteByte('-')
		}
		b.WriteByte(alphabet[int(raw)%len(alphabet)])
	}
	return b.String(), nil
}

// AdminVouchers lists every code, newest first.
func (s *Store) AdminVouchers(ctx context.Context) ([]Voucher, error) {
	rows, err := s.pool.Query(ctx,
		`select `+voucherColumns+` from vouchers v order by v.created_at desc`)
	if err != nil {
		return nil, fmt.Errorf("vouchers: %w", err)
	}
	defer rows.Close()

	items := make([]Voucher, 0, 16)
	for rows.Next() {
		v, err := scanVoucher(rows)
		if err != nil {
			return nil, fmt.Errorf("scan voucher: %w", err)
		}
		items = append(items, v)
	}
	return items, rows.Err()
}

// CreateVoucher issues a new code with a server-generated value.
func (s *Store) CreateVoucher(ctx context.Context, adminID string, in VoucherInput) (Voucher, error) {
	for attempt := 0; attempt < 4; attempt++ {
		code, err := newVoucherCode()
		if err != nil {
			return Voucher{}, fmt.Errorf("voucher code: %w", err)
		}
		var id string
		err = s.pool.QueryRow(ctx, `
			insert into vouchers (code, label, plan_slug, months, max_redemptions, expires_at, created_by)
			values ($1, $2, 'pro', $3, $4, $5, nullif($6, '')::uuid)
			on conflict (code) do nothing
			returning id::text`,
			code, in.Label, in.Months, in.MaxRedemptions, in.ExpiresAt, adminID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return Voucher{}, fmt.Errorf("create voucher: %w", err)
		}
		return scanVoucher(s.pool.QueryRow(ctx,
			`select `+voucherColumns+` from vouchers v where v.id::text = $1`, id))
	}
	return Voucher{}, fmt.Errorf("create voucher: could not allocate a unique code")
}

// SetVoucherActive enables or retires a code.
func (s *Store) SetVoucherActive(ctx context.Context, id string, active bool) (Voucher, error) {
	v, err := scanVoucher(s.pool.QueryRow(ctx, `
		update vouchers v set is_active = $2 where v.id::text = $1 returning `+voucherColumns,
		id, active))
	if errors.Is(err, pgx.ErrNoRows) {
		return Voucher{}, ErrNotFound
	}
	if err != nil {
		return Voucher{}, fmt.Errorf("update voucher: %w", err)
	}
	return v, nil
}

// DeleteVoucher removes a code and its redemption log.
func (s *Store) DeleteVoucher(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from vouchers where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete voucher: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// RedeemVoucher grants the voucher's months on top of the account's existing
// expiry. The voucher row is locked so concurrent redemptions cannot overshoot
// max_redemptions.
func (s *Store) RedeemVoucher(ctx context.Context, userID, code string) (User, Voucher, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return User{}, Voucher{}, fmt.Errorf("begin voucher: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var v Voucher
	err = tx.QueryRow(ctx, `
		select v.id::text, v.code, v.label, v.plan_slug, v.months, v.max_redemptions,
		       (select count(*)::int from voucher_redemptions r where r.voucher_id = v.id),
		       v.expires_at, v.is_active, v.created_at
		  from vouchers v
		 where v.code = $1
		 for update`, code,
	).Scan(&v.ID, &v.Code, &v.Label, &v.PlanSlug, &v.Months, &v.MaxRedemptions,
		&v.Redeemed, &v.ExpiresAt, &v.IsActive, &v.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, Voucher{}, ErrVoucherInvalid
	}
	if err != nil {
		return User{}, Voucher{}, fmt.Errorf("voucher lookup: %w", err)
	}
	if !v.IsActive || v.Redeemed >= v.MaxRedemptions ||
		(v.ExpiresAt != nil && !time.Now().UTC().Before(*v.ExpiresAt)) {
		return User{}, Voucher{}, ErrVoucherInvalid
	}

	var used bool
	if err := tx.QueryRow(ctx, `
		select exists (
			select 1 from voucher_redemptions
			 where voucher_id = $1::uuid and user_id = $2::uuid
		)`, v.ID, userID,
	).Scan(&used); err != nil {
		return User{}, Voucher{}, fmt.Errorf("voucher use check: %w", err)
	}
	if used {
		return User{}, Voucher{}, ErrVoucherInvalid
	}

	if _, err := tx.Exec(ctx, `
		insert into voucher_redemptions (voucher_id, user_id, months)
		values ($1::uuid, $2::uuid, $3)`, v.ID, userID, v.Months); err != nil {
		return User{}, Voucher{}, fmt.Errorf("record voucher: %w", err)
	}

	tag, err := tx.Exec(ctx, `
		update users set
			plan = 'premium',
			plan_tier = case
				when plan_tier = 'advance' and subscription_ends_at is not null
				     and subscription_ends_at > now() then 'advance'
				when $3 = 'advance' then 'advance'
				when plan_tier = 'squad' or $3 = 'squad' then 'squad'
				else 'pro' end,
			payment_status = 'active',
			plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
				+ make_interval(months => $2),
			subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
				+ make_interval(months => $2),
			updated_at = now()
		where id::text = $1`, userID, v.Months, v.PlanSlug)
	if err != nil {
		return User{}, Voucher{}, fmt.Errorf("grant voucher: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, Voucher{}, ErrNotFound
	}
	if err := tx.Commit(ctx); err != nil {
		return User{}, Voucher{}, fmt.Errorf("commit voucher: %w", err)
	}

	user, err := s.UserByID(ctx, userID)
	if err != nil {
		return User{}, Voucher{}, err
	}
	v.Redeemed++
	return user, v, nil
}

// CreatePaymentProof stores a receipt screenshot and its metadata.
func (s *Store) CreatePaymentProof(
	ctx context.Context, userID, planSlug string, months, amountPKR int,
	method, reference, note, mime string, image []byte,
) (PaymentProof, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		insert into payment_proofs
			(user_id, plan_slug, months, amount_pkr, method, reference, note, image_mime, image_data)
		values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)
		returning id::text`,
		userID, planSlug, months, amountPKR, method, reference, note, mime, image,
	).Scan(&id)
	if err != nil {
		return PaymentProof{}, fmt.Errorf("create payment proof: %w", err)
	}
	return s.paymentByID(ctx, id)
}

const paymentColumns = `
    p.id::text, p.user_id::text, u.email, u.handle, p.plan_slug, p.months,
    p.amount_pkr, p.method, p.reference, p.note, p.status, p.review_note,
    p.reviewed_at, p.created_at, p.purge_after, p.purged_at`

func scanPayment(row scanner) (PaymentProof, error) {
	var p PaymentProof
	var purgeAfter *time.Time
	err := row.Scan(&p.ID, &p.UserID, &p.Email, &p.Handle, &p.PlanSlug, &p.Months,
		&p.AmountPKR, &p.Method, &p.Reference, &p.Note, &p.Status, &p.ReviewNote,
		&p.ReviewedAt, &p.CreatedAt, &purgeAfter, &p.PurgedAt)
	if purgeAfter != nil {
		p.PurgeAfter = *purgeAfter
	}
	p.RefundDeadline = p.CreatedAt.Add(RefundWindowHours * time.Hour)
	p.RefundOpen = time.Now().UTC().Before(p.RefundDeadline)
	return p, err
}

func (s *Store) paymentByID(ctx context.Context, id string) (PaymentProof, error) {
	p, err := scanPayment(s.pool.QueryRow(ctx,
		`select `+paymentColumns+`
		   from payment_proofs p join users u on u.id = p.user_id
		  where p.id::text = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return PaymentProof{}, ErrNotFound
	}
	if err != nil {
		return PaymentProof{}, fmt.Errorf("payment by id: %w", err)
	}
	return p, nil
}

// UserPayments lists one account's submissions, newest first.
func (s *Store) UserPayments(ctx context.Context, userID string) ([]PaymentProof, error) {
	rows, err := s.pool.Query(ctx,
		`select `+paymentColumns+`
		   from payment_proofs p join users u on u.id = p.user_id
		  where p.user_id = $1::uuid
		  order by p.created_at desc limit 20`, userID)
	if err != nil {
		return nil, fmt.Errorf("user payments: %w", err)
	}
	defer rows.Close()

	items := make([]PaymentProof, 0, 8)
	for rows.Next() {
		p, err := scanPayment(rows)
		if err != nil {
			return nil, fmt.Errorf("scan payment: %w", err)
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

// AdminPayments lists every submission, pending first.
func (s *Store) AdminPayments(ctx context.Context) ([]PaymentProof, error) {
	rows, err := s.pool.Query(ctx,
		`select `+paymentColumns+`
		   from payment_proofs p join users u on u.id = p.user_id
		  order by (p.status = 'pending') desc, p.created_at desc limit 200`)
	if err != nil {
		return nil, fmt.Errorf("admin payments: %w", err)
	}
	defer rows.Close()

	items := make([]PaymentProof, 0, 32)
	for rows.Next() {
		p, err := scanPayment(rows)
		if err != nil {
			return nil, fmt.Errorf("scan payment: %w", err)
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

// PaymentImage returns the stored receipt bytes for the admin viewer. The
// retention window is enforced here as well as by the purge job, so an expired
// screenshot is never served even if the bytes have not been swept yet.
func (s *Store) PaymentImage(ctx context.Context, id string) (string, []byte, error) {
	var mime string
	var data []byte
	err := s.pool.QueryRow(ctx, `
		select image_mime, image_data
		  from payment_proofs
		 where id::text = $1
		   and image_data is not null
		   and image_mime is not null
		   and purge_after > now()`, id,
	).Scan(&mime, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	if err != nil {
		return "", nil, fmt.Errorf("payment image: %w", err)
	}
	return mime, data, nil
}

// PurgePaymentReceipts deletes receipt bytes whose three-business-day window
// has closed. The payment row survives for accounting, and purged_at records
// when the screenshot was removed.
func (s *Store) PurgePaymentReceipts(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
		update payment_proofs set
			image_data = null,
			image_mime = null,
			purged_at = coalesce(purged_at, now())
		where image_data is not null
		  and purge_after <= now()`)
	if err != nil {
		return 0, fmt.Errorf("purge payment receipts: %w", err)
	}
	return tag.RowsAffected(), nil
}

// PurgePaymentReceiptsIfDue rate-limits opportunistic purges so ordinary reads
// stay cheap. It runs at most once per receiptPurgeInterval per process.
func (s *Store) PurgePaymentReceiptsIfDue(ctx context.Context) (int64, error) {
	now := time.Now().UnixNano()
	last := s.lastReceiptPurge.Load()
	if last != 0 && now-last < int64(receiptPurgeInterval) {
		return 0, nil
	}
	if !s.lastReceiptPurge.CompareAndSwap(last, now) {
		return 0, nil
	}
	removed, err := s.PurgePaymentReceipts(ctx)
	if err != nil {
		s.lastReceiptPurge.Store(0)
		return 0, err
	}
	return removed, nil
}

// ApprovePayment marks a proof approved and grants its months of Pro access.
func (s *Store) ApprovePayment(ctx context.Context, id, reviewerID string) (PaymentProof, User, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return PaymentProof{}, User{}, fmt.Errorf("begin approve payment: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID, status, planSlug string
	var months int
	err = tx.QueryRow(ctx, `
		select user_id::text, status, months, plan_slug
		  from payment_proofs
		 where id::text = $1
		 for update`, id,
	).Scan(&userID, &status, &months, &planSlug)
	if errors.Is(err, pgx.ErrNoRows) {
		return PaymentProof{}, User{}, ErrNotFound
	}
	if err != nil {
		return PaymentProof{}, User{}, fmt.Errorf("lock payment: %w", err)
	}
	if status != "pending" {
		return PaymentProof{}, User{}, ErrAlreadyReviewed
	}
	tier := "pro"
	switch planSlug {
	case "squad":
		tier = "squad"
	case "advance":
		tier = "advance"
	}

	if _, err := tx.Exec(ctx, `
		update payment_proofs set
			status = 'approved', reviewed_by = nullif($2, '')::uuid,
			reviewed_at = now(), review_note = ''
		where id::text = $1`, id, reviewerID); err != nil {
		return PaymentProof{}, User{}, fmt.Errorf("approve payment: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		update users set
			plan = 'premium',
			plan_tier = $3,
			payment_status = 'active',
			plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
				+ make_interval(months => $2),
			subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
				+ make_interval(months => $2),
			updated_at = now()
		where id::text = $1`, userID, months, tier); err != nil {
		return PaymentProof{}, User{}, fmt.Errorf("grant paid access: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return PaymentProof{}, User{}, fmt.Errorf("commit payment: %w", err)
	}

	proof, err := s.paymentByID(ctx, id)
	if err != nil {
		return PaymentProof{}, User{}, err
	}
	user, err := s.UserByID(ctx, userID)
	if err != nil {
		return PaymentProof{}, User{}, err
	}
	return proof, user, nil
}

// RejectPayment closes a proof without granting access.
func (s *Store) RejectPayment(ctx context.Context, id, reviewerID, note string) (PaymentProof, error) {
	var status string
	err := s.pool.QueryRow(ctx,
		`select status from payment_proofs where id::text = $1`, id,
	).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return PaymentProof{}, ErrNotFound
	}
	if err != nil {
		return PaymentProof{}, fmt.Errorf("payment status: %w", err)
	}
	if status != "pending" {
		return PaymentProof{}, ErrAlreadyReviewed
	}
	_, err = s.pool.Exec(ctx, `
		update payment_proofs set
			status = 'rejected', reviewed_by = nullif($2, '')::uuid,
			reviewed_at = now(), review_note = $3
		where id::text = $1`, id, reviewerID, note)
	if err != nil {
		return PaymentProof{}, fmt.Errorf("reject payment: %w", err)
	}
	return s.paymentByID(ctx, id)
}
