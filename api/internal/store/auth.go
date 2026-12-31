package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/crypto/bcrypt"
)

var (
	ErrEmailTaken       = errors.New("email already registered")
	ErrHandleTaken      = errors.New("handle already taken")
	ErrAccountSuspended = errors.New("account suspended")
)

// User is the account representation returned by the API. Password hashes and
// session tokens never leave the store.
type User struct {
	ID            string     `json:"id"`
	Email         string     `json:"email"`
	Handle        string     `json:"handle"`
	Role          string     `json:"role"`
	Status        string     `json:"status"`
	ClientID      string     `json:"clientId"`
	Plan          string     `json:"plan"`
	PlanExpiresAt *time.Time `json:"planExpiresAt,omitempty"`
	// PlanTier is the paid tier (free, pro, squad, advance). Plan/PlanExpiresAt
	// are kept in sync for the older UI and voucher flow.
	PlanTier           string     `json:"planTier"`
	PaymentStatus      string     `json:"paymentStatus"`
	SubscriptionEndsAt *time.Time `json:"subscriptionEndsAt,omitempty"`
	PhoneNumber        string     `json:"phoneNumber,omitempty"`
	PhoneVerified      bool       `json:"phoneVerified"`
	Country            string     `json:"country,omitempty"`
	AvatarID           string     `json:"avatarId,omitempty"`
	AvatarName         string     `json:"avatarName,omitempty"`
	AvatarURL          string     `json:"avatarUrl,omitempty"`
	LastLoginAt        *time.Time `json:"lastLoginAt,omitempty"`
	EmailVerifiedAt    *time.Time `json:"emailVerifiedAt,omitempty"`
	CreatedAt          time.Time  `json:"createdAt"`
}

// Premium reports whether the account has an active Pro or Squad plan at the
// given moment. Advance Labs is a separate subscription and is reported by
// Tier, not Premium. Admins are handled separately by the access evaluator.
func (u User) Premium(now time.Time) bool {
	if u.PlanTier == "advance" {
		return false
	}
	if u.PlanTier == "pro" || u.PlanTier == "squad" {
		if u.SubscriptionEndsAt == nil || u.SubscriptionEndsAt.After(now) {
			return true
		}
	}
	if u.Plan != "premium" {
		return false
	}
	return u.PlanExpiresAt == nil || u.PlanExpiresAt.After(now)
}

// Tier is the effective paid tier at now, collapsing an expired subscription
// back to free.
func (u User) Tier(now time.Time) string {
	if u.PlanTier == "advance" {
		if u.SubscriptionEndsAt == nil || u.SubscriptionEndsAt.After(now) {
			return "advance"
		}
		return "free"
	}
	if !u.Premium(now) {
		return "free"
	}
	if u.PlanTier == "squad" {
		return "squad"
	}
	return "pro"
}

// AdminUser adds activity counters for the admin user directory.
type AdminUser struct {
	User
	XP       int `json:"xp"`
	Solves   int `json:"solves"`
	Sessions int `json:"sessions"`
	Invites  int `json:"invites"`
}

const userColumns = `
    u.id::text, u.email, u.handle, u.role, u.status, u.client_id,
    u.plan, u.plan_expires_at, u.last_login_at, u.email_verified_at, u.created_at,
    u.plan_tier, u.payment_status, u.subscription_ends_at,
    coalesce(u.phone_number, ''), u.is_phone_verified,
    coalesce(u.country, ''),
    coalesce(u.avatar_id::text, ''),
    coalesce((select av.name from avatar_options av where av.id = u.avatar_id), ''),
    coalesce((select av.image_url from avatar_options av where av.id = u.avatar_id), '')`

func scanUser(row scanner) (User, error) {
	var u User
	err := row.Scan(&u.ID, &u.Email, &u.Handle, &u.Role, &u.Status,
		&u.ClientID, &u.Plan, &u.PlanExpiresAt, &u.LastLoginAt, &u.EmailVerifiedAt, &u.CreatedAt,
		&u.PlanTier, &u.PaymentStatus, &u.SubscriptionEndsAt,
		&u.PhoneNumber, &u.PhoneVerified, &u.Country,
		&u.AvatarID, &u.AvatarName, &u.AvatarURL)
	return u, err
}

