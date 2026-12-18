// Ported from api/internal/store/auth.go.

import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { q, one, exec, tx } from "../db.js";
import { str, optStr, num, bool, date, optDate, isUniqueViolation, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import type { User, AdminUser } from "../models.js";

const userColumns = `
    u.id::text as id, u.email, u.handle, u.role, u.status, u.client_id,
    u.plan, u.plan_expires_at, u.last_login_at, u.email_verified_at, u.created_at,
    u.plan_tier, u.payment_status, u.subscription_ends_at,
    coalesce(u.phone_number, '') as phone_number, u.is_phone_verified,
    coalesce(u.avatar_id::text, '') as avatar_id,
    coalesce((select av.name from avatar_options av where av.id = u.avatar_id), '') as avatar_name,
    coalesce((select av.image_url from avatar_options av where av.id = u.avatar_id), '') as avatar_url`;

function mapUser(row: Row): User {
  const u: User = {
    id: str(row.id),
    email: str(row.email),
    handle: str(row.handle),
    role: str(row.role),
    status: str(row.status),
    clientId: str(row.client_id),
    plan: str(row.plan),
    planTier: str(row.plan_tier),
    paymentStatus: str(row.payment_status),
    phoneVerified: bool(row.is_phone_verified),
    createdAt: date(row.created_at),
  };
  const planExpiresAt = optDate(row.plan_expires_at);
  if (planExpiresAt !== undefined) u.planExpiresAt = planExpiresAt;
  const lastLoginAt = optDate(row.last_login_at);
  if (lastLoginAt !== undefined) u.lastLoginAt = lastLoginAt;
  const emailVerifiedAt = optDate(row.email_verified_at);
  if (emailVerifiedAt !== undefined) u.emailVerifiedAt = emailVerifiedAt;
  const subscriptionEndsAt = optDate(row.subscription_ends_at);
  if (subscriptionEndsAt !== undefined) u.subscriptionEndsAt = subscriptionEndsAt;
  const phoneNumber = optStr(row.phone_number);
  if (phoneNumber !== undefined) u.phoneNumber = phoneNumber;
  const avatarId = optStr(row.avatar_id);
  if (avatarId !== undefined) u.avatarId = avatarId;
  const avatarName = optStr(row.avatar_name);
  if (avatarName !== undefined) u.avatarName = avatarName;
  const avatarUrl = optStr(row.avatar_url);
  if (avatarUrl !== undefined) u.avatarUrl = avatarUrl;
  return u;
}

// pgInfo extracts the PostgreSQL error code and constraint name from a raw
// query error, walking Prisma's wrapper/cause/meta fields.
function pgInfo(err: unknown): { code: string; constraint: string } {
  let code = "";
  let constraint = "";
  const visit = (v: any, depth: number): void => {
    if (!v || depth > 6) return;
    if (typeof v !== "object") return;
    if (!code && typeof v.code === "string") {
      if (/^\d{5}$/.test(v.code)) code = v.code;
      else if (v.code === "P2002") code = "23505";
    }
    if (!constraint && typeof v.constraint === "string" && v.constraint !== "") {
      constraint = v.constraint;
    }
    if (!constraint && typeof v.message === "string") {
      const m = /constraint "([^"]+)"/.exec(v.message);
      if (m) constraint = m[1];
    }
    if (v.meta && typeof v.meta === "object") {
      const meta = v.meta as Record<string, unknown>;
      if (!code && typeof meta.code === "string" && /^\d{5}$/.test(meta.code)) code = meta.code;
      if (!constraint && typeof meta.constraint === "string" && meta.constraint !== "") {
        constraint = meta.constraint;
      }
      if (!constraint) {
        if (typeof meta.target === "string" && meta.target !== "") constraint = meta.target;
        else if (Array.isArray(meta.target) && typeof meta.target[0] === "string") {
          constraint = meta.target[0];
        }
      }
      if (!constraint && typeof meta.message === "string") {
        const m = /constraint "([^"]+)"/.exec(meta.message);
        if (m) constraint = m[1];
      }
    }
    visit(v.cause, depth + 1);
  };
  visit(err, 0);
  return { code, constraint };
}

function isUnique(err: unknown): boolean {
  return pgInfo(err).code === "23505" || isUniqueViolation(err);
}

