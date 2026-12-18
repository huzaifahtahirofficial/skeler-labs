// Ported from api/internal/store/store.go.

import crypto from "node:crypto";
import { q, one, exec, tx, getDatabase } from "../db.js";
import { json, str, optStr, num, bool, date, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import {
  deriveLab,
  type Hint,
  type Lab,
  type LabPath,
  type LabPathLab,
  type Leaderboard,
  type LeaderRow,
  type LeaderYou,
  type Profile,
  type Solve,
  type Stats,
  type SubmitResult,
  type Track,
  type TrackLab,
  type TrackRef,
} from "../models.js";
import { organizationForClient } from "./organizations.js";

// --------------------------------------------------------------------------
// row mapping

// Every coalesce/aggregate expression carries an explicit alias so duplicate
// PostgreSQL column names cannot overwrite each other in a row object.
export const labColumns = `
    l.id::text as id, l.slug as slug, l.title as title, l.tagline as tagline,
    l.description as description, l.narrative as narrative, l.objective as objective,
    coalesce(l.thumbnail_url, '') as thumbnail,
    l.lab_type as lab_type, l.difficulty as difficulty,
    l.os as os, l.category as category, l.points as points, l.rating::float8 as rating,
    (select count(*)::int from lab_ratings lr where lr.lab_id = l.id) as rating_count,
    l.solves_count as solves_count, l.likes as likes,
    coalesce(l.badge, '') as badge, l.release_date::text as release_date, l.release_at as release_at,
    l.featured as featured, l.is_demo as is_demo, l.public_open as public_open,
    coalesce(l.access_tier, 'free') as access_tier,
    coalesce(l.download_url, '') as download_url, coalesce(l.download_format, '') as download_format,
    coalesce(l.download_size_mb, 0) as download_size_mb, coalesce(l.download_sha256, '') as download_sha256,
    coalesce(l.download_key, '') as download_key,
    coalesce(l.hosted_url, '') as hosted_url, coalesce(l.hosted_provider, '') as hosted_provider,
    coalesce(l.runtime_image, '') as runtime_image,
    (l.flag_sha256 is not null) as has_flag,
    (l.user_flag_sha256 is not null and l.root_flag_sha256 is not null) as flags_ready,
    (select count(*)::int from lab_hints h where h.lab_id = l.id) as hint_count`;

export function scanLab(row: Row): Lab {
  const lab: Lab = {
    slug: str(row.slug),
    title: str(row.title),
    tagline: str(row.tagline),
    description: optStr(row.description),
    narrative: optStr(row.narrative),
    objective: optStr(row.objective),
    thumbnail: optStr(row.thumbnail),
    labType: str(row.lab_type),
    difficulty: str(row.difficulty),
    os: str(row.os),
    category: str(row.category),
    points: num(row.points),
    rating: num(row.rating),
    ratingCount: num(row.rating_count),
    solves: num(row.solves_count),
    likes: num(row.likes),
    badge: optStr(row.badge),
    releaseDate: str(row.release_date),
    releaseAt: date(row.release_at),
    month: "",
    monthLabel: "",
    dropWeek: 0,
    featured: bool(row.featured),
    isDemo: bool(row.is_demo),
    publicOpen: bool(row.public_open),
    solved: false,
    userSolved: false,
    rootSolved: false,
    flagMode: "",
    flagsReady: false,
    accessTier: str(row.access_tier),
    _dlUrl: str(row.download_url),
    _dlFormat: str(row.download_format),
    _dlSizeMb: num(row.download_size_mb),
    _dlSha: str(row.download_sha256),
    _dlKey: str(row.download_key),
    _hostedUrl: str(row.hosted_url),
    _hostedProvider: str(row.hosted_provider),
    _runtimeImage: str(row.runtime_image),
    _hintCount: num(row.hint_count),
    _hasFlag: bool(row.has_flag),
    _flagsReady: bool(row.flags_ready),
  };
  deriveLab(lab);
  // Go marks Runnable with omitempty, so a false value is omitted from JSON.
  if (lab.runnable === false) lab.runnable = undefined;
  return lab;
}

// LabFilter is the validated input for listLabs.
export interface LabFilter {
  type: string;
  difficulty: string;
  os: string;
  query: string;
  track: string;
  // month filters by UTC calendar month in "YYYY-MM" form.
  month: string;
  sort: string;
  limit: number;
  offset: number;
  clientId: string;
  // admin widens visibility to entries reserved for the operator.
  admin: boolean;
}

export async function ping(): Promise<void> {
  await getDatabase().pool.query("select 1");
}

// --------------------------------------------------------------------------
// labs

export async function listLabs(f: LabFilter): Promise<[Lab[], number]> {
  const where: string[] = ["l.is_active"];
  if (f.admin) {
    where.push("(l.admin_only or l.release_at <= now() or l.public_open)");
  } else {
    where.push("not l.admin_only", "(l.release_at <= now() or l.public_open)");
  }
  const args: unknown[] = [];

  if (f.type !== "") {
    args.push(f.type);
    where.push(`l.lab_type = $${args.length}`);
  }
  if (f.difficulty !== "") {
    args.push(f.difficulty);
    where.push(`l.difficulty = $${args.length}`);
  }
  if (f.os !== "") {
    args.push(f.os);
    where.push(`l.os = $${args.length}`);
  }
  if (f.month !== "") {
    args.push(f.month + "-01");
    where.push(
      `l.release_at >= $${args.length}::date and l.release_at < $${args.length}::date + interval '1 month'`,
    );
  }
  if (f.query !== "") {
    args.push("%" + f.query + "%");
    const n = args.length;
    where.push(
      `(l.title ilike $${n} or l.tagline ilike $${n} or l.category ilike $${n} or l.os ilike $${n})`,
    );
  }
  if (f.track !== "") {
    args.push(f.track);
    where.push(
      `exists (select 1 from track_labs tl join tracks t on t.id = tl.track_id where tl.lab_id = l.id and t.slug = $${args.length})`,
    );
  }

  const whereSQL = where.join(" and ");

  let order = "l.featured desc, l.release_date desc, l.title asc";
  switch (f.sort) {
    case "points":
      order = "l.points desc, l.release_date desc";
      break;
    case "rating":
      order = "l.rating desc, l.solves_count desc";
      break;
    case "az":
      order = "l.title asc";
      break;
    case "newest":
    case "":
      order = "l.featured desc, l.release_date desc, l.title asc";
      break;
  }

  args.push(f.limit, f.offset);
  const query =
    "select " +
    labColumns +
    ", count(*) over()::int as total_rows from labs l " +
    "where " +
    whereSQL +
    ` order by ${order} limit $${args.length - 1} offset $${args.length}`;

  const rows = await q<Row>(query, args);
  let total = 0;
  const labs: Lab[] = [];
  for (const row of rows) {
    const lab = scanLab(row);
    total = num(row.total_rows);
    labs.push(lab);
  }

  if (f.clientId !== "") {
    const solved = await solvedSlugs(f.clientId);
    for (const lab of labs) {
      lab.solved = solved[lab.slug] === true;
    }
  }

  return [labs, total];
}

// getLab loads the lab, its hints, its tracks and the caller's solve state in a
// single round trip.
export async function getLab(slug: string, clientId: string, admin: boolean): Promise<Lab> {
  const visibility = admin
    ? "l.is_active and (l.admin_only or l.release_at <= now() or l.public_open)"
    : "l.is_active and not l.admin_only and (l.release_at <= now() or l.public_open)";

  const row = await one<Row>(
    `
    select ${labColumns},
      coalesce((
        select json_agg(json_build_object('position', h.position, 'body', h.body) order by h.position)
        from lab_hints h where h.lab_id = l.id
      ), '[]'::json) as hints,
      coalesce((
        select json_agg(json_build_object('slug', t.slug, 'title', t.title) order by t.sort_order)
        from track_labs tl join tracks t on t.id = tl.track_id
        where tl.lab_id = l.id
      ), '[]'::json) as tracks,
      exists(select 1 from lab_stages st where st.client_id = $2 and st.lab_id = l.id and st.stage = 'user') as user_solved,
      exists(select 1 from lab_stages st where st.client_id = $2 and st.lab_id = l.id and st.stage = 'root') as root_solved,
      exists(select 1 from solves s where s.client_id = $2 and s.lab_id = l.id) as solved,
      coalesce((select r.stars from lab_ratings r where r.client_id = $2 and r.lab_id = l.id), 0) as my_rating
    from labs l
    where l.slug = $1 and ${visibility}`,
    [slug, clientId],
  );
  if (!row) throw new StoreError(E.notFound);

  const lab = scanLab(row);

  const hints = decodeHints(row.hints);
  if (hints.length > 0) lab.hints = hints;
  const tracks = decodeTrackRefs(row.tracks);
  if (tracks.length > 0) lab.tracks = tracks;

  lab.solved = bool(row.solved);
  lab.userSolved = bool(row.user_solved);
  lab.rootSolved = bool(row.root_solved);
  const myRating = num(row.my_rating);
  lab.myRating = myRating !== 0 ? myRating : undefined;

  return lab;
}

function decodeHints(raw: unknown): Hint[] {
  const parsed = json<unknown>(raw);
  if (parsed === null || parsed === undefined) return [];
  if (!Array.isArray(parsed)) throw new Error("lab hints");
  return parsed.map((item) => {
    const h = (item ?? {}) as Row;
    return { position: num(h.position), body: str(h.body) };
  });
}

function decodeTrackRefs(raw: unknown): TrackRef[] {
  const parsed = json<unknown>(raw);
  if (parsed === null || parsed === undefined) return [];
  if (!Array.isArray(parsed)) throw new Error("lab tracks");
  return parsed.map((item) => {
    const t = (item ?? {}) as Row;
    return { slug: str(t.slug), title: str(t.title) };
  });
}

// stats counts the catalogue with the same visibility rules as listLabs.
export async function stats(admin: boolean): Promise<Stats> {
  const visibility = admin
    ? "(admin_only or release_at <= now() or public_open)"
    : "not admin_only and (release_at <= now() or public_open)";
  const row = await one<Row>(`
    select
      count(*)::int as total,
      count(*) filter (where lab_type = 'download')::int as downloads,
      count(*) filter (where lab_type = 'hosted')::int as hosted,
      count(*) filter (where lab_type = 'challenge')::int as challenges,
      coalesce(sum(points), 0)::int as points_available
    from labs where is_active and ${visibility}`);
  if (!row) {
    return { total: 0, downloads: 0, hosted: 0, challenges: 0, pointsAvailable: 0 };
  }
  return {
    total: num(row.total),
    downloads: num(row.downloads),
    hosted: num(row.hosted),
    challenges: num(row.challenges),
    pointsAvailable: num(row.points_available),
  };
}

// --------------------------------------------------------------------------
// tracks and paths

interface CollectionSocial {
  likes: number;
  liked: boolean;
  enrolled: boolean;
}

async function collectionSocialBySlug(
  kind: "track" | "path",
  clientId: string,
): Promise<Record<string, CollectionSocial>> {
  const table = kind === "track" ? "tracks" : "lab_paths";
  const rows = await q<Row>(
    `
    select c.slug as slug,
      (select count(*) from collection_likes cl
        where cl.kind = $1 and cl.collection_id = c.id)::int as likes,
      exists (select 1 from collection_likes cl
        where cl.kind = $1 and cl.collection_id = c.id and cl.client_id = $2) as liked,
      exists (select 1 from collection_enrollments ce
        where ce.kind = $1 and ce.collection_id = c.id and ce.client_id = $2) as enrolled
    from ${table} c`,
    [kind, clientId],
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

export async function tracks(clientId: string): Promise<Track[]> {
  const rows = await q<Row>(`
    select slug, title, tagline, description, difficulty, image, icon, accent
    from tracks order by sort_order`);

  const list: Track[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    const t: Track = {
      slug: str(row.slug),
      title: str(row.title),
      tagline: str(row.tagline),
      description: str(row.description),
      difficulty: str(row.difficulty),
      image: str(row.image),
      icon: str(row.icon),
      accent: str(row.accent),
      labCount: 0,
      solvedCount: 0,
      likes: 0,
      liked: false,
      enrolled: false,
      labs: [],
    };
    index.set(t.slug, list.length);
    list.push(t);
  }

  let solved: Record<string, boolean> = {};
  if (clientId !== "") {
    solved = await solvedSlugs(clientId);
  }

  const memberRows = await q<Row>(`
    select t.slug as track_slug, l.slug as slug, l.title as title, l.difficulty as difficulty,
           l.lab_type as lab_type, l.points as points
    from track_labs tl
    join tracks t on t.id = tl.track_id
    join labs l on l.id = tl.lab_id
    where l.is_active and not l.admin_only and (l.release_at <= now() or l.public_open)
    order by t.sort_order, tl.position`);

  for (const row of memberRows) {
    const trackSlug = str(row.track_slug);
    const lab: TrackLab = {
      slug: str(row.slug),
      title: str(row.title),
      difficulty: str(row.difficulty),
      labType: str(row.lab_type),
      points: num(row.points),
      solved: false,
    };
    lab.solved = solved[lab.slug] === true;
    const i = index.get(trackSlug);
    if (i !== undefined) {
      list[i].labs.push(lab);
      list[i].labCount++;
      if (lab.solved) list[i].solvedCount++;
    }
  }

  const social = await collectionSocialBySlug("track", clientId);
  for (const track of list) {
    const stat = social[track.slug];
    if (stat) {
      track.likes = stat.likes;
      track.liked = stat.liked;
      track.enrolled = stat.enrolled;
    }
  }
  return list;
}

export async function paths(clientId: string): Promise<LabPath[]> {
  const rows = await q<Row>(`
    select slug, title, tagline, description, difficulty, image, icon, accent
    from lab_paths order by sort_order, title`);

  const list: LabPath[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    const p: LabPath = {
      slug: str(row.slug),
      title: str(row.title),
      tagline: str(row.tagline),
      description: str(row.description),
      difficulty: str(row.difficulty),
      image: str(row.image),
      icon: str(row.icon),
      accent: str(row.accent),
      labCount: 0,
      solvedCount: 0,
      likes: 0,
      liked: false,
      enrolled: false,
      labs: [],
    };
    index.set(p.slug, list.length);
    list.push(p);
  }

  let solved: Record<string, boolean> = {};
  if (clientId !== "") {
    solved = await solvedSlugs(clientId);
  }

  const memberRows = await q<Row>(`
    select p.slug as path_slug, l.slug as slug, l.title as title, l.difficulty as difficulty,
           l.category as category, l.lab_type as lab_type, l.points as points
    from lab_path_labs pl
    join lab_paths p on p.id = pl.path_id
    join labs l on l.id = pl.lab_id
    where l.is_active and not l.admin_only and (l.release_at <= now() or l.public_open)
    order by p.sort_order, pl.position`);

  for (const row of memberRows) {
    const pathSlug = str(row.path_slug);
    const lab: LabPathLab = {
      slug: str(row.slug),
      title: str(row.title),
      difficulty: str(row.difficulty),
      category: str(row.category),
      labType: str(row.lab_type),
      points: num(row.points),
      solved: false,
    };
    lab.solved = solved[lab.slug] === true;
    const i = index.get(pathSlug);
    if (i !== undefined) {
      list[i].labs.push(lab);
      list[i].labCount++;
      if (lab.solved) list[i].solvedCount++;
    }
  }

  const social = await collectionSocialBySlug("path", clientId);
  for (const path of list) {
    const stat = social[path.slug];
    if (stat) {
      path.likes = stat.likes;
      path.liked = stat.liked;
      path.enrolled = stat.enrolled;
    }
  }
  return list;
}

// --------------------------------------------------------------------------
// profile and leaderboard

export async function profile(clientId: string): Promise<Profile> {
  const rows = await q<Row>(
    `
    select l.slug as slug, l.title as title, l.lab_type as lab_type,
           coalesce(l.thumbnail_url, '') as thumbnail, s.points as points, s.solved_at as solved_at
    from solves s
    join labs l on l.id = s.lab_id
    where s.client_id = $1
    order by s.solved_at desc`,
    [clientId],
  );

  const p: Profile = {
    clientId,
    handle: handleFor(clientId),
    xp: 0,
    level: 0,
    rank: "",
    rankGrade: "",
    rankLabel: "",
    xpIntoLevel: 0,
    xpForNext: 0,
    levelStart: 0,
    levelEnd: 0,
    solves: 0,
    invites: 0,
    streakWeeks: 0,
    downloads: 0,
    hosted: 0,
    challenge: 0,
    solvedLabs: [],
  };
  const times: Date[] = [];
  for (const row of rows) {
    const sv: Solve = {
      slug: str(row.slug),
      title: str(row.title),
      labType: str(row.lab_type),
      thumbnail: optStr(row.thumbnail),
      points: num(row.points),
      solvedAt: date(row.solved_at),
    };
    p.xp += sv.points;
    p.solves++;
    p.solvedLabs.push(sv);
    times.push(sv.solvedAt);
    switch (sv.labType) {
      case "download":
        p.downloads++;
        break;
      case "hosted":
        p.hosted++;
        break;
      case "challenge":
        p.challenge++;
        break;
    }
  }

  const [level, rank, grade, into, span] = levelForXP(p.xp);
  p.level = level;
  p.rank = rank;
  p.rankGrade = grade;
  p.xpIntoLevel = into;
  p.xpForNext = span;
  p.rankLabel = rankLabel(p.rank, p.rankGrade);
  p.levelStart = p.xp - p.xpIntoLevel;
  p.levelEnd = p.levelStart + p.xpForNext;
  p.streakWeeks = streakWeeks(times);

  const icons = await rankIconMap();
  const icon = icons[p.rank];
  p.rankIcon = icon ? icon : undefined;

  if (p.rank === "Elite") {
    const position = await globalPosition(clientId);
    p.rankPosition = position === 0 ? undefined : position;
  }

  const org = await organizationForClient(clientId);
  p.organization = org ?? undefined;
  // Go's Profile JSON tag for this counter is "challenges"; the shared model
  // names the property "challenge", so emit the Go wire name.
  return { ...p, challenges: p.challenge, challenge: undefined } as unknown as Profile;
}

// globalPosition returns the one-based position of a signed-in account on the
// board, counting active accounts with more XP. Ties share a position. It
// returns 0 when clientId does not belong to an account.
export async function globalPosition(clientId: string): Promise<number> {
  const row = await one<Row>(
    `
    with totals as (
      select u.client_id, coalesce(sum(s.points), 0)::int as xp
      from users u
      left join solves s on s.client_id = u.client_id
      where u.status = 'active'
      group by u.client_id
    )
    select (select count(*)::int + 1 from totals o, totals m
            where m.client_id = $1 and o.xp > m.xp) as position
    from totals mine
    where mine.client_id = $1`,
    [clientId],
  );
  if (!row) return 0;
  return num(row.position);
}

export async function leaderboard(clientId: string): Promise<Leaderboard> {
  const icons = await rankIconMap();

  const rows = await q<Row>(
    `
    with totals as (
      select u.client_id, u.handle, coalesce(sum(s.points), 0)::int as xp
      from users u
      left join solves s on s.client_id = u.client_id
      where u.status = 'active'
      group by u.client_id, u.handle
    ), ranked as (
      select t.client_id, t.handle, t.xp,
             row_number() over (order by t.xp desc, t.handle asc) as position
      from totals t
    )
    select position, handle, xp, client_id = $1 as you
    from ranked
    where position <= 8 or client_id = $1
    order by position`,
    [clientId],
  );

  const lb: Leaderboard = { leaders: [] };
  for (const row of rows) {
    const xp = num(row.xp);
    const [level, rankName, rankGrade] = levelForXP(xp);
    const icon = icons[rankName];
    const lr: LeaderRow = {
      rank: num(row.position),
      handle: str(row.handle),
      country: "",
      xp,
      level,
      rankName,
      rankGrade,
      rankLabel: rankLabel(rankName, rankGrade),
      rankIcon: icon ? icon : undefined,
      you: bool(row.you),
    };
    if (lr.rank <= 8) {
      lb.leaders.push(lr);
    }
    if (lr.you) {
      const you: LeaderYou = {
        handle: lr.handle,
        xp: lr.xp,
        rank: lr.rank,
        level: lr.level,
        rankName: lr.rankName,
        rankGrade: lr.rankGrade,
        rankLabel: lr.rankLabel,
        rankIcon: lr.rankIcon,
      };
      lb.you = you;
    }
  }
  return lb;
}

// --------------------------------------------------------------------------
// flag submission

export async function submitFlag(
  slug: string,
  clientId: string,
  flag: string,
  stage: string,
): Promise<SubmitResult> {
  const row = await one<Row>(
    `
    select id::text as id, lab_type as lab_type, points as points,
           coalesce(flag_sha256, '') as flag_sha256,
           coalesce(user_flag_sha256, '') as user_flag_sha256,
           coalesce(root_flag_sha256, '') as root_flag_sha256,
           coalesce(hosted_provider, '') as hosted_provider,
           coalesce(runtime_image, '') as runtime_image
    from labs
    where slug = $1 and is_active`,
    [slug],
  );
  if (!row) throw new StoreError(E.notFound);

  const labId = str(row.id);
  const labType = str(row.lab_type);
  const points = num(row.points);
  const challengeHash = str(row.flag_sha256);
  const userHash = str(row.user_flag_sha256);
  const rootHash = str(row.root_flag_sha256);
  const hostedProvider = str(row.hosted_provider);
  const runtimeImage = str(row.runtime_image);

  const solvedRow = await one<Row>(
    `select exists (select 1 from solves where client_id = $1 and lab_id = $2) as solved`,
    [clientId, labId],
  );
  if (solvedRow && bool(solvedRow.solved)) {
    throw new StoreError(E.alreadySolved);
  }

  const trimmedFlag = flag.trim();
  const matches = (stored: string): boolean => {
    if (stored === "") return false;
    const got = crypto.createHash("sha256").update(trimmedFlag, "utf8").digest("hex");
    const a = Buffer.from(got, "utf8");
    const b = Buffer.from(stored, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  };

  // Runnable labs have no fixed flag. The proof is generated per session and
  // only the hash is stored, so compare against the caller's live session.
  if (runtimeImage !== "" || hostedProvider === "fly" || hostedProvider === "northflank") {
    const hash = await sessionFlagHash(labId, clientId);
    if (hash === "") throw new StoreError(E.sessionNotRunning);
    if (!matches(hash)) {
      return { correct: false, stage: "single", completed: false, pointsAwarded: 0, xp: 0 };
    }
    await exec(
      `
      insert into solves (client_id, lab_id, points)
      values ($1, $2, $3)
      on conflict (client_id, lab_id) do nothing`,
      [clientId, labId, points],
    );
    const xp = await totalXP(clientId);
    return { correct: true, stage: "single", completed: true, pointsAwarded: points, xp };
  }

  if (labType === "challenge") {
    if (challengeHash === "") throw new StoreError(E.flagsMissing);
    if (!matches(challengeHash)) {
      return { correct: false, stage: "single", completed: false, pointsAwarded: 0, xp: 0 };
    }
    await exec(
      `
      insert into solves (client_id, lab_id, points)
      values ($1, $2, $3)
      on conflict (client_id, lab_id) do nothing`,
      [clientId, labId, points],
    );
    const xp = await totalXP(clientId);
    return { correct: true, stage: "single", completed: true, pointsAwarded: points, xp };
  }

  if (userHash === "" || rootHash === "") throw new StoreError(E.flagsMissing);
  if (stage !== "user" && stage !== "root") throw new StoreError(E.invalidStage);

  if (stage === "user") {
    if (!matches(userHash)) {
      return { correct: false, stage: "user", completed: false, pointsAwarded: 0, xp: 0 };
    }
    const affected = await exec(
      `
      insert into lab_stages (client_id, lab_id, stage)
      values ($1, $2, 'user')
      on conflict (client_id, lab_id, stage) do nothing`,
      [clientId, labId],
    );
    return {
      correct: true,
      stage: "user",
      completed: false,
      already: affected === 0 ? true : undefined,
      pointsAwarded: 0,
      xp: 0,
    };
  }

  const userDoneRow = await one<Row>(
    `
    select exists (
      select 1 from lab_stages
       where client_id = $1 and lab_id = $2 and stage = 'user'
    ) as done`,
    [clientId, labId],
  );
  if (!userDoneRow || !bool(userDoneRow.done)) throw new StoreError(E.userFlagFirst);
  if (!matches(rootHash)) {
    return { correct: false, stage: "root", completed: false, pointsAwarded: 0, xp: 0 };
  }

  await tx(async (c) => {
    await c.exec(
      `
      insert into lab_stages (client_id, lab_id, stage)
      values ($1, $2, 'root')
      on conflict (client_id, lab_id, stage) do nothing`,
      [clientId, labId],
    );
    const affected = await c.exec(
      `
      insert into solves (client_id, lab_id, points)
      values ($1, $2, $3)
      on conflict (client_id, lab_id) do nothing`,
      [clientId, labId, points],
    );
    if (affected === 0) throw new StoreError(E.alreadySolved);
  });

  const xp = await totalXP(clientId);
  return { correct: true, stage: "root", completed: true, pointsAwarded: points, xp };
}

async function totalXP(clientId: string): Promise<number> {
  const row = await one<Row>(
    `select coalesce(sum(points), 0)::int as xp from solves where client_id = $1`,
    [clientId],
  );
  return row ? num(row.xp) : 0;
}

async function sessionFlagHash(labId: string, clientId: string): Promise<string> {
  const row = await one<Row>(
    `
    select coalesce((
      select ls.flag_sha256
      from lab_sessions ls
      join users u on u.id = ls.user_id
      where ls.lab_id = $1::uuid
        and u.client_id = $2
        and ls.status in ('starting', 'running')
        and ls.expires_at > now()
        and ls.flag_sha256 <> ''
      order by ls.created_at desc
      limit 1
    ), '') as hash`,
    [labId, clientId],
  );
  return row ? str(row.hash) : "";
}

export async function solvedSlugs(clientId: string): Promise<Record<string, boolean>> {
  const rows = await q<Row>(
    `
    select l.slug as slug from solves s join labs l on l.id = s.lab_id
    where s.client_id = $1`,
    [clientId],
  );
  const solved: Record<string, boolean> = {};
  for (const row of rows) {
    solved[str(row.slug)] = true;
  }
  return solved;
}

export async function rankIconMap(): Promise<Record<string, string>> {
  const rows = await q<Row>(`select rank, icon_url from rank_icons`);
  const icons: Record<string, string> = {};
  for (const row of rows) {
    icons[str(row.rank)] = str(row.icon_url);
  }
  return icons;
}

// --------------------------------------------------------------------------
// ranks and levels

const rankBands: Array<{ name: string; milestones: [number, number, number] }> = [
  { name: "Newbie", milestones: [1, 3, 5] },
  { name: "Prowler", milestones: [8, 11, 14] },
  { name: "Breaker", milestones: [18, 22, 26] },
  { name: "Operator", milestones: [31, 36, 41] },
  { name: "Reaper", milestones: [47, 53, 59] },
  { name: "Ghost", milestones: [66, 73, 80] },
  { name: "Revenant", milestones: [88, 96, 104] },
  { name: "Elite", milestones: [113, 125, 140] },
];

// xpForLevel is the cumulative XP required to reach a level:
// xp(L) = 25·(L-1)² + (L-1)³.
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  const n = level - 1;
  return Math.trunc(25 * n * n + n * n * n);
}

// levelForXP inverts the curve and resolves the level, rank, grade and the
// progress made inside the current level: [level, rank, grade, into, span].
export function levelForXP(xp: number): [number, string, string, number, number] {
  if (xp < 0) xp = 0;

  let level = 1 + Math.trunc(Math.cbrt(xp));
  if (level < 1) level = 1;
  while (level > 1 && xpForLevel(level) > xp) level--;
  while (xpForLevel(level + 1) <= xp) level++;

  const start = xpForLevel(level);
  const [rank, grade] = rankForLevel(level);
  const into = xp - start;
  const span = xpForLevel(level + 1) - start;
  return [level, rank, grade, into, span];
}

// rankForLevel maps a level onto its band and the grade inside that band:
// [rank, grade].
export function rankForLevel(level: number): [string, string] {
  if (level < 1) level = 1;
  for (let i = rankBands.length - 1; i >= 0; i--) {
    const band = rankBands[i];
    if (level < band.milestones[0]) continue;
    if (level >= band.milestones[2]) return [band.name, "III"];
    if (level >= band.milestones[1]) return [band.name, "II"];
    return [band.name, "I"];
  }
  return [rankBands[0].name, "I"];
}

// rankLabel is the label shown in the UI. Elite is rendered without a grade.
export function rankLabel(rank: string, grade: string): string {
  if (rank === "") return "";
  if (rank === "Elite") return rank;
  return rank + " " + grade;
}

export function streakWeeks(times: Date[]): number {
  if (times.length === 0) return 0;
  const weeks = new Set<string>();
  for (const t of times) {
    weeks.add(weekKey(t));
  }

  const now = new Date();
  let offset = 0;
  if (!weeks.has(weekKey(now))) {
    offset = 7;
  }

  let count = 0;
  for (let i = 0; i < 104; i++) {
    const key = weekKey(new Date(now.getTime() - (7 * i + offset) * 86400000));
    if (!weeks.has(key)) break;
    count++;
  }
  return count;
}

export function weekKey(t: Date): string {
  const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const year = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${year}-${String(week).padStart(2, "0")}`;
}

export function handleFor(clientId: string): string {
  let suffix = clientId;
  if (suffix.length > 6) suffix = suffix.slice(-6);
  return "agent_" + suffix;
}
