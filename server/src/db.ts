import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";
import type { Config } from "./config.js";

export type Row = Record<string, any>;

export interface Database {
  pool: pg.Pool;
  prisma: PrismaClient;
}

let dbInstance: Database | null = null;

export function createDatabase(cfg: Config): Database {
  const pool = new pg.Pool({
    connectionString: cfg.databaseUrl,
    max: cfg.dbMaxConns,
    idleTimeoutMillis: 30_000,
    maxLifetimeSeconds: 1800,
    connectionTimeoutMillis: 10_000,
  });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });
  dbInstance = { pool, prisma };
  return dbInstance;
}

export function getDatabase(): Database {
  if (!dbInstance) throw new Error("database not initialized");
  return dbInstance;
}

export async function closeDatabase(): Promise<void> {
  if (!dbInstance) return;
  const { prisma, pool } = dbInstance;
  dbInstance = null;
  await prisma.$disconnect().catch(() => {});
  await pool.end().catch(() => {});
}

export async function q<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { prisma } = getDatabase();
  return (await prisma.$queryRawUnsafe(sql, ...params)) as T[];
}

export async function exec(sql: string, params: unknown[] = []): Promise<number> {
  const { prisma } = getDatabase();
  return prisma.$executeRawUnsafe(sql, ...params);
}

export async function one<T = Row>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export type Tx = {
  q<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Row>(sql: string, params?: unknown[]): Promise<T | null>;
  exec(sql: string, params?: unknown[]): Promise<number>;
};

export async function tx<T>(fn: (client: Tx) => Promise<T>): Promise<T> {
  const { prisma } = getDatabase();
  return prisma.$transaction(
    async (c) => {
      const run = async <R = Row>(sql: string, params: unknown[] = []) =>
        (await c.$queryRawUnsafe(sql, ...params)) as R[];
      const client: Tx = {
        q: run,
        one: async <R = Row>(sql: string, params: unknown[] = []) => {
          const rows = await run<R>(sql, params);
          return rows.length > 0 ? rows[0] : null;
        },
        exec: async (sql: string, params: unknown[] = []) =>
          c.$executeRawUnsafe(sql, ...params),
      };
      return fn(client);
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}
