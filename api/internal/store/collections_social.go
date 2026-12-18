package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// collectionSocial is the per-collection reaction state attached to public
// track and path payloads. Likes are a public count; liked and enrolled are
// scoped to the requesting client (the zero value when nobody is identified).
type collectionSocial struct {
	likes    int
	liked    bool
	enrolled bool
}

// collectionSocialBySlug reads like counts plus the caller's own like and
// enrollment state in one pass per collection kind. A missing client id simply
// yields false for the per-caller flags.
func (s *Store) collectionSocialBySlug(ctx context.Context, kind CollectionKind, clientID string) (map[string]collectionSocial, error) {
	rows, err := s.pool.Query(ctx, fmt.Sprintf(`
		select c.slug,
			(select count(*) from collection_likes cl
			  where cl.kind = $1 and cl.collection_id = c.id)::int as likes,
			exists (select 1 from collection_likes cl
			  where cl.kind = $1 and cl.collection_id = c.id and cl.client_id = $2) as liked,
			exists (select 1 from collection_enrollments ce
			  where ce.kind = $1 and ce.collection_id = c.id and ce.client_id = $2) as enrolled
		from %s c`, kind.Table), kind.Kind, clientID)
	if err != nil {
		return nil, fmt.Errorf("collection social: %w", err)
	}
	defer rows.Close()

	out := make(map[string]collectionSocial, 8)
	for rows.Next() {
		var slug string
		var stat collectionSocial
		if err := rows.Scan(&slug, &stat.likes, &stat.liked, &stat.enrolled); err != nil {
			return nil, fmt.Errorf("scan collection social: %w", err)
		}
		out[slug] = stat
	}
	return out, rows.Err()
}

// collectionIDBySlug resolves the uuid a reaction row points at. Slug format is
// already validated by the HTTP layer; ErrNotFound covers a deleted collection.
func (s *Store) collectionIDBySlug(ctx context.Context, kind CollectionKind, slug string) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx,
		fmt.Sprintf(`select id::text from %s where slug = $1`, kind.Table), slug).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("collection id: %w", err)
	}
	return id, nil
}

// ToggleCollectionLike flips the caller's like and returns the fresh public
// count. Deleting first keeps repeat calls honest even when two requests race.
func (s *Store) ToggleCollectionLike(ctx context.Context, kind CollectionKind, slug, clientID string) (int, bool, error) {
	id, err := s.collectionIDBySlug(ctx, kind, slug)
	if err != nil {
		return 0, false, err
	}

	tag, err := s.pool.Exec(ctx, `
		delete from collection_likes
		 where kind = $1 and collection_id::text = $2 and client_id = $3`,
		kind.Kind, id, clientID)
	if err != nil {
		return 0, false, fmt.Errorf("clear collection like: %w", err)
	}
	liked := tag.RowsAffected() == 0
	if liked {
		if _, err := s.pool.Exec(ctx, `
			insert into collection_likes (kind, collection_id, client_id)
			values ($1, $2::uuid, $3)
			on conflict do nothing`, kind.Kind, id, clientID); err != nil {
			return 0, false, fmt.Errorf("insert collection like: %w", err)
		}
	}

	var likes int
	if err := s.pool.QueryRow(ctx, `
		select count(*)::int from collection_likes
		 where kind = $1 and collection_id::text = $2`, kind.Kind, id).Scan(&likes); err != nil {
		return 0, false, fmt.Errorf("count collection likes: %w", err)
	}
	return likes, liked, nil
}

// ToggleCollectionEnrollment flips the caller's bookmark for a module or path.
func (s *Store) ToggleCollectionEnrollment(ctx context.Context, kind CollectionKind, slug, clientID string) (bool, error) {
	id, err := s.collectionIDBySlug(ctx, kind, slug)
	if err != nil {
		return false, err
	}

	tag, err := s.pool.Exec(ctx, `
		delete from collection_enrollments
		 where kind = $1 and collection_id::text = $2 and client_id = $3`,
		kind.Kind, id, clientID)
	if err != nil {
		return false, fmt.Errorf("clear collection enrollment: %w", err)
	}
	if tag.RowsAffected() > 0 {
		return false, nil
	}
	if _, err := s.pool.Exec(ctx, `
		insert into collection_enrollments (kind, collection_id, client_id)
		values ($1, $2::uuid, $3)
		on conflict do nothing`, kind.Kind, id, clientID); err != nil {
		return false, fmt.Errorf("insert collection enrollment: %w", err)
	}
	return true, nil
}
