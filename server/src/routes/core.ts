// Ported from api/internal/httpapi/httpapi.go (core catalog and profile
// handlers).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { getDatabase } from "../db.js";
import { log } from "../logger.js";
import { E, isStoreError } from "../errors.js";
import { applyAccess, publiclyOpen, storedDownloadKey } from "../models.js";
import { readDownloadTicket } from "../tickets.js";
import {
  accessError,
  clampInt,
  clientID,
  errLabLocked,
  fail,
  monthPattern,
  pathParam,
  queryStr,
  requireAuth,
  sendError,
  sendJson,
  slugPattern,
  userFrom,
  validDiffs,
  validOS,
  validSort,
  validTypes,
  viewerAccess,
} from "../http.js";
import { presignDownload } from "../payload.js";
import {
  getLab,
  leaderboard,
  listLabs,
  paths,
  profile,
  stats,
  submitFlag,
  tracks,
  type LabFilter,
} from "../store/store.js";
import { inviteInfo } from "../store/auth.js";

const ROOT_ENDPOINTS = [
  "GET /api/ping",
  "GET /api/health",
  "GET /api/stats",
  "GET /api/labs",
  "GET /api/labs/{slug}",
  "GET /api/labs/{slug}/download",
  "POST /api/labs/{slug}/download-ticket (bearer)",
  "GET /api/tracks",
  "POST /api/tracks/{slug}/like (client)",
  "POST /api/tracks/{slug}/enroll (client)",
  "GET /api/paths",
  "POST /api/paths/{slug}/like (client)",
  "POST /api/paths/{slug}/enroll (client)",
  "GET /api/recommended",
  "GET /api/months",
  "GET /api/roadmap",
  "GET /api/u/{handle}",
  "GET /api/plans",
  "GET /api/avatars",
  "GET /api/onboarding",
  "POST /api/upgrade/discount",
  "POST /api/upgrade/voucher (bearer)",
  "POST /api/upgrade/payment (bearer, multipart)",
  "GET /api/upgrade/payments (bearer)",
  "POST /api/auth/register",
  "POST /api/auth/login",
  "POST /api/auth/logout",
  "GET /api/auth/me",
  "PATCH /api/auth/profile (bearer)",
  "PATCH /api/auth/profile/avatar (bearer)",
  "POST /api/auth/password (bearer)",
  "POST /api/auth/verify-email",
  "POST /api/auth/verification/resend (bearer)",
  "POST /api/auth/send-otp (bearer)",
  "POST /api/auth/verify-otp (bearer)",
  "POST /api/subscription/request-upgrade (bearer)",
  "GET /api/subscription/requests (bearer)",
  "GET /api/subscription/squad-invites (bearer)",
  "GET /api/profile (bearer)",
  "GET /api/leaderboard",
  "GET /api/ranks",
  "POST /api/labs/{slug}/submit (bearer)",
  "POST /api/labs/{slug}/complete (bearer)",
  "POST /api/labs/{slug}/rate (bearer)",
  "POST /api/labs/{slug}/session (bearer)",
  "GET /api/lab-sessions/{id} (bearer)",
  "DELETE /api/lab-sessions/{id} (bearer)",
  "GET /api/community",
  "GET /api/universities",
  "POST /api/universities/apply",
  "GET /api/admin/users (admin)",
  "PATCH /api/admin/users/{id} (admin)",
  "GET /api/admin/session (bearer)",
  "GET /api/admin/settings (bearer)",
  "POST /api/admin/settings (bearer)",
  "GET /api/admin/labs (bearer)",
  "POST /api/admin/labs (bearer)",
  "PUT /api/admin/labs/{id} (bearer)",
  "DELETE /api/admin/labs/{id} (bearer)",
  "GET /api/admin/plans (bearer)",
  "PUT /api/admin/plans/{slug} (bearer)",
  "GET /api/admin/subscriptions (bearer)",
  "POST /api/admin/subscriptions (bearer)",
  "DELETE /api/admin/subscriptions/{id} (bearer)",
  "GET /api/admin/vouchers (bearer)",
  "POST /api/admin/vouchers (bearer)",
  "PATCH /api/admin/vouchers/{id} (bearer)",
  "DELETE /api/admin/vouchers/{id} (bearer)",
  "GET /api/admin/discounts (bearer)",
  "POST /api/admin/discounts (bearer)",
  "PATCH /api/admin/discounts/{id} (bearer)",
  "DELETE /api/admin/discounts/{id} (bearer)",
  "GET /api/admin/payments (bearer)",
  "POST /api/admin/payments/purge (bearer)",
  "POST /api/admin/mail/drain (bearer)",
  "GET /api/admin/payments/{id}/image (bearer)",
  "POST /api/admin/payments/{id}/approve (bearer)",
  "POST /api/admin/payments/{id}/reject (bearer)",
  "GET /api/admin/subscription-requests (bearer)",
  "GET /api/admin/subscription-requests/{id}/image (bearer)",
  "POST /api/admin/approve-upgrade (bearer)",
  "POST /api/admin/subscription-requests/{id}/reject (bearer)",
  "GET /api/admin/avatars (bearer)",
  "POST /api/admin/avatars (bearer)",
  "PUT /api/admin/avatars/{id} (bearer)",
  "DELETE /api/admin/avatars/{id} (bearer)",
  "GET /api/admin/ranks (bearer)",
  "PUT /api/admin/ranks/{rank} (bearer)",
  "DELETE /api/admin/ranks/{rank} (bearer)",
  "GET /api/admin/storage (bearer)",
  "POST /api/admin/storage/presign (bearer)",
  "GET /api/admin/labs/{slug}/payload (bearer)",
  "GET /api/admin/onboarding (bearer)",
  "POST /api/admin/onboarding (bearer)",
  "PUT /api/admin/onboarding/{id} (bearer)",
  "DELETE /api/admin/onboarding/{id} (bearer)",
  "POST /api/admin/onboarding/{id}/move (bearer)",
  "GET /api/admin/community (bearer)",
  "PUT /api/admin/community (bearer)",
  "GET /api/admin/organizations (bearer)",
  "POST /api/admin/organizations (bearer)",
  "PUT /api/admin/organizations/{id} (bearer)",
  "DELETE /api/admin/organizations/{id} (bearer)",
  "GET /api/admin/organization-applications (bearer)",
  "PATCH /api/admin/organization-applications/{id} (bearer)",
  "POST /api/admin/organization-applications/{id}/approve (bearer)",
  "DELETE /api/admin/organization-applications/{id} (bearer)",
  "GET /api/admin/tracks (bearer)",
  "POST /api/admin/tracks (bearer)",
  "PUT /api/admin/tracks/{id} (bearer)",
  "DELETE /api/admin/tracks/{id} (bearer)",
  "GET /api/admin/paths (bearer)",
  "POST /api/admin/paths (bearer)",
  "PUT /api/admin/paths/{id} (bearer)",
  "DELETE /api/admin/paths/{id} (bearer)",
  "GET /api/admin/recommended (bearer)",
  "POST /api/admin/recommended (bearer)",
  "PUT /api/admin/recommended/{id} (bearer)",
  "DELETE /api/admin/recommended/{id} (bearer)",
];

