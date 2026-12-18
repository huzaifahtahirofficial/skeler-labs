// Ported from api/internal/store/onboarding.go.

import { q, one, exec, tx } from "../db.js";
import { str, num, bool, date, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";

// OnboardingCard is one flash card in the "build a lab VM" guide. Cards are
// editable from the admin portal so copy and images do not need a deploy.
export interface OnboardingCard {
  id: string;
  position: number;
  title: string;
  body: string;
  imageUrl: string;
  imageAlt: string;
  ctaLabel: string;
  ctaUrl: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// OnboardingInput is the validated admin payload. An undefined position keeps
// the current order on update and appends on create.
export interface OnboardingInput {
  position?: number;
  title: string;
  body: string;
  imageUrl: string;
  imageAlt: string;
  ctaLabel: string;
  ctaUrl: string;
  isActive: boolean;
}

const onboardingColumns = `
    id::text, position, title, body, image_url, image_alt,
    cta_label, cta_url, is_active, created_at, updated_at`;

function mapOnboardingCard(row: Row): OnboardingCard {
  return {
    id: str(row.id),
    position: num(row.position),
    title: str(row.title),
    body: str(row.body),
    imageUrl: str(row.image_url),
    imageAlt: str(row.image_alt),
    ctaLabel: str(row.cta_label),
    ctaUrl: str(row.cta_url),
    isActive: bool(row.is_active),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

// onboardingCards lists the deck. Public callers only see active cards.
export async function onboardingCards(includeInactive: boolean): Promise<OnboardingCard[]> {
  let query = `select ${onboardingColumns} from onboarding_cards`;
  if (!includeInactive) {
    query += " where is_active";
  }
  query += " order by position, created_at, id";

  const rows = await q<Row>(query);
  return rows.map(mapOnboardingCard);
}

// onboardingCardByID returns one card for the admin editor.
export async function onboardingCardByID(id: string): Promise<OnboardingCard> {
  const row = await one<Row>(
    `select ${onboardingColumns} from onboarding_cards where id::text = $1`,
    [id],
  );
  if (!row) throw new StoreError(E.notFound, "not found");
  return mapOnboardingCard(row);
}

// createOnboardingCard appends a card unless an explicit position is given.
export async function createOnboardingCard(inp: OnboardingInput): Promise<OnboardingCard> {
  let position = 10;
  if (inp.position !== undefined) {
    position = inp.position;
  } else {
    const next = await one<Row>(
      `select coalesce(max(position), 0) + 10 as position from onboarding_cards`,
    );
    position = num(next?.position);
  }

  const row = await one<Row>(
    `insert into onboarding_cards
        (position, title, body, image_url, image_alt, cta_label, cta_url, is_active)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning ${onboardingColumns}`,
    [
      position,
      inp.title,
      inp.body,
      inp.imageUrl,
      inp.imageAlt,
      inp.ctaLabel,
      inp.ctaUrl,
      inp.isActive,
    ],
  );
  if (!row) throw new Error("insert onboarding card: no row returned");
  return mapOnboardingCard(row);
}

// updateOnboardingCard replaces the editable fields of one card.
export async function updateOnboardingCard(
  id: string,
  inp: OnboardingInput,
): Promise<OnboardingCard> {
  const row = await one<Row>(
    `update onboarding_cards set
        position = coalesce($2, position),
        title = $3, body = $4, image_url = $5, image_alt = $6,
        cta_label = $7, cta_url = $8, is_active = $9, updated_at = now()
     where id::text = $1
     returning ${onboardingColumns}`,
    [
      id,
      inp.position ?? null,
      inp.title,
      inp.body,
      inp.imageUrl,
      inp.imageAlt,
      inp.ctaLabel,
      inp.ctaUrl,
      inp.isActive,
    ],
  );
  if (!row) throw new StoreError(E.notFound, "not found");
  return mapOnboardingCard(row);
}

// deleteOnboardingCard removes one card. It is idempotent from the caller's
// point of view: a missing row reports ErrNotFound.
export async function deleteOnboardingCard(id: string): Promise<void> {
  const affected = await exec(`delete from onboarding_cards where id::text = $1`, [id]);
  if (affected === 0) throw new StoreError(E.notFound, "not found");
}

// moveOnboardingCard swaps a card with its neighbour and renumbers the whole
// deck, so gaps or duplicate positions from manual edits heal on the next move.
export async function moveOnboardingCard(id: string, direction: string): Promise<void> {
  await tx(async (c) => {
    const rows = await c.q<Row>(
      `select id::text as id from onboarding_cards order by position, created_at, id for update`,
    );
    const ids = rows.map((row) => str(row.id));

    const index = ids.indexOf(id);
    if (index === -1) throw new StoreError(E.notFound, "not found");

    let target = index - 1;
    if (direction === "down") {
      target = index + 1;
    }
    if (target < 0 || target >= ids.length) {
      throw new StoreError(E.onboardingEdge, "onboarding card is already at the edge");
    }
    const tmp = ids[index];
    ids[index] = ids[target];
    ids[target] = tmp;

    for (let i = 0; i < ids.length; i++) {
      await c.exec(
        `update onboarding_cards set position = $2, updated_at = now() where id::text = $1`,
        [ids[i], (i + 1) * 10],
      );
    }
  });
}
