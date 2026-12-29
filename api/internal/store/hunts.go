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
	// ErrHuntSeatOpen means the account already has a pending or approved seat
	// for the event.
	ErrHuntSeatOpen = errors.New("hunt seat already open")
	// ErrHuntEventInUse means the event already has seats and cannot be deleted.
	ErrHuntEventInUse = errors.New("hunt event has seats")
)

// HuntEvent is one sellable Machine Hunt: a fixed lab, a fixed live window and
// a fixed price. Seats are approved manually like plan upgrades.
type HuntEvent struct {
	ID              string    `json:"id"`
	Title           string    `json:"title"`
	LabSlug         string    `json:"labSlug"`
	LabTitle        string    `json:"labTitle,omitempty"`
	Tagline         string    `json:"tagline,omitempty"`
	Description     string    `json:"description,omitempty"`
	PricePKR        int       `json:"pricePkr"`
	PriceUSD        int       `json:"priceUsd"`
	DurationMinutes int       `json:"durationMinutes"`
	IsActive        bool      `json:"isActive"`
	CreatedAt       time.Time `json:"createdAt"`
}

// HuntEventInput is the validated admin payload for a hunt event.
type HuntEventInput struct {
	Title           string
	LabSlug         string
	Tagline         string
	Description     string
	PricePKR        int
	PriceUSD        int
	DurationMinutes int
	IsActive        bool
}

// HuntSeat is one attendee's booking for a Machine Hunt event.
type HuntSeat struct {
	ID              string     `json:"id"`
	EventID         string     `json:"eventId"`
	EventTitle      string     `json:"eventTitle"`
	LabSlug         string     `json:"labSlug"`
	LabTitle        string     `json:"labTitle,omitempty"`
	DurationMinutes int        `json:"durationMinutes"`
	UserID          string     `json:"userId,omitempty"`
	Email           string     `json:"email,omitempty"`
	Handle          string     `json:"handle,omitempty"`
	Status          string     `json:"status"`
	Method          string     `json:"method"`
	Reference       string     `json:"reference"`
	Note            string     `json:"note"`
	AmountPKR       int        `json:"amountPkr"`
	AmountUSD       int        `json:"amountUsd"`
	ReviewNote      string     `json:"reviewNote"`
	ReviewedAt      *time.Time `json:"reviewedAt,omitempty"`
	CreatedAt       time.Time  `json:"createdAt"`
	PurgeAfter      time.Time  `json:"purgeAfter"`
	PurgedAt        *time.Time `json:"purgedAt,omitempty"`
	HasReceipt      bool       `json:"hasReceipt"`
	CertificateCode string     `json:"certificateCode,omitempty"`
	Solved          bool       `json:"solved"`
	SessionID       string     `json:"sessionId,omitempty"`
	StartedAt       *time.Time `json:"startedAt,omitempty"`
	CompletedAt     *time.Time `json:"completedAt,omitempty"`
}

// HuntCertificate is the public verification view of an issued certificate.
type HuntCertificate struct {
	Code        string     `json:"code"`
	EventTitle  string     `json:"eventTitle"`
	LabSlug     string     `json:"labSlug"`
	LabTitle    string     `json:"labTitle"`
	Holder      string     `json:"holder"`
	IssuedAt    time.Time  `json:"issuedAt"`
	Completed   bool       `json:"completed"`
	CompletedAt *time.Time `json:"completedAt,omitempty"`
}

const huntEventColumns = `
    e.id::text, e.title, e.lab_slug, coalesce(l.title, e.lab_slug), e.tagline, e.description,
    e.price_pkr, e.price_usd, e.duration_minutes, e.is_active, e.created_at`

func scanHuntEvent(row scanner) (HuntEvent, error) {
	var e HuntEvent
	err := row.Scan(&e.ID, &e.Title, &e.LabSlug, &e.LabTitle, &e.Tagline, &e.Description,
		&e.PricePKR, &e.PriceUSD, &e.DurationMinutes, &e.IsActive, &e.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return HuntEvent{}, ErrNotFound
	}
	if err != nil {
		return HuntEvent{}, fmt.Errorf("scan hunt event: %w", err)
	}
	return e, nil
}

