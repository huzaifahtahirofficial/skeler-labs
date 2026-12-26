package store

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	// ErrUpgradePending means the account already has a request in the queue.
	ErrUpgradePending = errors.New("an upgrade request is already pending")
)

// SubscriptionRequest is one manual upgrade submission. The screenshot bytes
// follow the same three-business-day retention as payment receipts.
type SubscriptionRequest struct {
	ID            string     `json:"id"`
	UserID        string     `json:"userId"`
	Email         string     `json:"email"`
	Handle        string     `json:"handle"`
	PlanTier      string     `json:"planTier"`
	Months        int        `json:"months"`
	AmountPKR     int        `json:"amountPkr"`
	DiscountCode  string     `json:"discountCode,omitempty"`
	DiscountPKR   int        `json:"discountPkr"`
	Method        string     `json:"method"`
	Reference     string     `json:"reference"`
	Note          string     `json:"note"`
	ScreenshotURL string     `json:"screenshotUrl,omitempty"`
	HasScreenshot bool       `json:"hasScreenshot"`
	Status        string     `json:"status"`
	ReviewNote    string     `json:"reviewNote"`
	ReviewedAt    *time.Time `json:"reviewedAt,omitempty"`
	PurgeAfter    time.Time  `json:"purgeAfter"`
	PurgedAt      *time.Time `json:"purgedAt,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
	// RefundDeadline closes 48 hours after submission, matching the legacy
	// payment flow; the refund itself is still handled manually.
	RefundDeadline time.Time `json:"refundDeadline"`
	RefundOpen     bool      `json:"refundOpen"`
}

// SubscriptionRequestInput is the validated payload for a new request. It
// carries either an uploaded image or a hosted screenshot URL.
type SubscriptionRequestInput struct {
	UserID        string
	PlanTier      string
	Months        int
	AmountPKR     int
	DiscountCode  string
	Method        string
	Reference     string
	Note          string
	ScreenshotURL string
	Mime          string
	Image         []byte
}

const subscriptionRequestColumns = `
    r.id::text, r.user_id::text, u.email, u.handle, r.plan_tier, r.months,
    r.amount_pkr, r.discount_code, r.discount_pkr, r.method, r.reference,
    r.note, r.screenshot_url, (r.image_data is not null), r.status,
    r.review_note, r.reviewed_at, coalesce(r.purge_after, r.created_at),
    r.purged_at, r.created_at`

func scanSubscriptionRequest(row scanner) (SubscriptionRequest, error) {
	var r SubscriptionRequest
	err := row.Scan(&r.ID, &r.UserID, &r.Email, &r.Handle, &r.PlanTier, &r.Months,
		&r.AmountPKR, &r.DiscountCode, &r.DiscountPKR, &r.Method, &r.Reference,
		&r.Note, &r.ScreenshotURL, &r.HasScreenshot, &r.Status, &r.ReviewNote,
		&r.ReviewedAt, &r.PurgeAfter, &r.PurgedAt, &r.CreatedAt)
	if err != nil {
		return r, err
	}
	r.RefundDeadline = r.CreatedAt.Add(RefundWindowHours * time.Hour)
	r.RefundOpen = time.Now().UTC().Before(r.RefundDeadline)
	return r, nil
}

// CreateSubscriptionRequest records a receipt and marks the account pending.
func (s *Store) CreateSubscriptionRequest(ctx context.Context, in SubscriptionRequestInput) (SubscriptionRequest, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return SubscriptionRequest{}, fmt.Errorf("begin upgrade request: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	amount := in.AmountPKR
	discountCode := strings.ToUpper(strings.TrimSpace(in.DiscountCode))
	discountPKR := 0
	if discountCode != "" {
		quote, qerr := consumeDiscount(ctx, tx, discountCode, in.PlanTier, in.Months, in.AmountPKR)
		if qerr != nil {
			return SubscriptionRequest{}, qerr
		}
		amount = quote.TotalPKR
		discountPKR = quote.DiscountPKR
	}

	var id string
	err = tx.QueryRow(ctx, `
		insert into subscription_requests
			(user_id, plan_tier, months, amount_pkr, discount_code, discount_pkr,
			 method, reference, note, screenshot_url, image_mime, image_data)
		values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10,
		        nullif($11, ''), $12)
		returning id::text`,
		in.UserID, in.PlanTier, in.Months, amount, discountCode, discountPKR,
		in.Method, in.Reference, in.Note, in.ScreenshotURL, in.Mime, in.Image,
	).Scan(&id)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return SubscriptionRequest{}, ErrUpgradePending
		}
		return SubscriptionRequest{}, fmt.Errorf("create upgrade request: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		update users set payment_status = 'pending', updated_at = now()
		 where id::text = $1`, in.UserID); err != nil {
		return SubscriptionRequest{}, fmt.Errorf("mark payment pending: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return SubscriptionRequest{}, fmt.Errorf("commit upgrade request: %w", err)
	}
	return s.SubscriptionRequestByID(ctx, id)
}

