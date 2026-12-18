import { loadConfig, flyLabsEnabled, northflankLabsEnabled } from "./config.js";
import { log } from "./logger.js";
import { createDatabase, closeDatabase } from "./db.js";
import { applyMigrations } from "./migrate.js";
import { ensureAdmin } from "./store/auth.js";
import { purgePaymentReceipts } from "./store/upgrade.js";
import { createApi } from "./api.js";
import { createHttpApp } from "./http.js";
import { registerCoreRoutes } from "./routes/core.js";
import { registerDownloadRoutes } from "./routes/download.js";
import { registerRatingRoutes } from "./routes/ratings.js";
import { registerRoadmapRoutes } from "./routes/roadmap.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerOtpRoutes } from "./routes/otp.js";
import { registerOutboxRoutes, drainMailQueue } from "./routes/outbox.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerAvatarRoutes } from "./routes/avatars.js";
import { registerRankRoutes } from "./routes/ranks.js";
import { registerPlanRoutes } from "./routes/plans.js";
import { registerSubscriptionsRoutes } from "./routes/subscriptions.js";
import { registerSystemSettingsRoutes } from "./routes/system-settings.js";
import { registerStorageRoutes } from "./routes/storage.js";
import { registerOnboardingRoutes } from "./routes/onboarding.js";
import { registerCommunityRoutes } from "./routes/community.js";
import { registerOrganizationRoutes } from "./routes/organizations.js";
import { registerPathsRoutes } from "./routes/paths.js";
import { registerUpgradeRoutes } from "./routes/upgrade.js";
import { registerDiscountRoutes } from "./routes/discounts.js";
import { registerSubscriptionRequestRoutes } from "./routes/subscription.js";
import { registerLabSessionRoutes, runLabWorkers } from "./routes/lab-sessions.js";

function goDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  let out = "";
  if (hours > 0) out += `${hours}h`;
  if (hours > 0 || minutes > 0) out += `${minutes}m`;
  out += `${seconds}s`;
  return out;
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  if (cfg.databaseUrl === "") {
    log.error("DATABASE_URL is required");
    process.exit(1);
  }

  const db = createDatabase(cfg);

  try {
    await Promise.race([
      db.pool.query("select 1"),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("database ping timed out after 10s")), 10_000),
      ),
    ]);
  } catch (err) {
    log.error("database unreachable", { err: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  }
  log.info("database connected");

  if (cfg.autoMigrate) {
    try {
      const applied = await applyMigrations(db);
      if (applied.length === 0) {
        log.info("migrations up to date");
      } else {
        log.info("migrations applied", { files: applied });
      }
    } catch (err) {
      log.error("migrations failed", { err: err instanceof Error ? err.message : String(err) });
      process.exit(1);
    }
  }

  try {
    await ensureAdmin(cfg.bootstrapAdminEmail, cfg.bootstrapAdminPassword);
    log.info("bootstrap administrator ready", { email: cfg.bootstrapAdminEmail });
  } catch (err) {
    log.error("bootstrap admin failed", { err: err instanceof Error ? err.message : String(err) });
  }

  try {
    const removed = await purgePaymentReceipts();
    if (removed > 0) {
      log.info("payment receipts purged", { count: removed });
    }
  } catch (err) {
    log.error("payment receipt purge failed", { err: err instanceof Error ? err.message : String(err) });
  }

  const api = createApi(cfg);
  const app = createHttpApp(api);

  registerCoreRoutes(app, api);
  registerDownloadRoutes(app, api);
  registerRatingRoutes(app, api);
  registerRoadmapRoutes(app, api);
  registerAuthRoutes(app, api);
  registerOtpRoutes(app, api);
  registerOutboxRoutes(app, api);
  registerAdminRoutes(app, api);
  registerAvatarRoutes(app, api);
  registerRankRoutes(app, api);
  registerPlanRoutes(app, api);
  registerSubscriptionsRoutes(app, api);
  registerSystemSettingsRoutes(app, api);
  registerStorageRoutes(app, api);
  registerOnboardingRoutes(app, api);
  registerCommunityRoutes(app, api);
  registerOrganizationRoutes(app, api);
  registerPathsRoutes(app, api);
  registerUpgradeRoutes(app, api);
  registerDiscountRoutes(app, api);
  registerSubscriptionRequestRoutes(app, api);
  registerLabSessionRoutes(app, api);

  void drainMailQueue(api).catch((err) => {
    log.error("mail drain failed", { err: err instanceof Error ? err.message : String(err) });
  });

  const workerAbort = new AbortController();
  const flyLabs = flyLabsEnabled(cfg) && api.fly.enabled();
  const northflankLabs = northflankLabsEnabled(cfg) && api.northflank.enabled();
  if (flyLabs || northflankLabs) {
    log.info("lab hosting enabled", {
      tier: cfg.appTier,
      fly_slots: cfg.flyLabSlots,
      fly_region: cfg.flyLabRegion,
      fly_ttl: goDuration(cfg.flyLabTtlMs),
      fly_image: cfg.flyLabImage,
      northflank_project: cfg.northflankProjectId,
      northflank_plan: cfg.northflankDeploymentPlan,
      northflank_ttl: goDuration(35 * 60 * 1000),
      northflank_image: cfg.northflankLabImage,
      monthly_lab_quota: goDuration(cfg.monthlyLabQuotaSeconds * 1000),
    });
    void runLabWorkers(api, workerAbort.signal).catch((err) => {
      log.error("lab worker stopped", { err: err instanceof Error ? err.message : String(err) });
    });
  } else if (
    cfg.flyApiToken !== "" ||
    cfg.flyLabImage !== "" ||
    cfg.flyLabSlots.length > 0 ||
    cfg.northflankApiKey !== "" ||
    cfg.northflankProjectId !== ""
  ) {
    log.warn(
      "lab hosting disabled: configure Fly (FLY_API_TOKEN, FLY_LAB_IMAGE, FLY_LAB_SLOTS) or Northflank (NORTHFLANK_API_KEY, NORTHFLANK_PROJECT_ID, NORTHFLANK_LAB_IMAGE)",
    );
  }

  let closing = false;
  const shutdown = async (signalName: string) => {
    if (closing) return;
    closing = true;
    log.info("shutdown requested", { signal: signalName });
    workerAbort.abort();
    const timeout = setTimeout(() => {
      log.error("graceful shutdown timed out");
      process.exit(1);
    }, 10_000);
    timeout.unref?.();
    try {
      await app.close();
    } catch (err) {
      log.error("graceful shutdown failed", { err: err instanceof Error ? err.message : String(err) });
    }
    clearTimeout(timeout);
    await closeDatabase();
    log.info("api stopped");
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ port: cfg.port, host: "0.0.0.0" });
    log.info("api listening", { addr: cfg.addr, env: cfg.environment, version: cfg.version });
  } catch (err) {
    log.error("server failed", { err: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  }
}

main().catch((err) => {
  log.error("fatal", { err: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
