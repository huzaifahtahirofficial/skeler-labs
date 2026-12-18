// Admin storage routes, ported from api/internal/httpapi/storage.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import {
  clientID,
  fail,
  pathParam,
  requireAdmin,
  sendError,
  sendJson,
  slugPattern,
} from "../http.js";
import { log } from "../logger.js";
import {
  MAX_PAYLOAD_BYTES,
  UPLOAD_LINK_TTL_MS,
  defaultContentType,
  payloadDisplayName,
  payloadObjectKey,
  presignDownload,
} from "../payload.js";
import { getLab } from "../store/store.js";
import { storedDownloadKey } from "../models.js";
import { bodyTooLarge } from "./admin.js";

function byteLen(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface presignUploadPayload {
  slug: string;
  filename: string;
  sizeBytes: number;
  contentType: string;
}

const PRESIGN_FIELD_KINDS: Record<string, "string" | "int"> = {
  slug: "string",
  filename: "string",
  sizeBytes: "int",
  contentType: "string",
};

// decodePresignPayload mirrors Go's json.Decoder with DisallowUnknownFields.
function decodePresignPayload(req: FastifyRequest): presignUploadPayload | null {
  if (bodyTooLarge(req, 16 * 1024)) return null;
  const body: unknown = req.body;
  const empty: presignUploadPayload = {
    slug: "",
    filename: "",
    sizeBytes: 0,
    contentType: "",
  };
  if (body === null) return empty;
  if (!isPlainObject(body)) return null;

  const out = empty as unknown as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    const kind = PRESIGN_FIELD_KINDS[key];
    if (!kind) return null;
    const value = body[key];
    if (value === null) continue;
    if (kind === "string") {
      if (typeof value !== "string") return null;
      out[key] = value;
      continue;
    }
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      !Number.isSafeInteger(value)
    ) {
      return null;
    }
    out[key] = value;
  }
  return out as unknown as presignUploadPayload;
}

// handleAdminStorage reports whether the R2 credentials are present so the
// portal can show a setup hint instead of failing at upload time.
function handleAdminStorage(api: Api, reply: FastifyReply): FastifyReply {
  return sendJson(reply, 200, {
    configured: api.storage !== null,
    bucket: api.storage?.bucket() ?? "",
    maxBytes: MAX_PAYLOAD_BYTES,
  });
}

// handleAdminPresignUpload mints a one-shot PUT URL. The browser streams the
// file straight to R2; the API only ever sees the key. The lab row keeps the
// key and the download handler later trades it for a presigned GET.
async function handleAdminPresignUpload(
  api: Api,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  if (api.storage === null) {
    return sendError(
      reply,
      503,
      "storage_disabled",
      "Payload storage is not configured. Set the R2_* environment variables on the API.",
    );
  }

  const p = decodePresignPayload(req);
  if (!p) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }

  const slug = p.slug.trim().toLowerCase();
  const filename = p.filename.trim();
  const contentType = p.contentType.trim();

  if (!slugPattern.test(slug)) {
    return sendError(reply, 422, "invalid_slug", "Save a valid slug before uploading.");
  }
  if (filename === "") {
    return sendError(reply, 422, "invalid_file", "Choose a file to upload.");
  }
  if (byteLen(filename) > 255) {
    return sendError(reply, 422, "invalid_file", "The file name is too long.");
  }
  if (p.sizeBytes <= 0) {
    return sendError(reply, 422, "invalid_file", "The file is empty.");
  }
  if (p.sizeBytes > MAX_PAYLOAD_BYTES) {
    return sendError(
      reply,
      422,
      "file_too_large",
      "Payloads are limited to 5 GB per file.",
    );
  }
  if (contentType.includes("\r") || contentType.includes("\n")) {
    return sendError(reply, 422, "invalid_file", "Invalid content type.");
  }
  if (byteLen(contentType) > 120) {
    return sendError(reply, 422, "invalid_file", "The content type is too long.");
  }

  const key = payloadObjectKey(slug, filename);
  let upload: { url: string; expiresAt: Date };
  try {
    upload = api.storage.presignPut(key, contentType, UPLOAD_LINK_TTL_MS);
  } catch (err) {
    log.error("presign payload upload", { err: errorText(err) });
    return sendError(reply, 502, "storage_error", "Could not prepare the upload. Try again.");
  }

  return sendJson(reply, 200, {
    key,
    uploadUrl: upload.url,
    method: "PUT",
    expiresAt: upload.expiresAt,
    maxBytes: MAX_PAYLOAD_BYTES,
    bucket: api.storage.bucket(),
    contentType: defaultContentType(contentType),
  });
}

// handleAdminPayloadDownload hands an administrator a short-lived GET for the
// private payload already stored on a lab. It skips the subscriber ticket
// flow on purpose: the caller passed requireAdmin, and the portal needs a way
// to verify an upload without publishing the lab first.
async function handleAdminPayloadDownload(
  api: Api,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const slug = pathParam(req, "slug").trim().toLowerCase();
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid lab slug.");
  }

  let lab;
  try {
    lab = await getLab(slug, clientID(req), true);
  } catch (err) {
    return fail(reply, err);
  }
  const key = storedDownloadKey(lab);
  if (key === "") {
    return sendError(reply, 404, "no_payload", "This lab has no private payload.");
  }
  if (api.storage === null) {
    return sendError(reply, 503, "storage_unavailable", "Payload storage is not configured.");
  }

  let target: { url: string; expiresAt: Date } | null;
  try {
    target = presignDownload(api, key);
  } catch (err) {
    log.error("presign admin payload", { slug, err: errorText(err) });
    return sendError(reply, 502, "storage_error", "Could not prepare the download. Try again.");
  }
  if (!target) {
    log.error("presign admin payload", {
      slug,
      err: "payload storage is not configured",
    });
    return sendError(reply, 502, "storage_error", "Could not prepare the download. Try again.");
  }

  return sendJson(reply, 200, {
    url: target.url,
    expiresAt: target.expiresAt,
    filename: payloadDisplayName(key),
  });
}

export function registerStorageRoutes(app: FastifyInstance, api: Api): void {
  app.get("/api/admin/storage", { preHandler: requireAdmin }, async (_req, reply) =>
    handleAdminStorage(api, reply),
  );
  app.post(
    "/api/admin/storage/presign",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminPresignUpload(api, req, reply),
  );
  app.get(
    "/api/admin/labs/:slug/payload",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminPayloadDownload(api, req, reply),
  );
}