func (s *Store) SubscriptionRequestByID(ctx context.Context, id string) (SubscriptionRequest, error) {
	r, err := scanSubscriptionRequest(s.pool.QueryRow(ctx,
		`select `+subscriptionRequestColumns+`
		   from subscription_requests r join users u on u.id = r.user_id
		  where r.id::text = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return SubscriptionRequest{}, ErrNotFound
	}
	if err != nil {
		return SubscriptionRequest{}, fmt.Errorf("upgrade request by id: %w", err)
	}
	return r, nil
}

// MySubscriptionRequests lists one account's submissions, newest first.
func (s *Store) MySubscriptionRequests(ctx context.Context, userID string) ([]SubscriptionRequest, error) {
	rows, err := s.pool.Query(ctx,
		`select `+subscriptionRequestColumns+`
		   from subscription_requests r join users u on u.id = r.user_id
		  where r.user_id = $1::uuid
		  order by r.created_at desc limit 20`, userID)
	if err != nil {
		return nil, fmt.Errorf("my upgrade requests: %w", err)
	}
	defer rows.Close()

	items := make([]SubscriptionRequest, 0, 8)
	for rows.Next() {
		r, err := scanSubscriptionRequest(rows)
		if err != nil {
			return nil, fmt.Errorf("scan upgrade request: %w", err)
		}
		items = append(items, r)
	}
	return items, rows.Err()
}

// AdminSubscriptionRequests lists every submission, pending first.
func (s *Store) AdminSubscriptionRequests(ctx context.Context) ([]SubscriptionRequest, error) {
	rows, err := s.pool.Query(ctx,
		`select `+subscriptionRequestColumns+`
		   from subscription_requests r join users u on u.id = r.user_id
		  order by (r.status = 'pending') desc, r.created_at desc limit 200`)
	if err != nil {
		return nil, fmt.Errorf("admin upgrade requests: %w", err)
	}
	defer rows.Close()

	items := make([]SubscriptionRequest, 0, 32)
	for rows.Next() {
		r, err := scanSubscriptionRequest(rows)
		if err != nil {
			return nil, fmt.Errorf("scan admin upgrade request: %w", err)
		}
		items = append(items, r)
	}
	return items, rows.Err()
}

// SubscriptionScreenshot serves a stored receipt within its retention window.
func (s *Store) SubscriptionScreenshot(ctx context.Context, id string) (string, []byte, error) {
	var mime string
	var data []byte
	err := s.pool.QueryRow(ctx, `
		select image_mime, image_data
		  from subscription_requests
		 where id::text = $1
		   and image_data is not null
		   and image_mime is not null
		   and purge_after > now()`, id,
	).Scan(&mime, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	if err != nil {
		return "", nil, fmt.Errorf("upgrade screenshot: %w", err)
	}
	return mime, data, nil
}

// PurgeSubscriptionScreenshots deletes receipt bytes past their window.
func (s *Store) PurgeSubscriptionScreenshots(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
		update subscription_requests set
			image_data = null,
			image_mime = null,
			purged_at = coalesce(purged_at, now())
		where image_data is not null
		  and purge_after <= now()`)
	if err != nil {
		return 0, fmt.Errorf("purge upgrade screenshots: %w", err)
	}
	return tag.RowsAffected(), nil
}

// PurgeSubscriptionScreenshotsIfDue throttles the sweep during reads. It runs
// at most once per receiptPurgeInterval per process.
func (s *Store) PurgeSubscriptionScreenshotsIfDue(ctx context.Context) (int64, error) {
	now := time.Now().UnixNano()
	last := s.lastUpgradePurge.Load()
	if last != 0 && now-last < int64(receiptPurgeInterval) {
		return 0, nil
	}
	if !s.lastUpgradePurge.CompareAndSwap(last, now) {
		return 0, nil
	}
	removed, err := s.PurgeSubscriptionScreenshots(ctx)
	if err != nil {
		s.lastUpgradePurge.Store(0)
		return 0, err
	}
	return removed, nil
}

// ApproveSubscription grants the requested tier for 30 days per month bought.
// Both the tier columns and the legacy plan columns are updated together so
// the older access checks cannot disagree. A squad approval mints two invite
// codes for friends.
func (s *Store) ApproveSubscription(ctx context.Context, requestID, reviewerID string) (SubscriptionRequest, User, []string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return SubscriptionRequest{}, User{}, nil, fmt.Errorf("begin approve upgrade: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID, tier, status string
	var months int
	err = tx.QueryRow(ctx, `
		select user_id::text, plan_tier, months, status
		  from subscription_requests
		 where id::text = $1
		 for update`, requestID,
	).Scan(&userID, &tier, &status, &months)
	if errors.Is(err, pgx.ErrNoRows) {
		return SubscriptionRequest{}, User{}, nil, ErrNotFound
	}
	if err != nil {
		return SubscriptionRequest{}, User{}, nil, fmt.Errorf("lock upgrade request: %w", err)
	}
	if status != "pending" {
		return SubscriptionRequest{}, User{}, nil, ErrAlreadyReviewed
	}

	if _, err := tx.Exec(ctx, `
		update subscription_requests set
			status = 'approved', reviewed_by = nullif($2, '')::uuid,
			reviewed_at = now(), review_note = ''
		where id::text = $1`, requestID, reviewerID); err != nil {
		return SubscriptionRequest{}, User{}, nil, fmt.Errorf("approve upgrade request: %w", err)
	}

	// Extending from the later of today and the current expiry means an early
	// renewal never loses paid days.
	if _, err := tx.Exec(ctx, `
		update users set
			plan_tier = $2,
			payment_status = 'active',
			subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
				+ make_interval(days => 30 * $3),
			plan = 'premium',
			plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
				+ make_interval(days => 30 * $3),
			updated_at = now()
		where id::text = $1`, userID, tier, months); err != nil {
		return SubscriptionRequest{}, User{}, nil, fmt.Errorf("grant upgrade tier: %w", err)
	}

	var codes []string
	if tier == "squad" {
		codes, err = createSquadInvites(ctx, tx, userID, requestID, months)
		if err != nil {
			return SubscriptionRequest{}, User{}, nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return SubscriptionRequest{}, User{}, nil, fmt.Errorf("commit upgrade: %w", err)
	}

	request, err := s.SubscriptionRequestByID(ctx, requestID)
	if err != nil {
		return SubscriptionRequest{}, User{}, nil, err
	}
	user, err := s.UserByID(ctx, userID)
	if err != nil {
		return SubscriptionRequest{}, User{}, nil, err
	}
	return request, user, codes, nil
}

// RejectSubscription closes a request without granting access.
func (s *Store) RejectSubscription(ctx context.Context, requestID, reviewerID, note string) (SubscriptionRequest, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return SubscriptionRequest{}, fmt.Errorf("begin reject upgrade: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID, status, discountCode string
	err = tx.QueryRow(ctx, `
		select user_id::text, status, discount_code from subscription_requests
		 where id::text = $1 for update`, requestID).Scan(&userID, &status, &discountCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return SubscriptionRequest{}, ErrNotFound
	}
	if err != nil {
		return SubscriptionRequest{}, fmt.Errorf("lock upgrade request: %w", err)
	}
	if status != "pending" {
		return SubscriptionRequest{}, ErrAlreadyReviewed
	}

	if _, err := tx.Exec(ctx, `
		update subscription_requests set
			status = 'rejected', reviewed_by = nullif($2, '')::uuid,
			reviewed_at = now(), review_note = $3
		where id::text = $1`, requestID, reviewerID, note); err != nil {
		return SubscriptionRequest{}, fmt.Errorf("reject upgrade request: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		update users set payment_status = 'rejected', updated_at = now()
		 where id::text = $1 and payment_status = 'pending'`, userID); err != nil {
		return SubscriptionRequest{}, fmt.Errorf("mark payment rejected: %w", err)
	}
	if err := releaseDiscount(ctx, tx, discountCode); err != nil {
		return SubscriptionRequest{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return SubscriptionRequest{}, fmt.Errorf("commit reject upgrade: %w", err)
	}
	return s.SubscriptionRequestByID(ctx, requestID)
}

// --------------------------------------------------------------------------
// squad invites

// SquadInvite is one friend code minted by a squad subscription.
type SquadInvite struct {
	Code       string     `json:"code"`
	RequestID  string     `json:"requestId,omitempty"`
	RedeemedBy string     `json:"redeemedBy,omitempty"`
	RedeemedAt *time.Time `json:"redeemedAt,omitempty"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	CreatedAt  time.Time  `json:"createdAt"`
}

// newSquadCode returns a 10-character code. The "SQ" prefix cannot collide
// with the hex invite codes on existing accounts.
func newSquadCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("SQ")
	for _, raw := range buf {
		b.WriteByte(alphabet[int(raw)%len(alphabet)])
	}
	return b.String(), nil
}

func createSquadInvites(ctx context.Context, tx pgx.Tx, ownerID, requestID string, months int) ([]string, error) {
	if months < 1 {
		months = 1
	}
	codes := make([]string, 0, 2)
	for i := 0; i < 2; i++ {
		var lastErr error
		for attempt := 0; attempt < 4; attempt++ {
			code, err := newSquadCode()
			if err != nil {
				return nil, fmt.Errorf("squad code: %w", err)
			}
			_, err = tx.Exec(ctx, `
				insert into squad_invites (code, owner_id, request_id, expires_at)
				values ($1, $2::uuid, nullif($3, '')::uuid,
				        now() + make_interval(days => 30 * $4))`,
				code, ownerID, requestID, months)
			if err == nil {
				codes = append(codes, code)
				lastErr = nil
				break
			}
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				lastErr = err
				continue
			}
			return nil, fmt.Errorf("create squad invite: %w", err)
		}
		if lastErr != nil {
			return nil, fmt.Errorf("create squad invite: %w", lastErr)
		}
	}
	return codes, nil
}

// RedeemSquadInvite links a new account to a friend code and grants 30 days of
// Pro access. Unknown, used or expired codes are ignored.
func (s *Store) RedeemSquadInvite(ctx context.Context, userID, code string) (bool, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if len(code) < 6 || len(code) > 16 {
		return false, nil
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin squad redeem: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var inviteID, ownerID string
	err = tx.QueryRow(ctx, `
		select id::text, owner_id::text
		  from squad_invites
		 where code = $1 and redeemed_by is null and expires_at > now()
		 for update`, code).Scan(&inviteID, &ownerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("squad invite lookup: %w", err)
	}
	if ownerID == userID {
		return false, nil
	}

	if _, err := tx.Exec(ctx, `
		update squad_invites set redeemed_by = $2::uuid, redeemed_at = now()
		 where id::text = $1`, inviteID, userID); err != nil {
		return false, fmt.Errorf("redeem squad invite: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		update users set
			plan = 'premium',
			plan_tier = case
				when plan_tier = 'advance' and subscription_ends_at is not null
				     and subscription_ends_at > now() then 'advance'
				when plan_tier = 'squad' then 'squad'
				else 'pro' end,
			payment_status = 'active',
			subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
				+ interval '30 days',
			plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
				+ interval '30 days',
			updated_at = now()
		where id::text = $1`, userID); err != nil {
		return false, fmt.Errorf("grant squad access: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("commit squad redeem: %w", err)
	}
	return true, nil
}

// SquadInvites lists the codes minted for one owner, newest first.
func (s *Store) SquadInvites(ctx context.Context, ownerID string) ([]SquadInvite, error) {
	rows, err := s.pool.Query(ctx, `
		select code, coalesce(request_id::text, ''), coalesce(redeemed_by::text, ''),
		       redeemed_at, expires_at, created_at
		  from squad_invites
		 where owner_id = $1::uuid
		 order by created_at desc limit 10`, ownerID)
	if err != nil {
		return nil, fmt.Errorf("squad invites: %w", err)
	}
	defer rows.Close()

	items := make([]SquadInvite, 0, 4)
	for rows.Next() {
		var invite SquadInvite
		if err := rows.Scan(&invite.Code, &invite.RequestID, &invite.RedeemedBy,
			&invite.RedeemedAt, &invite.ExpiresAt, &invite.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan squad invite: %w", err)
		}
		items = append(items, invite)
	}
	return items, rows.Err()
}
