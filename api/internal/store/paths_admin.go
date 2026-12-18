package store

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// ErrInvalidCollectionLab reports a lab identifier that is not in the catalog.
var ErrInvalidCollectionLab = errors.New("unknown lab in collection")

// CollectionKind names the table pair behind a track or learning path. Only
// these fixed values are interpolated into SQL, never caller input.
type CollectionKind struct {
	Kind         string
	Table        string
	MemberTable  string
	MemberColumn string
}

var (
	TrackCollection = CollectionKind{"track", "tracks", "track_labs", "track_id"}
	PathCollection  = CollectionKind{"path", "lab_paths", "lab_path_labs", "path_id"}
)

const adminCollectionColumns = `
    id::text, slug, title, tagline, description, difficulty, image, icon, accent, sort_order`

func scanAdminCollection(row scanner) (AdminCollection, error) {
	var c AdminCollection
	err := row.Scan(
		&c.ID, &c.Slug, &c.Title, &c.Tagline, &c.Description, &c.Difficulty,
		&c.Image, &c.Icon, &c.Accent, &c.SortOrder,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return AdminCollection{}, ErrNotFound
	}
	if err != nil {
		return AdminCollection{}, err
	}
	c.LabIDs = []string{}
	return c, nil
}

// AdminCollections lists tracks or paths with their ordered lab membership.
func (s *Store) AdminCollections(ctx context.Context, kind CollectionKind) ([]AdminCollection, error) {
	rows, err := s.pool.Query(ctx, fmt.Sprintf(
		`select %s from %s order by sort_order, title`, adminCollectionColumns, kind.Table))
	if err != nil {
		return nil, fmt.Errorf("admin collections: %w", err)
	}
	defer rows.Close()

	items := make([]AdminCollection, 0, 8)
	index := make(map[string]int, 8)
	for rows.Next() {
		item, err := scanAdminCollection(rows)
		if err != nil {
			return nil, fmt.Errorf("scan admin collection: %w", err)
		}
		index[item.ID] = len(items)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	memberRows, err := s.pool.Query(ctx, fmt.Sprintf(
		`select %s::text, lab_id::text from %s order by position`,
		kind.MemberColumn, kind.MemberTable))
	if err != nil {
		return nil, fmt.Errorf("admin collection labs: %w", err)
	}
	defer memberRows.Close()

	for memberRows.Next() {
		var collectionID, labID string
		if err := memberRows.Scan(&collectionID, &labID); err != nil {
			return nil, fmt.Errorf("scan admin collection lab: %w", err)
		}
		if i, ok := index[collectionID]; ok {
			items[i].LabIDs = append(items[i].LabIDs, labID)
			items[i].LabCount = len(items[i].LabIDs)
		}
	}
	return items, memberRows.Err()
}

// AdminCreateCollection inserts a track or path and its lab membership.
func (s *Store) AdminCreateCollection(ctx context.Context, kind CollectionKind, in AdminCollectionInput) (AdminCollection, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return AdminCollection{}, fmt.Errorf("begin create collection: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	row := tx.QueryRow(ctx, fmt.Sprintf(`
		insert into %s
			(slug, title, tagline, description, difficulty, image, icon, accent, sort_order)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		returning %s`, kind.Table, adminCollectionColumns),
		in.Slug, in.Title, in.Tagline, in.Description, in.Difficulty,
		in.Image, in.Icon, in.Accent, in.SortOrder,
	)
	item, err := scanAdminCollection(row)
	if err != nil {
		return AdminCollection{}, wrapAdminErr(err, "create collection")
	}
	if err := replaceCollectionLabs(ctx, tx, kind, item.ID, in.LabIDs); err != nil {
		return AdminCollection{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return AdminCollection{}, fmt.Errorf("commit create collection: %w", err)
	}
	item.LabIDs = in.LabIDs
	item.LabCount = len(in.LabIDs)
	return item, nil
}

// AdminUpdateCollection replaces the editable fields and membership of one
// track or path.
func (s *Store) AdminUpdateCollection(ctx context.Context, kind CollectionKind, id string, in AdminCollectionInput) (AdminCollection, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return AdminCollection{}, fmt.Errorf("begin update collection: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	row := tx.QueryRow(ctx, fmt.Sprintf(`
		update %s set
			slug = $2, title = $3, tagline = $4, description = $5, difficulty = $6,
			image = $7, icon = $8, accent = $9, sort_order = $10
		where id::text = $1
		returning %s`, kind.Table, adminCollectionColumns),
		id, in.Slug, in.Title, in.Tagline, in.Description, in.Difficulty,
		in.Image, in.Icon, in.Accent, in.SortOrder,
	)
	item, err := scanAdminCollection(row)
	if err != nil {
		return AdminCollection{}, wrapAdminErr(err, "update collection")
	}
	if err := replaceCollectionLabs(ctx, tx, kind, item.ID, in.LabIDs); err != nil {
		return AdminCollection{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return AdminCollection{}, fmt.Errorf("commit update collection: %w", err)
	}
	item.LabIDs = in.LabIDs
	item.LabCount = len(in.LabIDs)
	return item, nil
}

// AdminDeleteCollection removes a track or path; membership cascades.
func (s *Store) AdminDeleteCollection(ctx context.Context, kind CollectionKind, id string) error {
	tag, err := s.pool.Exec(ctx,
		fmt.Sprintf(`delete from %s where id::text = $1`, kind.Table), id)
	if err != nil {
		return fmt.Errorf("delete collection: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	for _, table := range []string{"collection_likes", "collection_enrollments"} {
		if _, err := s.pool.Exec(ctx, fmt.Sprintf(
			`delete from %s where kind = $1 and collection_id::text = $2`, table),
			kind.Kind, id); err != nil {
			return fmt.Errorf("clean %s: %w", table, err)
		}
	}
	return nil
}

func replaceCollectionLabs(ctx context.Context, tx pgx.Tx, kind CollectionKind, collectionID string, labIDs []string) error {
	if _, err := tx.Exec(ctx, fmt.Sprintf(
		`delete from %s where %s::text = $1`, kind.MemberTable, kind.MemberColumn), collectionID); err != nil {
		return fmt.Errorf("clear collection labs: %w", err)
	}
	position := 0
	seen := map[string]bool{}
	for _, labID := range labIDs {
		labID = strings.TrimSpace(labID)
		if labID == "" || seen[labID] {
			continue
		}
		seen[labID] = true
		position++
		tag, err := tx.Exec(ctx, fmt.Sprintf(`
			insert into %s (%s, lab_id, position)
			select $1::uuid, id, $3 from labs where id::text = $2`,
			kind.MemberTable, kind.MemberColumn), collectionID, labID, position)
		if err != nil {
			return fmt.Errorf("insert collection lab: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrInvalidCollectionLab
		}
	}
	return nil
}

/* ------------------------------------------------------- recommended slides */

const recommendedColumns = `
    id::text, position, lab_slug, eyebrow, title, body, image_url, image_alt,
    cta_label, is_active, created_at, updated_at`

func scanRecommendedSlide(row scanner) (RecommendedSlide, error) {
	var s RecommendedSlide
	err := row.Scan(
		&s.ID, &s.Position, &s.LabSlug, &s.Eyebrow, &s.Title, &s.Body,
		&s.ImageURL, &s.ImageAlt, &s.CTALabel, &s.IsActive, &s.CreatedAt, &s.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return RecommendedSlide{}, ErrNotFound
	}
	if err != nil {
		return RecommendedSlide{}, err
	}
	return s, nil
}

// RecommendedSlides lists the dashboard carousel. Public callers only see
// active slides whose linked lab still exists.
func (s *Store) RecommendedSlides(ctx context.Context, includeInactive bool) ([]RecommendedSlide, error) {
	query := "select " + recommendedColumns + " from recommended_slides"
	if includeInactive {
		query += " order by position, created_at, id"
	} else {
		query += ` where is_active
			and (lab_slug = '' or exists (select 1 from labs l where l.slug = recommended_slides.lab_slug))
			order by position, created_at, id`
	}

	rows, err := s.pool.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("recommended slides: %w", err)
	}
	defer rows.Close()

	slides := make([]RecommendedSlide, 0, 6)
	for rows.Next() {
		slide, err := scanRecommendedSlide(rows)
		if err != nil {
			return nil, fmt.Errorf("scan recommended slide: %w", err)
		}
		slides = append(slides, slide)
	}
	return slides, rows.Err()
}

// LabSlugExists reports whether a slide links to a real catalog entry.
func (s *Store) LabSlugExists(ctx context.Context, slug string) (bool, error) {
	var exists bool
	err := s.pool.QueryRow(ctx,
		`select exists (select 1 from labs where slug = $1)`, slug).Scan(&exists)
	if err != nil {
		return false, fmt.Errorf("lab slug exists: %w", err)
	}
	return exists, nil
}

// CreateRecommendedSlide appends a slide unless an explicit position is given.
func (s *Store) CreateRecommendedSlide(ctx context.Context, in RecommendedSlideInput) (RecommendedSlide, error) {
	position := 10
	if in.Position != nil {
		position = *in.Position
	} else {
		if err := s.pool.QueryRow(ctx,
			`select coalesce(max(position), 0) + 10 from recommended_slides`,
		).Scan(&position); err != nil {
			return RecommendedSlide{}, fmt.Errorf("next slide position: %w", err)
		}
	}

	row := s.pool.QueryRow(ctx, `
		insert into recommended_slides
			(position, lab_slug, eyebrow, title, body, image_url, image_alt, cta_label, is_active)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		returning `+recommendedColumns,
		position, in.LabSlug, in.Eyebrow, in.Title, in.Body,
		in.ImageURL, in.ImageAlt, in.CTALabel, in.IsActive,
	)
	slide, err := scanRecommendedSlide(row)
	if err != nil {
		return RecommendedSlide{}, fmt.Errorf("insert recommended slide: %w", err)
	}
	return slide, nil
}

// UpdateRecommendedSlide replaces the editable fields of one slide.
func (s *Store) UpdateRecommendedSlide(ctx context.Context, id string, in RecommendedSlideInput) (RecommendedSlide, error) {
	row := s.pool.QueryRow(ctx, `
		update recommended_slides set
			position = coalesce($2, position),
			lab_slug = $3, eyebrow = $4, title = $5, body = $6,
			image_url = $7, image_alt = $8, cta_label = $9, is_active = $10, updated_at = now()
		where id::text = $1
		returning `+recommendedColumns,
		id, in.Position, in.LabSlug, in.Eyebrow, in.Title, in.Body,
		in.ImageURL, in.ImageAlt, in.CTALabel, in.IsActive,
	)
	slide, err := scanRecommendedSlide(row)
	if err != nil {
		return RecommendedSlide{}, fmt.Errorf("update recommended slide: %w", err)
	}
	return slide, nil
}

// DeleteRecommendedSlide removes one slide.
func (s *Store) DeleteRecommendedSlide(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from recommended_slides where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete recommended slide: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}
