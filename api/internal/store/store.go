package store

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound      = errors.New("not found")
	ErrSlugTaken     = errors.New("slug already exists")
	ErrFlagRequired  = errors.New("challenge flag required")
	ErrFlagsRequired = errors.New("user and root flags required")
	ErrFlagsMissing  = errors.New("lab flags not configured")
	ErrUserFlagFirst = errors.New("user flag required first")
	ErrInvalidStage  = errors.New("invalid flag stage")
	ErrInvalidTrack  = errors.New("unknown track")
	ErrDomainTaken   = errors.New("email domain already registered")
	// ErrFreeMailDomain blocks public webmail domains from organization enrollment.
	ErrFreeMailDomain = errors.New("public email domain cannot be enrolled")
	// ErrApplicationHandled guards converting seat applications twice.
	ErrApplicationHandled = errors.New("application already handled")
	// ErrSessionNotRunning means the lab is runnable but the caller has no
	// live session, so there is no proof hash to compare against.
	ErrSessionNotRunning = errors.New("lab session is not running")
)

// Store owns every database query used by the API.
type Store struct {
	pool *pgxpool.Pool

	// lastReceiptPurge is a unix-nano timestamp that throttles receipt purges
	// triggered by ordinary reads. Startup and the admin purge endpoint call the
	// sweep directly and ignore this guard.
	lastReceiptPurge atomic.Int64

	// lastUpgradePurge is the same throttle for plan-upgrade screenshots.
	lastUpgradePurge atomic.Int64

	// lastExamPurge throttles report/receipt retention sweeps triggered by
	// ordinary exam reads.
	lastExamPurge atomic.Int64

	// lastHuntPurge throttles hunt-seat receipt retention sweeps.
	lastHuntPurge atomic.Int64
}

