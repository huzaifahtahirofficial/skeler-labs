// Operator ladder and rank icon overrides, ported from
// api/internal/store/ranks.go. The rank ladder itself mirrors rankBands in
// api/internal/store/store.go.

import { q, one, exec } from "../db.js";
import { StoreError, E } from "../errors.js";
import { str, optStr, date, type Row } from "../row.js";

// RankIcon is one rung of the operator ladder together with the artwork an
// administrator assigned to it. Milestones are levels I, II and III.
export interface RankIcon {
  rank: string;
  milestones: [number, number, number];
  iconUrl?: string;
  updatedAt?: Date;
}

// rankBands defines the operator ladder. Each rank has three milestone levels
// at which its insignia upgrades (grade I -> II -> III). The bands are derived
// from the published milestones, so the server is the single source of truth
// for both the API and the UI.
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

// CanonicalRank resolves a user-supplied rank name to its ladder spelling so
// stored rows and URL segments stay consistent.
export function canonicalRank(raw: string): { rank: string; ok: boolean } {
  const name = raw.trim();
  const lower = name.toLowerCase();
  for (const band of rankBands) {
    if (band.name.toLowerCase() === lower) {
      return { rank: band.name, ok: true };
    }
  }
  return { rank: "", ok: false };
}

export function rankMilestones(rank: string): [number, number, number] {
  for (const band of rankBands) {
    if (band.name === rank) {
      return [band.milestones[0], band.milestones[1], band.milestones[2]];
    }
  }
  return [0, 0, 0];
}

// RankIcons returns every rung in ladder order with stored overrides applied.
// Ranks without an override come back with an empty IconURL and nil UpdatedAt.
export async function rankIcons(): Promise<RankIcon[]> {
  let rows: Row[];
  try {
    rows = await q(`select rank, icon_url, updated_at from rank_icons`);
  } catch (err) {
    throw new Error(`rank icons: ${errMessage(err)}`);
  }

  const stored = new Map<string, RankIcon>();
  for (const row of rows) {
    const item: RankIcon = {
      rank: str(row.rank),
      milestones: [0, 0, 0],
      iconUrl: str(row.icon_url),
      updatedAt: date(row.updated_at),
    };
    stored.set(item.rank, item);
  }

  const items: RankIcon[] = [];
  for (const band of rankBands) {
    const item: RankIcon = {
      rank: band.name,
      milestones: [band.milestones[0], band.milestones[1], band.milestones[2]],
    };
    const saved = stored.get(band.name);
    if (saved) {
      item.iconUrl = optStr(saved.iconUrl);
      item.updatedAt = saved.updatedAt;
    }
    items.push(item);
  }
  return items;
}

// rankIconMap is the lookup used when assembling profiles and the leaderboard,
// where only the URL matters.
export async function rankIconMap(): Promise<Record<string, string>> {
  let rows: Row[];
  try {
    rows = await q(`select rank, icon_url from rank_icons`);
  } catch (err) {
    throw new Error(`rank icon map: ${errMessage(err)}`);
  }

  const icons: Record<string, string> = {};
  for (const row of rows) {
    icons[str(row.rank)] = str(row.icon_url);
  }
  return icons;
}

// SetRankIcon stores or replaces the artwork for one rank.
export async function setRankIcon(rank: string, iconUrl: string): Promise<RankIcon> {
  const canonical = canonicalRank(rank);
  if (!canonical.ok) {
    throw new StoreError(E.unknownRank);
  }
  const name = canonical.rank;

  let row: Row | null;
  try {
    row = await one(
      `
		insert into rank_icons (rank, icon_url)
		values ($1, $2)
		on conflict (rank) do update
		   set icon_url = excluded.icon_url, updated_at = now()
		returning rank, icon_url, updated_at`,
      [name, iconUrl],
    );
  } catch (err) {
    throw new Error(`set rank icon: ${errMessage(err)}`);
  }
  if (!row) throw new Error("set rank icon: no row returned");
  const savedRank = str(row.rank);
  return {
    rank: savedRank,
    milestones: rankMilestones(savedRank),
    iconUrl: optStr(row.icon_url),
    updatedAt: date(row.updated_at),
  };
}

// ClearRankIcon removes the override so the default insignia renders again.
// Clearing a rank that has no override is a no-op.
export async function clearRankIcon(rank: string): Promise<void> {
  const canonical = canonicalRank(rank);
  if (!canonical.ok) {
    throw new StoreError(E.unknownRank);
  }
  try {
    await exec(`delete from rank_icons where rank = $1`, [canonical.rank]);
  } catch (err) {
    throw new Error(`clear rank icon: ${errMessage(err)}`);
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
