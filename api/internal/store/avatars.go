package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var ErrAvatarSlugTaken = errors.New("avatar slug already exists")

const avatarColumns = `
    a.id::text, a.slug, a.name, a.image_url, a.sort_order, a.is_active`

const avatarReturning = `
    id::text, slug, name, image_url, sort_order, is_active`

// Avatars lists the public library. Only active options are offered to
// players; the admin list includes retired options with usage counts.
func (s *Store) Avatars(ctx context.Context) ([]AvatarOption, error) {
	return s.avatars(ctx, true)
}

// AdminAvatars lists every avatar option with the number of accounts using it.
func (s *Store) AdminAvatars(ctx context.Context) ([]AvatarOption, error) {
	return s.avatars(ctx, false)
}

func (s *Store) avatars(ctx context.Context, publicOnly bool) ([]AvatarOption, error) {
	filter := ""
	if publicOnly {
		filter = " where a.is_active"
	}
	rows, err := s.pool.Query(ctx, `
		select `+avatarColumns+`,
			(select count(*)::int from users u where u.avatar_id = a.id)
		from avatar_options a`+filter+`
		order by a.sort_order asc, a.name asc`)
	if err != nil {
		return nil, fmt.Errorf("avatars: %w", err)
	}
	defer rows.Close()

	options := make([]AvatarOption, 0, 8)
	for rows.Next() {
		var a AvatarOption
		if err := rows.Scan(&a.ID, &a.Slug, &a.Name, &a.ImageURL, &a.SortOrder, &a.IsActive, &a.Usage); err != nil {
			return nil, fmt.Errorf("scan avatar: %w", err)
		}
		options = append(options, a)
	}
	return options, rows.Err()
}

func (s *Store) AdminCreateAvatar(ctx context.Context, in AvatarInput) (AvatarOption, error) {
	var a AvatarOption
	err := s.pool.QueryRow(ctx, `
		insert into avatar_options (slug, name, image_url, sort_order, is_active)
		values ($1, $2, $3, $4, $5)
		returning `+avatarReturning,
		in.Slug, in.Name, in.ImageURL, in.SortOrder, in.IsActive,
	).Scan(&a.ID, &a.Slug, &a.Name, &a.ImageURL, &a.SortOrder, &a.IsActive)
	if err != nil {
		return AvatarOption{}, wrapAvatarErr(err, "insert avatar")
	}
	return a, nil
}

func (s *Store) AdminUpdateAvatar(ctx context.Context, id string, in AvatarInput) (AvatarOption, error) {
	var a AvatarOption
	err := s.pool.QueryRow(ctx, `
		update avatar_options
		   set slug = $2, name = $3, image_url = $4, sort_order = $5,
		       is_active = $6, updated_at = now()
		 where id::text = $1
		returning `+avatarReturning,
		id, in.Slug, in.Name, in.ImageURL, in.SortOrder, in.IsActive,
	).Scan(&a.ID, &a.Slug, &a.Name, &a.ImageURL, &a.SortOrder, &a.IsActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return AvatarOption{}, ErrNotFound
	}
	if err != nil {
		return AvatarOption{}, wrapAvatarErr(err, "update avatar")
	}
	return a, nil
}

// AdminDeleteAvatar removes an option. Accounts using it fall back to the
// initials avatar through the foreign key's on delete set null behaviour.
func (s *Store) AdminDeleteAvatar(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from avatar_options where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete avatar: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func wrapAvatarErr(err error, action string) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrAvatarSlugTaken
	}
	return fmt.Errorf("%s: %w", action, err)
}