func New(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

func (s *Store) Ping(ctx context.Context) error {
	return s.pool.Ping(ctx)
}

type scanner interface {
	Scan(dest ...any) error
}

const labColumns = `
    l.id, l.slug, l.title, l.tagline, l.description, l.narrative, l.objective, coalesce(l.thumbnail_url, ''),
    l.lab_type, l.difficulty,
    l.os, l.category, l.points, l.rating::float8,
    (select count(*)::int from lab_ratings lr where lr.lab_id = l.id),
    l.solves_count, l.likes,
    coalesce(l.badge, ''), l.release_date::text, l.release_at, l.featured, l.is_demo, l.public_open,
    coalesce(l.access_tier, 'free'),
    coalesce(l.download_url, ''), coalesce(l.download_format, ''),
    coalesce(l.download_size_mb, 0), coalesce(l.download_sha256, ''),
    coalesce(l.download_key, ''),
    coalesce(l.hosted_url, ''), coalesce(l.hosted_provider, ''),
    coalesce(l.runtime_image, ''),
    (l.flag_sha256 is not null),
    (l.user_flag_sha256 is not null and l.root_flag_sha256 is not null),
    (select count(*)::int from lab_hints h where h.lab_id = l.id),
    l.exam_exclusive`

func scanLab(row scanner, extra ...any) (Lab, error) {
	var l Lab
	dest := []any{
		&l.ID, &l.Slug, &l.Title, &l.Tagline, &l.Description, &l.Narrative, &l.Objective, &l.Thumbnail,
		&l.LabType, &l.Difficulty,
		&l.OS, &l.Category, &l.Points, &l.Rating, &l.RatingCount, &l.Solves,
		&l.Likes, &l.Badge, &l.ReleaseDate, &l.ReleaseAt, &l.Featured, &l.IsDemo, &l.PublicOpen,
		&l.AccessTier,
		&l.dlURL, &l.dlFormat, &l.dlSizeMB, &l.dlSHA,
		&l.dlKey,
		&l.hostedURL, &l.hostedProvider, &l.runtimeImage, &l.hasFlag, &l.flagsReady, &l.hintCount, &l.examExclusive,
	}
	dest = append(dest, extra...)
	err := row.Scan(dest...)
	if err != nil {
		return Lab{}, err
	}
	l.derive()
	return l, nil
}

// LabFilter is the validated input for ListLabs.
type LabFilter struct {
	Type       string
	Difficulty string
	OS         string
	Category   string
	Query      string
	Track      string
	// Month filters by UTC calendar month in "YYYY-MM" form.
	Month    string
	Sort     string
	Limit    int
	Offset   int
	ClientID string
	// Admin widens visibility to entries reserved for the operator. Admin-only
	// labs never surface to ordinary viewers even after their release time.
	Admin bool
}

func (s *Store) ListLabs(ctx context.Context, f LabFilter) ([]Lab, int, error) {
	where := []string{"l.is_active", "not l.exam_exclusive"}
	if f.Admin {
		where = append(where, "(l.admin_only or l.release_at <= now() or l.public_open)")
	} else {
		where = append(where, "not l.admin_only", "(l.release_at <= now() or l.public_open)")
	}
	args := make([]any, 0, 8)

	if f.Type != "" {
		args = append(args, f.Type)
		where = append(where, fmt.Sprintf("l.lab_type = $%d", len(args)))
	}
	if f.Difficulty != "" {
		args = append(args, f.Difficulty)
		where = append(where, fmt.Sprintf("l.difficulty = $%d", len(args)))
	}
	if f.OS != "" {
		args = append(args, f.OS)
		where = append(where, fmt.Sprintf("l.os = $%d", len(args)))
	}
	if f.Category != "" {
		args = append(args, f.Category)
		where = append(where, fmt.Sprintf("lower(l.category) = lower($%d)", len(args)))
	}
	if f.Month != "" {
		args = append(args, f.Month+"-01")
		where = append(where, fmt.Sprintf(
			"l.release_at >= $%d::date and l.release_at < $%d::date + interval '1 month'",
			len(args), len(args),
		))
	}
	if f.Query != "" {
		args = append(args, "%"+f.Query+"%")
		n := len(args)
		where = append(where, fmt.Sprintf(
			"(l.title ilike $%d or l.tagline ilike $%d or l.category ilike $%d or l.os ilike $%d)",
			n, n, n, n,
		))
	}
	if f.Track != "" {
		args = append(args, f.Track)
		where = append(where, fmt.Sprintf(
			"exists (select 1 from track_labs tl join tracks t on t.id = tl.track_id where tl.lab_id = l.id and t.slug = $%d)",
			len(args),
		))
	}

	whereSQL := strings.Join(where, " and ")

	order := "l.featured desc, l.release_date desc, l.title asc"
	switch f.Sort {
	case "points":
		order = "l.points desc, l.release_date desc"
	case "rating":
		order = "l.rating desc, l.solves_count desc"
	case "az":
		order = "l.title asc"
	case "newest", "":
		order = "l.featured desc, l.release_date desc, l.title asc"
	}

	args = append(args, f.Limit, f.Offset)
	query := "select " + labColumns + ", count(*) over()::int as total_rows from labs l " +
		"where " + whereSQL +
		fmt.Sprintf(" order by %s limit $%d offset $%d", order, len(args)-1, len(args))

	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, 0, fmt.Errorf("list labs: %w", err)
	}
	defer rows.Close()

	total := 0
	labs := make([]Lab, 0, f.Limit)
	for rows.Next() {
		lab, err := scanLab(rows, &total)
		if err != nil {
			return nil, 0, fmt.Errorf("scan lab: %w", err)
		}
		labs = append(labs, lab)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate labs: %w", err)
	}

	if f.ClientID != "" {
		solved, err := s.solvedSlugs(ctx, f.ClientID)
		if err != nil {
			return nil, 0, err
		}
		for i := range labs {
			labs[i].Solved = solved[labs[i].Slug]
		}
	}

	return labs, total, nil
}

// GetLab loads the lab, its hints, its tracks and the caller's solve state in a
// single round trip. Every query to Postgres costs a network hop (and can wake a
// suspended compute), so keeping this to one statement matters for latency.
//
// admin widens the visibility filter for the operator: an admin can open an
// admin-only lab that ordinary viewers never see.
func (s *Store) GetLab(ctx context.Context, slug, clientID string, admin bool) (Lab, error) {
	visibility := "l.is_active and not l.exam_exclusive and not l.admin_only and (l.release_at <= now() or l.public_open)"
	if admin {
		visibility = "l.is_active and not l.exam_exclusive and (l.admin_only or l.release_at <= now() or l.public_open)"
	}

	row := s.pool.QueryRow(ctx, `
		select `+labColumns+`,
			coalesce((
				select json_agg(json_build_object('position', h.position, 'body', h.body) order by h.position)
				from lab_hints h where h.lab_id = l.id
			), '[]'::json),
			coalesce((
				select json_agg(json_build_object('slug', t.slug, 'title', t.title) order by t.sort_order)
				from track_labs tl join tracks t on t.id = tl.track_id
				where tl.lab_id = l.id
			), '[]'::json),
			exists(select 1 from lab_stages st where st.client_id = $2 and st.lab_id = l.id and st.stage = 'user'),
			exists(select 1 from lab_stages st where st.client_id = $2 and st.lab_id = l.id and st.stage = 'root'),
			exists(select 1 from solves s where s.client_id = $2 and s.lab_id = l.id),
			coalesce((select r.stars from lab_ratings r where r.client_id = $2 and r.lab_id = l.id), 0)
		from labs l
		where l.slug = $1 and `+visibility, slug, clientID)

	var hintsJSON, tracksJSON []byte
	var userSolved, rootSolved, solved bool
	var myRating int
	lab, err := scanLab(row, &hintsJSON, &tracksJSON, &userSolved, &rootSolved, &solved, &myRating)
	if errors.Is(err, pgx.ErrNoRows) {
		return Lab{}, ErrNotFound
	}
	if err != nil {
		return Lab{}, fmt.Errorf("get lab: %w", err)
	}

	if err := json.Unmarshal(hintsJSON, &lab.Hints); err != nil {
		return Lab{}, fmt.Errorf("lab hints: %w", err)
	}
	if err := json.Unmarshal(tracksJSON, &lab.Tracks); err != nil {
		return Lab{}, fmt.Errorf("lab tracks: %w", err)
	}
	lab.Solved = solved
	lab.UserSolved = userSolved
	lab.RootSolved = rootSolved
	lab.MyRating = myRating

	return lab, nil
}

