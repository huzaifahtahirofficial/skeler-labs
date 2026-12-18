// Ported from api/internal/store/email.go.

import crypto from "node:crypto";
import { one, tx } from "../db.js";
import { str, optDate, date, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import { userByID } from "./auth.js";
import type { User } from "../models.js";

// How long an emailed link stays usable. A day covers a delayed inbox without
// leaving a token valid indefinitely.
export const EMAIL_VERIFICATION_TTL_SECONDS = 24 * 60 * 60;
export const EMAIL_VERIFICATION_TTL_HOURS = 24;

export function hashVerificationToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// createEmailVerificationToken issues a single-use link token. Any earlier
// unused token for the account is discarded so only the newest email works.
// The plaintext token is returned once; only its hash is stored.
export async function createEmailVerificationToken(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");

  await tx(async (c) => {
    await c.exec(`delete from email_verification_tokens where user_id = $1::uuid`, [userId]);
    await c.exec(
      `insert into email_verification_tokens (user_id, token_hash, expires_at)
       values ($1::uuid, $2, now() + make_interval(secs => $3))`,
      [userId, hashVerificationToken(token), EMAIL_VERIFICATION_TTL_SECONDS],
    );
  });
  return token;
}

// verifyEmail consumes a token and stamps the account as verified. Verification
// is idempotent for an already-verified account, but a token can only be used
// once.
export async function verifyEmail(token: string): Promise<User> {
  token = token.trim();
  if (token === "" || token.length > 200) throw new StoreError(E.verificationInvalid);

  const userId = await tx(async (c) => {
    const row = await c.one<Row>(
      `select user_id::text as user_id, expires_at, used_at
         from email_verification_tokens
        where token_hash = $1
        for update`,
      [hashVerificationToken(token)],
    );
    if (!row) throw new StoreError(E.verificationInvalid);
    const uid = str(row.user_id);
    const expiresAt = date(row.expires_at);
    const usedAt = optDate(row.used_at);
    if (usedAt !== undefined || !(expiresAt.getTime() > Date.now())) {
      throw new StoreError(E.verificationInvalid);
    }

    await c.exec(
      `update email_verification_tokens set used_at = now() where token_hash = $1`,
      [hashVerificationToken(token)],
    );
    await c.exec(
      `update users set email_verified_at = coalesce(email_verified_at, now()), updated_at = now()
        where id::text = $1`,
      [uid],
    );
    // A verified address does not keep the other unused links alive.
    await c.exec(
      `delete from email_verification_tokens
        where user_id::text = $1 and used_at is null`,
      [uid],
    );
    return uid;
  });

  return userByID(userId);
}
