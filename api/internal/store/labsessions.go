package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// LabSession is one disposable lab container. Provider chooses the control
// plane: Fly Machines in a pre-created slot app, or a dedicated Northflank
// deployment service. The raw flag is never stored; only the SHA-256 that a
// submission is checked against.
type LabSession struct {
	ID                  string `json:"id"`
	UserID              string `json:"-"`
	LabID               string `json:"-"`
	Slug                string `json:"labSlug"`
	Status              string `json:"status"`
	Provider            string `json:"provider,omitempty"`
	SlotApp             string `json:"-"`
	MachineID           string `json:"-"`
	NorthflankServiceID string `json:"-"`
	NorthflankProjectID string `json:"-"`
	PublicURL           string `json:"url,omitempty"`
	// VPNConf is the player's WireGuard config for a running lab. It holds
	// a per-session private key, so it is only returned while the session is
	// live and is cleared when the session ends.
	VPNConf string `json:"vpnConf,omitempty"`
	// VPNRelayConf, VPNRelayEndpoint and VPNRelayToken carry the hub's
	// WireGuard-over-TCP relay fallback. They hold the same key material as
	// VPNConf, so they are never serialized directly; the HTTP layer exposes
	// a derived relay payload only while the session runs.
	VPNRelayConf     string `json:"-"`
	VPNRelayEndpoint string `json:"-"`
	VPNRelayToken    string `json:"-"`
	// Transport is the player transport the API currently recommends: "udp"
	// by default, "tcp_relay" when the hub reports the player's UDP path has
	// stalled and relay details are available.
	Transport string `json:"transport,omitempty"`
	// VPNRelay is the player-facing relay config rendered by the HTTP layer
	// for running sessions. It is never stored in Postgres.
	VPNRelay *VPNRelayPayload `json:"vpnRelay,omitempty"`
	// VPNHealth is the hub's view of the player's tunnel, filled on session
	// reads.
	VPNHealth *VPNHealthPayload `json:"vpnHealth,omitempty"`
	// InternalIP and PrettyHost are derived from the session id by the HTTP
	// layer. They are not stored in Postgres; the container receives the same
	// values as LAB_INTERNAL_IP and LAB_PRETTY_HOST.
	InternalIP  string `json:"internalIp,omitempty"`
	PrettyHost  string `json:"prettyHost,omitempty"`
	FlagSHA256  string `json:"-"`
	Flag2SHA256 string `json:"-"`
	// ExamEnrollmentID and ExamMachineID tie a session to a certification exam
	// machine. They are empty for ordinary catalog lab sessions.
	ExamEnrollmentID string     `json:"-"`
	ExamMachineID    string     `json:"-"`
	Region           string     `json:"region,omitempty"`
	QueuePosition    int        `json:"queuePosition"`
	Error            string     `json:"error,omitempty"`
	CreatedAt        time.Time  `json:"createdAt"`
	StartedAt        *time.Time `json:"startedAt,omitempty"`
	ExpiresAt        time.Time  `json:"expiresAt"`
	EndedAt          *time.Time `json:"endedAt,omitempty"`
	LaunchClaimedAt  *time.Time `json:"-"`
	// Priority ranks queued sessions; higher values are promoted first.
	Priority int `json:"-"`
	// TTLSeconds is the lifetime requested at lease time. It lets an event
	// seat run a longer window than the pool default without changing the pool.
	TTLSeconds int `json:"-"`
}

// VPNRelayPayload is the player-facing WireGuard-over-TCP relay fallback for a
// running session. Token and Config are key material and are only returned
// while the session is live.
type VPNRelayPayload struct {
	SessionID string `json:"sessionId"`
	Endpoint  string `json:"endpoint"`
	Token     string `json:"token"`
	LocalPort int    `json:"localPort"`
	Config    string `json:"config"`
}

