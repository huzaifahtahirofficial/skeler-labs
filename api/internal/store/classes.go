package store

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrClassNotFound    = errors.New("class not found")
	ErrClassJoinCode    = errors.New("class join code invalid")
	ErrClassForbidden   = errors.New("class access denied")
	ErrNotOrgAccount    = errors.New("account is not on a university domain")
	ErrClassMemberTaken = errors.New("account is already in this class")
	ErrClassMemberGone  = errors.New("account is not in this class")
	ErrStaffNotFound    = errors.New("staff account not found")
	ErrStaffTaken       = errors.New("account already holds a staff role")
	ErrStaffLastAdmin   = errors.New("cannot remove the last university admin")
	ErrClassLabNotFound = errors.New("lab not found in class")
	ErrOrgNotFound      = errors.New("organization not found")
	ErrOrgForbidden     = errors.New("organization access denied")
)

const joinCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func generateJoinCode() (string, error) {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("join code: %w", err)
	}
	out := make([]byte, len(buf))
	for i, b := range buf {
		// 256 is a multiple of the 32-character alphabet, so the modulo is
		// free of modulo bias.
		out[i] = joinCodeAlphabet[int(b)%len(joinCodeAlphabet)]
	}
	return string(out), nil
}

func normalizeJoinCode(raw string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(raw)) {
		if r == ' ' || r == '-' || r == '_' {
			continue
		}
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		} else {
			return ""
		}
	}
	code := b.String()
	if len(code) < 6 || len(code) > 12 {
		return ""
	}
	return code
}

func completionPercent(solved, possible int) int {
	if possible <= 0 || solved <= 0 {
		return 0
	}
	if solved >= possible {
		return 100
	}
	return (solved*100 + possible/2) / possible
}

func likePattern(q string) string {
	escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(strings.ToLower(strings.TrimSpace(q)))
	return "%" + escaped + "%"
}

// StaffRef identifies one university staff account in responses.
type StaffRef struct {
	UserID string `json:"userId"`
	Email  string `json:"email"`
	Handle string `json:"handle"`
	Role   string `json:"role"`
}

// StaffMember is a university admin or teacher with their class load.
type StaffMember struct {
	StaffRef
	ClassCount int       `json:"classCount"`
	GrantedAt  time.Time `json:"grantedAt"`
}

// OrgStaff is the staff attribute attached to the signed-in account.
type OrgStaff struct {
	OrgID   string `json:"orgId"`
	OrgSlug string `json:"orgSlug"`
	OrgName string `json:"orgName"`
	OrgKind string `json:"orgKind"`
	Role    string `json:"role"`
}

// OrgAccount is a searchable account on one of the organization's domains.
type OrgAccount struct {
	UserID    string    `json:"userId"`
	Email     string    `json:"email"`
	Handle    string    `json:"handle"`
	StaffRole string    `json:"staffRole,omitempty"`
	Solves    int       `json:"solves"`
	CreatedAt time.Time `json:"createdAt"`
}

