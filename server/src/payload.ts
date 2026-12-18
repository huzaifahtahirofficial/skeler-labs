// Shared helpers for private R2 payloads, ported from httpapi/storage.go.

import { log } from "./logger.js";
import type { Api } from "./api.js";

export const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024 * 1024;
export const UPLOAD_LINK_TTL_MS = 15 * 60 * 1000;
export const DOWNLOAD_LINK_TTL_MS = 10 * 60 * 1000;

export function defaultContentType(v: string): string {
  return v === "" ? "application/octet-stream" : v;
}

// payloadObjectKey builds payloads/<slug>/<unix-millis>-<safe-name>. The
// timestamp keeps replacement uploads from colliding in the private bucket.
export function payloadObjectKey(slug: string, filename: string): string {
  return `payloads/${slug}/${Date.now()}-${safePayloadFilename(filename)}`;
}

export function safePayloadFilename(raw: string): string {
  const normalized = raw.trim().replaceAll("\\", "/");
  const name = normalized.includes("/") ? normalized.slice(normalized.lastIndexOf("/") + 1) : normalized;

  let out = "";
  let lastDash = false;
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x80 && /[A-Za-z0-9._]/.test(ch)) {
      out += ch;
      lastDash = false;
    } else if (ch === "-") {
      out += "-";
      lastDash = true;
    } else if (!lastDash) {
      out += "-";
      lastDash = true;
    }
  }

  out = out.replace(/^[-.]+|[-.]+$/g, "");
  out = out.replace(/^[^A-Za-z0-9]+/, "");
  if (out.length > 120) out = out.slice(0, 120);
  if (out === "") return "payload.bin";
  return out;
}

export function payloadDisplayName(key: string): string {
  let name = key;
  const slash = name.lastIndexOf("/");
  if (slash >= 0) name = name.slice(slash + 1);
  const dash = name.indexOf("-");
  if (dash > 0 && dash < name.length - 1) {
    const prefix = name.slice(0, dash);
    if (/^\d+$/.test(prefix)) name = name.slice(dash + 1);
  }
  return name;
}

// presignDownload turns a stored object key into a short-lived GET URL. It is
// only called after the plan and ticket checks have already passed.
export function presignDownload(api: Api, key: string): { url: string; expiresAt: Date } | null {
  if (api.storage === null) {
    log.error("presign download", { err: "payload storage is not configured" });
    return null;
  }
  return api.storage.presignGet(key, payloadDisplayName(key), DOWNLOAD_LINK_TTL_MS);
}