// VPNHealthPayload summarizes whether the player's WireGuard path is moving
// data through the hub.
type VPNHealthPayload struct {
	State             string `json:"state"`
	PeerSeen          bool   `json:"peerSeen"`
	PeerAlive         bool   `json:"peerAlive"`
	PeerLastRxSeconds int    `json:"peerLastRxSeconds"`
	BytesUsed         int64  `json:"bytesUsed"`
	QuotaBytes        int64  `json:"quotaBytes"`
	QuotaExceeded     bool   `json:"quotaExceeded"`
}

// Live reports whether the session still holds a slot or is waiting for one.
func (s LabSession) Live() bool {
	switch s.Status {
	case "queued", "starting", "running":
		return true
	default:
		return false
	}
}

// Launched reports whether a container or machine has already been recorded.
func (s LabSession) Launched() bool {
	return s.MachineID != "" || s.NorthflankServiceID != ""
}

// ErrSessionAlreadyActive means the account already owns a live session for a
// different lab. The caller must stop that session before starting another, so
// one account cannot occupy every free slot.
var ErrSessionAlreadyActive = errors.New("account already has an active lab session")

// LabSessionInput is the server-controlled data for a new lease.
type LabSessionInput struct {
	UserID   string
	LabID    string
	Slug     string
	Provider string
	Region   string
	TTL      time.Duration
	// Priority jumps the queue for paid plans and event seats.
	Priority bool
}

const labSessionColumns = `
    s.id::text, s.user_id::text, s.lab_id::text, s.slug, s.status,
    coalesce(s.provider, 'fly'), coalesce(s.slot_app, ''), coalesce(s.machine_id, ''),
    coalesce(s.northflank_service_id, ''), coalesce(s.northflank_project_id, ''),
    s.public_url, coalesce(s.vpn_conf, ''),
    coalesce(s.vpn_relay_conf, ''), coalesce(s.vpn_relay_endpoint, ''), coalesce(s.vpn_relay_token, ''),
    coalesce(s.flag_sha256, ''), coalesce(s.flag2_sha256, ''), s.region, s.queue_position, coalesce(s.error, ''),
    s.created_at, s.started_at, s.expires_at, s.ended_at, s.launch_claimed_at,
    coalesce(s.exam_enrollment_id::text, ''), coalesce(s.exam_machine_id::text, ''),
    coalesce(s.priority, 0), coalesce(s.ttl_seconds, 0)`

func scanLabSession(row scanner) (LabSession, error) {
	var s LabSession
	err := row.Scan(
		&s.ID, &s.UserID, &s.LabID, &s.Slug, &s.Status,
		&s.Provider, &s.SlotApp, &s.MachineID,
		&s.NorthflankServiceID, &s.NorthflankProjectID,
		&s.PublicURL, &s.VPNConf,
		&s.VPNRelayConf, &s.VPNRelayEndpoint, &s.VPNRelayToken,
		&s.FlagSHA256, &s.Flag2SHA256, &s.Region, &s.QueuePosition, &s.Error,
		&s.CreatedAt, &s.StartedAt, &s.ExpiresAt, &s.EndedAt, &s.LaunchClaimedAt,
		&s.ExamEnrollmentID, &s.ExamMachineID,
		&s.Priority, &s.TTLSeconds,
	)
	if err != nil {
		return LabSession{}, err
	}
	return s, nil
}

