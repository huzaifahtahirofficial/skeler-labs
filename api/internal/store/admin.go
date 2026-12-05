package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// HashFlag returns the lowercase hex SHA-256 of a trimmed flag. It is the one
// canonical hashing routine used by both seeding paths and the admin portal.
func HashFlag(flag string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(flag)))
	return hex.EncodeToString(sum[:])
}

const adminColumns = `
    l.id::text, l.slug, l.title, l.tagline, l.description, l.narrative, l.objective, coalesce(l.thumbnail_url, ''),
    l.lab_type, l.difficulty, l.os, l.category, l.points, l.rating::float8,
    coalesce(l.badge, ''), l.release_date::text, l.release_at, l.featured, l.is_demo, l.is_active,
    l.public_open,
    coalesce(l.access_tier, 'free'),
    coalesce(l.season_id::text, ''), coalesce(s.slug, ''), coalesce(s.name, ''),
    coalesce(l.download_url, ''), coalesce(l.download_format, ''),
    coalesce(l.download_size_mb, 0), coalesce(l.download_sha256, ''),
    coalesce(l.download_key, ''),
    coalesce(l.hosted_url, ''), coalesce(l.hosted_provider, ''),
    (l.flag_sha256 is not null),
    (l.user_flag_sha256 is not null),
    (l.root_flag_sha256 is not null),
    (select count(*)::int from solves s where s.lab_id = l.id),
    l.created_at, l.updated_at`

func scanAdminLab(row scanner) (AdminLab, error) {
	var l AdminLab
	err := row.Scan(
		&l.ID, &l.Slug, &l.Title, &l.Tagline, &l.Description, &l.Narrative, &l.Objective, &l.Thumbnail,
		&l.LabType, &l.Difficulty, &l.OS, &l.Category, &l.Points, &l.Rating,
		&l.Badge, &l.ReleaseDate, &l.ReleaseAt, &l.Featured, &l.IsDemo, &l.IsActive,
		&l.PublicOpen,
		&l.AccessTier, &l.SeasonID, &l.SeasonSlug, &l.SeasonName,
		&l.DownloadURL, &l.DownloadFormat, &l.DownloadSizeMB, &l.DownloadSHA256, &l.DownloadKey,
		&l.HostedURL, &l.HostedProvider, &l.FlagSet, &l.UserFlagSet, &l.RootFlagSet, &l.Solves,
		&l.CreatedAt, &l.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return AdminLab{}, ErrNotFound
	}
	if err != nil {
		return AdminLab{}, err
	}
	l.Hints = []string{}
	l.Tracks = []string{}
	return l, nil
}

// AdminLabs returns every catalog entry, including drafts, newest edit first.
func (s *Store) AdminLabs(ctx context.Context) ([]AdminLab, error) {
	rows, err := s.pool.Query(ctx,
		"select "+adminColumns+" from labs l left join seasons s on s.id = l.season_id order by l.updated_at desc, l.title asc")
	if err != nil {
		return nil, fmt.Errorf("admin labs: %w", err)
	}
	defer rows.Close()

	labs := make([]AdminLab, 0, 32)
	index := make(map[string]int, 32)
	for rows.Next() {
		lab, err := scanAdminLab(rows)
		if err != nil {
			return nil, fmt.Errorf("scan admin lab: %w", err)
		}
		index[lab.ID] = len(labs)
		labs = append(labs, lab)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate admin labs: %w", err)
	}

	hintRows, err := s.pool.Query(ctx,
		`select lab_id::text, body from lab_hints order by lab_id, position`)
	if err != nil {
		return nil, fmt.Errorf("admin hints: %w", err)
	}
	defer hintRows.Close()
	for hintRows.Next() {
		var labID, body string
		if err := hintRows.Scan(&labID, &body); err != nil {
			return nil, fmt.Errorf("scan admin hint: %w", err)
		}
		if i, ok := index[labID]; ok {
			labs[i].Hints = append(labs[i].Hints, body)
		}
	}

	trackRows, err := s.pool.Query(ctx, `
		select tl.lab_id::text, t.slug
		from track_labs tl
		join tracks t on t.id = tl.track_id
		order by t.sort_order, tl.position`)
	if err != nil {
		return nil, fmt.Errorf("admin tracks: %w", err)
	}
	defer trackRows.Close()
	for trackRows.Next() {
		var labID, slug string
		if err := trackRows.Scan(&labID, &slug); err != nil {
			return nil, fmt.Errorf("scan admin track: %w", err)
		}
		if i, ok := index[labID]; ok {
			labs[i].Tracks = append(labs[i].Tracks, slug)
		}
	}

	return labs, nil
}

