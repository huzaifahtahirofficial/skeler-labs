// Ported from api/internal/store/password.go.

import crypto from "node:crypto";
import { one, tx } from "../db.js";
import { str, date, optDate, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import { userByID } from "./auth.js";
import type { User } from "../models.js";

// How long an emailed reset link stays usable. Shorter than a verification
// link: it grants control of the account, not just a badge.
export const PASSWORD_RESET_TTL_SECONDS = 60 * 60;
export const PASSWORD_RESET_TTL_MINUTES = 60;

function hashResetToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// createPasswordResetToken issues a single-use link token. Any earlier pending
// token for the account is discarded so only the newest email works. The
// plaintext token is returned once; only its hash is stored.
export async function createPasswordResetToken(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");

  await tx(async (c) => {
    await c.exec(`delete from password_reset_tokens where user_id = $1::uuid`, [userId]);
    // Expired rows from inactive accounts are never revisited otherwise.
    await c.exec(`delete from password_reset_tokens where expires_at < now()`);
    await c.exec(
      `insert into password_reset_tokens (user_id, token_hash, expires_at)
       values ($1::uuid, $2, now() + make_interval(secs => $3))`,
      [userId, hashResetToken(token), PASSWORD_RESET_TTL_SECONDS],
    );
  });
  return token;
}

// resetPassword consumes a token and replaces the account password. The token
// is single-use, every other pending reset link is discarded, and all sessions
// are revoked so anyone already signed in with the old password is pushed out.
export async function resetPassword(token: string, passwordHash: string): Promise<User> {
  token = token.trim();
  if (token === "" || token.length > 200) throw new StoreError(E.resetInvalid);

  const userId = await tx(async (c) => {
    const row = await c.one<Row>(
      `select t.user_id::text as user_id, u.status, t.expires_at, t.used_at
         from password_reset_tokens t
         join users u on u.id = t.user_id
        where t.token_hash = $1
        for update of t`,
      [hashResetToken(token)],
    );
    if (!row) throw new StoreError(E.resetInvalid);
    const uid = str(row.user_id);
    const status = str(row.status);
    const expiresAt = date(row.expires_at);
    const usedAt = optDate(row.used_at);
    if (usedAt !== undefined || !(expiresAt.getTime() > Date.now()) || status !== "active") {
      throw new StoreError(E.resetInvalid);
    }

    await c.exec(
      `update password_reset_tokens set used_at = now() where token_hash = $1`,
      [hashResetToken(token)],
    );
    await c.exec(
      `update users set password_hash = $2, updated_at = now()
        where id::text = $1`,
      [uid, passwordHash],
    );
    await c.exec(`delete from password_reset_tokens where user_id::text = $1`, [uid]);
    await c.exec(`delete from sessions where user_id::text = $1`, [uid]);
    return uid;
  });

  return userByID(userId);
}