// Stats counts the catalogue with the same visibility rules as ListLabs, so
// an admin's tab totals and result totals never disagree.
func (s *Store) Stats(ctx context.Context, admin bool) (Stats, error) {
	visibility := "not admin_only and not exam_exclusive and (release_at <= now() or public_open)"
	if admin {
		visibility = "not exam_exclusive and (admin_only or release_at <= now() or public_open)"
	}
	var st Stats
	err := s.pool.QueryRow(ctx, `
		select
			count(*)::int,
			count(*) filter (where lab_type = 'download')::int,
			count(*) filter (where lab_type = 'hosted')::int,
			count(*) filter (where lab_type = 'challenge')::int,
			coalesce(sum(points), 0)::int
		from labs where is_active and `+visibility,
	).Scan(&st.Total, &st.Downloads, &st.Hosted, &st.Challenges, &st.PointsAvailable)
	if err != nil {
		return Stats{}, fmt.Errorf("stats: %w", err)
	}
	return st, nil
}

func (s *Store) Tracks(ctx context.Context, clientID string) ([]Track, error) {
	rows, err := s.pool.Query(ctx, `
		select slug, title, tagline, description, difficulty, image, icon, accent
		from tracks order by sort_order`)
	if err != nil {
		return nil, fmt.Errorf("tracks: %w", err)
	}
	defer rows.Close()

	tracks := make([]Track, 0, 8)
	index := make(map[string]int, 8)
	for rows.Next() {
		var t Track
		if err := rows.Scan(&t.Slug, &t.Title, &t.Tagline, &t.Description,
			&t.Difficulty, &t.Image, &t.Icon, &t.Accent); err != nil {
			return nil, fmt.Errorf("scan track: %w", err)
		}
		t.Labs = []TrackLab{}
		index[t.Slug] = len(tracks)
		tracks = append(tracks, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	solved := map[string]bool{}
	if clientID != "" {
		solved, err = s.solvedSlugs(ctx, clientID)
		if err != nil {
			return nil, err
		}
	}

	memberRows, err := s.pool.Query(ctx, `
		select t.slug, l.slug, l.title, l.difficulty, l.lab_type, l.points
		from track_labs tl
		join tracks t on t.id = tl.track_id
		join labs l on l.id = tl.lab_id
		where l.is_active and not l.admin_only and not l.exam_exclusive and (l.release_at <= now() or l.public_open)
		order by t.sort_order, tl.position`)
	if err != nil {
		return nil, fmt.Errorf("track labs: %w", err)
	}
	defer memberRows.Close()

	for memberRows.Next() {
		var trackSlug string
		var lab TrackLab
		if err := memberRows.Scan(&trackSlug, &lab.Slug, &lab.Title,
			&lab.Difficulty, &lab.LabType, &lab.Points); err != nil {
			return nil, fmt.Errorf("scan track lab: %w", err)
		}
		lab.Solved = solved[lab.Slug]
		if i, ok := index[trackSlug]; ok {
			tracks[i].Labs = append(tracks[i].Labs, lab)
			tracks[i].LabCount++
			if lab.Solved {
				tracks[i].SolvedCount++
			}
		}
	}
	if err := memberRows.Err(); err != nil {
		return nil, err
	}

	social, err := s.collectionSocialBySlug(ctx, TrackCollection, clientID)
	if err != nil {
		return nil, err
	}
	for i := range tracks {
		stat := social[tracks[i].Slug]
		tracks[i].Likes = stat.likes
		tracks[i].Liked = stat.liked
		tracks[i].Enrolled = stat.enrolled
	}
	return tracks, nil
}

// Paths returns the curated learning paths with their ordered lab membership.
func (s *Store) Paths(ctx context.Context, clientID string) ([]LabPath, error) {
	rows, err := s.pool.Query(ctx, `
		select slug, title, tagline, description, difficulty, image, icon, accent
		from lab_paths order by sort_order, title`)
	if err != nil {
		return nil, fmt.Errorf("paths: %w", err)
	}
	defer rows.Close()

	paths := make([]LabPath, 0, 4)
	index := make(map[string]int, 4)
	for rows.Next() {
		var p LabPath
		if err := rows.Scan(&p.Slug, &p.Title, &p.Tagline, &p.Description,
			&p.Difficulty, &p.Image, &p.Icon, &p.Accent); err != nil {
			return nil, fmt.Errorf("scan path: %w", err)
		}
		p.Labs = []LabPathLab{}
		index[p.Slug] = len(paths)
		paths = append(paths, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	solved := map[string]bool{}
	if clientID != "" {
		solved, err = s.solvedSlugs(ctx, clientID)
		if err != nil {
			return nil, err
		}
	}

	memberRows, err := s.pool.Query(ctx, `
		select p.slug, l.slug, l.title, l.difficulty, l.category, l.lab_type, l.points
		from lab_path_labs pl
		join lab_paths p on p.id = pl.path_id
		join labs l on l.id = pl.lab_id
		where l.is_active and not l.admin_only and not l.exam_exclusive and (l.release_at <= now() or l.public_open)
		order by p.sort_order, pl.position`)
	if err != nil {
		return nil, fmt.Errorf("path labs: %w", err)
	}
	defer memberRows.Close()

	for memberRows.Next() {
		var pathSlug string
		var lab LabPathLab
		if err := memberRows.Scan(&pathSlug, &lab.Slug, &lab.Title,
			&lab.Difficulty, &lab.Category, &lab.LabType, &lab.Points); err != nil {
			return nil, fmt.Errorf("scan path lab: %w", err)
		}
		lab.Solved = solved[lab.Slug]
		if i, ok := index[pathSlug]; ok {
			paths[i].Labs = append(paths[i].Labs, lab)
			paths[i].LabCount++
			if lab.Solved {
				paths[i].SolvedCount++
			}
		}
	}
	if err := memberRows.Err(); err != nil {
		return nil, err
	}

	social, err := s.collectionSocialBySlug(ctx, PathCollection, clientID)
	if err != nil {
		return nil, err
	}
	for i := range paths {
		stat := social[paths[i].Slug]
		paths[i].Likes = stat.likes
		paths[i].Liked = stat.liked
		paths[i].Enrolled = stat.enrolled
	}
	return paths, nil
}

func (s *Store) Profile(ctx context.Context, clientID string) (Profile, error) {
	rows, err := s.pool.Query(ctx, `
		select l.slug, l.title, l.lab_type, coalesce(l.thumbnail_url, ''), s.points, s.solved_at
		from solves s
		join labs l on l.id = s.lab_id
		where s.client_id = $1
		order by s.solved_at desc`, clientID)
	if err != nil {
		return Profile{}, fmt.Errorf("profile solves: %w", err)
	}
	defer rows.Close()

	p := Profile{
		ClientID:   clientID,
		Handle:     handleFor(clientID),
		SolvedLabs: []Solve{},
	}
	times := make([]time.Time, 0, 8)
	for rows.Next() {
		var sv Solve
		if err := rows.Scan(&sv.Slug, &sv.Title, &sv.LabType, &sv.Thumbnail, &sv.Points, &sv.SolvedAt); err != nil {
			return Profile{}, fmt.Errorf("scan solve: %w", err)
		}
		p.XP += sv.Points
		p.Solves++
		p.SolvedLabs = append(p.SolvedLabs, sv)
		times = append(times, sv.SolvedAt)
		switch sv.LabType {
		case "download":
			p.Downloads++
		case "hosted":
			p.Hosted++
		case "challenge":
			p.Challenge++
		}
	}
	if err := rows.Err(); err != nil {
		return Profile{}, err
	}

	p.Level, p.Rank, p.RankGrade, p.XPIntoLevel, p.XPForNext = levelForXP(p.XP)
	p.RankLabel = rankLabel(p.Rank, p.RankGrade)
	p.LevelStart = p.XP - p.XPIntoLevel
	p.LevelEnd = p.LevelStart + p.XPForNext
	p.StreakWeeks = streakWeeks(times)

	// Insignia artwork is optional and admin-managed; an empty value tells the
	// client to draw the default stamp for this rank.
	icons, err := s.rankIconMap(ctx)
	if err != nil {
		return Profile{}, err
	}
	p.RankIcon = icons[p.Rank]

	// Elite operators are shown with their position on the real-account board.
	// Only signed-in accounts are ranked, so anonymous profiles never carry one.
	if p.Rank == "Elite" {
		position, err := s.globalPosition(ctx, clientID)
		if err != nil {
			return Profile{}, err
		}
		p.RankPosition = position
	}

	// Affiliation is derived from the account email domain, so it follows
	// university and company seat enrollments with no extra bookkeeping.
	org, err := s.OrganizationForClient(ctx, clientID)
	if err != nil {
		return Profile{}, err
	}
	p.Organization = org
	return p, nil
}

// globalPosition returns the one-based position of a signed-in account on the
// board, counting active accounts with more XP. Ties share a position. It
// returns 0 when clientID does not belong to an account.
func (s *Store) globalPosition(ctx context.Context, clientID string) (int, error) {
	var position int
	err := s.pool.QueryRow(ctx, `
		with totals as (
			select u.client_id, coalesce(sum(s.points), 0)::int as xp
			from users u
			left join solves s on s.client_id = u.client_id
			where u.status = 'active'
			group by u.client_id
		)
		select (select count(*)::int + 1 from totals o, totals m
		        where m.client_id = $1 and o.xp > m.xp)
		from totals mine
		where mine.client_id = $1`, clientID).Scan(&position)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("global position: %w", err)
	}
	return position, nil
}

// Leaderboard ranks real accounts by the XP their solves earned. The seeded
// demo operators are gone; anonymous browsers only keep local progress until
// they register or sign in, when that progress is merged into the account.
// The same payload carries the university-student and country boards.
func (s *Store) Leaderboard(ctx context.Context, clientID string) (Leaderboard, error) {
	icons, err := s.rankIconMap(ctx)
	if err != nil {
		return Leaderboard{}, err
	}

	rows, err := s.pool.Query(ctx, `
		with totals as (
			select u.client_id, u.handle, coalesce(u.country, '') as country,
			       coalesce(sum(s.points), 0)::int as xp
			from users u
			left join solves s on s.client_id = u.client_id
			where u.status = 'active'
			group by u.client_id, u.handle, u.country
		), ranked as (
			select t.client_id, t.handle, t.country, t.xp,
			       row_number() over (order by t.xp desc, t.handle asc, t.client_id asc) as position
			from totals t
		)
		select position, handle, country, xp, client_id = $1
		from ranked
		where position <= 8 or client_id = $1
		order by position`, clientID)
	if err != nil {
		return Leaderboard{}, fmt.Errorf("leaderboard: %w", err)
	}
	defer rows.Close()

	lb := Leaderboard{
		Leaders:      make([]LeaderRow, 0, 8),
		Universities: make([]UniversityBoardRow, 0, 8),
		Countries:    make([]CountryBoardRow, 0, 8),
	}
	for rows.Next() {
		var row LeaderRow
		if err := rows.Scan(&row.Rank, &row.Handle, &row.Country, &row.XP, &row.You); err != nil {
			return Leaderboard{}, fmt.Errorf("scan leader: %w", err)
		}
		row.Level, row.RankName, row.RankGrade, _, _ = levelForXP(row.XP)
		row.RankLabel = rankLabel(row.RankName, row.RankGrade)
		row.RankIcon = icons[row.RankName]
		if row.Rank <= 8 {
			lb.Leaders = append(lb.Leaders, row)
		}
		if row.You {
			lb.You = &LeaderYou{
				Handle: row.Handle, Country: row.Country, XP: row.XP, Rank: row.Rank, Level: row.Level,
				RankName: row.RankName, RankGrade: row.RankGrade, RankLabel: row.RankLabel,
				RankIcon: row.RankIcon,
			}
		}
	}
	if err := rows.Err(); err != nil {
		return Leaderboard{}, err
	}
	rows.Close()

	if err := s.universityBoard(ctx, clientID, &lb); err != nil {
		return Leaderboard{}, err
	}
	if err := s.countryBoard(ctx, clientID, &lb); err != nil {
		return Leaderboard{}, err
	}
	return lb, nil
}

// universityBoard ranks listed universities by the combined XP of active
// accounts on their enrolled domains.
func (s *Store) universityBoard(ctx context.Context, clientID string, lb *Leaderboard) error {
	rows, err := s.pool.Query(ctx, `
		with member_xp as (
			select o.id as org_id, o.slug, o.name, o.country, u.client_id,
			       coalesce(sum(s.points), 0)::int as xp
			from organizations o
			left join organization_domains od on od.organization_id = o.id
			left join users u on u.status = 'active'
				and split_part(lower(u.email_key), '@', 2) = od.domain
			left join solves s on s.client_id = u.client_id
			where o.is_active and o.is_public and o.kind = 'university'
			group by o.id, o.slug, o.name, o.country, u.client_id
		)
		select row_number() over (
			       order by coalesce(sum(mx.xp), 0) desc, count(mx.client_id) desc, min(mx.name) asc
			   ),
		       mx.slug, mx.name, mx.country,
		       count(mx.client_id)::int, coalesce(sum(mx.xp), 0)::int,
		       exists (
		           select 1 from users u
		           join organization_domains od
		             on od.domain = split_part(lower(u.email_key), '@', 2)
		           where u.client_id = $1 and od.organization_id = mx.org_id
		       )
		from member_xp mx
		group by mx.org_id, mx.slug, mx.name, mx.country
		order by 1
		limit 25`, clientID)
	if err != nil {
		return fmt.Errorf("university board: %w", err)
	}
	defer rows.Close()

	for rows.Next() {
		var row UniversityBoardRow
		if err := rows.Scan(&row.Rank, &row.Slug, &row.Name, &row.Country,
			&row.Students, &row.XP, &row.You); err != nil {
			return fmt.Errorf("scan university board: %w", err)
		}
		lb.Universities = append(lb.Universities, row)
	}
	return rows.Err()
}

// countryBoard aggregates active operators by their self-reported country.
func (s *Store) countryBoard(ctx context.Context, clientID string, lb *Leaderboard) error {
	rows, err := s.pool.Query(ctx, `
		with totals as (
			select u.client_id, btrim(coalesce(u.country, '')) as country,
			       coalesce(sum(s.points), 0)::int as xp
			from users u
			left join solves s on s.client_id = u.client_id
			where u.status = 'active' and btrim(coalesce(u.country, '')) <> ''
			group by u.client_id, btrim(coalesce(u.country, ''))
		)
		select row_number() over (order by sum(xp) desc, count(*) desc, country asc),
		       country, count(*)::int, sum(xp)::int,
		       country = coalesce((select btrim(country) from users where client_id = $1), '')
		from totals
		group by country
		order by 1
		limit 25`, clientID)
	if err != nil {
		return fmt.Errorf("country board: %w", err)
	}
	defer rows.Close()

	for rows.Next() {
		var row CountryBoardRow
		if err := rows.Scan(&row.Rank, &row.Country, &row.Operators, &row.XP, &row.You); err != nil {
			return fmt.Errorf("scan country board: %w", err)
		}
		lb.Countries = append(lb.Countries, row)
	}
	return rows.Err()
}

// SubmitFlag validates one proof for a lab. Challenges carry a single flag;
// hosted and download labs require the user flag first, then the root flag.
// Only the root stage records the solve and awards points. A player may solve
// an already-solved lab again; the repeat is accepted but awards no points.
func (s *Store) SubmitFlag(ctx context.Context, slug, clientID, flag, stage string) (SubmitResult, error) {
	var labID, labType, challengeHash, userHash, rootHash, hostedProvider, runtimeImage string
	var points int
	err := s.pool.QueryRow(ctx, `
		select id::text, lab_type, points,
		       coalesce(flag_sha256, ''), coalesce(user_flag_sha256, ''), coalesce(root_flag_sha256, ''),
		       coalesce(hosted_provider, ''), coalesce(runtime_image, '')
		from labs
		where slug = $1 and is_active and not exam_exclusive`, slug,
	).Scan(&labID, &labType, &points, &challengeHash, &userHash, &rootHash, &hostedProvider, &runtimeImage)
	if errors.Is(err, pgx.ErrNoRows) {
		return SubmitResult{}, ErrNotFound
	}
	if err != nil {
		return SubmitResult{}, fmt.Errorf("flag lookup: %w", err)
	}

	var alreadySolved bool
	if err := s.pool.QueryRow(ctx,
		`select exists (select 1 from solves where client_id = $1 and lab_id = $2)`,
		clientID, labID,
	).Scan(&alreadySolved); err != nil {
		return SubmitResult{}, fmt.Errorf("solve check: %w", err)
	}

	matches := func(stored string) bool {
		if stored == "" {
			return false
		}
		sum := sha256.Sum256([]byte(strings.TrimSpace(flag)))
		got := hex.EncodeToString(sum[:])
		return subtle.ConstantTimeCompare([]byte(got), []byte(stored)) == 1
	}

	// Runnable labs have no fixed flag. The proof is generated per session and
	// only the hash is stored, so compare against the caller's live session.
	// Sharing a flag from another account therefore does not work.
	if runtimeImage != "" || hostedProvider == "fly" || hostedProvider == "northflank" {
		hash, err := s.SessionFlagHash(ctx, labID, clientID)
		if err != nil {
			return SubmitResult{}, err
		}
		if hash == "" {
			return SubmitResult{}, ErrSessionNotRunning
		}
		if !matches(hash) {
			return SubmitResult{Correct: false, Stage: "single"}, nil
		}
		awarded := points
		if alreadySolved {
			awarded = 0
		}
		tag, err := s.pool.Exec(ctx, `
			insert into solves (client_id, lab_id, points)
			values ($1, $2, $3)
			on conflict (client_id, lab_id) do nothing`, clientID, labID, points)
		if err != nil {
			return SubmitResult{}, fmt.Errorf("record session solve: %w", err)
		}
		if tag.RowsAffected() == 0 {
			awarded = 0
			alreadySolved = true
		}
		xp, err := s.totalXP(ctx, clientID)
		if err != nil {
			return SubmitResult{}, err
		}
		return SubmitResult{Correct: true, Stage: "single", Completed: true, Already: alreadySolved, PointsAwarded: awarded, XP: xp}, nil
	}

	if labType == "challenge" {
		if challengeHash == "" {
			return SubmitResult{}, ErrFlagsMissing
		}
		if !matches(challengeHash) {
			return SubmitResult{Correct: false, Stage: "single"}, nil
		}
		awarded := points
		if alreadySolved {
			awarded = 0
		}
		tag, err := s.pool.Exec(ctx, `
			insert into solves (client_id, lab_id, points)
			values ($1, $2, $3)
			on conflict (client_id, lab_id) do nothing`, clientID, labID, points)
		if err != nil {
			return SubmitResult{}, fmt.Errorf("record solve: %w", err)
		}
		if tag.RowsAffected() == 0 {
			awarded = 0
			alreadySolved = true
		}
		xp, err := s.totalXP(ctx, clientID)
		if err != nil {
			return SubmitResult{}, err
		}
		return SubmitResult{Correct: true, Stage: "single", Completed: true, Already: alreadySolved, PointsAwarded: awarded, XP: xp}, nil
	}

	if userHash == "" || rootHash == "" {
		return SubmitResult{}, ErrFlagsMissing
	}
	if stage != "user" && stage != "root" {
		return SubmitResult{}, ErrInvalidStage
	}

	if stage == "user" {
		if !matches(userHash) {
			return SubmitResult{Correct: false, Stage: "user"}, nil
		}
		tag, err := s.pool.Exec(ctx, `
			insert into lab_stages (client_id, lab_id, stage)
			values ($1, $2, 'user')
			on conflict (client_id, lab_id, stage) do nothing`, clientID, labID)
		if err != nil {
			return SubmitResult{}, fmt.Errorf("record user flag: %w", err)
		}
		return SubmitResult{
			Correct:   true,
			Stage:     "user",
			Completed: false,
			Already:   tag.RowsAffected() == 0,
		}, nil
	}

	var userDone bool
	if err := s.pool.QueryRow(ctx, `
		select exists (
			select 1 from lab_stages
			 where client_id = $1 and lab_id = $2 and stage = 'user'
		)`, clientID, labID,
	).Scan(&userDone); err != nil {
		return SubmitResult{}, fmt.Errorf("user stage check: %w", err)
	}
	if !userDone {
		return SubmitResult{}, ErrUserFlagFirst
	}
	if !matches(rootHash) {
		return SubmitResult{Correct: false, Stage: "root"}, nil
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return SubmitResult{}, fmt.Errorf("begin root flag: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		insert into lab_stages (client_id, lab_id, stage)
		values ($1, $2, 'root')
		on conflict (client_id, lab_id, stage) do nothing`, clientID, labID); err != nil {
		return SubmitResult{}, fmt.Errorf("record root flag: %w", err)
	}
	awarded := points
	if alreadySolved {
		awarded = 0
	}
	tag, err := tx.Exec(ctx, `
		insert into solves (client_id, lab_id, points)
		values ($1, $2, $3)
		on conflict (client_id, lab_id) do nothing`, clientID, labID, points)
	if err != nil {
		return SubmitResult{}, fmt.Errorf("record solve: %w", err)
	}
	if tag.RowsAffected() == 0 {
		awarded = 0
		alreadySolved = true
	}
	if err := tx.Commit(ctx); err != nil {
		return SubmitResult{}, fmt.Errorf("commit root flag: %w", err)
	}

	xp, err := s.totalXP(ctx, clientID)
	if err != nil {
		return SubmitResult{}, err
	}
	return SubmitResult{Correct: true, Stage: "root", Completed: true, Already: alreadySolved, PointsAwarded: awarded, XP: xp}, nil
}

func (s *Store) totalXP(ctx context.Context, clientID string) (int, error) {
	var xp int
	if err := s.pool.QueryRow(ctx,
		`select coalesce(sum(points), 0)::int from solves where client_id = $1`, clientID,
	).Scan(&xp); err != nil {
		return 0, fmt.Errorf("total xp: %w", err)
	}
	return xp, nil
}

func (s *Store) solvedSlugs(ctx context.Context, clientID string) (map[string]bool, error) {
	rows, err := s.pool.Query(ctx, `
		select l.slug from solves s join labs l on l.id = s.lab_id
		where s.client_id = $1`, clientID)
	if err != nil {
		return nil, fmt.Errorf("solves: %w", err)
	}
	defer rows.Close()

	solved := map[string]bool{}
	for rows.Next() {
		var slug string
		if err := rows.Scan(&slug); err != nil {
			return nil, fmt.Errorf("scan solve slug: %w", err)
		}
		solved[slug] = true
	}
	return solved, rows.Err()
}

// rankBands defines the operator ladder. Each rank has three milestone levels
// at which its insignia upgrades (grade I → II → III). The bands are derived
// from the published milestones, so the server is the single source of truth
// for both the API and the UI.
var rankBands = []struct {
	Name       string
	Milestones [3]int
}{
	{"Newbie", [3]int{1, 3, 5}},
	{"Prowler", [3]int{8, 11, 14}},
	{"Breaker", [3]int{18, 22, 26}},
	{"Operator", [3]int{31, 36, 41}},
	{"Reaper", [3]int{47, 53, 59}},
	{"Ghost", [3]int{66, 73, 80}},
	{"Revenant", [3]int{88, 96, 104}},
	{"Elite", [3]int{113, 125, 140}},
}

// xpForLevel is the cumulative XP required to reach a level. The curve is
// deliberately punishing: xp(L) = 25·(L-1)² + (L-1)³. The first few levels come
// from a handful of flags, then every level costs progressively more than the
// one before it, keeping the high ranks rare.
func xpForLevel(level int) int {
	if level <= 1 {
		return 0
	}
	n := float64(level - 1)
	return int(25*n*n + n*n*n)
}

// levelForXP inverts the curve and resolves the level, rank, grade and the
// progress made inside the current level.
func levelForXP(xp int) (level int, rank, grade string, into, span int) {
	if xp < 0 {
		xp = 0
	}

	// The cube root lands within a few levels of the answer; the loops below
	// correct it exactly, which is cheaper than a binary search.
	level = 1 + int(math.Cbrt(float64(xp)))
	if level < 1 {
		level = 1
	}
	for level > 1 && xpForLevel(level) > xp {
		level--
	}
	for xpForLevel(level+1) <= xp {
		level++
	}

	start := xpForLevel(level)
	rank, grade = rankForLevel(level)
	into = xp - start
	span = xpForLevel(level+1) - start
	return
}

// rankForLevel maps a level onto its band and the grade inside that band.
func rankForLevel(level int) (string, string) {
	if level < 1 {
		level = 1
	}
	for i := len(rankBands) - 1; i >= 0; i-- {
		band := rankBands[i]
		if level < band.Milestones[0] {
			continue
		}
		switch {
		case level >= band.Milestones[2]:
			return band.Name, "III"
		case level >= band.Milestones[1]:
			return band.Name, "II"
		default:
			return band.Name, "I"
		}
	}
	return rankBands[0].Name, "I"
}

// rankLabel is the label shown in the UI. Elite is rendered with its board
// position instead of a grade (for example "Elite #37").
func rankLabel(rank, grade string) string {
	if rank == "" {
		return ""
	}
	if rank == "Elite" {
		return rank
	}
	return rank + " " + grade
}

func streakWeeks(times []time.Time) int {
	if len(times) == 0 {
		return 0
	}
	weeks := make(map[string]bool, len(times))
	for _, t := range times {
		weeks[weekKey(t)] = true
	}

	now := time.Now().UTC()
	offset := 0
	if !weeks[weekKey(now)] {
		offset = 7
	}

	count := 0
	for i := 0; i < 104; i++ {
		key := weekKey(now.AddDate(0, 0, -7*i-offset))
		if !weeks[key] {
			break
		}
		count++
	}
	return count
}

func weekKey(t time.Time) string {
	year, week := t.ISOWeek()
	return fmt.Sprintf("%d-%02d", year, week)
}

func handleFor(clientID string) string {
	suffix := clientID
	if len(suffix) > 6 {
		suffix = suffix[len(suffix)-6:]
	}
	return "agent_" + suffix
}
