// System settings routes, ported from
// api/internal/httpapi/system_settings.go. The cache itself lives in
// ../settings-cache.ts.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import { flyLabsEnabled, northflankLabsEnabled } from "../config.js";
import {
  fail,
  requireAdmin,
  sendError,
  sendJson,
} from "../http.js";
import { bodyTooLarge } from "./admin.js";
import { log } from "../logger.js";
import {
  SETTING_FORCE_NORTHFLANK_LABS,
  setSystemSetting,
  systemSetting,
  systemSettings,
} from "../store/system-settings.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function trueValue(raw: string | undefined): boolean {
  return (raw ?? "").trim().toLowerCase() === "true";
}

// forceNorthflankLabs reports the admin portal's event-mode switch. A database
// failure keeps the last known value so a transient outage cannot silently drop
// event routing in the middle of a launch window.
const refreshing = new WeakMap<Api, Promise<boolean>>();

export async function forceNorthflankLabs(api: Api): Promise<boolean> {
  const cached = api.settings.read(Date.now());
  if (cached.fresh) {
    return cached.value;
  }
  const pending = refreshing.get(api);
  if (pending) {
    return pending;
  }

  const task = (async () => {
    // Another request may have refreshed while this one waited.
    const again = api.settings.read(Date.now());
    if (again.fresh) {
      return again.value;
    }
    try {
      const raw = await systemSetting(SETTING_FORCE_NORTHFLANK_LABS);
      const forced = raw.trim().toLowerCase() === "true";
      api.settings.store(forced);
      return forced;
    } catch (err) {
      if (!isStoreError(err, E.notFound)) {
        log.error("read event mode setting", { err: errorText(err) });
      }
      return api.settings.value();
    }
  })().finally(() => {
    refreshing.delete(api);
  });
  refreshing.set(api, task);
  return task;
}

export interface AdminSettingsPayload {
  settings: Record<string, boolean>;
  northflankConfigured: boolean;
  flyConfigured: boolean;
}

export function settingsPayload(
  api: Api,
  values: Record<string, string>,
): AdminSettingsPayload {
  return {
    settings: {
      [SETTING_FORCE_NORTHFLANK_LABS]: trueValue(
        values[SETTING_FORCE_NORTHFLANK_LABS],
      ),
    },
    northflankConfigured: northflankLabsEnabled(api.cfg),
    flyConfigured: flyLabsEnabled(api.cfg),
  };
}

// handleAdminSettings returns the runtime switches the portal can toggle.
async function handleAdminSettings(
  api: Api,
  reply: FastifyReply,
): Promise<FastifyReply> {
  let values: Record<string, string>;
  try {
    values = await systemSettings();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, settingsPayload(api, values));
}

function decodeSettingsBody(req: FastifyRequest): { key: string; value: boolean } | null {
  if (bodyTooLarge(req, 4 << 10)) return null;
  const body: unknown = req.body;
  if (body === null) return { key: "", value: false };
  if (!isPlainObject(body)) return null;
  let key = "";
  let value = false;
  if (body.key !== undefined && body.key !== null) {
    if (typeof body.key !== "string") return null;
    key = body.key;
  }
  if (body.value !== undefined && body.value !== null) {
    if (typeof body.value !== "boolean") return null;
    value = body.value;
  }
  return { key, value };
}

// handleAdminUpdateSettings flips one switch. The key is allowlisted so this
// endpoint cannot be used to write arbitrary settings.
async function handleAdminUpdateSettings(
  api: Api,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const body = decodeSettingsBody(req);
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a JSON object with key and value.");
  }
  const key = body.key.trim();
  if (key !== SETTING_FORCE_NORTHFLANK_LABS) {
    return sendError(reply, 400, "unknown_setting", "That setting cannot be changed here.");
  }
  if (body.value && !northflankLabsEnabled(api.cfg)) {
    return sendError(
      reply,
      409,
      "northflank_unconfigured",
      "Northflank is not configured on this API, so event mode cannot route labs there.",
    );
  }

  const value = body.value ? "true" : "false";
  try {
    await setSystemSetting(key, value);
  } catch (err) {
    return fail(reply, err);
  }
  api.settings.store(body.value);
  log.warn("system setting changed", { key, value });

  let values: Record<string, string>;
  try {
    values = await systemSettings();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, settingsPayload(api, values));
}

export function registerSystemSettingsRoutes(app: FastifyInstance, api: Api): void {
  app.get("/api/admin/settings", { preHandler: requireAdmin }, async (_req, reply) =>
    handleAdminSettings(api, reply),
  );
  app.post(
    "/api/admin/settings",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminUpdateSettings(api, req, reply),
  );
}