// LeaseLabSession reserves a free slot or queues the request. The advisory lock
// serialises allocation across every API instance, so two requests cannot both
// believe slot 1 is free. An account that already has a live session gets that
// session back instead of a second machine. New sessions lease the paid
// SkelerSecurity pool, the personal free Web pool, or legacy Northflank.
func (s *Store) LeaseLabSession(ctx context.Context, in LabSessionInput, slots []string) (LabSession, error) {
	if in.UserID == "" || in.LabID == "" || in.Slug == "" {
		return LabSession{}, errors.New("lease lab session: missing identity")
	}
	if in.Provider == "" {
		in.Provider = "fly_paid"
	}
	if in.Provider != "fly" && in.Provider != "fly_paid" && in.Provider != "northflank" {
		return LabSession{}, errors.New("lease lab session: unknown provider")
	}
	if in.TTL <= 0 {
		in.TTL = 35 * time.Minute
	}
	if in.Provider == "fly" || in.Provider == "fly_paid" {
		slots = cleanSlots(slots)
		if len(slots) == 0 {
			return LabSession{}, errors.New("lease lab session: no slots configured")
		}
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return LabSession{}, fmt.Errorf("lease begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext('skeler-lab-slot-lease'))`); err != nil {
		return LabSession{}, fmt.Errorf("lease lock: %w", err)
	}

	// Close this account's expired rows before looking for a live one. The
	// one-live-session unique index ignores status, so an expired row the
	// reaper has not reached yet would otherwise block every new lease. Mirrors
	// closeLabSession so a paid session still bills the time it used.
	if _, err := tx.Exec(ctx, `
		with closed as (
			update lab_sessions as s
			   set status = 'expired', ended_at = coalesce(s.ended_at, now()),
			       vpn_conf = '', vpn_relay_conf = '', vpn_relay_endpoint = '', vpn_relay_token = '',
			       launch_claimed_at = null, updated_at = now(), usage_recorded = true
			 where s.user_id = $1::uuid
			   and s.status in ('queued', 'starting', 'running')
			   and s.expires_at <= now()
			   and not s.usage_recorded
			   and s.exam_enrollment_id is null
			   and s.exam_machine_id is null
			returning s.user_id, s.provider, s.started_at, s.expires_at,
			          least(s.ended_at, s.expires_at) as ended_at
		)
		update users u
		   set lab_usage_month = date_trunc('month', now())::date,
		       monthly_lab_seconds =
		           case when u.lab_usage_month = date_trunc('month', now())::date
		                then u.monthly_lab_seconds else 0 end
		           + case when c.provider in ('northflank', 'fly_paid') and c.started_at is not null
		                  then greatest(0, extract(epoch from (c.ended_at - c.started_at))::int)
		                  else 0 end
		  from closed c
		 where u.id = c.user_id`, in.UserID); err != nil {
		return LabSession{}, fmt.Errorf("lease expire stale: %w", err)
	}

	existing, err := scanLabSession(tx.QueryRow(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.user_id = $1::uuid and s.lab_id = $2::uuid
		  and s.status in ('queued', 'starting', 'running')
		  and s.expires_at > now()
		  and s.exam_enrollment_id is null
		  and s.exam_machine_id is null
		order by s.created_at desc
		limit 1`, in.UserID, in.LabID))
	if err == nil {
		return existing, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, fmt.Errorf("lease existing: %w", err)
	}

	// One live session per account keeps a single user from taking multiple
	// Fly slots. Surface the other lab explicitly instead of letting the unique
	// index fail with an opaque constraint error.
	other, err := scanLabSession(tx.QueryRow(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.user_id = $1::uuid and s.status in ('queued', 'starting', 'running')
		  and s.expires_at > now()
		  and s.exam_enrollment_id is null
		  and s.exam_machine_id is null
		order by s.created_at desc
		limit 1`, in.UserID))
	if err == nil {
		return other, ErrSessionAlreadyActive
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, fmt.Errorf("lease active session: %w", err)
	}

	slot := ""
	status := "starting"
	position := 0
	if in.Provider == "fly" || in.Provider == "fly_paid" {
		used, err := usedSlots(ctx, tx, in.Provider)
		if err != nil {
			return LabSession{}, err
		}
		slot = firstFreeSlot(slots, used)
		if slot == "" {
			// Every slot is in use. The session waits in Postgres and the
			// promoter launches it when capacity frees up.
			status = "queued"
			if err := tx.QueryRow(ctx,
				`select count(*)::int from lab_sessions where status = 'queued' and provider = $1`,
				in.Provider,
			).Scan(&position); err != nil {
				return LabSession{}, fmt.Errorf("lease queue count: %w", err)
			}
			position++
		}
	}

	priority := 0
	if in.Priority {
		priority = 1
	}
	session, err := scanLabSession(tx.QueryRow(ctx, `
		insert into lab_sessions as s
			(user_id, lab_id, slug, status, provider, slot_app, region, queue_position, expires_at, priority, ttl_seconds)
		values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11)
		returning `+labSessionColumns,
		in.UserID, in.LabID, in.Slug, status, in.Provider, nullableSlot(slot), in.Region, position,
		time.Now().UTC().Add(in.TTL), priority, int(in.TTL/time.Second),
	))
	if err != nil {
		return LabSession{}, fmt.Errorf("lease insert: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return LabSession{}, fmt.Errorf("lease commit: %w", err)
	}
	return session, nil
}

// ClaimNextQueuedLabSession promotes the oldest queued session for a Fly pool
// when one of its slots has freed up. It returns (zero, nil) when the queue is
// empty or capacity is still full.
func (s *Store) ClaimNextQueuedLabSession(ctx context.Context, provider string, slots []string, ttl time.Duration) (LabSession, bool, error) {
	if provider != "fly" && provider != "fly_paid" {
		return LabSession{}, false, errors.New("promote lab session: unknown provider")
	}
	slots = cleanSlots(slots)
	if len(slots) == 0 {
		return LabSession{}, false, nil
	}
	if ttl <= 0 {
		ttl = 35 * time.Minute
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return LabSession{}, false, fmt.Errorf("promote begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext('skeler-lab-slot-lease'))`); err != nil {
		return LabSession{}, false, fmt.Errorf("promote lock: %w", err)
	}

	used, err := usedSlots(ctx, tx, provider)
	if err != nil {
		return LabSession{}, false, err
	}
	slot := firstFreeSlot(slots, used)
	if slot == "" {
		return LabSession{}, false, nil
	}

	session, err := scanLabSession(tx.QueryRow(ctx, `
		update lab_sessions as s
		   set status = 'starting', slot_app = $1, queue_position = 0,
		       expires_at = case when exam_enrollment_id is not null then expires_at
		                         when ttl_seconds > 0 then now() + make_interval(secs => ttl_seconds)
		                         else $2 end,
		       updated_at = now()
		 where id = (
			select id from lab_sessions
			 where status = 'queued' and provider = $3
			   and expires_at > now()
			 order by priority desc, created_at
			 limit 1
			 for update skip locked
		 )
		returning `+labSessionColumns, slot, time.Now().UTC().Add(ttl), provider))
	if errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, false, nil
	}
	if err != nil {
		return LabSession{}, false, fmt.Errorf("promote update: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return LabSession{}, false, fmt.Errorf("promote commit: %w", err)
	}
	return session, true, nil
}

// ClaimLabSessionLaunch makes exactly one caller responsible for creating the
// machine. A claim older than maxAge is treated as abandoned, which lets the
// reaper or the next request recover from an API crash mid-launch.
func (s *Store) ClaimLabSessionLaunch(ctx context.Context, id string, maxAge time.Duration) (LabSession, bool, error) {
	if maxAge <= 0 {
		maxAge = 2 * time.Minute
	}
	session, err := scanLabSession(s.pool.QueryRow(ctx, `
		update lab_sessions as s
		   set launch_claimed_at = now(), updated_at = now()
		 where id = $1::uuid
		   and status = 'starting'
		   and machine_id is null
		   and northflank_service_id is null
		   and (launch_claimed_at is null or launch_claimed_at < now() - make_interval(secs => $2))
		returning `+labSessionColumns, id, int(maxAge/time.Second)))
	if errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, false, nil
	}
	if err != nil {
		return LabSession{}, false, fmt.Errorf("claim launch: %w", err)
	}
	return session, true, nil
}

// SetLabSessionFlags stores the proof hashes before the machine is created.
// The raw flags exist only in the caller's memory and the machine's
// environment. flag2SHA256 is empty for single-flag labs.
func (s *Store) SetLabSessionFlags(ctx context.Context, id, flagSHA256, flag2SHA256 string) error {
	tag, err := s.pool.Exec(ctx, `
		update lab_sessions set flag_sha256 = $2, flag2_sha256 = $3, updated_at = now()
		 where id = $1::uuid and status = 'starting'`, id, flagSHA256, flag2SHA256)
	if err != nil {
		return fmt.Errorf("set session flags: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// LabFlagCount returns how many per-session proofs a lab issues (1 or 2).
// Unknown or inactive labs fall back to one flag.
func (s *Store) LabFlagCount(ctx context.Context, slug string) (int, error) {
	var count int
	err := s.pool.QueryRow(ctx, `
		select coalesce((
			select flag_count from labs where slug = $1 and is_active limit 1
		), 1)`, slug).Scan(&count)
	if err != nil {
		return 0, fmt.Errorf("lab flag count: %w", err)
	}
	if count < 1 {
		count = 1
	}
	if count > 2 {
		count = 2
	}
	return count, nil
}

// RunningLabSession is the provider-specific identity recorded once a
// container is reachable.
type RunningLabSession struct {
	Provider         string
	MachineID        string
	ServiceID        string
	ProjectID        string
	PublicURL        string
	VPNConf          string
	VPNRelayConf     string
	VPNRelayEndpoint string
	VPNRelayToken    string
}

// MarkLabSessionRunning attaches the provider identity to the session and
// starts the expiry clock. A queued session should not lose its lab time while
// waiting.
func (s *Store) MarkLabSessionRunning(ctx context.Context, id string, run RunningLabSession, ttl time.Duration) (LabSession, error) {
	if ttl <= 0 {
		ttl = 35 * time.Minute
	}
	session, err := scanLabSession(s.pool.QueryRow(ctx, `
		update lab_sessions as s
		   set status = 'running',
		       provider = case when $2 = '' then provider else $2 end,
		       machine_id = nullif($3, ''),
		       northflank_service_id = nullif($4, ''),
		       northflank_project_id = nullif($5, ''),
		       public_url = $6,
		       vpn_conf = $8,
		       vpn_relay_conf = $9,
		       vpn_relay_endpoint = $10,
		       vpn_relay_token = $11,
		       started_at = coalesce(started_at, now()),
		       expires_at = case when exam_enrollment_id is not null
		                         then expires_at
		                         else now() + make_interval(secs => $7) end,
		       launch_claimed_at = null, error = '', updated_at = now()
		 where id = $1::uuid and status in ('starting', 'running')
		returning `+labSessionColumns,
		id, run.Provider, run.MachineID, run.ServiceID, run.ProjectID, run.PublicURL,
		int(ttl/time.Second), run.VPNConf, run.VPNRelayConf, run.VPNRelayEndpoint, run.VPNRelayToken))
	if errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, ErrNotFound
	}
	if err != nil {
		return LabSession{}, fmt.Errorf("mark session running: %w", err)
	}
	return session, nil
}

// FailLabSession releases the slot, records a short operator-facing reason and
// meters any paid time the session used.
func (s *Store) FailLabSession(ctx context.Context, id, reason string) error {
	if len(reason) > 500 {
		reason = reason[:500]
	}
	if err := s.closeLabSession(ctx, id, "failed", reason); err != nil {
		return fmt.Errorf("fail lab session: %w", err)
	}
	return nil
}

// CloseLabSession marks a session as stopped or expired and meters the paid
// seconds it used.
func (s *Store) CloseLabSession(ctx context.Context, id, status string) error {
	if status != "stopped" && status != "expired" && status != "failed" {
		status = "stopped"
	}
	return s.closeLabSession(ctx, id, status, "")
}

// closeLabSession changes the terminal status and credits the owner's monthly
// counter in one statement, so a concurrent stop and reap can never bill the
// same session twice. Paid Fly and legacy Northflank sessions are metered; free
// Fly slots are not. The duration is capped at the session's own expiry so a
// late reaper cannot overcharge an account. An empty reason keeps the stored
// error message.
func (s *Store) closeLabSession(ctx context.Context, id, status, reason string) error {
	var reasonArg any
	if reason != "" {
		reasonArg = reason
	}
	_, err := s.pool.Exec(ctx, `
		with closed as (
			update lab_sessions as s
			   set status = $2, error = coalesce($3::text, s.error),
			       ended_at = coalesce(s.ended_at, now()),
			       vpn_conf = '', vpn_relay_conf = '', vpn_relay_endpoint = '', vpn_relay_token = '',
			       launch_claimed_at = null, updated_at = now(), usage_recorded = true
			 where s.id = $1::uuid and s.status in ('queued', 'starting', 'running')
			   and not s.usage_recorded
			returning s.user_id, s.provider, s.started_at, s.expires_at, s.exam_enrollment_id,
			          s.exam_machine_id, least(s.ended_at, s.expires_at) as ended_at
		)
		update users u
		   set lab_usage_month = date_trunc('month', now())::date,
		       monthly_lab_seconds =
		           case when u.lab_usage_month = date_trunc('month', now())::date
		                then u.monthly_lab_seconds else 0 end
		           + case when c.provider in ('northflank', 'fly_paid') and c.started_at is not null
		                   and c.exam_enrollment_id is null
		                   and c.exam_machine_id is null
		                  then greatest(0, extract(epoch from (c.ended_at - c.started_at))::int)
		                  else 0 end
		  from closed c
		 where u.id = c.user_id`, id, status, reasonArg)
	if err != nil {
		return fmt.Errorf("close lab session: %w", err)
	}
	return nil
}

// MonthlyLabSeconds returns the paid lab seconds the account has used in the
// current calendar month. A counter left over from an older month reads as zero.
func (s *Store) MonthlyLabSeconds(ctx context.Context, userID string) (int, error) {
	var seconds int
	err := s.pool.QueryRow(ctx, `
		select case when lab_usage_month = date_trunc('month', now())::date
		            then monthly_lab_seconds else 0 end
		  from users
		 where id = $1::uuid`, userID).Scan(&seconds)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, fmt.Errorf("monthly lab seconds: %w", err)
	}
	return seconds, nil
}

// PaidPoolMonthSeconds returns the machine-seconds billed to the paid Fly pool
// in the current calendar month across every account, including sessions still
// running. It powers the aggregate budget guard that caps SkelerSecurity spend
// even if a reaper or queue stalls.
func (s *Store) PaidPoolMonthSeconds(ctx context.Context) (int, error) {
	return s.poolMonthSeconds(ctx, "fly_paid")
}

// FreePoolMonthSeconds returns the machine-seconds used by the personal free
// Web pool in the current calendar month, including running sessions. It backs
// the monthly guard that keeps the personal org inside Fly's included usage.
func (s *Store) FreePoolMonthSeconds(ctx context.Context) (int, error) {
	return s.poolMonthSeconds(ctx, "fly")
}

func (s *Store) poolMonthSeconds(ctx context.Context, provider string) (int, error) {
	var seconds int64
	err := s.pool.QueryRow(ctx, `
		select coalesce(sum(greatest(0, extract(epoch from (
		           least(coalesce(s.ended_at, now()), now())
		           - greatest(s.started_at, date_trunc('month', now()))
		       )))::bigint), 0)::bigint
		  from lab_sessions s
		 where s.provider = $1
		   and s.started_at is not null
		   and s.started_at <= now()
		   and coalesce(s.ended_at, now()) >= date_trunc('month', now())`, provider).Scan(&seconds)
	if err != nil {
		return 0, fmt.Errorf("%s pool month seconds: %w", provider, err)
	}
	if seconds < 0 {
		seconds = 0
	}
	return int(seconds), nil
}

// ResetMonthlyLabUsage clears the counter when the stored month is not the
// current one. Sign-in calls it so a returning account starts the month fresh.
func (s *Store) ResetMonthlyLabUsage(ctx context.Context, userID string) error {
	_, err := s.pool.Exec(ctx, `
		update users
		   set monthly_lab_seconds = 0, lab_usage_month = date_trunc('month', now())::date
		 where id = $1::uuid
		   and lab_usage_month is distinct from date_trunc('month', now())::date`, userID)
	if err != nil {
		return fmt.Errorf("reset monthly lab usage: %w", err)
	}
	return nil
}

// ResetStaleMonthlyLabUsage clears every counter that belongs to an earlier
// month. The reaper runs it so accounts that never sign in also start fresh.
func (s *Store) ResetStaleMonthlyLabUsage(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
		update users
		   set monthly_lab_seconds = 0, lab_usage_month = date_trunc('month', now())::date
		 where lab_usage_month is distinct from date_trunc('month', now())::date`)
	if err != nil {
		return 0, fmt.Errorf("reset stale monthly lab usage: %w", err)
	}
	return tag.RowsAffected(), nil
}

// LabSessionByID is scoped to the owner so one account cannot read or stop
// another account's machine by guessing a UUID.
func (s *Store) LabSessionByID(ctx context.Context, id, userID string) (LabSession, error) {
	session, err := scanLabSession(s.pool.QueryRow(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.id = $1::uuid and s.user_id = $2::uuid`, id, userID))
	if errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, ErrNotFound
	}
	if err != nil {
		return LabSession{}, fmt.Errorf("lab session by id: %w", err)
	}
	return session, nil
}

