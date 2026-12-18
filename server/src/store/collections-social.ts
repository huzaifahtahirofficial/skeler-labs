// Ported from api/internal/store/collections_social.go.

import { q, one, exec } from "../db.js";
import { str, num, bool, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import type { CollectionKind } from "./paths-admin.js";

// CollectionSocial is the per-collection reaction state attached to public
// track and path payloads. Likes are a public count; liked and enrolled are
// scoped to the requesting client (the zero value when nobody is identified).
export interface CollectionSocial {
  likes: number;
  liked: boolean;
  enrolled: boolean;
}

// collectionSocialBySlug reads like counts plus the caller's own like and
// enrollment state in one pass per collection kind. A missing client id simply
// yields false for the per-caller flags.
export async function collectionSocialBySlug(
  kind: CollectionKind,
  clientID: string,
): Promise<Record<string, CollectionSocial>> {
  const rows = await q<Row>(
    `select c.slug,
        (select count(*) from collection_likes cl
          where cl.kind = $1 and cl.collection_id = c.id)::int as likes,
        exists (select 1 from collection_likes cl
          where cl.kind = $1 and cl.collection_id = c.id and cl.client_id = $2) as liked,
        exists (select 1 from collection_enrollments ce
          where ce.kind = $1 and ce.collection_id = c.id and ce.client_id = $2) as enrolled
     from ${kind.table} c`,
    [kind.kind, clientID],
  );

  const out: Record<string, CollectionSocial> = {};
  for (const row of rows) {
    out[str(row.slug)] = {
      likes: num(row.likes),
      liked: bool(row.liked),
      enrolled: bool(row.enrolled),
    };
  }
  return out;
}

// collectionIDBySlug resolves the uuid a reaction row points at. Slug format is
// already validated by the HTTP layer; ErrNotFound covers a deleted collection.
export async function collectionIDBySlug(
  kind: CollectionKind,
  slug: string,
): Promise<string> {
  const row = await one<Row>(
    `select id::text as id from ${kind.table} where slug = $1`,
    [slug],
  );
  if (!row) throw new StoreError(E.notFound, "not found");
  return str(row.id);
}

// toggleCollectionLike flips the caller's like and returns the fresh public
// count. Deleting first keeps repeat calls honest even when two requests race.
export async function toggleCollectionLike(
  kind: CollectionKind,
  slug: string,
  clientID: string,
): Promise<{ likes: number; liked: boolean }> {
  const id = await collectionIDBySlug(kind, slug);

  const removed = await exec(
    `delete from collection_likes
      where kind = $1 and collection_id::text = $2 and client_id = $3`,
    [kind.kind, id, clientID],
  );
  const liked = removed === 0;
  if (liked) {
    await exec(
      `insert into collection_likes (kind, collection_id, client_id)
       values ($1, $2::uuid, $3)
       on conflict do nothing`,
      [kind.kind, id, clientID],
    );
  }

  const row = await one<Row>(
    `select count(*)::int as likes from collection_likes
      where kind = $1 and collection_id::text = $2`,
    [kind.kind, id],
  );
  return { likes: num(row?.likes), liked };
}

// toggleCollectionEnrollment flips the caller's bookmark for a module or path.
export async function toggleCollectionEnrollment(
  kind: CollectionKind,
  slug: string,
  clientID: string,
): Promise<boolean> {
  const id = await collectionIDBySlug(kind, slug);

  const removed = await exec(
    `delete from collection_enrollments
      where kind = $1 and collection_id::text = $2 and client_id = $3`,
    [kind.kind, id, clientID],
  );
  if (removed > 0) return false;
  await exec(
    `insert into collection_enrollments (kind, collection_id, client_id)
     values ($1, $2::uuid, $3)
     on conflict do nothing`,
    [kind.kind, id, clientID],
  );
  return true;
}
