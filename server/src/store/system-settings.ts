// Runtime system settings store, ported from
// api/internal/store/system_settings.go.

import { q, one, exec } from "../db.js";
import { StoreError, E } from "../errors.js";
import { str, type Row } from "../row.js";

// SettingForceNorthflankLabs routes every lab session to Northflank. It is
// flipped from the admin portal for events, where the Fly queue would be too
// slow for a room full of users.
export const SETTING_FORCE_NORTHFLANK_LABS = "force_northflank_labs";

// SystemSettings returns every setting as a key/value map.
export async function systemSettings(): Promise<Record<string, string>> {
  let rows: Row[];
  try {
    rows = await q(`select key, value from system_settings`);
  } catch (err) {
    throw new Error(`list system settings: ${errMessage(err)}`);
  }

  const out: Record<string, string> = {};
  for (const row of rows) {
    out[str(row.key)] = str(row.value);
  }
  return out;
}

// SystemSetting reads one setting. An absent row maps to E.notFound.
export async function systemSetting(key: string): Promise<string> {
  let row: Row | null;
  try {
    row = await one(`select value from system_settings where key = $1`, [key]);
  } catch (err) {
    throw new Error(`read system setting ${JSON.stringify(key)}: ${errMessage(err)}`);
  }
  if (!row) {
    throw new StoreError(E.notFound);
  }
  return str(row.value);
}

// SetSystemSetting upserts one setting.
export async function setSystemSetting(key: string, value: string): Promise<void> {
  try {
    await exec(
      `
		insert into system_settings (key, value)
		values ($1, $2)
		on conflict (key) do update
		   set value = excluded.value, updated_at = now()`,
      [key, value],
    );
  } catch (err) {
    throw new Error(`write system setting ${JSON.stringify(key)}: ${errMessage(err)}`);
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