// ListLabSessions returns the account's recent sessions for the dashboard.
func (s *Store) ListLabSessions(ctx context.Context, userID string, limit int) ([]LabSession, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	rows, err := s.pool.Query(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.user_id = $1::uuid
		  and s.exam_enrollment_id is null
		  and s.exam_machine_id is null
		order by s.created_at desc
		limit $2`, userID, limit)
	if err != nil {
		return nil, fmt.Errorf("list lab sessions: %w", err)
	}
	defer rows.Close()

	out := make([]LabSession, 0, limit)
	for rows.Next() {
		session, err := scanLabSession(rows)
		if err != nil {
			return nil, fmt.Errorf("scan lab session: %w", err)
		}
		out = append(out, session)
	}
	return out, rows.Err()
}

// ListLiveLabSessions is the reaper's view of sessions that still own a slot.
func (s *Store) ListLiveLabSessions(ctx context.Context) ([]LabSession, error) {
	rows, err := s.pool.Query(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.status in ('starting', 'running')
		order by s.created_at`)
	if err != nil {
		return nil, fmt.Errorf("list live lab sessions: %w", err)
	}
	defer rows.Close()

	var out []LabSession
	for rows.Next() {
		session, err := scanLabSession(rows)
		if err != nil {
			return nil, fmt.Errorf("scan live lab session: %w", err)
		}
		out = append(out, session)
	}
	return out, rows.Err()
}

