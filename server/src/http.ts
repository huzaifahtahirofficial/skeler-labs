import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import crypto from "node:crypto";
import net from "node:net";
import { log } from "./logger.js";
import { HttpError, StoreError, isStoreError, E } from "./errors.js";
import { userPremium, type User } from "./models.js";
import { userBySession, touchSession } from "./store/auth.js";
import type { Api } from "./api.js";

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
    tokenHash: string;
    startedAt: number;
  }
}

export const clientIDPattern = /^[A-Za-z0-9_-]{8,64}$/;
export const slugPattern = /^[a-z0-9][a-z0-9-]{1,80}$/;
export const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export const validTypes = new Set(["download", "hosted", "challenge"]);
export const validDiffs = new Set(["easy", "medium", "hard"]);
export const validOS = new Set(["web", "linux", "windows", "android", "network", "multi"]);
export const validSort = new Set(["newest", "points", "rating", "az"]);

// export const errLabLocked mirrors the Go httpapi sentinel.
export const errLabLocked = new StoreError("lab_locked");

// --------------------------------------------------------------------------
// JSON helpers

function sanitizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "object") return value;
  if (value instanceof Date || value instanceof Uint8Array || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : sanitizeValue(item)));
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key.startsWith("_")) continue;
    if (val === undefined) continue;
    out[key] = sanitizeValue(val);
  }
  return out;
}

export function serializeJson(payload: unknown): string {
  return JSON.stringify(sanitizeValue(payload) ?? null) + "\n";
}

export function sendJson(reply: FastifyReply, status: number, payload: unknown): FastifyReply {
  return reply
    .code(status)
    .header("Content-Type", "application/json; charset=utf-8")
    .header("Cache-Control", "no-store")
    .header("X-Content-Type-Options", "nosniff")
    .send(serializeJson(payload));
}

export function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
): FastifyReply {
  return sendJson(reply, status, { error: code, message });
}

export function sendBytes(
  reply: FastifyReply,
  status: number,
  contentType: string,
  data: Uint8Array,
  extraHeaders: Record<string, string> = {},
): FastifyReply {
  let out = reply
    .code(status)
    .header("Content-Type", contentType)
    .header("Cache-Control", "no-store")
    .header("X-Content-Type-Options", "nosniff");
  for (const [key, value] of Object.entries(extraHeaders)) out = out.header(key, value);
  return out.send(Buffer.from(data));
}

export function fail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "Lab not found.");
  }
  if (err instanceof HttpError) {
    return sendError(reply, err.status, err.code, err.message);
  }
  log.error("request failed", { err: err instanceof Error ? err.message : String(err) });
  return sendError(reply, 500, "internal_error", "Something went wrong on our side.");
}

export function accessError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err === errLabLocked || isStoreError(err, "lab_locked")) {
    return sendError(
      reply,
      403,
      "lab_locked",
      "This lab is not available on your current plan. Upgrade to continue.",
    );
  }
  return fail(reply, err);
}

// --------------------------------------------------------------------------
// request helpers

export function headerValue(req: FastifyRequest, name: string): string {
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0] ?? "";
  return raw ?? "";
}

export function queryStr(req: FastifyRequest, key: string): string {
  const raw = (req.query as Record<string, unknown> | undefined)?.[key];
  if (Array.isArray(raw)) return typeof raw[0] === "string" ? raw[0] : "";
  return typeof raw === "string" ? raw : "";
}

export function pathParam(req: FastifyRequest, name: string): string {
  const raw = (req.params as Record<string, unknown> | undefined)?.[name];
  return typeof raw === "string" ? raw : "";
}

export function userFrom(req: FastifyRequest): User | null {
  return req.user ?? null;
}

export function sessionHash(req: FastifyRequest): string {
  return req.tokenHash ?? "";
}

