package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// ErrOnboardingEdge reports that a card is already first or last in the deck.
var ErrOnboardingEdge = errors.New("onboarding card is already at the edge")

// OnboardingCard is one flash card in the "build a lab VM" guide. Cards are
// editable from the admin portal so copy and images do not need a deploy.
type OnboardingCard struct {
	ID        string    `json:"id"`
	Position  int       `json:"position"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	ImageURL  string    `json:"imageUrl"`
	ImageAlt  string    `json:"imageAlt"`
	CTALabel  string    `json:"ctaLabel"`
	CTAURL    string    `json:"ctaUrl"`
	IsActive  bool      `json:"isActive"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// OnboardingInput is the validated admin payload. A nil Position keeps the
// current order on update and appends on create.
type OnboardingInput struct {
	Position *int
	Title    string
	Body     string
	ImageURL string
	ImageAlt string
	CTALabel string
	CTAURL   string
	IsActive bool
}

const onboardingColumns = `
    id::text, position, title, body, image_url, image_alt,
    cta_label, cta_url, is_active, created_at, updated_at`

func scanOnboardingCard(row scanner) (OnboardingCard, error) {
	var c OnboardingCard
	err := row.Scan(
		&c.ID, &c.Position, &c.Title, &c.Body, &c.ImageURL, &c.ImageAlt,
		&c.CTALabel, &c.CTAURL, &c.IsActive, &c.CreatedAt, &c.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return OnboardingCard{}, ErrNotFound
	}
	if err != nil {
		return OnboardingCard{}, err
	}
	return c, nil
}

// OnboardingCards lists the deck. Public callers only see active cards.
func (s *Store) OnboardingCards(ctx context.Context, includeInactive bool) ([]OnboardingCard, error) {
	query := "select " + onboardingColumns + " from onboarding_cards"
	if !includeInactive {
		query += " where is_active"
	}
	query += " order by position, created_at, id"

	rows, err := s.pool.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("onboarding cards: %w", err)
	}
	defer rows.Close()

	cards := make([]OnboardingCard, 0, 12)
	for rows.Next() {
		card, err := scanOnboardingCard(rows)
		if err != nil {
			return nil, fmt.Errorf("scan onboarding card: %w", err)
		}
		cards = append(cards, card)
	}
	return cards, rows.Err()
}

// OnboardingCardByID returns one card for the admin editor.
func (s *Store) OnboardingCardByID(ctx context.Context, id string) (OnboardingCard, error) {
	row := s.pool.QueryRow(ctx,
		"select "+onboardingColumns+" from onboarding_cards where id::text = $1", id)
	card, err := scanOnboardingCard(row)
	if err != nil {
		return OnboardingCard{}, err
	}
	return card, nil
}

// CreateOnboardingCard appends a card unless an explicit position is given.
func (s *Store) CreateOnboardingCard(ctx context.Context, in OnboardingInput) (OnboardingCard, error) {
	position := 10
	if in.Position != nil {
		position = *in.Position
	} else {
		if err := s.pool.QueryRow(ctx,
			`select coalesce(max(position), 0) + 10 from onboarding_cards`,
		).Scan(&position); err != nil {
			return OnboardingCard{}, fmt.Errorf("next onboarding position: %w", err)
		}
	}

	row := s.pool.QueryRow(ctx, `
		insert into onboarding_cards
			(position, title, body, image_url, image_alt, cta_label, cta_url, is_active)
		values ($1, $2, $3, $4, $5, $6, $7, $8)
		returning `+onboardingColumns,
		position, in.Title, in.Body, in.ImageURL, in.ImageAlt, in.CTALabel, in.CTAURL, in.IsActive,
	)
	card, err := scanOnboardingCard(row)
	if err != nil {
		return OnboardingCard{}, fmt.Errorf("insert onboarding card: %w", err)
	}
	return card, nil
}

// UpdateOnboardingCard replaces the editable fields of one card.
func (s *Store) UpdateOnboardingCard(ctx context.Context, id string, in OnboardingInput) (OnboardingCard, error) {
	row := s.pool.QueryRow(ctx, `
		update onboarding_cards set
			position = coalesce($2, position),
			title = $3, body = $4, image_url = $5, image_alt = $6,
			cta_label = $7, cta_url = $8, is_active = $9, updated_at = now()
		where id::text = $1
		returning `+onboardingColumns,
		id, in.Position, in.Title, in.Body, in.ImageURL, in.ImageAlt,
		in.CTALabel, in.CTAURL, in.IsActive,
	)
	card, err := scanOnboardingCard(row)
	if err != nil {
		return OnboardingCard{}, fmt.Errorf("update onboarding card: %w", err)
	}
	return card, nil
}

// DeleteOnboardingCard removes one card. It is idempotent from the caller's
// point of view: a missing row reports ErrNotFound.
func (s *Store) DeleteOnboardingCard(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from onboarding_cards where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete onboarding card: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// MoveOnboardingCard swaps a card with its neighbour and renumbers the whole
// deck, so gaps or duplicate positions from manual edits heal on the next move.
func (s *Store) MoveOnboardingCard(ctx context.Context, id, direction string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin move onboarding card: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx,
		`select id::text from onboarding_cards order by position, created_at, id for update`)
	if err != nil {
		return fmt.Errorf("lock onboarding deck: %w", err)
	}
	ids := make([]string, 0, 16)
	for rows.Next() {
		var cardID string
		if err := rows.Scan(&cardID); err != nil {
			rows.Close()
			return fmt.Errorf("scan onboarding id: %w", err)
		}
		ids = append(ids, cardID)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate onboarding deck: %w", err)
	}

	index := -1
	for i, cardID := range ids {
		if cardID == id {
			index = i
			break
		}
	}
	if index == -1 {
		return ErrNotFound
	}

	target := index - 1
	if direction == "down" {
		target = index + 1
	}
	if target < 0 || target >= len(ids) {
		return ErrOnboardingEdge
	}
	ids[index], ids[target] = ids[target], ids[index]

	for i, cardID := range ids {
		if _, err := tx.Exec(ctx,
			`update onboarding_cards set position = $2, updated_at = now() where id::text = $1`,
			cardID, (i+1)*10,
		); err != nil {
			return fmt.Errorf("renumber onboarding card: %w", err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit move onboarding card: %w", err)
	}
	return nil
}