const huntSeatColumns = `
    s.id::text, s.event_id::text, e.title, e.lab_slug, coalesce(l.title, e.lab_slug), e.duration_minutes,
    s.user_id::text, u.email, u.handle, s.status, s.payment_method, s.payment_reference, s.payment_note,
    s.amount_pkr, s.amount_usd, s.review_note, s.reviewed_at, s.created_at, s.receipt_purge_after,
    s.receipt_purged_at,
    (s.receipt_data is not null and s.receipt_purged_at is null) as has_receipt,
    coalesce(s.certificate_code, ''),
    exists (
        select 1 from solves sv
         where sv.client_id = u.client_id and sv.lab_id = l.id
    ),
    coalesce(s.session_id::text, ''), s.started_at, s.completed_at`

func scanHuntSeat(row scanner) (HuntSeat, error) {
	var s HuntSeat
	err := row.Scan(&s.ID, &s.EventID, &s.EventTitle, &s.LabSlug, &s.LabTitle, &s.DurationMinutes,
		&s.UserID, &s.Email, &s.Handle, &s.Status, &s.Method, &s.Reference, &s.Note,
		&s.AmountPKR, &s.AmountUSD, &s.ReviewNote, &s.ReviewedAt, &s.CreatedAt, &s.PurgeAfter,
		&s.PurgedAt, &s.HasReceipt, &s.CertificateCode, &s.Solved,
		&s.SessionID, &s.StartedAt, &s.CompletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return HuntSeat{}, ErrNotFound
	}
	if err != nil {
		return HuntSeat{}, fmt.Errorf("scan hunt seat: %w", err)
	}
	return s, nil
}