// ClassSummary is the staff-facing class row with live progress derived from
// solves against the attached labs.
type ClassSummary struct {
	ID             string     `json:"id"`
	Name           string     `json:"name"`
	Description    string     `json:"description"`
	JoinCode       string     `json:"joinCode,omitempty"`
	IsActive       bool       `json:"isActive"`
	AutoRoster     bool       `json:"autoRoster"`
	OrganizationID string     `json:"organizationId"`
	OrgSlug        string     `json:"orgSlug"`
	OrgName        string     `json:"orgName"`
	OrgKind        string     `json:"orgKind"`
	Teacher        *StaffRef  `json:"teacher,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
	UpdatedAt      time.Time  `json:"updatedAt"`
	MemberCount    int        `json:"memberCount"`
	LabCount       int        `json:"labCount"`
	SolvedCount    int        `json:"solvedCount"`
	PossibleCount  int        `json:"possibleCount"`
	Completion     int        `json:"completion"`
	ActiveStudents int        `json:"activeStudents"`
	LastActivityAt *time.Time `json:"lastActivityAt,omitempty"`
	MyRole         string     `json:"myRole,omitempty"`
}

// ClassLabProgress is one lab inside a student's class view.
type ClassLabProgress struct {
	Slug       string     `json:"slug"`
	Title      string     `json:"title"`
	Difficulty string     `json:"difficulty"`
	Category   string     `json:"category"`
	LabType    string     `json:"labType"`
	Points     int        `json:"points"`
	Solved     bool       `json:"solved"`
	SolvedAt   *time.Time `json:"solvedAt,omitempty"`
}

// StudentClass is a class the signed-in account belongs to as a student.
type StudentClass struct {
	ID          string             `json:"id"`
	Name        string             `json:"name"`
	Description string             `json:"description"`
	OrgSlug     string             `json:"orgSlug"`
	OrgName     string             `json:"orgName"`
	OrgKind     string             `json:"orgKind"`
	Teacher     string             `json:"teacher,omitempty"`
	IsActive    bool               `json:"isActive"`
	JoinedAt    time.Time          `json:"joinedAt"`
	JoinedVia   string             `json:"joinedVia"`
	LabCount    int                `json:"labCount"`
	SolvedCount int                `json:"solvedCount"`
	Completion  int                `json:"completion"`
	XP          int                `json:"xp"`
	Labs        []ClassLabProgress `json:"labs"`
}

// ClassDashboard is the landing payload for /classes. Staff see their
// teaching classes and org analytics; students see their enrolled classes.
type ClassDashboard struct {
	Staff         *OrgStaff            `json:"staff,omitempty"`
	Organization  *ProfileOrganization `json:"organization,omitempty"`
	CanAdmin      bool                 `json:"canAdmin"`
	PlatformAdmin bool                 `json:"platformAdmin"`
	Teaching      []ClassSummary       `json:"teaching"`
	Enrolled      []StudentClass       `json:"enrolled"`
	OrgStaff      []StaffMember        `json:"orgStaff,omitempty"`
}

// Workspace is the derived affiliation summary attached to the session. It is
// never stored: staff roles, organization domains and batch rosters decide it.
type Workspace struct {
	Organization *ProfileOrganization `json:"organization,omitempty"`
	StaffRole    string               `json:"staffRole,omitempty"`
	BatchCount   int                  `json:"batchCount"`
	Source       string               `json:"source,omitempty"`
}

// ClassStudentRow is one student's validated progress inside a class.
type ClassStudentRow struct {
	UserID       string     `json:"userId"`
	Email        string     `json:"email"`
	Handle       string     `json:"handle"`
	JoinedVia    string     `json:"joinedVia"`
	JoinedAt     time.Time  `json:"joinedAt"`
	Solved       int        `json:"solved"`
	Total        int        `json:"total"`
	Completion   int        `json:"completion"`
	XP           int        `json:"xp"`
	LastSolvedAt *time.Time `json:"lastSolvedAt,omitempty"`
}

// ClassLabRow is the per-lab breakdown for a class.
type ClassLabRow struct {
	Slug       string `json:"slug"`
	Title      string `json:"title"`
	Difficulty string `json:"difficulty"`
	Category   string `json:"category"`
	LabType    string `json:"labType"`
	Points     int    `json:"points"`
	SolvedBy   int    `json:"solvedBy"`
	Members    int    `json:"members"`
	Completion int    `json:"completion"`
}

// ClassActivityRow is one validated solve inside a class.
type ClassActivityRow struct {
	Handle   string    `json:"handle"`
	LabSlug  string    `json:"labSlug"`
	LabTitle string    `json:"labTitle"`
	Points   int       `json:"points"`
	SolvedAt time.Time `json:"solvedAt"`
}

// ClassProfileBucket is aggregated progress for one difficulty or category
// inside a class, derived from the attached labs and their validated solves.
type ClassProfileBucket struct {
	Key        string `json:"key"`
	Labs       int    `json:"labs"`
	Solved     int    `json:"solved"`
	Possible   int    `json:"possible"`
	Completion int    `json:"completion"`
}

// ClassDayActivity is the number of validated solves in a class on one UTC day.
type ClassDayActivity struct {
	Date   string `json:"date"`
	Total  int    `json:"total"`
	Easy   int    `json:"easy"`
	Medium int    `json:"medium"`
	Hard   int    `json:"hard"`
}

// ClassDetail bundles a class with its roster, labs and recent solves.
type ClassDetail struct {
	Class             ClassSummary         `json:"class"`
	Students          []ClassStudentRow    `json:"students"`
	Labs              []ClassLabRow        `json:"labs"`
	Activity          []ClassActivityRow   `json:"activity"`
	DifficultyProfile []ClassProfileBucket `json:"difficultyProfile"`
	CategoryProfile   []ClassProfileBucket `json:"categoryProfile"`
	Daily             []ClassDayActivity   `json:"daily"`
}

// ClassAccess is the permission snapshot for one class and one account.
type ClassAccess struct {
	ClassID     string
	Name        string
	OrgID       string
	TeacherID   string
	ClassActive bool
	IsOrgAdmin  bool
	IsOrgStaff  bool
	IsTeacher   bool
	IsMember    bool
}

// ClassLeaderboardRow is one member's standing across a workspace scope.
type ClassLeaderboardRow struct {
	Rank         int        `json:"rank"`
	UserID       string     `json:"userId"`
	Handle       string     `json:"handle"`
	Points       int        `json:"points"`
	Solved       int        `json:"solved"`
	Total        int        `json:"total"`
	Contribution int        `json:"contribution"`
	IsMe         bool       `json:"isMe"`
	LastSolvedAt *time.Time `json:"lastSolvedAt,omitempty"`
}

// ClassLeaderboard ranks members by validated points across the classes an
// account can see: the organization, a teacher's classes, every class for the
// platform team, or a student's enrolled classes.
type ClassLeaderboard struct {
	Scope   string                `json:"scope"`
	OrgName string                `json:"orgName,omitempty"`
	Total   int                   `json:"total"`
	Rows    []ClassLeaderboardRow `json:"rows"`
}

type leaderboardEntry struct {
	userID     string
	handle     string
	points     int
	solved     int
	total      int
	lastSolved *time.Time
}

func buildClassLeaderboard(scope, orgName, meID string, entries []leaderboardEntry) ClassLeaderboard {
	sort.SliceStable(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.points != b.points {
			return a.points > b.points
		}
		if a.solved != b.solved {
			return a.solved > b.solved
		}
		return a.handle < b.handle
	})
	out := ClassLeaderboard{
		Scope:   scope,
		OrgName: orgName,
		Total:   len(entries),
		Rows:    make([]ClassLeaderboardRow, 0, len(entries)),
	}
	for i, e := range entries {
		out.Rows = append(out.Rows, ClassLeaderboardRow{
			Rank:         i + 1,
			UserID:       e.userID,
			Handle:       e.handle,
			Points:       e.points,
			Solved:       e.solved,
			Total:        e.total,
			Contribution: completionPercent(e.solved, e.total),
			IsMe:         meID != "" && e.userID == meID,
			LastSolvedAt: e.lastSolved,
		})
	}
	return out
}

func (a ClassAccess) CanManage(platformAdmin bool) bool {
	return platformAdmin || a.IsOrgAdmin || a.IsTeacher
}

const classSummarySelect = `
	select c.id::text, c.name, c.description, c.join_code, c.is_active, c.auto_roster,
	       c.organization_id::text, o.slug, o.name, o.kind,
	       c.created_at, c.updated_at,
	       coalesce(t.id::text, ''), coalesce(t.email, ''), coalesce(t.handle, ''),
	       (select count(*)::int from class_members cm
	         join users mu on mu.id = cm.user_id and mu.status = 'active'
	         where cm.class_id = c.id),
	       (select count(*)::int from class_labs cl
	         join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
	         where cl.class_id = c.id),
	       coalesce(prog.solved, 0), coalesce(prog.active_students, 0), prog.last_activity
	from classes c
	join organizations o on o.id = c.organization_id and o.is_active
	left join users t on t.id = c.teacher_id and t.status = 'active'
	left join lateral (
		select count(*)::int as solved,
		       count(distinct cm.user_id)::int as active_students,
		       max(s.solved_at) as last_activity
		from class_members cm
		join users u on u.id = cm.user_id and u.status = 'active'
		join class_labs cl on cl.class_id = cm.class_id
		join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
		join solves s on s.client_id = u.client_id and s.lab_id = cl.lab_id
		where cm.class_id = c.id
	) prog on true`

func scanClassSummary(row scanner) (ClassSummary, error) {
	var c ClassSummary
	var teacherID, teacherEmail, teacherHandle string
	err := row.Scan(
		&c.ID, &c.Name, &c.Description, &c.JoinCode, &c.IsActive, &c.AutoRoster,
		&c.OrganizationID, &c.OrgSlug, &c.OrgName, &c.OrgKind,
		&c.CreatedAt, &c.UpdatedAt,
		&teacherID, &teacherEmail, &teacherHandle,
		&c.MemberCount, &c.LabCount, &c.SolvedCount, &c.ActiveStudents, &c.LastActivityAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return ClassSummary{}, ErrClassNotFound
	}
	if err != nil {
		return ClassSummary{}, fmt.Errorf("scan class: %w", err)
	}
	if teacherID != "" {
		c.Teacher = &StaffRef{UserID: teacherID, Email: teacherEmail, Handle: teacherHandle, Role: "teacher"}
	}
	c.PossibleCount = c.MemberCount * c.LabCount
	c.Completion = completionPercent(c.SolvedCount, c.PossibleCount)
	return c, nil
}

func scanStaffMember(row scanner, extra ...any) (string, StaffMember, error) {
	var orgID string
	var m StaffMember
	dest := []any{&orgID, &m.UserID, &m.Email, &m.Handle, &m.Role, &m.GrantedAt}
	dest = append(dest, extra...)
	if err := row.Scan(dest...); err != nil {
		return "", StaffMember{}, fmt.Errorf("scan staff member: %w", err)
	}
	return orgID, m, nil
}

// StaffByUser returns the organization staff attribute for an account, or nil
// when the account holds no staff role on an active organization.
func (s *Store) StaffByUser(ctx context.Context, userID string) (*OrgStaff, error) {
	var out OrgStaff
	err := s.pool.QueryRow(ctx, `
		select os.organization_id::text, o.slug, o.name, o.kind, os.role
		from organization_staff os
		join organizations o on o.id = os.organization_id and o.is_active
		join users u on u.id = os.user_id and u.status = 'active'
		where os.user_id::text = $1
		limit 1`, userID,
	).Scan(&out.OrgID, &out.OrgSlug, &out.OrgName, &out.OrgKind, &out.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("staff by user: %w", err)
	}
	return &out, nil
}

// OrgStaffRole returns "admin", "teacher" or "" for an account in an org.
func (s *Store) OrgStaffRole(ctx context.Context, orgID, userID string) (string, error) {
	var role string
	err := s.pool.QueryRow(ctx, `
		select coalesce((
			select os.role from organization_staff os
			join users u on u.id = os.user_id and u.status = 'active'
			where os.organization_id::text = $1 and os.user_id::text = $2
		), '')`, orgID, userID).Scan(&role)
	if err != nil {
		return "", fmt.Errorf("org staff role: %w", err)
	}
	return role, nil
}

// OrganizationExists reports whether an organization row exists.
func (s *Store) OrganizationExists(ctx context.Context, id string) (bool, error) {
	var exists bool
	if err := s.pool.QueryRow(ctx,
		`select exists (select 1 from organizations where id::text = $1)`, id).Scan(&exists); err != nil {
		return false, fmt.Errorf("organization exists: %w", err)
	}
	return exists, nil
}

// OrgAccountByEmail finds an active account whose email domain belongs to the
// organization. Accounts outside the university domains are rejected.
func (s *Store) OrgAccountByEmail(ctx context.Context, orgID, rawEmail string) (OrgAccount, error) {
	email := NormalizeEmail(rawEmail)
	var a OrgAccount
	err := s.pool.QueryRow(ctx, `
		select u.id::text, u.email, u.handle, coalesce(os.role, ''),
		       (select count(*)::int from solves sv where sv.client_id = u.client_id),
		       u.created_at
		from users u
		join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
		left join organization_staff os
		       on os.user_id = u.id and os.organization_id = od.organization_id
		where od.organization_id::text = $1 and u.email_key = $2 and u.status = 'active'
		limit 1`, orgID, email,
	).Scan(&a.UserID, &a.Email, &a.Handle, &a.StaffRole, &a.Solves, &a.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return OrgAccount{}, ErrNotOrgAccount
	}
	if err != nil {
		return OrgAccount{}, fmt.Errorf("org account by email: %w", err)
	}
	return a, nil
}

// OrgAccounts searches active accounts on the organization's domains by email
// or handle. An empty query lists the first accounts by handle.
func (s *Store) OrgAccounts(ctx context.Context, orgID, query string, limit int) ([]OrgAccount, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	pattern := likePattern(query)
	email := NormalizeEmail(query)
	rows, err := s.pool.Query(ctx, `
		select u.id::text, u.email, u.handle, coalesce(os.role, ''),
		       (select count(*)::int from solves sv where sv.client_id = u.client_id),
		       u.created_at
		from users u
		join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
		left join organization_staff os
		       on os.user_id = u.id and os.organization_id = od.organization_id
		where od.organization_id::text = $1 and u.status = 'active'
		  and ($2 = '' or u.email_key like $3 escape '\' or lower(u.handle) like $3 escape '\')
		order by (u.email_key = $2) desc, u.handle
		limit $4`, orgID, email, pattern, limit)
	if err != nil {
		return nil, fmt.Errorf("org accounts: %w", err)
	}
	defer rows.Close()

	items := make([]OrgAccount, 0, limit)
	for rows.Next() {
		var a OrgAccount
		if err := rows.Scan(&a.UserID, &a.Email, &a.Handle, &a.StaffRole, &a.Solves, &a.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan org account: %w", err)
		}
		items = append(items, a)
	}
	return items, rows.Err()
}

// OrgStaffList returns every admin and teacher of an organization with the
// number of classes each owns.
func (s *Store) OrgStaffList(ctx context.Context, orgID string) ([]StaffMember, error) {
	rows, err := s.pool.Query(ctx, `
		select os.organization_id::text, os.user_id::text, u.email, u.handle,
		       os.role, os.created_at,
		       (select count(*)::int from classes c
		         where c.teacher_id = os.user_id and c.organization_id = os.organization_id)
		from organization_staff os
		join users u on u.id = os.user_id and u.status = 'active'
		where os.organization_id::text = $1
		order by case os.role when 'admin' then 0 else 1 end, u.handle`, orgID)
	if err != nil {
		return nil, fmt.Errorf("org staff list: %w", err)
	}
	defer rows.Close()

	items := make([]StaffMember, 0, 8)
	for rows.Next() {
		var count int
		_, member, err := scanStaffMember(rows, &count)
		if err != nil {
			return nil, err
		}
		member.ClassCount = count
		items = append(items, member)
	}
	return items, rows.Err()
}

func (s *Store) staffMember(ctx context.Context, orgID, userID string) (StaffMember, error) {
	var count int
	row := s.pool.QueryRow(ctx, `
		select os.organization_id::text, os.user_id::text, u.email, u.handle,
		       os.role, os.created_at,
		       (select count(*)::int from classes c
		         where c.teacher_id = os.user_id and c.organization_id = os.organization_id)
		from organization_staff os
		join users u on u.id = os.user_id and u.status = 'active'
		where os.organization_id::text = $1 and os.user_id::text = $2`, orgID, userID)
	_, member, err := scanStaffMember(row, &count)
	if errors.Is(err, pgx.ErrNoRows) {
		return StaffMember{}, ErrStaffNotFound
	}
	if err != nil {
		return StaffMember{}, err
	}
	member.ClassCount = count
	return member, nil
}

// AddOrgStaff grants the teacher attribute (or admin role) to an active
// account on the organization's domains. An existing admin is never silently
// downgraded.
func (s *Store) AddOrgStaff(ctx context.Context, orgID, userID, role, grantedBy string) (StaffMember, error) {
	if role != "admin" && role != "teacher" {
		return StaffMember{}, fmt.Errorf("invalid staff role %q", role)
	}
	var onDomain bool
	err := s.pool.QueryRow(ctx, `
		select exists (
			select 1
			from users u
			join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
			join organizations o on o.id = od.organization_id and o.is_active
			where u.id::text = $1 and u.status = 'active' and od.organization_id::text = $2
		)`, userID, orgID).Scan(&onDomain)
	if err != nil {
		return StaffMember{}, fmt.Errorf("staff domain check: %w", err)
	}
	if !onDomain {
		return StaffMember{}, ErrNotOrgAccount
	}
	_, err = s.pool.Exec(ctx, `
		insert into organization_staff (organization_id, user_id, role, granted_by)
		values ($1::uuid, $2::uuid, $3, nullif($4, '')::uuid)
		on conflict (organization_id, user_id) do update set
			role = case when organization_staff.role = 'admin' then 'admin' else excluded.role end,
			granted_by = coalesce(excluded.granted_by, organization_staff.granted_by),
			updated_at = now()`, orgID, userID, role, grantedBy)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return StaffMember{}, ErrStaffTaken
		}
		return StaffMember{}, fmt.Errorf("add org staff: %w", err)
	}
	return s.staffMember(ctx, orgID, userID)
}

// RemoveOrgStaff revokes a staff role. Classes the account teaches stay in the
// organization and move to reassignTo, or become unassigned when empty. The
// last university admin cannot be removed unless allowLastAdmin is set (the
// platform team can always revoke).
func (s *Store) RemoveOrgStaff(ctx context.Context, orgID, userID, reassignTo string, allowLastAdmin bool) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin remove staff: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var role string
	err = tx.QueryRow(ctx, `
		select role from organization_staff
		where organization_id::text = $1 and user_id::text = $2
		for update`, orgID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrStaffNotFound
	}
	if err != nil {
		return fmt.Errorf("load staff role: %w", err)
	}
	if role == "admin" && !allowLastAdmin {
		var admins int
		if err := tx.QueryRow(ctx, `
			select count(*)::int from organization_staff
			where organization_id::text = $1 and role = 'admin'`, orgID).Scan(&admins); err != nil {
			return fmt.Errorf("count org admins: %w", err)
		}
		if admins <= 1 {
			return ErrStaffLastAdmin
		}
	}
	if _, err := tx.Exec(ctx, `
		update classes set teacher_id = nullif($3, '')::uuid, updated_at = now()
		where organization_id::text = $1 and teacher_id::text = $2`, orgID, userID, reassignTo); err != nil {
		return fmt.Errorf("reassign classes: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		delete from organization_staff
		where organization_id::text = $1 and user_id::text = $2`, orgID, userID); err != nil {
		return fmt.Errorf("delete org staff: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit remove staff: %w", err)
	}
	return nil
}

