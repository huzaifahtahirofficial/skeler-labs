import fs from "node:fs";
import path from "node:path";

export interface Config {
  addr: string;
  port: number;
  environment: string;
  databaseUrl: string;
  allowedOrigins: string[];
  autoMigrate: boolean;
  version: string;
  dbMaxConns: number;
  adminToken: string;
  maintenanceToken: string;
  bootstrapAdminEmail: string;
  bootstrapAdminPassword: string;
  publicWebUrl: string;
  mailFrom: string;
  mailAdmin: string;
  mailRelayUrl: string;
  mailRelaySecret: string;
  smtpHost: string;
  smtpPort: string;
  smtpUser: string;
  smtpPass: string;
  r2AccountId: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
  r2Bucket: string;
  r2Jurisdiction: string;
  appTier: string;
  flyApiToken: string;
  flyApiBaseUrl: string;
  flyLabImage: string;
  flyLabSlots: string[];
  flyLabRegion: string;
  flyLabMemoryMb: number;
  flyLabCpus: number;
  flyLabTtlMs: number;
  flyStartTimeoutMs: number;
  flyQueueEstimateMs: number;
  northflankApiKey: string;
  northflankApiBaseUrl: string;
  northflankProjectId: string;
  northflankLabImage: string;
  northflankDeploymentPlan: string;
  northflankLabInstances: number;
  northflankStartTimeoutMs: number;
  monthlyLabQuotaSeconds: number;
  pingramApiKey: string;
  pingramApiBaseUrl: string;
  pingramOtpType: string;
  pingramSender: string;
  requirePhoneVerification: boolean;
}

export const NORTHFLANK_LAB_TTL_MS = 35 * 60 * 1000;
export const PROVIDER_FLY = "fly";
export const PROVIDER_NORTHFLANK = "northflank";

function loadDotEnv(filePath: string): void {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!key) continue;
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function env(key: string, fallback: string): string {
  const v = (process.env[key] ?? "").trim();
  return v !== "" ? v : fallback;
}

function envInt(key: string, fallback: number): number {
  const raw = (process.env[key] ?? "").trim();
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function splitList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function flyLabSlots(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const slot of splitList(raw)) {
    if (seen.has(slot)) continue;
    seen.add(slot);
    out.push(slot);
    if (out.length === 3) break;
  }
  return out;
}

function firstEnv(keys: string[]): string {
  for (const key of keys) {
    const v = (process.env[key] ?? "").trim();
    if (v) return v;
  }
  return "";
}

let cached: Config | null = null;

