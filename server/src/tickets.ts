// Signed download tickets. Download links are plain browser navigations, so
// they cannot carry an Authorization header. Locked and early labs hand out a
// short-lived signed ticket binding the artifact to one slug, one client id and
// the plan/admin snapshot the ticket was issued under.

import crypto from "node:crypto";

export const DOWNLOAD_TICKET_TTL_MS = 5 * 60 * 1000;

export interface DownloadClaim {
  slug: string;
  clientId: string;
  plan: string;
  admin: boolean;
  expires: Date;
}

export function newTicketKey(): Buffer {
  try {
    return crypto.randomBytes(32);
  } catch {
    return Buffer.from(String(Date.now() * 1_000_000), "utf8");
  }
}

export function normalizeTicketPlan(plan: string): string {
  return plan === "premium" ? "premium" : "free";
}

export function signDownloadTicket(
  key: Buffer,
  slug: string,
  clientId: string,
  plan: string,
  admin: boolean,
  expires: Date,
): string {
  const payload = [
    slug,
    clientId,
    normalizeTicketPlan(plan),
    admin ? "1" : "0",
    String(Math.floor(expires.getTime() / 1000)),
  ].join("|");
  const mac = crypto.createHmac("sha256", key).update(payload).digest();
  return (
    Buffer.from(payload, "utf8").toString("base64url") + "." + mac.toString("base64url")
  );
}

export function readDownloadTicket(key: Buffer, slug: string, ticket: string): DownloadClaim | null {
  const parts = ticket.split(".");
  if (parts.length !== 2) return null;
  let raw: Buffer;
  let sig: Buffer;
  try {
    raw = Buffer.from(parts[0], "base64url");
    sig = Buffer.from(parts[1], "base64url");
  } catch {
    return null;
  }
  const expected = crypto.createHmac("sha256", key).update(raw).digest();
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;

  const fields = raw.toString("utf8").split("|");
  if (fields.length !== 5 || fields[0] !== slug) return null;
  const expires = Number.parseInt(fields[4], 10);
  if (!Number.isFinite(expires) || Math.floor(Date.now() / 1000) > expires) return null;
  return {
    slug: fields[0],
    clientId: fields[1],
    plan: normalizeTicketPlan(fields[2]),
    admin: fields[3] === "1",
    expires: new Date(expires * 1000),
  };
}