export function bearerToken(req: FastifyRequest): string {
  const header = headerValue(req, "authorization").trim();
  if (header.length > 7 && header.slice(0, 7).toLowerCase() === "bearer ") {
    return header.slice(7).trim();
  }
  return "";
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function tokenMatches(presented: string, configured: string): boolean {
  if (configured === "") return false;
  const a = crypto.createHash("sha256").update(presented).digest();
  const b = crypto.createHash("sha256").update(configured).digest();
  return crypto.timingSafeEqual(a, b);
}

export function browserClientID(req: FastifyRequest): string {
  let id = headerValue(req, "x-client-id").trim();
  if (id === "") id = queryStr(req, "clientId").trim();
  return clientIDPattern.test(id) ? id : "";
}

export function clientID(req: FastifyRequest): string {
  const user = userFrom(req);
  if (user) return user.clientId;
  return browserClientID(req);
}

export function planFor(user: User | null | undefined, now: Date): string {
  if (user && userPremium(user, now)) return "premium";
  return "free";
}

export function viewerAccess(req: FastifyRequest): [string, boolean] {
  const user = userFrom(req);
  if (!user) return ["free", false];
  return [planFor(user, new Date()), user.role === "admin"];
}

export function clientIP(req: FastifyRequest): string {
  const forwarded = headerValue(req, "x-forwarded-for");
  if (forwarded !== "") {
    const parts = forwarded.split(",");
    const last = (parts[parts.length - 1] ?? "").trim();
    if (net.isIP(last) !== 0) return last;
  }
  const remote = req.socket?.remoteAddress ?? "";
  return remote;
}

export function clampInt(raw: string, fallback: number, min: number, max: number): number {
  if (raw === "") return fallback;
  if (!/^[+-]?\d+$/.test(raw.trim())) return fallback;
  let n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

export function clampIntParam(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.min(max, Math.max(min, Math.trunc(raw)));
  }
  if (typeof raw === "string") return clampInt(raw, fallback, min, max);
  return fallback;
}

export function parseIntDefault(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return fallback;
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : fallback;
}

// --------------------------------------------------------------------------
// guards (preHandlers)

let activeApi: Api | null = null;

export function setActiveApi(api: Api): void {
  activeApi = api;
}

function requireApi(): Api {
  if (!activeApi) throw new Error("http api not initialized");
  return activeApi;
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void | FastifyReply> {
  if (!userFrom(req)) {
    reply.header("WWW-Authenticate", `Bearer realm="skeler-labs"`);
    return sendError(reply, 401, "unauthorized", "Sign in to continue.");
  }
  return;
}

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void | FastifyReply> {
  const api = requireApi();
  const user = userFrom(req);
  if (user) {
    if (user.role === "admin") return;
    return sendError(reply, 403, "admin_required", "This account does not have administrator access.");
  }
  if (tokenMatches(bearerToken(req), api.cfg.adminToken)) return;
  reply.header("WWW-Authenticate", `Bearer realm="skeler-admin"`);
  return sendError(reply, 401, "unauthorized", "Sign in with an administrator account to continue.");
}

export async function requireMaintenance(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<void | FastifyReply> {
  const api = requireApi();
  const user = userFrom(req);
  if (user) {
    if (user.role === "admin") return;
    return sendError(reply, 403, "admin_required", "This account does not have administrator access.");
  }
  const token = bearerToken(req);
  if (tokenMatches(token, api.cfg.adminToken) || tokenMatches(token, api.cfg.maintenanceToken)) return;
  reply.header("WWW-Authenticate", `Bearer realm="skeler-admin"`);
  return sendError(reply, 401, "unauthorized", "A maintenance or administrator token is required.");
}

// --------------------------------------------------------------------------
// CORS / app factory

export function originAllowed(origin: string, allowed: string[]): boolean {
  for (const pattern of allowed) {
    if (pattern === "*" || pattern === origin) return true;
    const star = pattern.indexOf("*");
    if (star >= 0) {
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (origin.startsWith(prefix) && origin.endsWith(suffix)) return true;
    }
  }
  return false;
}

export function createHttpApp(api: Api): FastifyInstance {
  setActiveApi(api);
  const app = Fastify({
    logger: false,
    bodyLimit: 12 * 1024 * 1024,
  });

  app.decorateRequest("user", null);
  app.decorateRequest("tokenHash", "");
  app.decorateRequest("startedAt", 0);

  app.addContentTypeParser(
    "multipart/form-data",
    { parseAs: "buffer", bodyLimit: 12 * 1024 * 1024 },
    (_req, body, done) => {
      done(null, body);
    },
  );

  app.addHook("onRequest", async (request, reply) => {
    request.startedAt = Date.now();

    const encrypted = Boolean((request.raw.socket as { encrypted?: boolean } | undefined)?.encrypted);
    if (encrypted || headerValue(request, "x-forwarded-proto") === "https") {
      reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }

    const origin = headerValue(request, "origin");
    if (origin !== "" && originAllowed(origin, api.cfg.allowedOrigins)) {
      reply.header("Access-Control-Allow-Origin", origin);
      reply.header("Vary", "Origin");
      reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      reply.header("Access-Control-Allow-Headers", "Content-Type, X-Client-Id, Authorization");
      reply.header("Access-Control-Max-Age", "86400");
    }

    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }

    const token = bearerToken(request);
    if (token !== "") {
      const hash = hashToken(token);
      try {
        const user = await userBySession(hash);
        request.user = user;
        request.tokenHash = hash;
        void touchSession(hash);
      } catch (err) {
        if (isStoreError(err, E.accountSuspended)) {
          reply.header("WWW-Authenticate", `Bearer realm="skeler-labs"`);
          return sendError(reply, 403, "account_suspended", "This account is suspended.");
        }
        // A bad or expired token is treated as signed out.
      }
    }
  });

  app.addHook("onResponse", async (request, reply) => {
    log.info("request", {
      method: request.method,
      path: request.url.split("?")[0],
      status: reply.statusCode,
      duration_ms: Date.now() - request.startedAt,
      ip: clientIP(request),
    });
  });

  app.setNotFoundHandler((request, reply) => {
    return sendError(reply, 404, "not_found", "Unknown endpoint.");
  });

  app.setErrorHandler((err, request, reply) => {
    if (reply.sent) return;
    if (err instanceof HttpError) {
      return sendError(reply, err.status, err.code, err.message);
    }
    if (err instanceof StoreError) {
      return fail(reply, err);
    }
    const code = (err as { code?: string }).code ?? "";
    const statusCode = (err as { statusCode?: number }).statusCode ?? 0;
    if (
      code.startsWith("FST_ERR_CTP_") ||
      statusCode === 400 ||
      statusCode === 415
    ) {
      return sendError(reply, 400, "invalid_body", "Send a valid JSON body.");
    }
    if (statusCode === 413) {
      return sendError(reply, 413, "payload_too_large", "Request body is too large.");
    }
    log.error("panic recovered", {
      err: err instanceof Error ? err.message : String(err),
      path: request.url.split("?")[0],
    });
    return sendError(reply, 500, "internal_error", "Something went wrong on our side.");
  });

  return app;
}