// ClassAccessFor resolves the caller's permissions on one class.
func (s *Store) ClassAccessFor(ctx context.Context, classID, userID string) (ClassAccess, error) {
	var a ClassAccess
	err := s.pool.QueryRow(ctx, `
		select c.id::text, c.name, c.organization_id::text, coalesce(c.teacher_id::text, ''),
		       c.is_active,
		       exists(select 1 from organization_staff os
		               where os.organization_id = c.organization_id
		                 and os.user_id::text = $2 and os.role = 'admin'),
		       exists(select 1 from organization_staff os
		               where os.organization_id = c.organization_id
		                 and os.user_id::text = $2),
		       exists(select 1 from class_members cm
		               where cm.class_id = c.id and cm.user_id::text = $2)
		from classes c
		join organizations o on o.id = c.organization_id and o.is_active
		where c.id::text = $1`, classID, userID,
	).Scan(&a.ClassID, &a.Name, &a.OrgID, &a.TeacherID, &a.ClassActive,
		&a.IsOrgAdmin, &a.IsOrgStaff, &a.IsMember)
	if errors.Is(err, pgx.ErrNoRows) {
		return ClassAccess{}, ErrClassNotFound
	}
	if err != nil {
		return ClassAccess{}, fmt.Errorf("class access: %w", err)
	}
	a.IsTeacher = a.TeacherID != "" && a.TeacherID == userID
	return a, nil
}

// WorkspaceSummary resolves the derived workspace for the session so the shell
// can show organization navigation only to the accounts it belongs to. Batch
// membership is synced against auto-roster batches first, so a new account on
// an enrolled domain lands in its organization's batches without a join code.
func (s *Store) WorkspaceSummary(ctx context.Context, userID, clientID string) (Workspace, error) {
	if err := s.syncAutoRosterForUser(ctx, userID); err != nil {
		return Workspace{}, err
	}
	out := Workspace{}
	staff, err := s.StaffByUser(ctx, userID)
	if err != nil {
		return Workspace{}, err
	}
	if staff != nil {
		out.StaffRole = staff.Role
		out.Organization = &ProfileOrganization{Slug: staff.OrgSlug, Name: staff.OrgName, Kind: staff.OrgKind}
		out.Source = "staff"
	} else {
		org, err := s.OrganizationForClient(ctx, clientID)
		if err != nil {
			return Workspace{}, err
		}
		if org != nil {
			out.Organization = org
			out.Source = "org"
		}
	}
	if err := s.pool.QueryRow(ctx, `
		select count(*)::int
		from class_members cm
		join classes c on c.id = cm.class_id
		join organizations o on o.id = c.organization_id and o.is_active
		where cm.user_id::text = $1`, userID).Scan(&out.BatchCount); err != nil {
		return Workspace{}, fmt.Errorf("workspace batch count: %w", err)
	}
	if out.Organization == nil && out.BatchCount > 0 {
		var org ProfileOrganization
		err := s.pool.QueryRow(ctx, `
			select o.slug, o.name, o.kind
			from class_members cm
			join classes c on c.id = cm.class_id
			join organizations o on o.id = c.organization_id and o.is_active
			where cm.user_id::text = $1
			order by cm.joined_at
			limit 1`, userID).Scan(&org.Slug, &org.Name, &org.Kind)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return Workspace{}, fmt.Errorf("workspace organization: %w", err)
		}
		if err == nil {
			out.Organization = &org
			out.Source = "batch"
		}
	}
	return out, nil
}