// AdminLabByID returns one entry with hints and track membership.
func (s *Store) AdminLabByID(ctx context.Context, id string) (AdminLab, error) {
	row := s.pool.QueryRow(ctx,
		"select "+adminColumns+" from labs l left join seasons s on s.id = l.season_id where l.id::text = $1", id)
	lab, err := scanAdminLab(row)
	if err != nil {
		return AdminLab{}, err
	}

	hintRows, err := s.pool.Query(ctx,
		`select body from lab_hints where lab_id::text = $1 order by position`, id)
	if err != nil {
		return AdminLab{}, fmt.Errorf("admin lab hints: %w", err)
	}
	defer hintRows.Close()
	for hintRows.Next() {
		var body string
		if err := hintRows.Scan(&body); err != nil {
			return AdminLab{}, fmt.Errorf("scan admin lab hint: %w", err)
		}
		lab.Hints = append(lab.Hints, body)
	}

	trackRows, err := s.pool.Query(ctx, `
		select t.slug
		from track_labs tl
		join tracks t on t.id = tl.track_id
		where tl.lab_id::text = $1
		order by t.sort_order, tl.position`, id)
	if err != nil {
		return AdminLab{}, fmt.Errorf("admin lab tracks: %w", err)
	}
	defer trackRows.Close()
	for trackRows.Next() {
		var slug string
		if err := trackRows.Scan(&slug); err != nil {
			return AdminLab{}, fmt.Errorf("scan admin lab track: %w", err)
		}
		lab.Tracks = append(lab.Tracks, slug)
	}

	return lab, nil
}

// AdminOverview counts every entry, not just published ones.
func (s *Store) AdminOverview(ctx context.Context) (AdminOverview, error) {
	var o AdminOverview
	err := s.pool.QueryRow(ctx, `
		select
			count(*)::int,
			count(*) filter (where is_active)::int,
			count(*) filter (where not is_active)::int,
			count(*) filter (where lab_type = 'challenge' and is_active)::int,
			coalesce((select count(*)::int from solves), 0),
			coalesce(sum(points) filter (where is_active), 0)::int
		from labs`,
	).Scan(&o.Total, &o.Active, &o.Drafts, &o.Challenges, &o.Solves, &o.PointsAvailable)
	if err != nil {
		return AdminOverview{}, fmt.Errorf("admin overview: %w", err)
	}
	return o, nil
}

// AdminTracks lists tracks with the number of operations attached to them.
func (s *Store) AdminTracks(ctx context.Context) ([]AdminTrack, error) {
	rows, err := s.pool.Query(ctx, `
		select t.id::text, t.slug, t.title,
			(select count(*)::int from track_labs tl where tl.track_id = t.id)
		from tracks t
		order by t.sort_order, t.title`)
	if err != nil {
		return nil, fmt.Errorf("admin track list: %w", err)
	}
	defer rows.Close()

	tracks := make([]AdminTrack, 0, 8)
	for rows.Next() {
		var t AdminTrack
		if err := rows.Scan(&t.ID, &t.Slug, &t.Title, &t.LabCount); err != nil {
			return nil, fmt.Errorf("scan admin track: %w", err)
		}
		tracks = append(tracks, t)
	}
	return tracks, rows.Err()
}