export function loadConfig(): Config {
  if (cached) return cached;
  // Match the Go loader: process environment wins, then local .env files.
  for (const candidate of [
    ".env.local",
    "../.env.local",
    ".env",
    "../.env",
    path.resolve(process.cwd(), ".env.local"),
    path.resolve(process.cwd(), "../.env.local"),
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../.env"),
  ]) {
    loadDotEnv(candidate);
  }

  const version = process.env.APP_VERSION || "1.0.0";
  const port = Number.parseInt(env("PORT", "8080"), 10);
  cached = {
    addr: `:${port}`,
    port,
    environment: env("APP_ENV", "development"),
    databaseUrl: process.env.DATABASE_URL ?? "",
    allowedOrigins: splitList(
      env(
        "ALLOWED_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5500,http://127.0.0.1:5500",
      ),
    ),
    autoMigrate: env("AUTO_MIGRATE", "true") === "true",
    version,
    dbMaxConns: clampInt(envInt("DB_MAX_CONNS", 10), 2, 60),
    adminToken: (process.env.ADMIN_TOKEN ?? "").trim(),
    maintenanceToken: (process.env.MAINTENANCE_TOKEN ?? "").trim(),
    bootstrapAdminEmail: (process.env.BOOTSTRAP_ADMIN_EMAIL ?? "").trim(),
    bootstrapAdminPassword: (process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "").trim(),
    publicWebUrl: env("PUBLIC_WEB_URL", "https://skelerlabs.vercel.app").replace(/\/+$/, ""),
    mailFrom: env("MAIL_FROM", "Skeler Labs <skelerlabs@skelersecurity.com>"),
    mailAdmin: env("MAIL_ADMIN", "skelerlabs@skelersecurity.com"),
    mailRelayUrl: (process.env.MAIL_RELAY_URL ?? "").trim(),
    mailRelaySecret: (process.env.MAIL_RELAY_SECRET ?? "").trim(),
    smtpHost: (process.env.SMTP_HOST ?? "").trim(),
    smtpPort: env("SMTP_PORT", "465"),
    smtpUser: (process.env.SMTP_USER ?? "").trim(),
    smtpPass: process.env.SMTP_PASS ?? "",
    r2AccountId: (process.env.R2_ACCOUNT_ID ?? "").trim(),
    r2AccessKeyId: (process.env.R2_ACCESS_KEY_ID ?? "").trim(),
    r2SecretAccessKey: (process.env.R2_SECRET_ACCESS_KEY ?? "").trim(),
    r2Bucket: (process.env.R2_BUCKET ?? "").trim(),
    r2Jurisdiction: (process.env.R2_JURISDICTION ?? "").trim(),
    appTier: env("APP_TIER", "free").toLowerCase(),
    flyApiToken: (process.env.FLY_API_TOKEN ?? "").trim(),
    flyApiBaseUrl: env("FLY_API_BASE_URL", "https://api.machines.dev/v1"),
    flyLabImage: (process.env.FLY_LAB_IMAGE ?? "").trim(),
    flyLabSlots: flyLabSlots(process.env.FLY_LAB_SLOTS ?? ""),
    flyLabRegion: env("FLY_LAB_REGION", "sin"),
    flyLabMemoryMb: envInt("FLY_LAB_MEMORY_MB", 256),
    flyLabCpus: envInt("FLY_LAB_CPUS", 1),
    flyLabTtlMs: envInt("FLY_LAB_TTL_SECONDS", 2100) * 1000,
    flyStartTimeoutMs: envInt("FLY_LAB_START_TIMEOUT_SECONDS", 90) * 1000,
    flyQueueEstimateMs: envInt("FLY_LAB_QUEUE_ESTIMATE_SECONDS", 300) * 1000,
    northflankApiKey: firstEnv(["NORTHFLANK_API_KEY", "NPRTHFLANK_API", "NOTHFLANK_API"]),
    northflankApiBaseUrl: env("NORTHFLANK_API_BASE_URL", "https://api.northflank.com/v1"),
    northflankProjectId: (process.env.NORTHFLANK_PROJECT_ID ?? "").trim(),
    northflankLabImage: (process.env.NORTHFLANK_LAB_IMAGE ?? "").trim(),
    northflankDeploymentPlan: env("NORTHFLANK_DEPLOYMENT_PLAN", "nf-compute-20"),
    northflankLabInstances: envInt("NORTHFLANK_LAB_INSTANCES", 1),
    northflankStartTimeoutMs: envInt("NORTHFLANK_START_TIMEOUT_SECONDS", 120) * 1000,
    monthlyLabQuotaSeconds: envInt("MONTHLY_LAB_QUOTA_SECONDS", 180000),
    pingramApiKey: (process.env.PINGRAM_API_KEY ?? "").trim(),
    pingramApiBaseUrl: env("PINGRAM_API_BASE_URL", "https://api.pingram.io"),
    pingramOtpType: env("PINGRAM_OTP_TYPE", "otp"),
    pingramSender: (process.env.PINGRAM_SENDER ?? "").trim(),
    requirePhoneVerification: env("PHONE_VERIFICATION_REQUIRED", "false") === "true",
  };
  return cached;
}

export function flyLabsEnabled(c: Config): boolean {
  return c.flyApiToken !== "" && c.flyLabImage !== "" && c.flyLabSlots.length > 0;
}

export function northflankLabsEnabled(c: Config): boolean {
  return c.northflankApiKey !== "" && c.northflankProjectId !== "" && c.northflankLabImage !== "";
}

export function paidTier(c: Config): boolean {
  return c.appTier === "paid";
}

export function labProviderForMode(
  c: Config,
  premium: boolean,
  admin: boolean,
  forceNorthflank: boolean,
): string {
  const paid = premium || admin;
  const northflank = northflankLabsEnabled(c);
  if (forceNorthflank) return northflank ? PROVIDER_NORTHFLANK : "";
  if (paidTier(c)) {
    return paid && northflank ? PROVIDER_NORTHFLANK : "";
  }
  if (paid && northflank) return PROVIDER_NORTHFLANK;
  if (flyLabsEnabled(c)) return PROVIDER_FLY;
  return "";
}

export function labStartTimeoutMs(c: Config, provider: string): number {
  return provider === PROVIDER_NORTHFLANK ? c.northflankStartTimeoutMs : c.flyStartTimeoutMs;
}
