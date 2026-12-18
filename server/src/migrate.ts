import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Database } from "./db.js";

const CREATE_MIGRATIONS_TABLE = `
create table if not exists schema_migrations (
    version    text primary key,
    applied_at timestamptz not null default now()
)`;

const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url));

export async function applyMigrations(db: Database): Promise<string[]> {
  const { pool } = db;
  await pool.query(CREATE_MIGRATIONS_TABLE);

  const names = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  const applied: string[] = [];
  for (const name of names) {
    const existing = await pool.query(
      "select exists (select 1 from schema_migrations where version = $1) as exists",
      [name],
    );
    if (existing.rows[0]?.exists) continue;

    const body = fs.readFileSync(path.join(migrationsDir, name), "utf8");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(body);
      await client.query("insert into schema_migrations (version) values ($1)", [name]);
      await client.query("commit");
      applied.push(name);
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw new Error(`apply migration ${name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      client.release();
    }
  }
  return applied;
}
