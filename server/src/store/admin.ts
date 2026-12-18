// Admin catalog store, ported from api/internal/store/admin.go.
//
// SQL expressions are aliased explicitly because Prisma raw queries return
// rows keyed by result-column name; the Go code scanned positionally.

import crypto from "node:crypto";
import { tx, q, one, exec, type Tx } from "../db.js";
import { StoreError, E } from "../errors.js";
import { str, num, bool, date, isUniqueViolation, type Row } from "../row.js";
import type {
  AdminLab,
  AdminLabInput,
  AdminOverview,
  AdminTrack,
} from "../models.js";

// HashFlag returns the lowercase hex SHA-256 of a trimmed flag. It is the one
// canonical hashing routine used by both seeding paths and the admin portal.
export function hashFlag(flag: string): string {
  return crypto.createHash("sha256").update(flag.trim()).digest("hex");
}

const adminColumns = `
    l.id::text as id, l.slug, l.title, l.tagline, l.description, l.narrative, l.objective, coalesce(l.thumbnail_url, '') as thumbnail,
    l.lab_type, l.difficulty, l.os, l.category, l.points, l.rating::float8 as rating,
    coalesce(l.badge, '') as badge, l.release_date::text as release_date, l.release_at, l.featured, l.is_demo, l.is_active,
    l.public_open,
    coalesce(l.access_tier, 'free') as access_tier,
    coalesce(l.download_url, '') as download_url, coalesce(l.download_format, '') as download_format,
    coalesce(l.download_size_mb, 0) as download_size_mb, coalesce(l.download_sha256, '') as download_sha256,
    coalesce(l.download_key, '') as download_key,
    coalesce(l.hosted_url, '') as hosted_url, coalesce(l.hosted_provider, '') as hosted_provider,
    (l.flag_sha256 is not null) as flag_set,
    (l.user_flag_sha256 is not null) as user_flag_set,
    (l.root_flag_sha256 is not null) as root_flag_set,
    (select count(*)::int from solves s where s.lab_id = l.id) as solves,
    l.created_at, l.updated_at`;

