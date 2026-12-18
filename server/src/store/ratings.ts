// Ported from api/internal/store/ratings.go.

import { one, tx } from "../db.js";
import { num, str, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";

// LabRating is the community verdict for one lab after a rate request.
export interface LabRating {
  rating: number;
  count: number;
  myRating: number;
}

// rateLab records one account's rating and refreshes the catalog average.
// labs.rating stays the single value the catalog sorts on; the per-account
// rows are authoritative whenever at least one operator has rated the lab.
export async function rateLab(slug: string, clientId: string, stars: number): Promise<LabRating> {
  const lab = await one<Row>(
    `select id::text as id from labs where slug = $1 and is_active and not admin_only and (release_at <= now() or public_open)`,
    [slug],
  );
  if (!lab) throw new StoreError(E.notFound);
  const labId = str(lab.id);

  return tx(async (c) => {
    await c.exec(
      `
      insert into lab_ratings (client_id, lab_id, stars)
      values ($1, $2, $3)
      on conflict (client_id, lab_id) do update
         set stars = excluded.stars, updated_at = now()`,
      [clientId, labId, stars],
    );

    await c.exec(
      `
      update labs l
         set rating = coalesce((
                 select round(avg(r.stars)::numeric, 1) from lab_ratings r where r.lab_id = l.id
             ), l.rating)
       where l.id = $1`,
      [labId],
    );

    const row = await c.one<Row>(
      `
      select l.rating::float8 as rating,
             (select count(*)::int from lab_ratings r where r.lab_id = l.id) as count
      from labs l where l.id = $1`,
      [labId],
    );
    return {
      rating: row ? num(row.rating) : 0,
      count: row ? num(row.count) : 0,
      myRating: stars,
    };
  });
}