function rfc3339Now(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("database ping timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function asBodyObject(body: unknown): Record<string, unknown> | null {
  if (body === null || body === undefined) return null;
  if (typeof body !== "object" || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}

function readStringField(body: Record<string, unknown>, key: string): string | null {
  const v = body[key];
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  return null;
}

function handleRoot(api: Api, req: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (req.url.split("?")[0] !== "/") {
    return sendError(reply, 404, "not_found", "Unknown endpoint.");
  }
  return sendJson(reply, 200, {
    service: "Skeler Labs API",
    version: api.cfg.version,
    status: "operational",
    endpoints: ROOT_ENDPOINTS,
  });
}

// handlePing is a dependency-free liveness probe.
function handlePing(api: Api, _req: FastifyRequest, reply: FastifyReply): FastifyReply {
  return sendJson(reply, 200, {
    status: "ok",
    version: api.cfg.version,
    time: rfc3339Now(),
  });
}

async function handleHealth(api: Api, _req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  let dbStatus = "up";
  let status = 200;
  try {
    await withTimeout(getDatabase().pool.query("select 1"), 3000);
  } catch (err) {
    dbStatus = "down";
    status = 503;
    log.error("health check failed", { err: err instanceof Error ? err.message : String(err) });
  }

  return sendJson(reply, status, {
    status: status === 200 ? "ok" : "service unavailable",
    database: dbStatus,
    version: api.cfg.version,
    environment: api.cfg.environment,
    time: rfc3339Now(),
  });
}

async function handleStats(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const [, admin] = viewerAccess(req);
  let st;
  try {
    st = await stats(admin);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, st);
}

async function handleLabs(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const [plan, admin] = viewerAccess(req);
  const filter: LabFilter = {
    type: queryStr(req, "type").trim().toLowerCase(),
    difficulty: queryStr(req, "difficulty").trim().toLowerCase(),
    os: queryStr(req, "os").trim().toLowerCase(),
    query: queryStr(req, "q").trim(),
    track: queryStr(req, "track").trim(),
    month: queryStr(req, "month").trim(),
    sort: queryStr(req, "sort").trim().toLowerCase(),
    limit: clampInt(queryStr(req, "limit"), 50, 1, 100),
    offset: clampInt(queryStr(req, "offset"), 0, 0, 100000),
    clientId: clientID(req),
    admin,
  };

  if (filter.type !== "" && !validTypes.has(filter.type)) {
    return sendError(reply, 400, "invalid_type", "type must be download, hosted or challenge.");
  }
  if (filter.difficulty !== "" && !validDiffs.has(filter.difficulty)) {
    return sendError(reply, 400, "invalid_difficulty", "Unknown difficulty.");
  }
  if (filter.os !== "" && !validOS.has(filter.os)) {
    return sendError(reply, 400, "invalid_os", "Unknown operating system.");
  }
  if (filter.sort !== "" && !validSort.has(filter.sort)) {
    return sendError(reply, 400, "invalid_sort", "sort must be newest, points, rating or az.");
  }
  if (Buffer.byteLength(filter.query, "utf8") > 80) {
    return sendError(reply, 400, "query_too_long", "Search query is too long.");
  }
  if (filter.track !== "" && !slugPattern.test(filter.track)) {
    return sendError(reply, 400, "invalid_track", "Invalid track slug.");
  }
  if (filter.month !== "" && !monthPattern.test(filter.month)) {
    return sendError(reply, 400, "invalid_month", "Month must use the YYYY-MM format.");
  }

  let labs;
  let total: number;
  try {
    [labs, total] = await listLabs(filter);
  } catch (err) {
    return fail(reply, err);
  }
  const now = new Date();
  for (const lab of labs) {
    applyAccess(lab, now, plan, admin);
  }

  return sendJson(reply, 200, {
    items: labs,
    total,
    limit: filter.limit,
    offset: filter.offset,
  });
}

async function handleLab(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const slug = pathParam(req, "slug");
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid lab slug.");
  }

  const [plan, admin] = viewerAccess(req);
  let lab;
  try {
    lab = await getLab(slug, clientID(req), admin);
  } catch (err) {
    return fail(reply, err);
  }
  applyAccess(lab, new Date(), plan, admin);
  return sendJson(reply, 200, lab);
}

// handleDownload either redirects to a real artifact URL or serves a small
// placeholder manifest for seeded demo labs.
async function handleDownload(api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const slug = pathParam(req, "slug");
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid lab slug.");
  }

  let [plan, admin] = viewerAccess(req);
  let lab;
  try {
    lab = await getLab(slug, clientID(req), admin);
  } catch (err) {
    return fail(reply, err);
  }
  const now = new Date();

  // A lab that is not open to free viewers requires a signed ticket, because a
  // plain link cannot carry credentials.
  if (!publiclyOpen(lab, now)) {
    const claim = readDownloadTicket(api.ticketKey, slug, queryStr(req, "ticket"));
    if (!claim) {
      return sendError(
        reply,
        403,
        "ticket_required",
        "This download is reserved for subscribers. Request a link from the lab page.",
      );
    }
    plan = claim.plan;
    admin = claim.admin;
  }
  applyAccess(lab, now, plan, admin);
  if (!lab.access || lab.access.state !== "open") {
    return sendError(reply, 403, "lab_locked", "This download is not available on your current plan.");
  }
  if (lab.labType !== "download" || !lab.download) {
    return sendError(reply, 400, "not_downloadable", "This lab is not distributed as a download.");
  }
  const download = lab.download;

  // Private R2 payload: trade the stored object key for a short-lived
  // presigned GET after the access checks passed.
  const key = storedDownloadKey(lab);
  if (key !== "") {
    if (api.storage === null) {
      return sendError(
        reply,
        503,
        "storage_unavailable",
        "This payload is hosted in private storage that is not configured on the API.",
      );
    }
    let target: { url: string; expiresAt: Date } | null = null;
    try {
      target = presignDownload(api, key);
    } catch (err) {
      log.error("presign download", {
        slug,
        err: err instanceof Error ? err.message : String(err),
      });
      return sendError(reply, 502, "storage_error", "Could not prepare the download. Try again.");
    }
    if (target === null) {
      log.error("presign download", { slug, err: "payload storage is not configured" });
      return sendError(reply, 502, "storage_error", "Could not prepare the download. Try again.");
    }
    return reply.header("Cache-Control", "no-store").redirect(target.url, 302);
  }

  const u = download.url ?? "";
  if (u.startsWith("https://") || u.startsWith("http://")) {
    return reply.header("Cache-Control", "no-store").redirect(u, 302);
  }

  const body = `SKELER LABS — DEMO ARTIFACT MANIFEST
====================================

Lab:        ${lab.title} (${lab.slug})
Delivery:   ${download.format}
Size:       ${download.sizeMb} MB (placeholder)
Generated:  ${rfc3339Now()}

STATUS: PLACEHOLDER

You are looking at a demo download. The seeded catalog does not ship a real
appliance, so the API generated this manifest instead of a ${download.format} file. Everything
else on the platform — catalog, tracks, flags, XP and leaderboard — is live.

To publish the real artifact:

1. Upload the file to object storage, a release asset, or your download host.
2. Update the lab in the database:

   update labs
      set download_url    = 'https://your-host.example/skelera-vm.ova',
          download_size_mb = 2140,
          download_sha256  = '<sha256 of the artifact>',
          is_demo          = false
    where slug = 'skelera-vm';

3. The same button now redirects to the real file. No redeploy required.

Skeler Security · Train on your own terms.
`;

  return reply
    .code(200)
    .header("Content-Type", "text/plain; charset=utf-8")
    .header("Content-Disposition", `attachment; filename="${lab.slug}-demo-manifest.txt"`)
    .header("Cache-Control", "no-store")
    .send(body);
}