// UserByID resolves an account with its avatar fields populated.
export async function userByID(id: string): Promise<User> {
  const row = await one<Row>(`select ${userColumns} from users u where u.id::text = $1`, [id]);
  if (!row) throw new StoreError(E.notFound);
  return mapUser(row);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// newClientID returns a stable, opaque progress identifier for a user. It uses
// the same shape as anonymous browser identities so solves stay compatible.
export function newClientID(): string {
  try {
    const buf = crypto.randomBytes(16);
    return "sk_" + buf.toString("hex");
  } catch {
    // crypto/rand should never fail; fall back to a timestamp rather than
    // shipping an empty identifier.
    return `sk_${Date.now() * 1_000_000}`;
  }
}

// ensureAdmin creates the bootstrap administrator when it does not exist and
// promotes it when it does. Existing passwords are never overwritten, so an
// administrator who rotates their password keeps the new one across restarts.
export async function ensureAdmin(email: string, password: string): Promise<void> {
  email = email.trim();
  if (email === "" || password === "") return;
  const key = normalizeEmail(email);

  const row = await one<Row>(`select id::text as id, role from users where email_key = $1`, [key]);
  if (!row) {
    const hash = await bcrypt.hash(password, 10);
    try {
      await createUser(email, handleFromEmail(email), hash, "admin", "", true);
    } catch (err) {
      if (!(err instanceof StoreError && err.code === E.emailTaken)) {
        throw new Error(`create bootstrap admin: ${errMessage(err)}`);
      }
    }
    return;
  }
  const id = str(row.id);
  const role = str(row.role);
  if (role !== "admin") {
    // Only an account that has proven control of the bootstrap mailbox may
    // be promoted. Registration is usable before verification, so promoting an
    // unverified row would hand admin to whoever registered the configured
    // address first.
    await exec(
      `update users set role = 'admin', updated_at = now()
       where id::text = $1 and email_verified_at is not null`,
      [id],
    );
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// createUser inserts an account. The caller supplies an already-hashed
// password. When clientID is a valid, unclaimed browser id the account adopts
// it, so progress earned before registering follows the user; otherwise a new
// id is generated.
export async function createUser(
  email: string,
  handle: string,
  passwordHash: string,
  role: string,
  clientID: string,
  autoHandle: boolean,
): Promise<User> {
  email = email.trim();
  if (role !== "admin") role = "member";

  const insert = async (cid: string, name: string): Promise<string> => {
    // The bootstrap administrator is created with a known, owned mailbox;
    // members verify theirs through the emailed link.
    const row = await one<Row>(
      `insert into users (email, email_key, handle, password_hash, role, client_id, email_verified_at)
       values ($1, $2, $3, $4, $5, $6, case when $5 = 'admin' then now() end)
       returning id::text as id`,
      [email, normalizeEmail(email), name, passwordHash, role, cid],
    );
    return str(row?.id);
  };

  let adopted = await unclaimedClientID(clientID);
  if (adopted === "") adopted = newClientID();
  let name = handle;
  let id = "";
  let err: unknown = null;
  try {
    id = await insert(adopted, name);
  } catch (e) {
    err = e;
  }
  for (let attempt = 2; err !== null && attempt < 60; attempt++) {
    if (!isUnique(err)) break;
    const info = pgInfo(err);
    switch (info.constraint) {
      case "users_client_id_key":
        // A racing request claimed the browser id between the check and the
        // insert; retry with a fresh one.
        adopted = newClientID();
        try {
          id = await insert(adopted, name);
          err = null;
        } catch (e) {
          err = e;
        }
        break;
      case "users_handle_unique_idx":
        // An explicit handle that is already taken is a user decision to fix.
        if (!autoHandle) throw new StoreError(E.handleTaken);
        name = suffixedHandle(handle, attempt);
        try {
          id = await insert(adopted, name);
          err = null;
        } catch (e) {
          err = e;
        }
        break;
      default:
        throw new StoreError(E.emailTaken);
    }
  }
  if (err !== null) {
    const info = pgInfo(err);
    if (isUnique(err) && info.constraint === "users_handle_unique_idx") {
      throw new StoreError(E.handleTaken);
    }
    throw err;
  }
  return userByID(id);
}

// suffixedHandle appends a numeric suffix while keeping the 24-character cap.
function suffixedHandle(base: string, n: number): string {
  const suffix = "-" + String(n);
  if (base.length + suffix.length > 24) {
    base = base.slice(0, 24 - suffix.length).replace(/[._-]+$/, "");
  }
  return base + suffix;
}

// unclaimedClientID returns clientID when it is a plausible browser id that no
// account owns yet, and an empty string otherwise.
async function unclaimedClientID(clientID: string): Promise<string> {
  clientID = clientID.trim();
  if (clientID.length < 8 || clientID.length > 64) return "";
  const row = await one<Row>(`select exists(select 1 from users where client_id = $1) as owned`, [
    clientID,
  ]);
  if (!row || bool(row.owned)) return "";
  return clientID;
}

// mergeClientProgress moves solves and staged flags earned anonymously on this
// browser into the account. A client id already owned by another account is
// never merged, so one browser cannot absorb another account's progress.
export async function mergeClientProgress(from: string, to: string): Promise<void> {
  from = from.trim();
  to = to.trim();
  if (from === "" || to === "" || from === to) return;
  const check = await one<Row>(
    `select exists(select 1 from users where client_id = $1) as owned,
            exists(select 1 from solves where client_id = $1)
            or exists(select 1 from lab_stages where client_id = $1) as has_progress`,
    [from],
  );
  const owned = check ? bool(check.owned) : false;
  const hasProgress = check ? bool(check.has_progress) : false;
  if (owned || !hasProgress) return;

  await tx(async (c) => {
    await c.exec(
      `insert into solves (client_id, lab_id, points, solved_at)
       select $2, lab_id, points, solved_at from solves where client_id = $1
       on conflict (client_id, lab_id) do nothing`,
      [from, to],
    );
    await c.exec(
      `insert into lab_stages (client_id, lab_id, stage, solved_at)
       select $2, lab_id, stage, solved_at from lab_stages where client_id = $1
       on conflict (client_id, lab_id, stage) do nothing`,
      [from, to],
    );
    await c.exec(`delete from solves where client_id = $1`, [from]);
    await c.exec(`delete from lab_stages where client_id = $1`, [from]);
  });
}

// userByEmail returns the account and its password hash for login checks.
export async function userByEmail(email: string): Promise<[User, string]> {
  const row = await one<Row>(
    `select ${userColumns}, u.password_hash
     from users u where u.email_key = $1`,
    [normalizeEmail(email)],
  );
  if (!row) throw new StoreError(E.notFound);
  return [mapUser(row), str(row.password_hash)];
}

// userBySession resolves a hashed bearer token to an active account.
export async function userBySession(tokenHash: string): Promise<User> {
  const row = await one<Row>(
    `select ${userColumns}
     from sessions s
     join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [tokenHash],
  );
  if (!row) throw new StoreError(E.notFound);
  const u = mapUser(row);
  if (u.status !== "active") throw new StoreError(E.accountSuspended);
  return u;
}

export async function createSession(
  userId: string,
  tokenHash: string,
  userAgent: string,
  ip: string,
  expires: Date,
): Promise<void> {
  if (userAgent.length > 300) userAgent = userAgent.slice(0, 300);
  if (ip.length > 80) ip = ip.slice(0, 80);
  await exec(
    `insert into sessions (user_id, token_hash, user_agent, ip, expires_at)
     values ($1::uuid, $2, $3, $4, $5)`,
    [userId, tokenHash, userAgent, ip, expires],
  );
  try {
    await exec(`delete from sessions where expires_at < now()`);
  } catch {
    // best effort, matching Go's ignored error
  }
}

export async function touchSession(tokenHash: string): Promise<void> {
  try {
    await exec(`update sessions set last_seen_at = now() where token_hash = $1`, [tokenHash]);
  } catch {
    // ignored in Go
  }
}

export async function deleteSession(tokenHash: string): Promise<void> {
  await exec(`delete from sessions where token_hash = $1`, [tokenHash]);
}

export async function deleteOtherSessions(userId: string, keepTokenHash: string): Promise<void> {
  await exec(`delete from sessions where user_id::text = $1 and token_hash <> $2`, [
    userId,
    keepTokenHash,
  ]);
}

export async function updatePassword(userId: string, passwordHash: string): Promise<void> {
  const rows = await exec(
    `update users set password_hash = $2, updated_at = now() where id::text = $1`,
    [userId, passwordHash],
  );
  if (rows === 0) throw new StoreError(E.notFound);
}

// updateHandle changes the public display handle. The unique lower(handle)
// index is enforced by the database; a conflict maps to ErrHandleTaken.
export async function updateHandle(userId: string, handle: string): Promise<User> {
  let rows = 0;
  try {
    rows = await exec(
      `update users set handle = $2, updated_at = now()
       where id::text = $1`,
      [userId, handle],
    );
  } catch (err) {
    if (isUnique(err)) throw new StoreError(E.handleTaken);
    throw err;
  }
  if (rows === 0) throw new StoreError(E.notFound);
  return userByID(userId);
}

// setUserAvatar points an account at an active library option. An empty id
// clears the selection and falls back to the initials avatar.
export async function setUserAvatar(userId: string, avatarID: string): Promise<User> {
  if (avatarID !== "") {
    const row = await one<Row>(`select is_active from avatar_options where id::text = $1`, [
      avatarID,
    ]);
    if (!row || !bool(row.is_active)) throw new StoreError(E.notFound);
  }
  const rows = await exec(
    `update users set avatar_id = nullif($2, '')::uuid, updated_at = now()
     where id::text = $1`,
    [userId, avatarID],
  );
  if (rows === 0) throw new StoreError(E.notFound);
  return userByID(userId);
}

export async function touchLogin(userId: string): Promise<void> {
  try {
    await exec(`update users set last_login_at = now(), updated_at = now() where id::text = $1`, [
      userId,
    ]);
  } catch {
    // ignored in Go
  }
}

// adminUsers lists every account with progress and active-session counts.
export async function adminUsers(): Promise<AdminUser[]> {
  const rows = await q<Row>(
    `select ${userColumns},
        coalesce((select sum(pts.points)::int from solves pts where pts.client_id = u.client_id), 0) as xp,
        coalesce((select count(*)::int from solves pts where pts.client_id = u.client_id), 0) as solves,
        (select count(*)::int from sessions ses where ses.user_id = u.id and ses.expires_at > now()) as sessions,
        (select count(*)::int from users invited where invited.invited_by = u.id) as invites
     from users u
     order by u.role = 'admin' desc, u.created_at asc`,
  );
  const users: AdminUser[] = [];
  for (const row of rows) {
    const base = mapUser(row);
    users.push({
      ...base,
      xp: num(row.xp),
      solves: num(row.solves),
      sessions: num(row.sessions),
      invites: num(row.invites),
    });
  }
  return users;
}

// adminUpdateUser changes an account's role, status and membership plan. The
// tier columns follow the legacy plan flag so the two models cannot disagree:
// granting premium promotes to Pro, while removing it resets the tier.
export async function adminUpdateUser(
  id: string,
  role: string,
  status: string,
  plan: string,
  planExpiresAt: Date | null,
): Promise<User> {
  const rows = await exec(
    `update users
        set role = $2, status = $3, plan = $4, plan_expires_at = $5::timestamptz,
            plan_tier = case
                when $4::text <> 'premium' then 'free'
                when plan_tier = 'squad' and subscription_ends_at is not null
                     and subscription_ends_at > now() then 'squad'
                else 'pro' end,
            payment_status = case when $4::text = 'premium' then 'active' else 'none' end,
            subscription_ends_at = case
                when $4::text = 'premium' then $5::timestamptz else null end,
            updated_at = now()
      where id::text = $1`,
    [id, role, status, plan, planExpiresAt],
  );
  if (rows === 0) throw new StoreError(E.notFound);
  if (status !== "active") {
    try {
      await exec(`delete from sessions where user_id::text = $1`, [id]);
    } catch {
      // ignored in Go
    }
  }
  return userByID(id);
}

// handleFromEmail derives a readable default handle from an email address.
export function handleFromEmail(email: string): string {
  let local = normalizeEmail(email);
  const at = local.indexOf("@");
  if (at > 0) local = local.slice(0, at);
  let cleaned = "";
  for (const r of local) {
    if ((r >= "a" && r <= "z") || (r >= "0" && r <= "9") || r === "." || r === "_" || r === "-") {
      cleaned += r;
    }
  }
  let handle = cleaned.replace(/^[._-]+|[._-]+$/g, "");
  if (handle === "") handle = "operator";
  if (handle.length > 24) handle = handle.slice(0, 24).replace(/[._-]+$/, "");
  return handle;
}

// attachInvite links a freshly created account to the operator whose code was
// used at sign-up. An unknown or inactive code is ignored so a typo never
// blocks registration.
export async function attachInvite(userId: string, code: string): Promise<void> {
  code = code.trim().toUpperCase();
  if (code === "") return;
  await exec(
    `update users n
        set invited_by = u.id, updated_at = now()
       from users u
      where n.id::text = $1
        and u.invite_code = $2
        and u.status = 'active'
        and u.id <> n.id
        and n.invited_by is null`,
    [userId, code],
  );
}

// inviteInfo returns the account's share code and how many accounts joined
// through it. A missing account reads as empty rather than an error.
export async function inviteInfo(clientId: string): Promise<{ code: string; invites: number }> {
  const row = await one<Row>(
    `select u.invite_code,
            (select count(*)::int from users i where i.invited_by = u.id) as invites
     from users u where u.client_id = $1`,
    [clientId],
  );
  if (!row) return { code: "", invites: 0 };
  return { code: str(row.invite_code), invites: num(row.invites) };
}