export function scanAdminLab(row: Row): AdminLab {
  return {
    id: str(row.id),
    slug: str(row.slug),
    title: str(row.title),
    tagline: str(row.tagline),
    description: str(row.description),
    narrative: str(row.narrative),
    objective: str(row.objective),
    thumbnail: str(row.thumbnail),
    labType: str(row.lab_type),
    difficulty: str(row.difficulty),
    os: str(row.os),
    category: str(row.category),
    points: num(row.points),
    rating: num(row.rating),
    badge: str(row.badge),
    releaseDate: str(row.release_date),
    releaseAt: date(row.release_at),
    accessTier: str(row.access_tier),
    featured: bool(row.featured),
    isDemo: bool(row.is_demo),
    isActive: bool(row.is_active),
    publicOpen: bool(row.public_open),
    downloadUrl: str(row.download_url),
    downloadFormat: str(row.download_format),
    downloadSizeMb: num(row.download_size_mb),
    downloadSha256: str(row.download_sha256),
    downloadKey: str(row.download_key),
    hostedUrl: str(row.hosted_url),
    hostedProvider: str(row.hosted_provider),
    flagSet: bool(row.flag_set),
    userFlagSet: bool(row.user_flag_set),
    rootFlagSet: bool(row.root_flag_set),
    hints: [],
    tracks: [],
    solves: num(row.solves),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

// AdminLabs returns every catalog entry, including drafts, newest edit first.
export async function adminLabs(): Promise<AdminLab[]> {
  let rows: Row[];
  try {
    rows = await q(
      "select " + adminColumns + " from labs l order by l.updated_at desc, l.title asc",
    );
  } catch (err) {
    throw new Error(`admin labs: ${errMessage(err)}`);
  }

  const labs: AdminLab[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    const lab = scanAdminLab(row);
    index.set(lab.id, labs.length);
    labs.push(lab);
  }

  let hintRows: Row[];
  try {
    hintRows = await q(
      `select lab_id::text as lab_id, body from lab_hints order by lab_id, position`,
    );
  } catch (err) {
    throw new Error(`admin hints: ${errMessage(err)}`);
  }
  for (const row of hintRows) {
    const labID = str(row.lab_id);
    const i = index.get(labID);
    if (i !== undefined) labs[i].hints.push(str(row.body));
  }

  let trackRows: Row[];
  try {
    trackRows = await q(
      `
		select tl.lab_id::text as lab_id, t.slug
		from track_labs tl
		join tracks t on t.id = tl.track_id
		order by t.sort_order, tl.position`,
    );
  } catch (err) {
    throw new Error(`admin tracks: ${errMessage(err)}`);
  }
  for (const row of trackRows) {
    const labID = str(row.lab_id);
    const i = index.get(labID);
    if (i !== undefined) labs[i].tracks.push(str(row.slug));
  }

  return labs;
}

// AdminLabByID returns one entry with hints and track membership.
export async function adminLabByID(id: string): Promise<AdminLab> {
  const row = await one(
    "select " + adminColumns + " from labs l where l.id::text = $1",
    [id],
  );
  if (!row) throw new StoreError(E.notFound);
  const lab = scanAdminLab(row);

  let hintRows: Row[];
  try {
    hintRows = await q(
      `select body from lab_hints where lab_id::text = $1 order by position`,
      [id],
    );
  } catch (err) {
    throw new Error(`admin lab hints: ${errMessage(err)}`);
  }
  for (const hintRow of hintRows) {
    lab.hints.push(str(hintRow.body));
  }

  let trackRows: Row[];
  try {
    trackRows = await q(
      `
		select t.slug
		from track_labs tl
		join tracks t on t.id = tl.track_id
		where tl.lab_id::text = $1
		order by t.sort_order, tl.position`,
      [id],
    );
  } catch (err) {
    throw new Error(`admin lab tracks: ${errMessage(err)}`);
  }
  for (const trackRow of trackRows) {
    lab.tracks.push(str(trackRow.slug));
  }

  return lab;
}

// AdminOverview counts every entry, not just published ones.
export async function adminOverview(): Promise<AdminOverview> {
  let row: Row | null;
  try {
    row = await one(`
		select
			count(*)::int as total,
			count(*) filter (where is_active)::int as active,
			count(*) filter (where not is_active)::int as drafts,
			count(*) filter (where lab_type = 'challenge' and is_active)::int as challenges,
			coalesce((select count(*)::int from solves), 0) as solves,
			coalesce(sum(points) filter (where is_active), 0)::int as points_available
		from labs`);
  } catch (err) {
    throw new Error(`admin overview: ${errMessage(err)}`);
  }
  if (!row) throw new Error("admin overview: no row returned");
  return {
    total: num(row.total),
    active: num(row.active),
    drafts: num(row.drafts),
    challenges: num(row.challenges),
    solves: num(row.solves),
    pointsAvailable: num(row.points_available),
  };
}

// AdminTracks lists tracks with the number of operations attached to them.
export async function adminTracks(): Promise<AdminTrack[]> {
  let rows: Row[];
  try {
    rows = await q(`
		select t.id::text as id, t.slug, t.title,
			(select count(*)::int from track_labs tl where tl.track_id = t.id) as lab_count
		from tracks t
		order by t.sort_order, t.title`);
  } catch (err) {
    throw new Error(`admin track list: ${errMessage(err)}`);
  }
  const tracks: AdminTrack[] = [];
  for (const row of rows) {
    tracks.push({
      id: str(row.id),
      slug: str(row.slug),
      title: str(row.title),
      labCount: num(row.lab_count),
    });
  }
  return tracks;
}

function isZeroTime(d: Date | undefined | null): boolean {
  if (!d) return true;
  const t = d.getTime();
  if (isNaN(t)) return true;
  return t <= 0 || d.getUTCFullYear() <= 1;
}

function formatDateUTC(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// AdminCreateLab inserts a lab, its hints and its track membership atomically.
export async function adminCreateLab(input: AdminLabInput): Promise<AdminLab> {
  const id = await tx(async (c) => {
    let release = input.releaseAt;
    if (isZeroTime(release)) {
      release = new Date();
    }
    let releaseDate = input.releaseDate;
    if (releaseDate === "") {
      releaseDate = formatDateUTC(release);
    }

    let row: Row | null;
    try {
      row = await c.one(
        `
		insert into labs (
			slug, title, tagline, description, narrative, objective, thumbnail_url,
			lab_type, difficulty, os, category,
			points, rating, badge, release_date, release_at, featured, is_demo, is_active,
			public_open, access_tier,
			download_url, download_format, download_size_mb, download_sha256, download_key,
			hosted_url, hosted_provider, flag_sha256, user_flag_sha256, root_flag_sha256
		) values (
			$1, $2, $3, $4, $5, $6, nullif($7, ''), $8, $9, $10, $11,
			$12, $13, nullif($14, ''), $15::date, $16, $17, $18, $19,
			$20, $21,
			nullif($22, ''), nullif($23, ''), nullif($24, 0), nullif($25, ''),
			nullif($26, ''),
			nullif($27, ''), nullif($28, ''), nullif($29, ''), nullif($30, ''), nullif($31, '')
		)
		returning id::text as id`,
        [
          input.slug,
          input.title,
          input.tagline,
          input.description,
          input.narrative,
          input.objective,
          input.thumbnail,
          input.labType,
          input.difficulty,
          input.os,
          input.category,
          input.points,
          input.rating,
          input.badge,
          releaseDate,
          release,
          input.featured,
          input.isDemo,
          input.isActive,
          input.publicOpen,
          input.accessTier,
          input.downloadUrl,
          input.downloadFormat,
          input.downloadSizeMb,
          input.downloadSha256,
          input.downloadKey,
          input.hostedUrl,
          input.hostedProvider,
          input.flagHash,
          input.userFlagHash,
          input.rootFlagHash,
        ],
      );
    } catch (err) {
      throw wrapAdminErr(err, "insert lab");
    }
    if (!row) throw new Error("insert lab: no row returned");
    const newID = str(row.id);

    await replaceHints(c, newID, input.hints);
    await replaceTracks(c, newID, input.tracks);
    return newID;
  });
  return adminLabByID(id);
}

// AdminUpdateLab replaces a lab row, its hints and its track membership.
export async function adminUpdateLab(
  id: string,
  input: AdminLabInput,
): Promise<AdminLab> {
  const updatedID = await tx(async (c) => {
    let existing: Row | null;
    try {
      existing = await c.one(
        `select coalesce(flag_sha256, '') as flag_sha256, coalesce(user_flag_sha256, '') as user_flag_sha256, coalesce(root_flag_sha256, '') as root_flag_sha256
		   from labs where id::text = $1 for update`,
        [id],
      );
    } catch (err) {
      throw new Error(`lock lab: ${errMessage(err)}`);
    }
    if (!existing) throw new StoreError(E.notFound);
    const existingFlag = str(existing.flag_sha256);
    const existingUser = str(existing.user_flag_sha256);
    const existingRoot = str(existing.root_flag_sha256);

    let finalFlag = "";
    let finalUser = "";
    let finalRoot = "";
    if (input.labType === "challenge") {
      finalFlag = input.flagHash;
      if (finalFlag === "") {
        finalFlag = existingFlag;
      }
      if (finalFlag === "") {
        throw new StoreError(E.flagRequired);
      }
    } else if (
      input.labType === "hosted" &&
      (input.hostedProvider === "fly" || input.hostedProvider === "northflank")
    ) {
      // Session-hosted labs prove the flag per container, so there is no
      // static user/root pair to require here.
      finalUser = existingUser;
      finalRoot = existingRoot;
    } else {
      finalUser = input.userFlagHash;
      if (finalUser === "") {
        finalUser = existingUser;
      }
      finalRoot = input.rootFlagHash;
      if (finalRoot === "") {
        finalRoot = existingRoot;
      }
      if (finalUser === "" || finalRoot === "") {
        throw new StoreError(E.flagsRequired);
      }
    }

    let release = input.releaseAt;
    if (isZeroTime(release)) {
      release = new Date();
    }
    let releaseDate = input.releaseDate;
    if (releaseDate === "") {
      releaseDate = formatDateUTC(release);
    }

    let affected: number;
    try {
      affected = await c.exec(
        `
		update labs set
			slug = $2, title = $3, tagline = $4, description = $5,
			narrative = $6, objective = $7, thumbnail_url = nullif($8, ''),
			lab_type = $9, difficulty = $10, os = $11, category = $12,
			points = $13, rating = $14, badge = nullif($15, ''),
			release_date = $16::date, release_at = $17, featured = $18,
			is_demo = $19, is_active = $20, public_open = $21,
			access_tier = $22,
			download_url = nullif($23, ''), download_format = nullif($24, ''),
			download_size_mb = nullif($25, 0), download_sha256 = nullif($26, ''),
			download_key = nullif($27, ''),
			hosted_url = nullif($28, ''), hosted_provider = nullif($29, ''),
			flag_sha256 = nullif($30, ''), user_flag_sha256 = nullif($31, ''),
			root_flag_sha256 = nullif($32, ''), updated_at = now()
		where id::text = $1`,
        [
          id,
          input.slug,
          input.title,
          input.tagline,
          input.description,
          input.narrative,
          input.objective,
          input.thumbnail,
          input.labType,
          input.difficulty,
          input.os,
          input.category,
          input.points,
          input.rating,
          input.badge,
          releaseDate,
          release,
          input.featured,
          input.isDemo,
          input.isActive,
          input.publicOpen,
          input.accessTier,
          input.downloadUrl,
          input.downloadFormat,
          input.downloadSizeMb,
          input.downloadSha256,
          input.downloadKey,
          input.hostedUrl,
          input.hostedProvider,
          finalFlag,
          finalUser,
          finalRoot,
        ],
      );
    } catch (err) {
      throw wrapAdminErr(err, "update lab");
    }
    if (affected === 0) {
      throw new StoreError(E.notFound);
    }

    await replaceHints(c, id, input.hints);
    await replaceTracks(c, id, input.tracks);
    return id;
  });
  return adminLabByID(updatedID);
}

// AdminDeleteLab removes a lab. Hints, track links and solves cascade.
export async function adminDeleteLab(id: string): Promise<void> {
  let affected: number;
  try {
    affected = await exec(`delete from labs where id::text = $1`, [id]);
  } catch (err) {
    throw new Error(`delete lab: ${errMessage(err)}`);
  }
  if (affected === 0) {
    throw new StoreError(E.notFound);
  }
}

async function replaceHints(c: Tx, labID: string, hints: string[]): Promise<void> {
  try {
    await c.exec(`delete from lab_hints where lab_id::text = $1`, [labID]);
  } catch (err) {
    throw new Error(`clear hints: ${errMessage(err)}`);
  }
  let position = 0;
  for (const raw of hints) {
    const body = raw.trim();
    if (body === "") continue;
    position++;
    try {
      await c.exec(
        `insert into lab_hints (lab_id, position, body) values ($1::uuid, $2, $3)`,
        [labID, position, body],
      );
    } catch (err) {
      throw new Error(`insert hint: ${errMessage(err)}`);
    }
  }
}

async function replaceTracks(c: Tx, labID: string, tracks: string[]): Promise<void> {
  try {
    await c.exec(`delete from track_labs where lab_id::text = $1`, [labID]);
  } catch (err) {
    throw new Error(`clear track links: ${errMessage(err)}`);
  }
  let position = 0;
  const seen = new Set<string>();
  for (const raw of tracks) {
    const slug = raw.trim();
    if (slug === "" || seen.has(slug)) continue;
    seen.add(slug);
    position++;
    let affected: number;
    try {
      affected = await c.exec(
        `
			insert into track_labs (track_id, lab_id, position)
			select id, $2::uuid, $3 from tracks where slug = $1`,
        [slug, labID, position],
      );
    } catch (err) {
      throw new Error(`insert track link: ${errMessage(err)}`);
    }
    if (affected === 0) {
      throw new StoreError(E.invalidTrack, `${E.invalidTrack}: ${slug}`);
    }
  }
}

export function wrapAdminErr(err: unknown, op: string): Error {
  if (isUniqueViolation(err)) {
    return new StoreError(E.slugTaken);
  }
  return new Error(`${op}: ${errMessage(err)}`);
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