// AccountOrg is one organization card in the launcher picker. Role is how the
// account reaches the organization: "admin" or "teacher" from staff roles,
// "platform" for platform admins, and "student" from a verified domain or
// batch roster. Batches, members, solved and possible are scoped to what the
// role can see inside that organization.
type AccountOrg struct {
	ID         string `json:"id"`
	Slug       string `json:"slug"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Country    string `json:"country,omitempty"`
	WebsiteURL string `json:"websiteUrl,omitempty"`
	LogoURL    string `json:"logoUrl,omitempty"`
	Role       string `json:"role"`
	Batches    int    `json:"batches"`
	Members    int    `json:"members"`
	Solved     int    `json:"solved"`
	Possible   int    `json:"possible"`
	Completion int    `json:"completion"`
}

type orgRef struct {
	ID      string
	Slug    string
	Name    string
	Kind    string
	Country string
}

func (s *Store) activeOrgBySlug(ctx context.Context, slug string) (*orgRef, error) {
	var o orgRef
	err := s.pool.QueryRow(ctx, `
		select id::text, slug, name, kind, country
		from organizations
		where slug = $1 and is_active`, slug).Scan(&o.ID, &o.Slug, &o.Name, &o.Kind, &o.Country)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("active organization: %w", err)
	}
	return &o, nil
}

// orgAccessRole resolves how one account reaches an organization: its staff
// role first, then platform admin, then "student" from a verified email domain
// or a batch roster. An empty result means the organization is not allotted.
func (s *Store) orgAccessRole(ctx context.Context, orgID, userID string, platformAdmin bool) (string, error) {
	var role string
	err := s.pool.QueryRow(ctx, `
		select os.role
		from organization_staff os
		join users u on u.id = os.user_id and u.status = 'active'
		join organizations o on o.id = os.organization_id and o.is_active
		where os.organization_id::text = $1 and os.user_id::text = $2`, orgID, userID).Scan(&role)
	if err == nil {
		return role, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", fmt.Errorf("org access role: %w", err)
	}
	if platformAdmin {
		return "platform", nil
	}
	var allotted bool
	if err := s.pool.QueryRow(ctx, `
		select exists(
			select 1
			from users u
			join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
			where u.id::text = $1 and u.status = 'active' and od.organization_id::text = $2
		) or exists(
			select 1
			from class_members cm
			join classes c on c.id = cm.class_id
			where cm.user_id::text = $1 and c.organization_id::text = $2
		)`, userID, orgID).Scan(&allotted); err != nil {
		return "", fmt.Errorf("org access role: %w", err)
	}
	if allotted {
		return "student", nil
	}
	return "", nil
}

func orgRoleRank(role string) int {
	switch role {
	case "admin":
		return 0
	case "teacher":
		return 1
	case "platform":
		return 2
	case "student":
		return 3
	default:
		return 4
	}
}

func sortAccountOrgs(items []AccountOrg) {
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if ra, rb := orgRoleRank(a.Role), orgRoleRank(b.Role); ra != rb {
			return ra < rb
		}
		if a.Batches != b.Batches {
			return a.Batches > b.Batches
		}
		if a.Members != b.Members {
			return a.Members > b.Members
		}
		return strings.ToLower(a.Name) < strings.ToLower(b.Name)
	})
}

// AccountOrgs lists every active organization allotted to the signed-in
// account, optionally limited to one kind ("company" or "university").
// Platform admins see every active organization of that kind.
func (s *Store) AccountOrgs(ctx context.Context, userID string, platformAdmin bool, orgKind string) ([]AccountOrg, error) {
	if err := s.syncAutoRosterForUser(ctx, userID); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `
		with allotted as (
			select os.organization_id as org_id, os.role::text as role
			from organization_staff os
			where os.user_id::text = $1
			union all
			select od.organization_id, 'student'
			from users u
			join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
			where u.id::text = $1 and u.status = 'active'
			union all
			select distinct c.organization_id, 'student'
			from class_members cm
			join classes c on c.id = cm.class_id
			where cm.user_id::text = $1
		),
		ranked as (
			select org_id,
			       case min(case role when 'admin' then 0 when 'teacher' then 1 else 2 end)
			         when 0 then 'admin' when 1 then 'teacher' else 'student' end as role
			from allotted
			group by org_id
		),
		orgs as (
			select o.id, o.slug, o.name, o.kind, o.country, o.website_url, o.logo_url,
			       case
			         when r.role in ('admin', 'teacher') then r.role
			         when $3::boolean then 'platform'
			         else 'student'
			       end as role
			from organizations o
			left join ranked r on r.org_id = o.id
			where o.is_active
			  and ($2 = '' or o.kind = $2)
			  and (r.org_id is not null or $3::boolean)
		)
		select o.id::text, o.slug, o.name, o.kind, o.country, o.website_url, o.logo_url, o.role,
		       coalesce(ss.batches, 0), coalesce(ss.members, 0), coalesce(ss.solved, 0), coalesce(ss.possible, 0),
		       coalesce(st.batches, 0), coalesce(st.solved, 0), coalesce(st.possible, 0)
		from orgs o
		left join lateral (
			select count(*)::int as batches,
			       coalesce(sum(bc.members), 0)::int as members,
			       coalesce(sum(bc.solved), 0)::int as solved,
			       coalesce(sum(bc.members * bc.labs), 0)::int as possible
			from (
				select c.id,
				       (select count(*)::int from class_members cm
				          join users mu on mu.id = cm.user_id and mu.status = 'active'
				         where cm.class_id = c.id) as members,
				       (select count(*)::int from class_labs cl
				          join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
				         where cl.class_id = c.id) as labs,
				       (select count(*)::int from class_members cm
				          join users mu on mu.id = cm.user_id and mu.status = 'active'
				          join class_labs cl on cl.class_id = cm.class_id
				          join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
				          join solves sv on sv.client_id = mu.client_id and sv.lab_id = cl.lab_id
				         where cm.class_id = c.id) as solved
				from classes c
				where c.organization_id = o.id
				  and o.role <> 'student'
				  and (o.role <> 'teacher' or c.teacher_id::text = $1)
			) bc
		) ss on true
		left join lateral (
			select count(*)::int as batches,
			       coalesce(sum(sc.solved), 0)::int as solved,
			       coalesce(sum(sc.labs), 0)::int as possible
			from (
				select c.id,
				       (select count(*)::int from class_labs cl
				          join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
				         where cl.class_id = c.id) as labs,
				       (select count(*)::int from class_labs cl
				          join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
				          join users u on u.id::text = $1
				          join solves sv on sv.client_id = u.client_id and sv.lab_id = cl.lab_id
				         where cl.class_id = c.id) as solved
				from class_members cm
				join classes c on c.id = cm.class_id
				where cm.user_id::text = $1
				  and c.organization_id = o.id
				  and o.role = 'student'
			) sc
		) st on true`, userID, orgKind, platformAdmin)
	if err != nil {
		return nil, fmt.Errorf("account organizations: %w", err)
	}
	defer rows.Close()

	items := make([]AccountOrg, 0, 4)
	for rows.Next() {
		var o AccountOrg
		var staffBatches, staffMembers, staffSolved, staffPossible int
		var studentBatches, studentSolved, studentPossible int
		if err := rows.Scan(&o.ID, &o.Slug, &o.Name, &o.Kind, &o.Country, &o.WebsiteURL, &o.LogoURL, &o.Role,
			&staffBatches, &staffMembers, &staffSolved, &staffPossible,
			&studentBatches, &studentSolved, &studentPossible); err != nil {
			return nil, fmt.Errorf("scan account organization: %w", err)
		}
		if o.Role == "student" {
			o.Batches = studentBatches
			o.Solved = studentSolved
			o.Possible = studentPossible
		} else {
			o.Batches = staffBatches
			o.Members = staffMembers
			o.Solved = staffSolved
			o.Possible = staffPossible
		}
		o.Completion = completionPercent(o.Solved, o.Possible)
		items = append(items, o)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sortAccountOrgs(items)
	return items, nil
}

// ClassDashboard assembles the staff and student views for one account. An
// orgSlug limits the payload to one allotted organization and rejects
// organizations the account cannot access.
func (s *Store) ClassDashboard(ctx context.Context, userID, clientID string, platformAdmin bool, orgSlug string) (ClassDashboard, error) {
	out := ClassDashboard{
		PlatformAdmin: platformAdmin,
		Teaching:      []ClassSummary{},
		Enrolled:      []StudentClass{},
	}
	if err := s.syncAutoRosterForUser(ctx, userID); err != nil {
		return ClassDashboard{}, err
	}
	staff, err := s.StaffByUser(ctx, userID)
	if err != nil {
		return ClassDashboard{}, err
	}
	if orgSlug != "" {
		selected, err := s.activeOrgBySlug(ctx, orgSlug)
		if err != nil {
			return ClassDashboard{}, err
		}
		if selected == nil {
			return ClassDashboard{}, ErrOrgNotFound
		}
		role, err := s.orgAccessRole(ctx, selected.ID, userID, platformAdmin)
		if err != nil {
			return ClassDashboard{}, err
		}
		if role == "" {
			return ClassDashboard{}, ErrOrgForbidden
		}
		if staff != nil && staff.OrgID == selected.ID {
			out.Staff = staff
		}
		out.Organization = &ProfileOrganization{Slug: selected.Slug, Name: selected.Name, Kind: selected.Kind}
		switch role {
		case "admin":
			out.CanAdmin = true
			teaching, err := s.orgClassSummaries(ctx, selected.ID, "", "admin")
			if err != nil {
				return ClassDashboard{}, err
			}
			out.Teaching = teaching
			orgStaff, err := s.OrgStaffList(ctx, selected.ID)
			if err != nil {
				return ClassDashboard{}, err
			}
			out.OrgStaff = orgStaff
		case "teacher":
			out.CanAdmin = platformAdmin
			teaching, err := s.orgClassSummaries(ctx, selected.ID, userID, "teacher")
			if err != nil {
				return ClassDashboard{}, err
			}
			out.Teaching = teaching
		case "platform":
			out.CanAdmin = true
			teaching, err := s.orgClassSummaries(ctx, selected.ID, "", "platform")
			if err != nil {
				return ClassDashboard{}, err
			}
			out.Teaching = teaching
		}
		enrolled, err := s.EnrolledClasses(ctx, userID, clientID)
		if err != nil {
			return ClassDashboard{}, err
		}
		for _, c := range enrolled {
			if c.OrgSlug == selected.Slug {
				out.Enrolled = append(out.Enrolled, c)
			}
		}
		return out, nil
	}

	out.Staff = staff
	if staff != nil {
		out.Organization = &ProfileOrganization{Slug: staff.OrgSlug, Name: staff.OrgName, Kind: staff.OrgKind}
		out.CanAdmin = staff.Role == "admin" || platformAdmin
		if staff.Role == "admin" {
			teaching, err := s.OrgClassSummaries(ctx, staff.OrgID, "")
			if err != nil {
				return ClassDashboard{}, err
			}
			out.Teaching = teaching
			orgStaff, err := s.OrgStaffList(ctx, staff.OrgID)
			if err != nil {
				return ClassDashboard{}, err
			}
			out.OrgStaff = orgStaff
		} else {
			teaching, err := s.OrgClassSummaries(ctx, staff.OrgID, userID)
			if err != nil {
				return ClassDashboard{}, err
			}
			out.Teaching = teaching
		}
	} else if platformAdmin {
		teaching, err := s.allClassSummaries(ctx)
		if err != nil {
			return ClassDashboard{}, err
		}
		out.Teaching = teaching
	}
	enrolled, err := s.EnrolledClasses(ctx, userID, clientID)
	if err != nil {
		return ClassDashboard{}, err
	}
	out.Enrolled = enrolled
	if out.Organization == nil {
		org, err := s.OrganizationForClient(ctx, clientID)
		if err != nil {
			return ClassDashboard{}, err
		}
		if org != nil {
			out.Organization = org
		}
	}
	return out, nil
}

// OrgClassSummaries lists the classes an organization admin or one teacher
// can manage. An empty teacherID means every class in the organization.
func (s *Store) OrgClassSummaries(ctx context.Context, orgID, teacherID string) ([]ClassSummary, error) {
	role := "admin"
	if teacherID != "" {
		role = "teacher"
	}
	return s.orgClassSummaries(ctx, orgID, teacherID, role)
}

func (s *Store) orgClassSummaries(ctx context.Context, orgID, teacherID, role string) ([]ClassSummary, error) {
	query := classSummarySelect + `
		where c.organization_id::text = $1`
	args := []any{orgID}
	if teacherID != "" {
		query += ` and c.teacher_id::text = $2`
		args = append(args, teacherID)
	}
	query += ` order by c.is_active desc, c.created_at desc`
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("org class summaries: %w", err)
	}
	defer rows.Close()

	items := make([]ClassSummary, 0, 8)
	for rows.Next() {
		item, err := scanClassSummary(rows)
		if err != nil {
			return nil, err
		}
		item.MyRole = role
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) allClassSummaries(ctx context.Context) ([]ClassSummary, error) {
	rows, err := s.pool.Query(ctx, classSummarySelect+`
		order by o.name, c.is_active desc, c.created_at desc`)
	if err != nil {
		return nil, fmt.Errorf("all class summaries: %w", err)
	}
	defer rows.Close()

	items := make([]ClassSummary, 0, 16)
	for rows.Next() {
		item, err := scanClassSummary(rows)
		if err != nil {
			return nil, err
		}
		item.MyRole = "platform"
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) classSummary(ctx context.Context, classID string) (ClassSummary, error) {
	row := s.pool.QueryRow(ctx, classSummarySelect+` where c.id::text = $1`, classID)
	return scanClassSummary(row)
}

// EnrolledClasses returns the classes a student belongs to with per-lab solve
// state taken from their real progress. An empty userID lists nothing.
func (s *Store) EnrolledClasses(ctx context.Context, userID, clientID string) ([]StudentClass, error) {
	rows, err := s.pool.Query(ctx, `
		select c.id::text, c.name, c.description, o.slug, o.name, o.kind,
		       coalesce(t.handle, ''), c.is_active, cm.joined_at, cm.joined_via
		from class_members cm
		join classes c on c.id = cm.class_id
		join organizations o on o.id = c.organization_id and o.is_active
		left join users t on t.id = c.teacher_id and t.status = 'active'
		where cm.user_id::text = $1
		order by c.is_active desc, cm.joined_at desc`, userID)
	if err != nil {
		return nil, fmt.Errorf("enrolled classes: %w", err)
	}
	defer rows.Close()

	items := make([]StudentClass, 0, 4)
	index := map[string]int{}
	for rows.Next() {
		var c StudentClass
		if err := rows.Scan(&c.ID, &c.Name, &c.Description, &c.OrgSlug, &c.OrgName, &c.OrgKind,
			&c.Teacher, &c.IsActive, &c.JoinedAt, &c.JoinedVia); err != nil {
			return nil, fmt.Errorf("scan enrolled class: %w", err)
		}
		c.Labs = []ClassLabProgress{}
		index[c.ID] = len(items)
		items = append(items, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	if len(items) == 0 {
		return items, nil
	}

	ids := make([]string, 0, len(items))
	for _, c := range items {
		ids = append(ids, c.ID)
	}
	labRows, err := s.pool.Query(ctx, `
		select cl.class_id::text, l.slug, l.title, l.difficulty, l.category, l.lab_type,
		       l.points, (s.lab_id is not null), s.solved_at, coalesce(s.points, 0)
		from class_labs cl
		join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
		left join solves s on s.lab_id = l.id and s.client_id = $2
		where cl.class_id::text = any($1::text[])
		order by cl.position, cl.created_at, l.title`, ids, clientID)
	if err != nil {
		return nil, fmt.Errorf("enrolled class labs: %w", err)
	}
	defer labRows.Close()
	for labRows.Next() {
		var classID string
		var lab ClassLabProgress
		var solvedPoints int
		if err := labRows.Scan(&classID, &lab.Slug, &lab.Title, &lab.Difficulty,
			&lab.Category, &lab.LabType, &lab.Points, &lab.Solved, &lab.SolvedAt, &solvedPoints); err != nil {
			return nil, fmt.Errorf("scan class lab progress: %w", err)
		}
		if idx, ok := index[classID]; ok {
			items[idx].Labs = append(items[idx].Labs, lab)
			if lab.Solved {
				items[idx].SolvedCount++
				items[idx].XP += solvedPoints
			}
		}
	}
	if err := labRows.Err(); err != nil {
		return nil, err
	}
	for i := range items {
		items[i].LabCount = len(items[i].Labs)
		items[i].Completion = completionPercent(items[i].SolvedCount, items[i].LabCount)
	}
	return items, nil
}

// JoinClassByCode adds the signed-in account to an active class by join code.
// The account's email domain must belong to the class organization.
func (s *Store) JoinClassByCode(ctx context.Context, userID, clientID, rawCode string) (*StudentClass, bool, error) {
	code := normalizeJoinCode(rawCode)
	if code == "" {
		return nil, false, ErrClassJoinCode
	}
	var classID, orgID string
	err := s.pool.QueryRow(ctx, `
		select c.id::text, c.organization_id::text
		from classes c
		join organizations o on o.id = c.organization_id and o.is_active
		where c.join_code = $1 and c.is_active`, code).Scan(&classID, &orgID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, ErrClassJoinCode
	}
	if err != nil {
		return nil, false, fmt.Errorf("join code lookup: %w", err)
	}
	var onDomain bool
	if err := s.pool.QueryRow(ctx, `
		select exists (
			select 1
			from users u
			join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
			where u.id::text = $1 and u.status = 'active' and od.organization_id::text = $2
		)`, userID, orgID).Scan(&onDomain); err != nil {
		return nil, false, fmt.Errorf("join domain check: %w", err)
	}
	if !onDomain {
		return nil, false, ErrNotOrgAccount
	}
	tag, err := s.pool.Exec(ctx, `
		insert into class_members (class_id, user_id, added_by, joined_via)
		values ($1::uuid, $2::uuid, null, 'code')
		on conflict (class_id, user_id) do nothing`, classID, userID)
	if err != nil {
		return nil, false, fmt.Errorf("join class: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `
		delete from class_member_removals where class_id::text = $1 and user_id::text = $2`,
		classID, userID); err != nil {
		return nil, false, fmt.Errorf("join class tombstone: %w", err)
	}
	already := tag.RowsAffected() == 0
	enrolled, err := s.EnrolledClasses(ctx, userID, clientID)
	if err != nil {
		return nil, false, err
	}
	for i := range enrolled {
		if enrolled[i].ID == classID {
			return &enrolled[i], already, nil
		}
	}
	return nil, already, ErrClassNotFound
}

// LeaveClass removes the signed-in student from a class. Missing membership is
// treated as already left. The removal is tombstoned so auto-roster batches do
// not pull the student back in on their next visit.
func (s *Store) LeaveClass(ctx context.Context, classID, userID string) error {
	if _, err := s.pool.Exec(ctx, `
		delete from class_members where class_id::text = $1 and user_id::text = $2`,
		classID, userID); err != nil {
		return fmt.Errorf("leave class: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `
		insert into class_member_removals (class_id, user_id)
		select c.id, u.id from classes c, users u
		where c.id::text = $1 and u.id::text = $2
		on conflict (class_id, user_id) do nothing`, classID, userID); err != nil {
		return fmt.Errorf("leave class tombstone: %w", err)
	}
	return nil
}

// AddClassMemberByEmail adds an organization account to a class roster.
func (s *Store) AddClassMemberByEmail(ctx context.Context, classID, orgID, rawEmail, addedBy string) error {
	account, err := s.OrgAccountByEmail(ctx, orgID, rawEmail)
	if err != nil {
		return err
	}
	tag, err := s.pool.Exec(ctx, `
		insert into class_members (class_id, user_id, added_by, joined_via)
		values ($1::uuid, $2::uuid, nullif($3, '')::uuid, 'roster')
		on conflict (class_id, user_id) do nothing`, classID, account.UserID, addedBy)
	if err != nil {
		return fmt.Errorf("add class member: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `
		delete from class_member_removals where class_id::text = $1 and user_id::text = $2`,
		classID, account.UserID); err != nil {
		return fmt.Errorf("add class member tombstone: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrClassMemberTaken
	}
	return nil
}

// RemoveClassMember drops one account from a class roster and tombstones the
// removal so auto-roster does not re-add them later.
func (s *Store) RemoveClassMember(ctx context.Context, classID, userID string) error {
	tag, err := s.pool.Exec(ctx, `
		delete from class_members where class_id::text = $1 and user_id::text = $2`, classID, userID)
	if err != nil {
		return fmt.Errorf("remove class member: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrClassMemberGone
	}
	if _, err := s.pool.Exec(ctx, `
		insert into class_member_removals (class_id, user_id) values ($1::uuid, $2::uuid)
		on conflict (class_id, user_id) do nothing`, classID, userID); err != nil {
		return fmt.Errorf("remove class member tombstone: %w", err)
	}
	return nil
}

// AddClassLab attaches an active lab to a class.
func (s *Store) AddClassLab(ctx context.Context, classID, slug string) error {
	var labID string
	err := s.pool.QueryRow(ctx, `
		select id::text from labs
		where slug = $1 and is_active and not exam_exclusive`, slug).Scan(&labID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrClassLabNotFound
	}
	if err != nil {
		return fmt.Errorf("class lab lookup: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `
		insert into class_labs (class_id, lab_id, position)
		select c.id, l.id,
		       coalesce((select max(cl.position) + 1 from class_labs cl where cl.class_id = c.id), 0)
		from classes c
		join labs l on l.id = $2::uuid
		where c.id = $1::uuid
		on conflict (class_id, lab_id) do nothing`, classID, labID); err != nil {
		return fmt.Errorf("add class lab: %w", err)
	}
	return nil
}

// RemoveClassLab detaches a lab from a class.
func (s *Store) RemoveClassLab(ctx context.Context, classID, slug string) error {
	tag, err := s.pool.Exec(ctx, `
		delete from class_labs cl
		using labs l
		where cl.lab_id = l.id and cl.class_id::text = $1 and l.slug = $2`, classID, slug)
	if err != nil {
		return fmt.Errorf("remove class lab: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrClassLabNotFound
	}
	return nil
}

// bulkAutoRosterClass adds every active account on the class organization's
// domains to the roster, skipping accounts that were explicitly removed.
func (s *Store) bulkAutoRosterClass(ctx context.Context, classID string) error {
	_, err := s.pool.Exec(ctx, `
		insert into class_members (class_id, user_id, added_by, joined_via)
		select c.id, u.id, c.created_by, 'domain'
		from classes c
		join organizations o on o.id = c.organization_id and o.is_active
		join organization_domains od on od.organization_id = c.organization_id
		join users u on u.status = 'active'
			and split_part(lower(u.email_key), '@', 2) = od.domain
		where c.id::text = $1 and c.auto_roster
		  and not exists (
		      select 1 from class_member_removals r
		      where r.class_id = c.id and r.user_id = u.id
		  )
		on conflict (class_id, user_id) do nothing`, classID)
	if err != nil {
		return fmt.Errorf("bulk auto roster: %w", err)
	}
	return nil
}

// syncAutoRosterForUser pulls one account into every active auto-roster batch
// whose organization owns their verified email domain.
func (s *Store) syncAutoRosterForUser(ctx context.Context, userID string) error {
	_, err := s.pool.Exec(ctx, `
		insert into class_members (class_id, user_id, added_by, joined_via)
		select c.id, u.id, c.created_by, 'domain'
		from users u
		join classes c on c.auto_roster
		join organizations o on o.id = c.organization_id and o.is_active
		join organization_domains od on od.organization_id = c.organization_id
			and od.domain = split_part(lower(u.email_key), '@', 2)
		where u.id::text = $1 and u.status = 'active'
		  and not exists (
		      select 1 from class_member_removals r
		      where r.class_id = c.id and r.user_id = u.id
		  )
		on conflict (class_id, user_id) do nothing`, userID)
	if err != nil {
		return fmt.Errorf("sync auto roster: %w", err)
	}
	return nil
}

// CreateClass inserts a class with a fresh join code. Auto-rostered classes
// immediately pull in every active account on the organization's domains.
func (s *Store) CreateClass(ctx context.Context, orgID, createdBy, teacherID, name, description string, autoRoster bool) (ClassSummary, error) {
	var classID string
	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		code, err := generateJoinCode()
		if err != nil {
			return ClassSummary{}, err
		}
		err = s.pool.QueryRow(ctx, `
			insert into classes (organization_id, name, description, join_code, teacher_id, created_by, is_active, auto_roster)
			values ($1::uuid, $2, $3, $4, nullif($5, '')::uuid, nullif($6, '')::uuid, true, $7)
			returning id::text`, orgID, name, description, code, teacherID, createdBy, autoRoster).Scan(&classID)
		if err == nil {
			if autoRoster {
				if err := s.bulkAutoRosterClass(ctx, classID); err != nil {
					return ClassSummary{}, err
				}
			}
			return s.classSummary(ctx, classID)
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			lastErr = err
			continue
		}
		return ClassSummary{}, fmt.Errorf("create class: %w", err)
	}
	return ClassSummary{}, fmt.Errorf("create class: %w", lastErr)
}

// UpdateClass edits a class. The teacher only moves when teacherID is non-nil;
// an empty string clears the assignment. autoRoster is only touched when
// non-nil; turning it on rosters every matching domain account right away.
func (s *Store) UpdateClass(ctx context.Context, classID, name, description string, isActive bool, teacherID *string, autoRoster *bool) (ClassSummary, error) {
	target := ""
	if teacherID != nil {
		target = *teacherID
	}
	rosterOn := false
	if autoRoster != nil {
		rosterOn = *autoRoster
	}
	tag, err := s.pool.Exec(ctx, `
		update classes set
			name = $2, description = $3, is_active = $4,
			teacher_id = case when $5::boolean then nullif($6, '')::uuid else teacher_id end,
			auto_roster = case when $7::boolean then $8::boolean else auto_roster end,
			updated_at = now()
		where id::text = $1`, classID, name, description, isActive, teacherID != nil, target, autoRoster != nil, rosterOn)
	if err != nil {
		return ClassSummary{}, fmt.Errorf("update class: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ClassSummary{}, ErrClassNotFound
	}
	if autoRoster != nil && *autoRoster {
		if err := s.bulkAutoRosterClass(ctx, classID); err != nil {
			return ClassSummary{}, err
		}
	}
	return s.classSummary(ctx, classID)
}

// DeleteClass removes a class and its roster and lab links.
func (s *Store) DeleteClass(ctx context.Context, classID string) error {
	tag, err := s.pool.Exec(ctx, `delete from classes where id::text = $1`, classID)
	if err != nil {
		return fmt.Errorf("delete class: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrClassNotFound
	}
	return nil
}

// RotateJoinCode replaces a class join code so old codes stop working.
func (s *Store) RotateJoinCode(ctx context.Context, classID string) (ClassSummary, error) {
	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		code, err := generateJoinCode()
		if err != nil {
			return ClassSummary{}, err
		}
		tag, err := s.pool.Exec(ctx, `
			update classes set join_code = $2, updated_at = now()
			where id::text = $1`, classID, code)
		if err == nil {
			if tag.RowsAffected() == 0 {
				return ClassSummary{}, ErrClassNotFound
			}
			return s.classSummary(ctx, classID)
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			lastErr = err
			continue
		}
		return ClassSummary{}, fmt.Errorf("rotate join code: %w", err)
	}
	return ClassSummary{}, fmt.Errorf("rotate join code: %w", lastErr)
}

// ClassDetail returns roster progress, per-lab completion and recent solves.
func (s *Store) ClassDetail(ctx context.Context, classID string) (ClassDetail, error) {
	summary, err := s.classSummary(ctx, classID)
	if err != nil {
		return ClassDetail{}, err
	}
	out := ClassDetail{
		Class:             summary,
		Students:          []ClassStudentRow{},
		Labs:              []ClassLabRow{},
		Activity:          []ClassActivityRow{},
		DifficultyProfile: []ClassProfileBucket{},
		CategoryProfile:   []ClassProfileBucket{},
	}

	studentRows, err := s.pool.Query(ctx, `
		select u.id::text, u.email, u.handle, cm.joined_via, cm.joined_at,
		       coalesce(prog.solved, 0), prog.last_solved, coalesce(prog.xp, 0)
		from class_members cm
		join users u on u.id = cm.user_id and u.status = 'active'
		left join lateral (
			select count(*)::int as solved, max(s.solved_at) as last_solved,
			       coalesce(sum(s.points), 0)::int as xp
			from class_labs cl
			join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
			join solves s on s.lab_id = cl.lab_id and s.client_id = u.client_id
			where cl.class_id = cm.class_id
		) prog on true
		where cm.class_id::text = $1
		order by u.handle`, classID)
	if err != nil {
		return ClassDetail{}, fmt.Errorf("class students: %w", err)
	}
	for studentRows.Next() {
		var row ClassStudentRow
		if err := studentRows.Scan(&row.UserID, &row.Email, &row.Handle, &row.JoinedVia,
			&row.JoinedAt, &row.Solved, &row.LastSolvedAt, &row.XP); err != nil {
			studentRows.Close()
			return ClassDetail{}, fmt.Errorf("scan class student: %w", err)
		}
		row.Total = summary.LabCount
		row.Completion = completionPercent(row.Solved, row.Total)
		out.Students = append(out.Students, row)
	}
	if err := studentRows.Err(); err != nil {
		studentRows.Close()
		return ClassDetail{}, err
	}
	studentRows.Close()

	labRows, err := s.pool.Query(ctx, `
		select l.slug, l.title, l.difficulty, l.category, l.lab_type, l.points,
		       (select count(distinct cm.user_id)::int
		        from class_members cm
		        join users u on u.id = cm.user_id and u.status = 'active'
		        join solves s on s.client_id = u.client_id and s.lab_id = l.id
		        where cm.class_id = cl.class_id)
		from class_labs cl
		join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
		where cl.class_id::text = $1
		order by cl.position, cl.created_at, l.title`, classID)
	if err != nil {
		return ClassDetail{}, fmt.Errorf("class labs: %w", err)
	}
	for labRows.Next() {
		var row ClassLabRow
		if err := labRows.Scan(&row.Slug, &row.Title, &row.Difficulty, &row.Category,
			&row.LabType, &row.Points, &row.SolvedBy); err != nil {
			labRows.Close()
			return ClassDetail{}, fmt.Errorf("scan class lab: %w", err)
		}
		row.Members = summary.MemberCount
		row.Completion = completionPercent(row.SolvedBy, row.Members)
		out.Labs = append(out.Labs, row)
	}
	if err := labRows.Err(); err != nil {
		labRows.Close()
		return ClassDetail{}, err
	}
	labRows.Close()

	activityRows, err := s.pool.Query(ctx, `
		select u.handle, l.slug, l.title, s.points, s.solved_at
		from class_members cm
		join users u on u.id = cm.user_id and u.status = 'active'
		join class_labs cl on cl.class_id = cm.class_id
		join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
		join solves s on s.client_id = u.client_id and s.lab_id = cl.lab_id
		where cm.class_id::text = $1
		order by s.solved_at desc
		limit 15`, classID)
	if err != nil {
		return ClassDetail{}, fmt.Errorf("class activity: %w", err)
	}
	defer activityRows.Close()
	for activityRows.Next() {
		var row ClassActivityRow
		if err := activityRows.Scan(&row.Handle, &row.LabSlug, &row.LabTitle,
			&row.Points, &row.SolvedAt); err != nil {
			return ClassDetail{}, fmt.Errorf("scan class activity: %w", err)
		}
		out.Activity = append(out.Activity, row)
	}
	if err := activityRows.Err(); err != nil {
		return ClassDetail{}, err
	}

	out.DifficultyProfile, out.CategoryProfile = buildClassProfiles(out.Labs)

	today := time.Now().UTC()
	startDay := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, -6)
	dayRows, err := s.pool.Query(ctx, `
		select to_char(s.solved_at at time zone 'UTC', 'YYYY-MM-DD'), l.difficulty, count(*)::int
		from class_members cm
		join users u on u.id = cm.user_id and u.status = 'active'
		join class_labs cl on cl.class_id = cm.class_id
		join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
		join solves s on s.client_id = u.client_id and s.lab_id = cl.lab_id
		where cm.class_id::text = $1 and s.solved_at >= $2
		group by 1, 2`, classID, startDay)
	if err != nil {
		return ClassDetail{}, fmt.Errorf("class daily activity: %w", err)
	}
	defer dayRows.Close()
	daily := make([]classDayCount, 0, 16)
	for dayRows.Next() {
		var row classDayCount
		if err := dayRows.Scan(&row.Day, &row.Difficulty, &row.Count); err != nil {
			return ClassDetail{}, fmt.Errorf("scan class daily activity: %w", err)
		}
		daily = append(daily, row)
	}
	if err := dayRows.Err(); err != nil {
		return ClassDetail{}, err
	}
	out.Daily = buildClassDaily(today, daily)
	return out, nil
}

type classDayCount struct {
	Day        string
	Difficulty string
	Count      int
}

var difficultyOrder = []string{"easy", "medium", "hard"}

func difficultyRank(key string) int {
	for i, d := range difficultyOrder {
		if d == key {
			return i
		}
	}
	return len(difficultyOrder)
}

// buildClassProfiles groups per-lab progress into difficulty and category
// buckets. Possible solves are members times labs; solved is the sum of
// members who validated each lab.
func buildClassProfiles(labs []ClassLabRow) (difficulty []ClassProfileBucket, category []ClassProfileBucket) {
	diffBuckets := map[string]*ClassProfileBucket{}
	catBuckets := map[string]*ClassProfileBucket{}
	add := func(m map[string]*ClassProfileBucket, key string, lab ClassLabRow) {
		b, ok := m[key]
		if !ok {
			b = &ClassProfileBucket{Key: key}
			m[key] = b
		}
		b.Labs++
		b.Solved += lab.SolvedBy
		b.Possible += lab.Members
	}
	for _, lab := range labs {
		d := strings.ToLower(strings.TrimSpace(lab.Difficulty))
		if d == "" {
			d = "unknown"
		}
		add(diffBuckets, d, lab)
		c := strings.TrimSpace(lab.Category)
		if c == "" {
			c = "Other"
		}
		add(catBuckets, c, lab)
	}
	collect := func(m map[string]*ClassProfileBucket, less func(a, b string) bool) []ClassProfileBucket {
		out := make([]ClassProfileBucket, 0, len(m))
		for _, b := range m {
			b.Completion = completionPercent(b.Solved, b.Possible)
			out = append(out, *b)
		}
		sort.Slice(out, func(i, j int) bool { return less(out[i].Key, out[j].Key) })
		return out
	}
	difficulty = collect(diffBuckets, func(a, b string) bool {
		ra, rb := difficultyRank(a), difficultyRank(b)
		if ra != rb {
			return ra < rb
		}
		return a < b
	})
	category = collect(catBuckets, func(a, b string) bool {
		return strings.ToLower(a) < strings.ToLower(b)
	})
	return difficulty, category
}

// buildClassDaily fills the seven UTC days ending at today with validated solve
// counts, split by difficulty.
func buildClassDaily(today time.Time, rows []classDayCount) []ClassDayActivity {
	day := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, -6)
	out := make([]ClassDayActivity, 7)
	index := make(map[string]int, 7)
	for i := range out {
		key := day.AddDate(0, 0, i).Format("2006-01-02")
		out[i] = ClassDayActivity{Date: key}
		index[key] = i
	}
	for _, row := range rows {
		i, ok := index[row.Day]
		if !ok || row.Count <= 0 {
			continue
		}
		out[i].Total += row.Count
		switch strings.ToLower(strings.TrimSpace(row.Difficulty)) {
		case "easy":
			out[i].Easy += row.Count
		case "medium":
			out[i].Medium += row.Count
		case "hard":
			out[i].Hard += row.Count
		}
	}
	return out
}

// ClassLeaderboard ranks members across every class the signed-in account can
// see. Points and contribution come straight from solves on the labs attached
// to those classes. An orgKind ("company" or "university") limits the ranking
// to batches owned by organizations of that kind; an orgSlug narrows it to one
// allotted organization and rejects organizations outside the account's access.
func (s *Store) ClassLeaderboard(ctx context.Context, userID string, platformAdmin bool, orgKind, orgSlug string) (ClassLeaderboard, error) {
	scope := "none"
	orgName := ""
	var ids []string
	var err error

	if orgSlug != "" {
		selected, err := s.activeOrgBySlug(ctx, orgSlug)
		if err != nil {
			return ClassLeaderboard{}, err
		}
		if selected == nil || (orgKind != "" && selected.Kind != orgKind) {
			return ClassLeaderboard{}, ErrOrgNotFound
		}
		role, err := s.orgAccessRole(ctx, selected.ID, userID, platformAdmin)
		if err != nil {
			return ClassLeaderboard{}, err
		}
		if role == "" {
			return ClassLeaderboard{}, ErrOrgForbidden
		}
		orgName = selected.Name
		switch role {
		case "admin", "platform":
			scope = "org"
			ids, err = s.leaderboardClassIDs(ctx, `
				select c.id::text from classes c
				join organizations o on o.id = c.organization_id and o.is_active
				where c.organization_id::text = $1`, selected.ID)
		case "teacher":
			scope = "classes"
			ids, err = s.leaderboardClassIDs(ctx, `
				select c.id::text from classes c
				join organizations o on o.id = c.organization_id and o.is_active
				where c.organization_id::text = $1 and c.teacher_id::text = $2`, selected.ID, userID)
		default:
			scope = "enrolled"
			ids, err = s.leaderboardClassIDs(ctx, `
				select cm.class_id::text from class_members cm
				join classes c on c.id = cm.class_id
				join organizations o on o.id = c.organization_id and o.is_active
				where cm.user_id::text = $1 and c.organization_id::text = $2`, userID, selected.ID)
		}
		if err != nil {
			return ClassLeaderboard{}, err
		}
		return s.classLeaderboardFor(ctx, scope, orgName, userID, ids)
	}

	staff, err := s.StaffByUser(ctx, userID)
	if err != nil {
		return ClassLeaderboard{}, err
	}
	switch {
	case staff != nil && staff.Role == "admin":
		scope, orgName = "org", staff.OrgName
		ids, err = s.leaderboardClassIDs(ctx, `
			select c.id::text from classes c
			join organizations o on o.id = c.organization_id and o.is_active
			where c.organization_id::text = $1 and ($2 = '' or o.kind = $2)`, staff.OrgID, orgKind)
	case staff != nil:
		scope, orgName = "classes", staff.OrgName
		ids, err = s.leaderboardClassIDs(ctx, `
			select c.id::text from classes c
			join organizations o on o.id = c.organization_id and o.is_active
			where c.organization_id::text = $1 and c.teacher_id::text = $2 and ($3 = '' or o.kind = $3)`, staff.OrgID, userID, orgKind)
	case platformAdmin:
		scope = "platform"
		ids, err = s.leaderboardClassIDs(ctx, `
			select c.id::text from classes c
			join organizations o on o.id = c.organization_id and o.is_active
			where ($1 = '' or o.kind = $1)`, orgKind)
	default:
		scope = "enrolled"
		ids, err = s.leaderboardClassIDs(ctx, `
			select cm.class_id::text from class_members cm
			join classes c on c.id = cm.class_id
			join organizations o on o.id = c.organization_id and o.is_active
			where cm.user_id::text = $1 and ($2 = '' or o.kind = $2)`, userID, orgKind)
	}
	if err != nil {
		return ClassLeaderboard{}, err
	}
	return s.classLeaderboardFor(ctx, scope, orgName, userID, ids)
}

func (s *Store) classLeaderboardFor(ctx context.Context, scope, orgName, userID string, ids []string) (ClassLeaderboard, error) {
	if len(ids) == 0 {
		if scope == "enrolled" {
			scope = "none"
		}
		return buildClassLeaderboard(scope, orgName, userID, nil), nil
	}

	rows, err := s.pool.Query(ctx, `
		with scope_classes as (
			select c.id from classes c where c.id::text = any($1::text[])
		),
		members as (
			select distinct cm.user_id
			from class_members cm
			join scope_classes sc on sc.id = cm.class_id
			join users u on u.id = cm.user_id and u.status = 'active'
		),
		member_labs as (
			select cm.user_id, l.id as lab_id
			from class_members cm
			join scope_classes sc on sc.id = cm.class_id
			join class_labs cl on cl.class_id = cm.class_id
			join labs l on l.id = cl.lab_id and l.is_active and not l.exam_exclusive
			group by cm.user_id, l.id
		),
		progress as (
			select m.user_id,
			       count(ml.lab_id)::int as total,
			       count(s.lab_id)::int as solved,
			       coalesce(sum(s.points), 0)::int as points,
			       max(s.solved_at) as last_solved
			from members m
			join users u on u.id = m.user_id
			left join member_labs ml on ml.user_id = m.user_id
			left join solves s on s.lab_id = ml.lab_id and s.client_id = u.client_id
			group by m.user_id
		)
		select u.id::text, u.handle, p.points, p.solved, p.total, p.last_solved
		from progress p
		join users u on u.id = p.user_id
		order by p.points desc, p.solved desc, u.handle asc
		limit 500`, ids)
	if err != nil {
		return ClassLeaderboard{}, fmt.Errorf("class leaderboard: %w", err)
	}
	defer rows.Close()

	entries := make([]leaderboardEntry, 0, 32)
	for rows.Next() {
		var e leaderboardEntry
		if err := rows.Scan(&e.userID, &e.handle, &e.points, &e.solved, &e.total, &e.lastSolved); err != nil {
			return ClassLeaderboard{}, fmt.Errorf("scan leaderboard row: %w", err)
		}
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return ClassLeaderboard{}, err
	}
	return buildClassLeaderboard(scope, orgName, userID, entries), nil
}

func (s *Store) leaderboardClassIDs(ctx context.Context, query string, args ...any) ([]string, error) {
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("leaderboard classes: %w", err)
	}
	defer rows.Close()

	ids := make([]string, 0, 8)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan leaderboard class: %w", err)
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