// AdminCreateLab inserts a lab, its hints and its track membership atomically.
func (s *Store) AdminCreateLab(ctx context.Context, in AdminLabInput) (AdminLab, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return AdminLab{}, fmt.Errorf("begin create lab: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	release := in.ReleaseAt
	if release.IsZero() {
		release = time.Now().UTC()
	}
	releaseDate := in.ReleaseDate
	if releaseDate == "" {
		releaseDate = release.UTC().Format("2006-01-02")
	}

	var id string
	err = tx.QueryRow(ctx, `
		insert into labs (
			slug, title, tagline, description, narrative, objective, thumbnail_url,
			lab_type, difficulty, os, category,
			points, rating, badge, release_date, release_at, featured, is_demo, is_active,
			public_open, access_tier, season_id,
			download_url, download_format, download_size_mb, download_sha256, download_key,
			hosted_url, hosted_provider, flag_sha256, user_flag_sha256, root_flag_sha256
		) values (
			$1, $2, $3, $4, $5, $6, nullif($7, ''), $8, $9, $10, $11,
			$12, $13, nullif($14, ''), $15::date, $16, $17, $18, $19,
			$20, $21, nullif($22, '')::uuid,
			nullif($23, ''), nullif($24, ''), nullif($25, 0), nullif($26, ''),
			nullif($27, ''),
			nullif($28, ''), nullif($29, ''), nullif($30, ''), nullif($31, ''), nullif($32, '')
		)
		returning id::text`,
		in.Slug, in.Title, in.Tagline, in.Description, in.Narrative, in.Objective, in.Thumbnail,
		in.LabType, in.Difficulty, in.OS, in.Category, in.Points, in.Rating, in.Badge, releaseDate,
		release, in.Featured, in.IsDemo, in.IsActive, in.PublicOpen, in.AccessTier, in.SeasonID,
		in.DownloadURL, in.DownloadFormat, in.DownloadSizeMB, in.DownloadSHA256, in.DownloadKey,
		in.HostedURL, in.HostedProvider, in.FlagHash, in.UserFlagHash, in.RootFlagHash,
	).Scan(&id)
	if err != nil {
		return AdminLab{}, wrapAdminErr(err, "insert lab")
	}

	if err := replaceHints(ctx, tx, id, in.Hints); err != nil {
		return AdminLab{}, err
	}
	if err := replaceTracks(ctx, tx, id, in.Tracks); err != nil {
		return AdminLab{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return AdminLab{}, fmt.Errorf("commit create lab: %w", err)
	}
	return s.AdminLabByID(ctx, id)
}

// AdminUpdateLab replaces a lab row, its hints and its track membership.
func (s *Store) AdminUpdateLab(ctx context.Context, id string, in AdminLabInput) (AdminLab, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return AdminLab{}, fmt.Errorf("begin update lab: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var existingFlag, existingUser, existingRoot string
	err = tx.QueryRow(ctx,
		`select coalesce(flag_sha256, ''), coalesce(user_flag_sha256, ''), coalesce(root_flag_sha256, '')
		   from labs where id::text = $1 for update`, id,
	).Scan(&existingFlag, &existingUser, &existingRoot)
	if errors.Is(err, pgx.ErrNoRows) {
		return AdminLab{}, ErrNotFound
	}
	if err != nil {
		return AdminLab{}, fmt.Errorf("lock lab: %w", err)
	}

	finalFlag, finalUser, finalRoot := "", "", ""
	if in.LabType == "challenge" {
		finalFlag = in.FlagHash
		if finalFlag == "" {
			finalFlag = existingFlag
		}
		if finalFlag == "" {
			return AdminLab{}, ErrFlagRequired
		}
	} else if in.LabType == "hosted" && (in.HostedProvider == "fly" || in.HostedProvider == "northflank") {
		// Session-hosted labs prove the flag per container, so there is no
		// static user/root pair to require here.
		finalUser, finalRoot = existingUser, existingRoot
	} else {
		finalUser = in.UserFlagHash
		if finalUser == "" {
			finalUser = existingUser
		}
		finalRoot = in.RootFlagHash
		if finalRoot == "" {
			finalRoot = existingRoot
		}
		if finalUser == "" || finalRoot == "" {
			return AdminLab{}, ErrFlagsRequired
		}
	}

	release := in.ReleaseAt
	if release.IsZero() {
		release = time.Now().UTC()
	}
	releaseDate := in.ReleaseDate
	if releaseDate == "" {
		releaseDate = release.UTC().Format("2006-01-02")
	}

	tag, err := tx.Exec(ctx, `
		update labs set
			slug = $2, title = $3, tagline = $4, description = $5,
			narrative = $6, objective = $7, thumbnail_url = nullif($8, ''),
			lab_type = $9, difficulty = $10, os = $11, category = $12,
			points = $13, rating = $14, badge = nullif($15, ''),
			release_date = $16::date, release_at = $17, featured = $18,
			is_demo = $19, is_active = $20, public_open = $21,
			access_tier = $22, season_id = nullif($23, '')::uuid,
			download_url = nullif($24, ''), download_format = nullif($25, ''),
			download_size_mb = nullif($26, 0), download_sha256 = nullif($27, ''),
			download_key = nullif($28, ''),
			hosted_url = nullif($29, ''), hosted_provider = nullif($30, ''),
			flag_sha256 = nullif($31, ''), user_flag_sha256 = nullif($32, ''),
			root_flag_sha256 = nullif($33, ''), updated_at = now()
		where id::text = $1`,
		id, in.Slug, in.Title, in.Tagline, in.Description, in.Narrative, in.Objective, in.Thumbnail,
		in.LabType, in.Difficulty, in.OS, in.Category, in.Points, in.Rating,
		in.Badge, releaseDate, release, in.Featured, in.IsDemo, in.IsActive, in.PublicOpen,
		in.AccessTier, in.SeasonID, in.DownloadURL, in.DownloadFormat,
		in.DownloadSizeMB, in.DownloadSHA256, in.DownloadKey, in.HostedURL, in.HostedProvider,
		finalFlag, finalUser, finalRoot,
	)
	if err != nil {
		return AdminLab{}, wrapAdminErr(err, "update lab")
	}
	if tag.RowsAffected() == 0 {
		return AdminLab{}, ErrNotFound
	}

	if err := replaceHints(ctx, tx, id, in.Hints); err != nil {
		return AdminLab{}, err
	}
	if err := replaceTracks(ctx, tx, id, in.Tracks); err != nil {
		return AdminLab{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return AdminLab{}, fmt.Errorf("commit update lab: %w", err)
	}
	return s.AdminLabByID(ctx, id)
}

// AdminDeleteLab removes a lab. Hints, track links and solves cascade.
func (s *Store) AdminDeleteLab(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from labs where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete lab: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func replaceHints(ctx context.Context, tx pgx.Tx, labID string, hints []string) error {
	if _, err := tx.Exec(ctx, `delete from lab_hints where lab_id::text = $1`, labID); err != nil {
		return fmt.Errorf("clear hints: %w", err)
	}
	position := 0
	for _, body := range hints {
		body = strings.TrimSpace(body)
		if body == "" {
			continue
		}
		position++
		if _, err := tx.Exec(ctx,
			`insert into lab_hints (lab_id, position, body) values ($1::uuid, $2, $3)`,
			labID, position, body,
		); err != nil {
			return fmt.Errorf("insert hint: %w", err)
		}
	}
	return nil
}

func replaceTracks(ctx context.Context, tx pgx.Tx, labID string, tracks []string) error {
	if _, err := tx.Exec(ctx, `delete from track_labs where lab_id::text = $1`, labID); err != nil {
		return fmt.Errorf("clear track links: %w", err)
	}
	position := 0
	seen := map[string]bool{}
	for _, slug := range tracks {
		slug = strings.TrimSpace(slug)
		if slug == "" || seen[slug] {
			continue
		}
		seen[slug] = true
		position++
		tag, err := tx.Exec(ctx, `
			insert into track_labs (track_id, lab_id, position)
			select id, $2::uuid, $3 from tracks where slug = $1`,
			slug, labID, position)
		if err != nil {
			return fmt.Errorf("insert track link: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return fmt.Errorf("%w: %s", ErrInvalidTrack, slug)
		}
	}
	return nil
}

func wrapAdminErr(err error, op string) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrSlugTaken
	}
	return fmt.Errorf("%s: %w", op, err)
}
