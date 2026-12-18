// Ported from api/internal/store/settings.go.

import { q, tx } from "../db.js";
import { str, type Row } from "../row.js";

// CommunitySettings drives the two dashboard cards under "New here". Empty
// artwork falls back to the built-in glyphs on the client.
export interface CommunitySettings {
  discordUrl: string;
  discordLogo: string;
  inviteIcon: string;
  invitePopupIcon: string;
}

const communityKeys = `
	'community_discord_url',
	'community_discord_logo',
	'community_invite_icon',
	'community_invite_popup_icon'`;

// communitySettings loads the dashboard card configuration. Missing rows read
// as empty strings so a fresh database still renders the cards.
export async function communitySettings(): Promise<CommunitySettings> {
  const rows = await q<Row>(
    `select key, value from app_settings where key in (${communityKeys})`,
  );

  const out: CommunitySettings = {
    discordUrl: "",
    discordLogo: "",
    inviteIcon: "",
    invitePopupIcon: "",
  };
  for (const row of rows) {
    const key = str(row.key);
    const value = str(row.value);
    switch (key) {
      case "community_discord_url":
        out.discordUrl = value;
        break;
      case "community_discord_logo":
        out.discordLogo = value;
        break;
      case "community_invite_icon":
        out.inviteIcon = value;
        break;
      case "community_invite_popup_icon":
        out.invitePopupIcon = value;
        break;
    }
  }
  return out;
}

// saveCommunitySettings upserts all four card fields in one transaction.
export async function saveCommunitySettings(
  inp: CommunitySettings,
): Promise<CommunitySettings> {
  const entries: Array<[string, string]> = [
    ["community_discord_url", inp.discordUrl],
    ["community_discord_logo", inp.discordLogo],
    ["community_invite_icon", inp.inviteIcon],
    ["community_invite_popup_icon", inp.invitePopupIcon],
  ];
  await tx(async (c) => {
    for (const [key, value] of entries) {
      await c.exec(
        `insert into app_settings (key, value, updated_at)
         values ($1, $2, now())
         on conflict (key) do update
            set value = excluded.value, updated_at = now()`,
        [key, value],
      );
    }
  });
  return inp;
}