async function requireOpenLab(slug: string, req: FastifyRequest): Promise<void> {
  const [plan, admin] = viewerAccess(req);
  const lab = await getLab(slug, clientID(req), admin);
  applyAccess(lab, new Date(), plan, admin);
  if (!lab.access || lab.access.state !== "open") {
    throw errLabLocked;
  }
}

async function handleSubmit(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const slug = pathParam(req, "slug");
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid lab slug.");
  }

  const cid = clientID(req);
  if (cid === "") {
    return sendError(reply, 400, "missing_client", "A valid X-Client-Id header is required.");
  }

  const lim = _api.limiter.allow("submit:" + cid, 8, 60 * 1000);
  if (!lim.allowed) {
    reply.header("Retry-After", String(Math.floor(lim.retryAfterMs / 1000) + 1));
    return sendError(reply, 429, "rate_limited", "Too many flag attempts. Wait a moment.");
  }

  const body = asBodyObject(req.body);
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with a flag field.");
  }
  const rawFlag = readStringField(body, "flag");
  const rawStage = readStringField(body, "stage");
  if (rawFlag === null || rawStage === null) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with a flag field.");
  }
  const flag = rawFlag.trim();
  const stage = rawStage.trim().toLowerCase();
  if (flag === "" || Buffer.byteLength(flag, "utf8") > 200) {
    return sendError(reply, 400, "invalid_flag", "Flag is empty or too long.");
  }

  try {
    await requireOpenLab(slug, req);
  } catch (err) {
    return accessError(reply, err);
  }

  let result;
  try {
    result = await submitFlag(slug, cid, flag, stage);
  } catch (err) {
    if (isStoreError(err, E.alreadySolved)) {
      return sendError(reply, 409, "already_solved", "This lab is already solved for your client.");
    }
    if (isStoreError(err, E.flagsMissing)) {
      return sendError(reply, 409, "flags_missing", "This lab's flags have not been configured yet.");
    }
    if (isStoreError(err, E.sessionNotRunning)) {
      return sendError(
        reply,
        409,
        "session_not_running",
        "Start this lab before submitting its flag. The proof is generated per live session.",
      );
    }
    if (isStoreError(err, E.userFlagFirst)) {
      return sendError(reply, 409, "user_flag_required", "Submit the user flag before the root flag.");
    }
    if (isStoreError(err, E.invalidStage)) {
      return sendError(reply, 400, "invalid_stage", 'Send stage "user" or "root".');
    }
    return fail(reply, err);
  }

  if (!result.correct) {
    return sendJson(reply, 422, {
      correct: false,
      stage: result.stage ?? "",
      message: "Flag rejected. Check the format and try again.",
    });
  }

  let message = "Flag accepted. Vault cracked.";
  if (result.stage === "user") {
    message = "User flag accepted. Keep going for the root flag.";
    if (result.already) {
      message = "User flag already recorded. Submit the root flag to finish.";
    }
  } else if (result.stage === "root") {
    message = "Root flag accepted. Lab cleared.";
  }

  return sendJson(reply, 200, {
    correct: true,
    stage: result.stage ?? "",
    completed: result.completed,
    already: result.already ?? false,
    message,
    pointsAwarded: result.pointsAwarded,
    xp: result.xp,
  });
}