// ResetStaleLaunchClaims releases starting sessions whose launcher died before
// creating a machine. The next promoter or request can claim them again.
func (s *Store) ResetStaleLaunchClaims(ctx context.Context, olderThan time.Duration) (int64, error) {
	if olderThan <= 0 {
		olderThan = 2 * time.Minute
	}
	tag, err := s.pool.Exec(ctx, `
		update lab_sessions
		   set launch_claimed_at = null, updated_at = now()
		 where status = 'starting' and machine_id is null and northflank_service_id is null
		   and launch_claimed_at < now() - make_interval(secs => $1)`,
		int(olderThan/time.Second))
	if err != nil {
		return 0, fmt.Errorf("reset launch claims: %w", err)
	}
	return tag.RowsAffected(), nil
}

// RuntimeImageBySlug resolves the per-lab image override for a promoted
// session. An empty result means the caller should use the pool default image.
func (s *Store) RuntimeImageBySlug(ctx context.Context, slug string) (string, error) {
	var image string
	err := s.pool.QueryRow(ctx, `
		select coalesce(runtime_image, '') from labs
		 where slug = $1 and is_active`, slug).Scan(&image)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("runtime image: %w", err)
	}
	return image, nil
}

// ExpireStaleQueuedSessions drops queue entries that never reached a slot, so
// an abandoned tab cannot hold a queue position indefinitely.
func (s *Store) ExpireStaleQueuedSessions(ctx context.Context, olderThan time.Duration) (int64, error) {
	if olderThan <= 0 {
		olderThan = 2 * time.Hour
	}
	tag, err := s.pool.Exec(ctx, `
		update lab_sessions
		   set status = 'expired', ended_at = now(),
		       vpn_conf = '', vpn_relay_conf = '', vpn_relay_endpoint = '', vpn_relay_token = '',
		       updated_at = now(), usage_recorded = true
		 where status = 'queued'
		   and created_at < now() - make_interval(secs => $1)`,
		int(olderThan/time.Second))
	if err != nil {
		return 0, fmt.Errorf("expire queued sessions: %w", err)
	}
	return tag.RowsAffected(), nil
}

