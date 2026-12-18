// Ported from api/internal/store/paths_admin.go.

import { q, one, exec, tx, type Tx } from "../db.js";
import { str, num, bool, date, isUniqueViolation, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import type {
  AdminCollection,
  AdminCollectionInput,
  RecommendedSlide,
  RecommendedSlideInput,
} from "../models.js";

// CollectionKind names the table pair behind a track or learning path. Only
// these fixed values are interpolated into SQL, never caller input.
export interface CollectionKind {
  kind: string;
  table: string;
  memberTable: string;
  memberColumn: string;
}

export const TRACK_COLLECTION: CollectionKind = {
  kind: "track",
  table: "tracks",
  memberTable: "track_labs",
  memberColumn: "track_id",
};

export const PATH_COLLECTION: CollectionKind = {
  kind: "path",
  table: "lab_paths",
  memberTable: "lab_path_labs",
  memberColumn: "path_id",
};

const adminCollectionColumns = `
    id::text, slug, title, tagline, description, difficulty, image, icon, accent, sort_order`;

function mapAdminCollection(row: Row): AdminCollection {
  return {
    id: str(row.id),
    slug: str(row.slug),
    title: str(row.title),
    tagline: str(row.tagline),
    description: str(row.description),
    difficulty: str(row.difficulty),
    image: str(row.image),
    icon: str(row.icon),
    accent: str(row.accent),
    sortOrder: num(row.sort_order),
    labIds: [],
    labCount: 0,
  };
}

function wrapAdminError(err: unknown): unknown {
  if (isUniqueViolation(err)) {
    return new StoreError(E.slugTaken, "slug already exists");
  }
  return err;
}

// adminCollections lists tracks or paths with their ordered lab membership.
export async function adminCollections(kind: CollectionKind): Promise<AdminCollection[]> {
  const rows = await q<Row>(
    `select ${adminCollectionColumns} from ${kind.table} order by sort_order, title`,
  );
  const items: AdminCollection[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    const item = mapAdminCollection(row);
    index.set(item.id, items.length);
    items.push(item);
  }

  const memberRows = await q<Row>(
    `select ${kind.memberColumn}::text as collection_id, lab_id::text as lab_id
     from ${kind.memberTable} order by position`,
  );
  for (const row of memberRows) {
    const collectionID = str(row.collection_id);
    const i = index.get(collectionID);
    if (i !== undefined) {
      const item = items[i];
      item.labIds.push(str(row.lab_id));
      item.labCount = item.labIds.length;
    }
  }
  return items;
}

async function replaceCollectionLabs(
  c: Tx,
  kind: CollectionKind,
  collectionID: string,
  labIDs: string[],
): Promise<void> {
  await c.exec(`delete from ${kind.memberTable} where ${kind.memberColumn}::text = $1`, [
    collectionID,
  ]);
  let position = 0;
  const seen = new Set<string>();
  for (const raw of labIDs) {
    const labID = raw.trim();
    if (labID === "" || seen.has(labID)) continue;
    seen.add(labID);
    position++;
    const affected = await c.exec(
      `insert into ${kind.memberTable} (${kind.memberColumn}, lab_id, position)
       select $1::uuid, id, $3 from labs where id::text = $2`,
      [collectionID, labID, position],
    );
    if (affected === 0) {
      throw new StoreError(E.invalidCollectionLab, "unknown lab in collection");
    }
  }
}

// adminCreateCollection inserts a track or path and its lab membership.
export async function adminCreateCollection(
  kind: CollectionKind,
  inp: AdminCollectionInput,
): Promise<AdminCollection> {
  const item = await tx(async (c) => {
    let row: Row | null = null;
    try {
      row = await c.one<Row>(
        `insert into ${kind.table}
            (slug, title, tagline, description, difficulty, image, icon, accent, sort_order)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         returning ${adminCollectionColumns}`,
        [
          inp.slug,
          inp.title,
          inp.tagline,
          inp.description,
          inp.difficulty,
          inp.image,
          inp.icon,
          inp.accent,
          inp.sortOrder,
        ],
      );
    } catch (err) {
      throw wrapAdminError(err);
    }
    if (!row) throw new StoreError(E.notFound, "not found");
    const created = mapAdminCollection(row);
    await replaceCollectionLabs(c, kind, created.id, inp.labIds);
    return created;
  });
  item.labIds = inp.labIds;
  item.labCount = inp.labIds.length;
  return item;
}

// adminUpdateCollection replaces the editable fields and membership of one
// track or path.
export async function adminUpdateCollection(
  kind: CollectionKind,
  id: string,
  inp: AdminCollectionInput,
): Promise<AdminCollection> {
  const item = await tx(async (c) => {
    let row: Row | null = null;
    try {
      row = await c.one<Row>(
        `update ${kind.table} set
            slug = $2, title = $3, tagline = $4, description = $5, difficulty = $6,
            image = $7, icon = $8, accent = $9, sort_order = $10
         where id::text = $1
         returning ${adminCollectionColumns}`,
        [
          id,
          inp.slug,
          inp.title,
          inp.tagline,
          inp.description,
          inp.difficulty,
          inp.image,
          inp.icon,
          inp.accent,
          inp.sortOrder,
        ],
      );
    } catch (err) {
      throw wrapAdminError(err);
    }
    if (!row) throw new StoreError(E.notFound, "not found");
    const updated = mapAdminCollection(row);
    await replaceCollectionLabs(c, kind, updated.id, inp.labIds);
    return updated;
  });
  item.labIds = inp.labIds;
  item.labCount = inp.labIds.length;
  return item;
}

// adminDeleteCollection removes a track or path; membership cascades.
export async function adminDeleteCollection(
  kind: CollectionKind,
  id: string,
): Promise<void> {
  const affected = await exec(`delete from ${kind.table} where id::text = $1`, [id]);
  if (affected === 0) throw new StoreError(E.notFound, "not found");
  for (const table of ["collection_likes", "collection_enrollments"]) {
    await exec(
      `delete from ${table} where kind = $1 and collection_id::text = $2`,
      [kind.kind, id],
    );
  }
}

/* ------------------------------------------------------- recommended slides */

const recommendedColumns = `
    id::text, position, lab_slug, eyebrow, title, body, image_url, image_alt,
    cta_label, is_active, created_at, updated_at`;

function mapRecommendedSlide(row: Row): RecommendedSlide {
  return {
    id: str(row.id),
    position: num(row.position),
    labSlug: str(row.lab_slug),
    eyebrow: str(row.eyebrow),
    title: str(row.title),
    body: str(row.body),
    imageUrl: str(row.image_url),
    imageAlt: str(row.image_alt),
    ctaLabel: str(row.cta_label),
    isActive: bool(row.is_active),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

// recommendedSlides lists the dashboard carousel. Public callers only see
// active slides whose linked lab still exists.
export async function recommendedSlides(
  includeInactive: boolean,
): Promise<RecommendedSlide[]> {
  let query = `select ${recommendedColumns} from recommended_slides`;
  if (includeInactive) {
    query += " order by position, created_at, id";
  } else {
    query += ` where is_active
    and (lab_slug = '' or exists (select 1 from labs l where l.slug = recommended_slides.lab_slug))
    order by position, created_at, id`;
  }

  const rows = await q<Row>(query);
  return rows.map(mapRecommendedSlide);
}

// labSlugExists reports whether a slide links to a real catalog entry.
export async function labSlugExists(slug: string): Promise<boolean> {
  const row = await one<Row>(
    `select exists (select 1 from labs where slug = $1) as found`,
    [slug],
  );
  return bool(row?.found);
}

// createRecommendedSlide appends a slide unless an explicit position is given.
export async function createRecommendedSlide(
  inp: RecommendedSlideInput,
): Promise<RecommendedSlide> {
  let position = 10;
  if (inp.position !== undefined) {
    position = inp.position;
  } else {
    const next = await one<Row>(
      `select coalesce(max(position), 0) + 10 as position from recommended_slides`,
    );
    position = num(next?.position);
  }

  const row = await one<Row>(
    `insert into recommended_slides
        (position, lab_slug, eyebrow, title, body, image_url, image_alt, cta_label, is_active)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning ${recommendedColumns}`,
    [
      position,
      inp.labSlug,
      inp.eyebrow,
      inp.title,
      inp.body,
      inp.imageUrl,
      inp.imageAlt,
      inp.ctaLabel,
      inp.isActive,
    ],
  );
  if (!row) throw new Error("insert recommended slide: no row returned");
  return mapRecommendedSlide(row);
}

// updateRecommendedSlide replaces the editable fields of one slide.
export async function updateRecommendedSlide(
  id: string,
  inp: RecommendedSlideInput,
): Promise<RecommendedSlide> {
  const row = await one<Row>(
    `update recommended_slides set
        position = coalesce($2, position),
        lab_slug = $3, eyebrow = $4, title = $5, body = $6,
        image_url = $7, image_alt = $8, cta_label = $9, is_active = $10, updated_at = now()
     where id::text = $1
     returning ${recommendedColumns}`,
    [
      id,
      inp.position ?? null,
      inp.labSlug,
      inp.eyebrow,
      inp.title,
      inp.body,
      inp.imageUrl,
      inp.imageAlt,
      inp.ctaLabel,
      inp.isActive,
    ],
  );
  if (!row) throw new StoreError(E.notFound, "not found");
  return mapRecommendedSlide(row);
}

// deleteRecommendedSlide removes one slide.
export async function deleteRecommendedSlide(id: string): Promise<void> {
  const affected = await exec(`delete from recommended_slides where id::text = $1`, [id]);
  if (affected === 0) throw new StoreError(E.notFound, "not found");
}
