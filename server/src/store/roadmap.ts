// Ported from api/internal/store/roadmap.go.

import { q, one } from "../db.js";
import { str, optStr, num, date, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import {
  applyAccess,
  type Lab,
  type ProfileOrganization,
  type PublicProfile,
  type Solve,
} from "../models.js";
import {
  labColumns,
  scanLab,
  solvedSlugs,
  rankIconMap,
  globalPosition,
  levelForXP,
  rankLabel,
  streakWeeks,
} from "./store.js";
import { organizationForClient } from "./organizations.js";

// Month is one calendar chapter of the roadmap with released-lab totals.
export interface Month {
  key: string;
  label: string;
  labCount: number;
  points: number;
}

// months lists calendar months that already have at least one public machine.
export async function months(): Promise<Month[]> {
  const rows = await q<Row>(`
    select to_char(date_trunc('month', l.release_at at time zone 'UTC'), 'YYYY-MM') as key,
           to_char(date_trunc('month', l.release_at at time zone 'UTC'), 'FMMonth YYYY') as label,
           count(*)::int as lab_count, coalesce(sum(l.points), 0)::int as points
    from labs l
    where l.is_active and not l.admin_only and (l.release_at <= now() or l.public_open)
    group by 1, 2
    order by 1 desc`);

  return rows.map((row) => ({
    key: str(row.key),
    label: str(row.label),
    labCount: num(row.lab_count),
    points: num(row.points),
  }));
}

// roadmap returns every published machine in drop order, including machines
// whose release time is still in the future so the roadmap can show what is
// coming next. Drafts never appear; admin-only machines appear only to admins.
export async function roadmap(clientId: string, plan: string, admin: boolean): Promise<Lab[]> {
  const visibility = admin ? "l.is_active" : "l.is_active and not l.admin_only";
  const rows = await q<Row>(`
    select ${labColumns}
    from labs l
    where ${visibility}
    order by l.release_at asc, l.id asc`);

  const now = new Date();
  const labs: Lab[] = [];
  for (const row of rows) {
    const lab = scanLab(row);
    applyAccess(lab, now, plan, admin);
    labs.push(lab);
  }

  if (clientId !== "") {
    const solved = await solvedSlugs(clientId);
    for (const lab of labs) {
      lab.solved = solved[lab.slug] === true;
    }
  }
  return labs;
}

// publicProfileByHandle loads the signed-out, shareable view of an active
// account. Suspended and unknown handles both resolve to not_found.
export async function publicProfileByHandle(handle: string): Promise<PublicProfile> {
  const row = await one<Row>(
    `
    select u.client_id as client_id, u.handle as handle, u.created_at as created_at,
           coalesce(u.avatar_id::text, '') as avatar_id,
           coalesce((select av.name from avatar_options av where av.id = u.avatar_id), '') as avatar_name,
           coalesce((select av.image_url from avatar_options av where av.id = u.avatar_id), '') as avatar_url
    from users u
    where lower(u.handle) = lower($1) and u.status = 'active'`,
    [handle],
  );
  if (!row) throw new StoreError(E.notFound);

  const clientId = str(row.client_id);
  const p: PublicProfile = {
    handle: str(row.handle),
    avatarName: optStr(row.avatar_name),
    avatarUrl: optStr(row.avatar_url),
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
    streakWeeks: 0,
    downloads: 0,
    hosted: 0,
    challenge: 0,
    memberSince: date(row.created_at),
    solvedLabs: [],
  };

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

  const times: Date[] = [];
  for (const svRow of rows) {
    const sv: Solve = {
      slug: str(svRow.slug),
      title: str(svRow.title),
      labType: str(svRow.lab_type),
      thumbnail: optStr(svRow.thumbnail),
      points: num(svRow.points),
      solvedAt: date(svRow.solved_at),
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

  const org: ProfileOrganization | null = await organizationForClient(clientId);
  p.organization = org ?? undefined;
  // Go's PublicProfile JSON tag for this counter is "challenges"; the shared
  // model names the property "challenge", so emit the Go wire name.
  return { ...p, challenges: p.challenge, challenge: undefined } as unknown as PublicProfile;
}