// UserByID resolves an account with its avatar fields populated.
func (s *Store) UserByID(ctx context.Context, id string) (User, error) {
	u, err := scanUser(s.pool.QueryRow(ctx,
		`select `+userColumns+` from users u where u.id::text = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, fmt.Errorf("user by id: %w", err)
	}
	return u, nil
}

func NormalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// NewClientID returns a stable, opaque progress identifier for a user. It uses
// the same shape as anonymous browser identities so solves stay compatible.
func NewClientID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand should never fail; fall back to a timestamp rather than
		// shipping an empty identifier.
		return fmt.Sprintf("sk_%d", time.Now().UnixNano())
	}
	return "sk_" + hex.EncodeToString(buf)
}

// AdminOwnerID resolves an administrator account to own admin-only artifacts
// that require a user row (such as direct exam machine test sessions) when the
// caller authenticated with the shared admin token instead of an account.
func (s *Store) AdminOwnerID(ctx context.Context) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, `
		select id::text from users
		 where role = 'admin'
		 order by (status = 'active') desc, created_at asc
		 limit 1`).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("admin owner: %w", err)
	}
	return id, nil
}

// EnsureAdmin creates the bootstrap administrator when it does not exist and
// promotes it when it does. Existing passwords are never overwritten, so an
// administrator who rotates their password keeps the new one across restarts.
func (s *Store) EnsureAdmin(ctx context.Context, email, password string) error {
	email = strings.TrimSpace(email)
	if email == "" || password == "" {
		return nil
	}
	key := NormalizeEmail(email)

	var id, role string
	err := s.pool.QueryRow(ctx,
		`select id::text, role from users where email_key = $1`, key,
	).Scan(&id, &role)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		hash, hashErr := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
		if hashErr != nil {
			return fmt.Errorf("hash bootstrap admin password: %w", hashErr)
		}
		_, err = s.CreateUser(ctx, email, HandleFromEmail(email), string(hash), "admin", "", true)
		if err != nil && !errors.Is(err, ErrEmailTaken) {
			return fmt.Errorf("create bootstrap admin: %w", err)
		}
		return nil
	case err != nil:
		return fmt.Errorf("lookup bootstrap admin: %w", err)
	case role != "admin":
		// Only an account that has proven control of the bootstrap mailbox may
		// be promoted. Registration is usable before verification, so
		// promoting an unverified row would hand admin to whoever registered
		// the configured address first.
		if _, err := s.pool.Exec(ctx,
			`update users set role = 'admin', updated_at = now()
			 where id::text = $1 and email_verified_at is not null`, id,
		); err != nil {
			return fmt.Errorf("promote bootstrap admin: %w", err)
		}
	}
	return nil
}

// CreateUser inserts an account. The caller supplies an already-hashed
// password. When clientID is a valid, unclaimed browser id the account adopts
// it, so progress earned before registering follows the user; otherwise a new
// id is generated.
func (s *Store) CreateUser(ctx context.Context, email, handle, passwordHash, role, clientID string, autoHandle bool) (User, error) {
	email = strings.TrimSpace(email)
	if role != "admin" {
		role = "member"
	}

	insert := func(cid, name string) (string, error) {
		var id string
		// The bootstrap administrator is created with a known, owned mailbox;
		// members verify theirs through the emailed link.
		err := s.pool.QueryRow(ctx, `
			insert into users (email, email_key, handle, password_hash, role, client_id, email_verified_at)
			values ($1, $2, $3, $4, $5, $6, case when $5 = 'admin' then now() end)
			returning id::text`,
			email, NormalizeEmail(email), name, passwordHash, role, cid,
		).Scan(&id)
		return id, err
	}

	adopted := s.unclaimedClientID(ctx, clientID)
	if adopted == "" {
		adopted = NewClientID()
	}
	name := handle
	id, err := insert(adopted, name)
	for attempt := 2; err != nil && attempt < 60; attempt++ {
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
			break
		}
		switch pgErr.ConstraintName {
		case "users_client_id_key":
			// A racing request claimed the browser id between the check and the
			// insert; retry with a fresh one.
			adopted = NewClientID()
			id, err = insert(adopted, name)
		case "users_handle_unique_idx":
			// An explicit handle that is already taken is a user decision to fix.
			if !autoHandle {
				return User{}, ErrHandleTaken
			}
			name = suffixedHandle(handle, attempt)
			id, err = insert(adopted, name)
		default:
			return User{}, ErrEmailTaken
		}
	}
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "users_handle_unique_idx" {
			return User{}, ErrHandleTaken
		}
		return User{}, fmt.Errorf("create user: %w", err)
	}
	return s.UserByID(ctx, id)
}

// suffixedHandle appends a numeric suffix while keeping the 24-character cap.
func suffixedHandle(base string, n int) string {
	suffix := "-" + strconv.Itoa(n)
	if len(base)+len(suffix) > 24 {
		base = strings.TrimRight(base[:24-len(suffix)], "._-")
	}
	return base + suffix
}

// unclaimedClientID returns clientID when it is a plausible browser id that no
// account owns yet, and an empty string otherwise.
func (s *Store) unclaimedClientID(ctx context.Context, clientID string) string {
	clientID = strings.TrimSpace(clientID)
	if len(clientID) < 8 || len(clientID) > 64 {
		return ""
	}
	var owned bool
	if err := s.pool.QueryRow(ctx,
		`select exists(select 1 from users where client_id = $1)`, clientID,
	).Scan(&owned); err != nil || owned {
		return ""
	}
	return clientID
}

// MergeClientProgress moves solves and staged flags earned anonymously on this
// browser into the account. A client id already owned by another account is
// never merged, so one browser cannot absorb another account's progress.
func (s *Store) MergeClientProgress(ctx context.Context, from, to string) error {
	from = strings.TrimSpace(from)
	to = strings.TrimSpace(to)
	if from == "" || to == "" || from == to {
		return nil
	}
	var owned, hasProgress bool
	if err := s.pool.QueryRow(ctx, `
		select exists(select 1 from users where client_id = $1),
		       exists(select 1 from solves where client_id = $1)
		       or exists(select 1 from lab_stages where client_id = $1)`,
		from,
	).Scan(&owned, &hasProgress); err != nil {
		return fmt.Errorf("merge client check: %w", err)
	}
	if owned || !hasProgress {
		return nil
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("merge begin: %w", err)
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `
		insert into solves (client_id, lab_id, points, solved_at)
		select $2, lab_id, points, solved_at from solves where client_id = $1
		on conflict (client_id, lab_id) do nothing`, from, to); err != nil {
		return fmt.Errorf("merge solves: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		insert into lab_stages (client_id, lab_id, stage, solved_at)
		select $2, lab_id, stage, solved_at from lab_stages where client_id = $1
		on conflict (client_id, lab_id, stage) do nothing`, from, to); err != nil {
		return fmt.Errorf("merge stages: %w", err)
	}
	if _, err := tx.Exec(ctx, `delete from solves where client_id = $1`, from); err != nil {
		return fmt.Errorf("merge clear solves: %w", err)
	}
	if _, err := tx.Exec(ctx, `delete from lab_stages where client_id = $1`, from); err != nil {
		return fmt.Errorf("merge clear stages: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("merge commit: %w", err)
	}
	return nil
}

// UserByEmail returns the account and its password hash for login checks.
func (s *Store) UserByEmail(ctx context.Context, email string) (User, string, error) {
	var hash string
	var u User
	err := s.pool.QueryRow(ctx, `
		select `+userColumns+`, u.password_hash
		from users u where u.email_key = $1`, NormalizeEmail(email),
	).Scan(&u.ID, &u.Email, &u.Handle, &u.Role, &u.Status, &u.ClientID,
		&u.Plan, &u.PlanExpiresAt, &u.LastLoginAt, &u.EmailVerifiedAt, &u.CreatedAt,
		&u.PlanTier, &u.PaymentStatus, &u.SubscriptionEndsAt,
		&u.PhoneNumber, &u.PhoneVerified, &u.Country,
		&u.AvatarID, &u.AvatarName, &u.AvatarURL, &hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, "", ErrNotFound
	}
	if err != nil {
		return User{}, "", fmt.Errorf("user by email: %w", err)
	}
	return u, hash, nil
}

// UserBySession resolves a hashed bearer token to an active account.
func (s *Store) UserBySession(ctx context.Context, tokenHash string) (User, error) {
	u, err := scanUser(s.pool.QueryRow(ctx, `
		select `+userColumns+`
		from sessions s
		join users u on u.id = s.user_id
		where s.token_hash = $1 and s.expires_at > now()`, tokenHash))
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNotFound
	}
	if err != nil {
		return User{}, fmt.Errorf("user by session: %w", err)
	}
	if u.Status != "active" {
		return User{}, ErrAccountSuspended
	}
	return u, nil
}

func (s *Store) CreateSession(ctx context.Context, userID, tokenHash, userAgent, ip string, expires time.Time) error {
	if len(userAgent) > 300 {
		userAgent = userAgent[:300]
	}
	if len(ip) > 80 {
		ip = ip[:80]
	}
	if _, err := s.pool.Exec(ctx, `
		insert into sessions (user_id, token_hash, user_agent, ip, expires_at)
		values ($1::uuid, $2, $3, $4, $5)`,
		userID, tokenHash, userAgent, ip, expires,
	); err != nil {
		return fmt.Errorf("create session: %w", err)
	}
	_, _ = s.pool.Exec(ctx, `delete from sessions where expires_at < now()`)
	return nil
}

func (s *Store) TouchSession(ctx context.Context, tokenHash string) {
	_, _ = s.pool.Exec(ctx, `update sessions set last_seen_at = now() where token_hash = $1`, tokenHash)
}

func (s *Store) DeleteSession(ctx context.Context, tokenHash string) error {
	if _, err := s.pool.Exec(ctx, `delete from sessions where token_hash = $1`, tokenHash); err != nil {
		return fmt.Errorf("delete session: %w", err)
	}
	return nil
}

func (s *Store) DeleteOtherSessions(ctx context.Context, userID, keepTokenHash string) error {
	if _, err := s.pool.Exec(ctx,
		`delete from sessions where user_id::text = $1 and token_hash <> $2`,
		userID, keepTokenHash,
	); err != nil {
		return fmt.Errorf("delete other sessions: %w", err)
	}
	return nil
}

func (s *Store) UpdatePassword(ctx context.Context, userID, passwordHash string) error {
	tag, err := s.pool.Exec(ctx,
		`update users set password_hash = $2, updated_at = now() where id::text = $1`,
		userID, passwordHash,
	)
	if err != nil {
		return fmt.Errorf("update password: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// UpdateHandle changes the public display handle. The unique lower(handle)
// index is enforced by the database; a conflict maps to ErrHandleTaken.
func (s *Store) UpdateHandle(ctx context.Context, userID, handle string) (User, error) {
	tag, err := s.pool.Exec(ctx, `
		update users set handle = $2, updated_at = now()
		where id::text = $1`,
		userID, handle,
	)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return User{}, ErrHandleTaken
		}
		return User{}, fmt.Errorf("update handle: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, ErrNotFound
	}
	return s.UserByID(ctx, userID)
}

// UpdateCountry stores the self-reported country shown on the country board.
func (s *Store) UpdateCountry(ctx context.Context, userID, country string) (User, error) {
	tag, err := s.pool.Exec(ctx, `
		update users set country = $2, updated_at = now()
		where id::text = $1`,
		userID, country,
	)
	if err != nil {
		return User{}, fmt.Errorf("update country: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, ErrNotFound
	}
	return s.UserByID(ctx, userID)
}

// SetUserAvatar points an account at an active library option. An empty id
// clears the selection and falls back to the initials avatar.
func (s *Store) SetUserAvatar(ctx context.Context, userID, avatarID string) (User, error) {
	if avatarID != "" {
		var active bool
		err := s.pool.QueryRow(ctx,
			`select is_active from avatar_options where id::text = $1`, avatarID,
		).Scan(&active)
		if errors.Is(err, pgx.ErrNoRows) || !active {
			return User{}, ErrNotFound
		}
		if err != nil {
			return User{}, fmt.Errorf("avatar lookup: %w", err)
		}
	}
	tag, err := s.pool.Exec(ctx, `
		update users set avatar_id = nullif($2, '')::uuid, updated_at = now()
		where id::text = $1`,
		userID, avatarID,
	)
	if err != nil {
		return User{}, fmt.Errorf("update avatar: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, ErrNotFound
	}
	return s.UserByID(ctx, userID)
}

func (s *Store) TouchLogin(ctx context.Context, userID string) {
	_, _ = s.pool.Exec(ctx,
		`update users set last_login_at = now(), updated_at = now() where id::text = $1`, userID)
}

// AdminUsers lists every account with progress and active-session counts.
func (s *Store) AdminUsers(ctx context.Context) ([]AdminUser, error) {
	rows, err := s.pool.Query(ctx, `
		select `+userColumns+`,
			coalesce((select sum(pts.points)::int from solves pts where pts.client_id = u.client_id), 0),
			coalesce((select count(*)::int from solves pts where pts.client_id = u.client_id), 0),
			(select count(*)::int from sessions ses where ses.user_id = u.id and ses.expires_at > now()),
			(select count(*)::int from users invited where invited.invited_by = u.id)
		from users u
		order by u.role = 'admin' desc, u.created_at asc`)
	if err != nil {
		return nil, fmt.Errorf("admin users: %w", err)
	}
	defer rows.Close()

	users := make([]AdminUser, 0, 16)
	for rows.Next() {
		var u AdminUser
		if err := rows.Scan(&u.ID, &u.Email, &u.Handle, &u.Role, &u.Status,
			&u.ClientID, &u.Plan, &u.PlanExpiresAt, &u.LastLoginAt, &u.EmailVerifiedAt, &u.CreatedAt,
			&u.PlanTier, &u.PaymentStatus, &u.SubscriptionEndsAt,
			&u.PhoneNumber, &u.PhoneVerified, &u.Country,
			&u.AvatarID, &u.AvatarName, &u.AvatarURL,
			&u.XP, &u.Solves, &u.Sessions, &u.Invites,
		); err != nil {
			return nil, fmt.Errorf("scan admin user: %w", err)
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

// AdminUpdateUser changes an account's role, status and membership plan. The
// tier columns follow the legacy plan flag so the two models cannot disagree:
// granting premium promotes to Pro, while removing it resets the tier.
func (s *Store) AdminUpdateUser(ctx context.Context, id, role, status, plan string, planExpiresAt *time.Time) (User, error) {
	tag, err := s.pool.Exec(ctx, `
		update users
		   set role = $2, status = $3, plan = $4, plan_expires_at = $5::timestamptz,
		       plan_tier = case
		           when $4::text <> 'premium' then 'free'
		           when plan_tier = 'advance' and subscription_ends_at is not null
		                and subscription_ends_at > now() then 'advance'
		           when plan_tier = 'squad' and subscription_ends_at is not null
		                and subscription_ends_at > now() then 'squad'
		           else 'pro' end,
		       payment_status = case when $4::text = 'premium' then 'active' else 'none' end,
		       subscription_ends_at = case
		           when $4::text = 'premium' then $5::timestamptz else null end,
		       updated_at = now()
		 where id::text = $1`,
		id, role, status, plan, planExpiresAt,
	)
	if err != nil {
		return User{}, fmt.Errorf("update user: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return User{}, ErrNotFound
	}
	if status != "active" {
		_, _ = s.pool.Exec(ctx, `delete from sessions where user_id::text = $1`, id)
	}
	return s.UserByID(ctx, id)
}

// HandleFromEmail derives a readable default handle from an email address.
func HandleFromEmail(email string) string {
	local := NormalizeEmail(email)
	if at := strings.IndexByte(local, '@'); at > 0 {
		local = local[:at]
	}
	cleaned := make([]rune, 0, len(local))
	for _, r := range local {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			cleaned = append(cleaned, r)
		case r == '.', r == '_', r == '-':
			cleaned = append(cleaned, r)
		}
	}
	handle := strings.Trim(string(cleaned), "._-")
	if handle == "" {
		handle = "operator"
	}
	if len(handle) > 24 {
		handle = strings.TrimRight(handle[:24], "._-")
	}
	return handle
}

// AttachInvite links a freshly created account to the operator whose code was
// used at sign-up. An unknown or inactive code is ignored so a typo never
// blocks registration.
func (s *Store) AttachInvite(ctx context.Context, userID, code string) error {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil
	}
	if _, err := s.pool.Exec(ctx, `
		update users n
		   set invited_by = u.id, updated_at = now()
		  from users u
		 where n.id::text = $1
		   and u.invite_code = $2
		   and u.status = 'active'
		   and u.id <> n.id
		   and n.invited_by is null`, userID, code); err != nil {
		return fmt.Errorf("attach invite: %w", err)
	}
	return nil
}

// InviteInfo returns the account's share code and how many accounts joined
// through it. A missing account reads as empty rather than an error.
func (s *Store) InviteInfo(ctx context.Context, clientID string) (string, int, error) {
	var code string
	var invites int
	err := s.pool.QueryRow(ctx, `
		select u.invite_code,
		       (select count(*)::int from users i where i.invited_by = u.id)
		from users u where u.client_id = $1`, clientID,
	).Scan(&code, &invites)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", 0, nil
	}
	if err != nil {
		return "", 0, fmt.Errorf("invite info: %w", err)
	}
	return code, invites, nil
}