function handleComplete(_req: FastifyRequest, reply: FastifyReply): FastifyReply {
  return sendError(
    reply,
    400,
    "flag_required",
    "Every lab is completed by submitting its flag. Self-marking is no longer available.",
  );
}

async function handleTracks(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  let list;
  try {
    list = await tracks(clientID(req));
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items: list });
}

async function handlePaths(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  let list;
  try {
    list = await paths(clientID(req));
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items: list });
}

async function handleProfile(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const cid = clientID(req);
  if (cid === "") {
    return sendError(reply, 400, "missing_client", "A valid X-Client-Id header is required.");
  }

  let p;
  try {
    p = await profile(cid);
  } catch (err) {
    return fail(reply, err);
  }
  const user = userFrom(req);
  if (user) {
    p.handle = user.handle;
    p.avatarId = user.avatarId;
    p.avatarName = user.avatarName;
    p.avatarUrl = user.avatarUrl;
    try {
      const info = await inviteInfo(user.clientId);
      p.inviteCode = info.code === "" ? undefined : info.code;
      p.invites = info.invites;
    } catch (err) {
      log.error("profile invite info", {
        user: user.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return sendJson(reply, 200, p);
}

async function handleLeaderboard(_api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  let lb;
  try {
    lb = await leaderboard(clientID(req));
  } catch (err) {
    return fail(reply, err);
  }
  const user = userFrom(req);
  if (user && lb.you) {
    lb.you.handle = user.handle;
  }
  return sendJson(reply, 200, lb);
}

export function registerCoreRoutes(app: FastifyInstance, api: Api): void {
  app.get("/", async (req, reply) => handleRoot(api, req, reply));
  app.get("/api/ping", async (req, reply) => handlePing(api, req, reply));
  app.get("/api/health", async (req, reply) => handleHealth(api, req, reply));
  app.get("/api/stats", async (req, reply) => handleStats(api, req, reply));
  app.get("/api/labs", async (req, reply) => handleLabs(api, req, reply));
  app.get("/api/labs/:slug", async (req, reply) => handleLab(api, req, reply));
  app.get("/api/labs/:slug/download", async (req, reply) => handleDownload(api, req, reply));
  app.post("/api/labs/:slug/submit", { preHandler: requireAuth }, async (req, reply) =>
    handleSubmit(api, req, reply),
  );
  app.post("/api/labs/:slug/complete", { preHandler: requireAuth }, async (req, reply) =>
    handleComplete(req, reply),
  );
  app.get("/api/tracks", async (req, reply) => handleTracks(api, req, reply));
  app.get("/api/paths", async (req, reply) => handlePaths(api, req, reply));
  app.get("/api/profile", { preHandler: requireAuth }, async (req, reply) =>
    handleProfile(api, req, reply),
  );
  app.get("/api/leaderboard", async (req, reply) => handleLeaderboard(api, req, reply));
}