// HuntEvents lists the event catalogue. The public view only returns active
// events; the admin view includes retired ones.
func (s *Store) HuntEvents(ctx context.Context, activeOnly bool) ([]HuntEvent, error) {
	filter := ""
	if activeOnly {
		filter = " where e.is_active"
	}
	rows, err := s.pool.Query(ctx, `
		select `+huntEventColumns+`
		  from hunt_events e left join labs l on l.slug = e.lab_slug`+filter+`
		 order by e.is_active desc, e.created_at desc`)
	if err != nil {
		return nil, fmt.Errorf("hunt events: %w", err)
	}
	defer rows.Close()

	items := make([]HuntEvent, 0, 8)
	for rows.Next() {
		item, err := scanHuntEvent(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// HuntEventByID resolves one event.
func (s *Store) HuntEventByID(ctx context.Context, id string) (HuntEvent, error) {
	return scanHuntEvent(s.pool.QueryRow(ctx, `
		select `+huntEventColumns+`
		  from hunt_events e left join labs l on l.slug = e.lab_slug
		 where e.id::text = $1`, id))
}

// AdminCreateHuntEvent inserts a new event.
func (s *Store) AdminCreateHuntEvent(ctx context.Context, in HuntEventInput) (HuntEvent, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		insert into hunt_events
			(title, lab_slug, tagline, description, price_pkr, price_usd, duration_minutes, is_active)
		values ($1, $2, $3, $4, $5, $6, $7, $8)
		returning id::text`,
		in.Title, in.LabSlug, in.Tagline, in.Description, in.PricePKR, in.PriceUSD, in.DurationMinutes, in.IsActive,
	).Scan(&id)
	if err != nil {
		return HuntEvent{}, fmt.Errorf("create hunt event: %w", err)
	}
	return s.HuntEventByID(ctx, id)
}

// AdminUpdateHuntEvent edits an event.
func (s *Store) AdminUpdateHuntEvent(ctx context.Context, id string, in HuntEventInput) (HuntEvent, error) {
	tag, err := s.pool.Exec(ctx, `
		update hunt_events set
			title = $2, lab_slug = $3, tagline = $4, description = $5,
			price_pkr = $6, price_usd = $7, duration_minutes = $8,
			is_active = $9, updated_at = now()
		where id::text = $1`,
		id, in.Title, in.LabSlug, in.Tagline, in.Description, in.PricePKR, in.PriceUSD, in.DurationMinutes, in.IsActive)
	if err != nil {
		return HuntEvent{}, fmt.Errorf("update hunt event: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return HuntEvent{}, ErrNotFound
	}
	return s.HuntEventByID(ctx, id)
}

// AdminDeleteHuntEvent removes an event that has no seats on record.
func (s *Store) AdminDeleteHuntEvent(ctx context.Context, id string) error {
	var seats int
	if err := s.pool.QueryRow(ctx,
		`select count(*)::int from hunt_seats where event_id::text = $1`, id,
	).Scan(&seats); err != nil {
		return fmt.Errorf("hunt event seats: %w", err)
	}
	if seats > 0 {
		return ErrHuntEventInUse
	}
	tag, err := s.pool.Exec(ctx, `delete from hunt_events where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete hunt event: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// CreateHuntSeat records a paid seat request with its receipt screenshot. The
// price always comes from the event row, never the client.
func (s *Store) CreateHuntSeat(
	ctx context.Context, eventID, userID string, amountPKR, amountUSD int,
	method, reference, note, mime string, image []byte,
) (HuntSeat, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		insert into hunt_seats
			(event_id, user_id, amount_pkr, amount_usd, payment_method, payment_reference,
			 payment_note, receipt_mime, receipt_data)
		values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)
		returning id::text`,
		eventID, userID, amountPKR, amountUSD, method, reference, note, mime, image,
	).Scan(&id)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return HuntSeat{}, ErrHuntSeatOpen
		}
		return HuntSeat{}, fmt.Errorf("create hunt seat: %w", err)
	}
	return s.huntSeatByID(ctx, id)
}

func (s *Store) huntSeatByID(ctx context.Context, id string) (HuntSeat, error) {
	return scanHuntSeat(s.pool.QueryRow(ctx, `
		select `+huntSeatColumns+`
		  from hunt_seats s
		  join hunt_events e on e.id = s.event_id
		  join users u on u.id = s.user_id
		  left join labs l on l.slug = e.lab_slug
		 where s.id::text = $1`, id))
}

// UserHuntSeats lists one account's bookings, newest first.
func (s *Store) UserHuntSeats(ctx context.Context, userID string) ([]HuntSeat, error) {
	rows, err := s.pool.Query(ctx, `
		select `+huntSeatColumns+`
		  from hunt_seats s
		  join hunt_events e on e.id = s.event_id
		  join users u on u.id = s.user_id
		  left join labs l on l.slug = e.lab_slug
		 where s.user_id = $1::uuid
		 order by s.created_at desc limit 20`, userID)
	if err != nil {
		return nil, fmt.Errorf("user hunt seats: %w", err)
	}
	defer rows.Close()

	items := make([]HuntSeat, 0, 8)
	for rows.Next() {
		item, err := scanHuntSeat(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// AdminHuntSeats lists every booking, pending first.
func (s *Store) AdminHuntSeats(ctx context.Context) ([]HuntSeat, error) {
	rows, err := s.pool.Query(ctx, `
		select `+huntSeatColumns+`
		  from hunt_seats s
		  join hunt_events e on e.id = s.event_id
		  join users u on u.id = s.user_id
		  left join labs l on l.slug = e.lab_slug
		 order by (s.status = 'pending') desc, s.created_at desc limit 200`)
	if err != nil {
		return nil, fmt.Errorf("admin hunt seats: %w", err)
	}
	defer rows.Close()

	items := make([]HuntSeat, 0, 32)
	for rows.Next() {
		item, err := scanHuntSeat(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func newCertificateCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("MH-")
	for i, raw := range buf {
		if i == 4 {
			b.WriteByte('-')
		}
		b.WriteByte(alphabet[int(raw)%len(alphabet)])
	}
	return b.String(), nil
}

// ApproveHuntSeat approves a pending booking and mints its certificate code.
func (s *Store) ApproveHuntSeat(ctx context.Context, id, reviewerID string) (HuntSeat, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return HuntSeat{}, fmt.Errorf("begin approve hunt seat: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status string
	err = tx.QueryRow(ctx,
		`select status from hunt_seats where id::text = $1 for update`, id,
	).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return HuntSeat{}, ErrNotFound
	}
	if err != nil {
		return HuntSeat{}, fmt.Errorf("lock hunt seat: %w", err)
	}
	if status != "pending" {
		return HuntSeat{}, ErrAlreadyReviewed
	}

	for attempt := 0; attempt < 4; attempt++ {
		code, err := newCertificateCode()
		if err != nil {
			return HuntSeat{}, fmt.Errorf("certificate code: %w", err)
		}
		_, err = tx.Exec(ctx, `
			update hunt_seats set
				status = 'approved', reviewed_by = nullif($2, '')::uuid,
				reviewed_at = now(), review_note = '', certificate_code = $3,
				updated_at = now()
			where id::text = $1`, id, reviewerID, code)
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				continue
			}
			return HuntSeat{}, fmt.Errorf("approve hunt seat: %w", err)
		}
		if err := tx.Commit(ctx); err != nil {
			return HuntSeat{}, fmt.Errorf("commit hunt seat: %w", err)
		}
		return s.huntSeatByID(ctx, id)
	}
	return HuntSeat{}, fmt.Errorf("approve hunt seat: could not allocate a unique certificate code")
}

// RejectHuntSeat closes a pending booking without granting access.
func (s *Store) RejectHuntSeat(ctx context.Context, id, reviewerID, note string) (HuntSeat, error) {
	var status string
	err := s.pool.QueryRow(ctx,
		`select status from hunt_seats where id::text = $1`, id,
	).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return HuntSeat{}, ErrNotFound
	}
	if err != nil {
		return HuntSeat{}, fmt.Errorf("hunt seat status: %w", err)
	}
	if status != "pending" {
		return HuntSeat{}, ErrAlreadyReviewed
	}
	_, err = s.pool.Exec(ctx, `
		update hunt_seats set
			status = 'rejected', reviewed_by = nullif($2, '')::uuid,
			reviewed_at = now(), review_note = $3, updated_at = now()
		where id::text = $1`, id, reviewerID, note)
	if err != nil {
		return HuntSeat{}, fmt.Errorf("reject hunt seat: %w", err)
	}
	return s.huntSeatByID(ctx, id)
}

// HuntSeatReceipt returns the stored receipt bytes while inside the retention
// window.
func (s *Store) HuntSeatReceipt(ctx context.Context, id string) (string, []byte, error) {
	var mime string
	var data []byte
	err := s.pool.QueryRow(ctx, `
		select receipt_mime, receipt_data
		  from hunt_seats
		 where id::text = $1
		   and receipt_data is not null
		   and receipt_purged_at is null
		   and receipt_purge_after > now()`, id,
	).Scan(&mime, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	if err != nil {
		return "", nil, fmt.Errorf("hunt seat receipt: %w", err)
	}
	return mime, data, nil
}

// PurgeHuntReceipts deletes receipt screenshots past their retention window.
func (s *Store) PurgeHuntReceipts(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
		update hunt_seats
		   set receipt_data = null, receipt_mime = '', receipt_purged_at = now(), updated_at = now()
		 where receipt_data is not null
		   and receipt_purge_after <= now()`)
	if err != nil {
		return 0, fmt.Errorf("purge hunt receipts: %w", err)
	}
	return tag.RowsAffected(), nil
}

// PurgeHuntReceiptsIfDue throttles opportunistic purges during reads.
func (s *Store) PurgeHuntReceiptsIfDue(ctx context.Context) (int64, error) {
	now := time.Now().UnixNano()
	last := s.lastHuntPurge.Load()
	if last != 0 && now-last < int64(receiptPurgeInterval) {
		return 0, nil
	}
	if !s.lastHuntPurge.CompareAndSwap(last, now) {
		return 0, nil
	}
	removed, err := s.PurgeHuntReceipts(ctx)
	if err != nil {
		s.lastHuntPurge.Store(0)
		return 0, err
	}
	return removed, nil
}

// ActiveHuntSeatForLab returns an approved seat that still entitles the account
// to open this lab: either the seat has not started its session yet, or its
// linked session is still live.
func (s *Store) ActiveHuntSeatForLab(ctx context.Context, userID, slug string) (HuntSeat, bool, error) {
	seat, err := scanHuntSeat(s.pool.QueryRow(ctx, `
		select `+huntSeatColumns+`
		  from hunt_seats s
		  join hunt_events e on e.id = s.event_id
		  join users u on u.id = s.user_id
		  left join labs l on l.slug = e.lab_slug
		 where s.user_id = $1::uuid
		   and e.lab_slug = $2
		   and s.status = 'approved'
		   and (
		        s.session_id is null
		        or exists (
		            select 1 from lab_sessions ls
		             where ls.id = s.session_id
		               and ls.status in ('queued', 'starting', 'running')
		               and ls.expires_at > now()
		        )
		        or exists (
		            select 1 from lab_sessions ls
		             where ls.id = s.session_id
		               and ls.status = 'failed'
		               and ls.started_at is null
		        )
		   )
		 order by s.created_at desc
		 limit 1`, userID, slug))
	if errors.Is(err, pgx.ErrNoRows) {
		return HuntSeat{}, false, nil
	}
	if err != nil {
		return HuntSeat{}, false, fmt.Errorf("active hunt seat: %w", err)
	}
	return seat, true, nil
}

// ActiveHuntSeatSlugs lists the labs an account can open right now through an
// approved hunt seat. Used by catalogue access so the hunt lab shows as open.
func (s *Store) ActiveHuntSeatSlugs(ctx context.Context, userID string) (map[string]bool, error) {
	rows, err := s.pool.Query(ctx, `
		select distinct e.lab_slug
		  from hunt_seats s
		  join hunt_events e on e.id = s.event_id
		 where s.user_id = $1::uuid
		   and s.status = 'approved'
		   and (
		        s.session_id is null
		        or exists (
		            select 1 from lab_sessions ls
		             where ls.id = s.session_id
		               and ls.status in ('queued', 'starting', 'running')
		               and ls.expires_at > now()
		        )
		        or exists (
		            select 1 from lab_sessions ls
		             where ls.id = s.session_id
		               and ls.status = 'failed'
		               and ls.started_at is null
		        )
		   )`, userID)
	if err != nil {
		return nil, fmt.Errorf("active hunt slugs: %w", err)
	}
	defer rows.Close()

	slugs := map[string]bool{}
	for rows.Next() {
		var slug string
		if err := rows.Scan(&slug); err != nil {
			return nil, fmt.Errorf("scan hunt slug: %w", err)
		}
		slugs[slug] = true
	}
	return slugs, rows.Err()
}

// ClaimHuntSeatSession binds an unused approved seat to the session it
// launched. A failed launch that never started can be retried; a started seat
// is consumed.
func (s *Store) ClaimHuntSeatSession(ctx context.Context, seatID, sessionID string) (bool, error) {
	tag, err := s.pool.Exec(ctx, `
		update hunt_seats s set
			session_id = $2::uuid,
			started_at = coalesce(s.started_at, now()),
			updated_at = now()
		where s.id::text = $1
		  and s.status = 'approved'
		  and (
		        s.session_id is null
		        or exists (
		            select 1 from lab_sessions ls
		             where ls.id = s.session_id
		               and ls.status = 'failed'
		               and ls.started_at is null
		        )
		  )`, seatID, sessionID)
	if err != nil {
		return false, fmt.Errorf("claim hunt seat: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

// HuntCertificate resolves a certificate code. The certificate is only marked
// complete once the holder has a recorded solve for the event's lab.
func (s *Store) HuntCertificate(ctx context.Context, code string) (HuntCertificate, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	var cert HuntCertificate
	var seatID string
	var issuedAt *time.Time
	var solved bool
	err := s.pool.QueryRow(ctx, `
		select s.id::text, coalesce(s.certificate_code, ''), e.title, e.lab_slug,
		       coalesce(l.title, e.lab_slug), u.handle, s.reviewed_at,
		       exists (select 1 from solves sv where sv.client_id = u.client_id and sv.lab_id = l.id),
		       s.completed_at
		  from hunt_seats s
		  join hunt_events e on e.id = s.event_id
		  join users u on u.id = s.user_id
		  left join labs l on l.slug = e.lab_slug
		 where s.certificate_code = $1
		   and s.status = 'approved'`, code,
	).Scan(&seatID, &cert.Code, &cert.EventTitle, &cert.LabSlug, &cert.LabTitle,
		&cert.Holder, &issuedAt, &solved, &cert.CompletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return HuntCertificate{}, ErrNotFound
	}
	if err != nil {
		return HuntCertificate{}, fmt.Errorf("hunt certificate: %w", err)
	}
	if issuedAt != nil {
		cert.IssuedAt = *issuedAt
	}
	cert.Completed = solved
	if solved && cert.CompletedAt == nil {
		var completed time.Time
		if err := s.pool.QueryRow(ctx, `
			update hunt_seats set completed_at = now(), updated_at = now()
			 where id::text = $1 and completed_at is null
			returning completed_at`, seatID,
		).Scan(&completed); err == nil {
			cert.CompletedAt = &completed
		}
	}
	return cert, nil
}