// SessionFlagHash returns the proof hash for the caller's live session on a
// runnable lab. An empty string means no session is running.
func (s *Store) SessionFlagHash(ctx context.Context, labID, clientID string) (string, error) {
	var hash string
	err := s.pool.QueryRow(ctx, `
		select coalesce((
			select ls.flag_sha256
			from lab_sessions ls
			join users u on u.id = ls.user_id
			where ls.lab_id = $1::uuid
			  and u.client_id = $2
			  and ls.exam_enrollment_id is null
			  and ls.exam_machine_id is null
			  and ls.status in ('starting', 'running')
			  and ls.expires_at > now()
			  and ls.flag_sha256 <> ''
			order by ls.created_at desc
			limit 1
		), '')`, labID, clientID).Scan(&hash)
	if err != nil {
		return "", fmt.Errorf("session flag hash: %w", err)
	}
	return hash, nil
}

func usedSlots(ctx context.Context, tx pgx.Tx, provider string) (map[string]bool, error) {
	rows, err := tx.Query(ctx, `
		select distinct slot_app
		from lab_sessions
		where status in ('starting', 'running')
		  and provider = $1
		  and slot_app is not null
		  and expires_at > now()`, provider)
	if err != nil {
		return nil, fmt.Errorf("used slots: %w", err)
	}
	defer rows.Close()

	used := map[string]bool{}
	for rows.Next() {
		var slot string
		if err := rows.Scan(&slot); err != nil {
			return nil, fmt.Errorf("scan used slot: %w", err)
		}
		used[slot] = true
	}
	return used, rows.Err()
}

// LiveLabSessionCount returns how many sessions for provider are starting or
// running and unexpired. It backs the admin hosting concurrency display.
func (s *Store) LiveLabSessionCount(ctx context.Context, provider string) (int, error) {
	var count int
	if err := s.pool.QueryRow(ctx, `
		select count(*)::int from lab_sessions
		 where provider = $1 and status in ('starting', 'running') and expires_at > now()`,
		provider).Scan(&count); err != nil {
		return 0, fmt.Errorf("live lab session count: %w", err)
	}
	return count, nil
}

func firstFreeSlot(slots []string, used map[string]bool) string {
	for _, slot := range slots {
		if !used[slot] {
			return slot
		}
	}
	return ""
}

func cleanSlots(slots []string) []string {
	out := make([]string, 0, len(slots))
	seen := map[string]bool{}
	for _, slot := range slots {
		slot = strings.TrimSpace(slot)
		if slot == "" || seen[slot] {
			continue
		}
		seen[slot] = true
		out = append(out, slot)
	}
	return out
}

func nullableSlot(slot string) any {
	if slot == "" {
		return nil
	}
	return slot
}
