// Ported from api/internal/httpapi/auth.go.

import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { log } from "../logger.js";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  sendJson,
  sendError,
  fail,
  headerValue,
  pathParam,
  browserClientID,
  userFrom,
  sessionHash,
  hashToken,
  clientIP,
  requireAuth,
  requireAdmin,
} from "../http.js";
import { retrySeconds } from "../limiter.js";
import type { AdminUser, User } from "../models.js";
import {
  normalizeEmail,
  createUser,
  userByID,
  userByEmail,
  createSession,
  deleteSession,
  deleteOtherSessions,
  updatePassword,
  updateHandle,
  touchLogin,
  adminUsers,
  adminUpdateUser,
  mergeClientProgress,
  handleFromEmail,
  attachInvite,
} from "../store/auth.js";
import {
  createEmailVerificationToken,
  verifyEmail,
  EMAIL_VERIFICATION_TTL_HOURS,
} from "../store/email.js";
import {
  createPasswordResetToken,
  resetPassword,
  PASSWORD_RESET_TTL_MINUTES,
} from "../store/password.js";
import { sendVerificationEmail, sendPasswordResetEmail } from "./notify.js";
import { resetMonthlyLabUsage } from "../store/lab-sessions.js";

const SESSION_COOKIE_DAYS = 30;
const SESSION_TTL_MS = SESSION_COOKIE_DAYS * 24 * 60 * 60 * 1000;

const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const handlePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$/;
const invitePattern = /^[A-Za-z0-9]{6,16}$/;
const uuidPattern =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// Compared against when an email does not exist, so failed logins take a
// similar amount of time whether or not the account is real.
const dummyPasswordHashPromise: Promise<string> = bcrypt
  .hash("skeler-timing-equaliser", 10)
  .catch(() => "");

// --------------------------------------------------------------------------
// helpers

type Body = Record<string, string>;

// Mirrors Go's decodeAuthBody: malformed bodies (missing / not an object /
// wrong field types) produce the same 400 invalid_body error.
function readAuthBody(req: FastifyRequest, keys: string[]): Body | null {
  let raw: unknown = (req as { body?: unknown }).body;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (raw === undefined || raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const out: Body = {};
  for (const key of keys) {
    const value = record[key];
    if (value === undefined || value === null) {
      out[key] = "";
    } else if (typeof value === "string") {
      out[key] = value;
    } else {
      return null;
    }
  }
  return out;
}

function invalidBody(reply: FastifyReply, message = "Send a valid JSON body."): FastifyReply {
  return sendError(reply, 400, "invalid_body", message);
}

function byteLen(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function validEmail(email: string): boolean {
  return byteLen(email) <= 254 && emailPattern.test(email);
}

// signupEmailAllowed keeps new registrations on consumer mail or South Asian
// university addresses. Existing accounts are never re-checked, so turning
// this on cannot lock anyone out.
function signupEmailAllowed(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email.slice(at + 1);
  if (domain === "gmail.com" || domain === "googlemail.com" || domain === "skelersecurity.com") {
    return true;
  }
  if (domain.endsWith(".edu.pk") || domain.endsWith(".edu.in")) return true;
  return false;
}

// normalizeInvite accepts the share code shape and returns it uppercase.
// Anything else is treated as no invite rather than an error.
function normalizeInvite(raw: string): string {
  const value = raw.trim().toUpperCase();
  if (!invitePattern.test(value)) return "";
  return value;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function rateLimited(
  api: Api,
  reply: FastifyReply,
  key: string,
  limit: number,
  windowMs: number,
  message: string,
): FastifyReply | null {
  const res = api.limiter.allow(key, limit, windowMs);
  if (res.allowed) return null;
  reply.header("Retry-After", retrySeconds(res.retryAfterMs));
  return sendError(reply, 429, "rate_limited", message);
}

// issueSession mints a 30-day bearer session and returns the standard payload.
async function issueSession(
  reply: FastifyReply,
  req: FastifyRequest,
  user: User,
  status: number,
): Promise<FastifyReply> {
  let raw: string;
  try {
    raw = crypto.randomBytes(32).toString("base64url");
  } catch (err) {
    return fail(reply, err);
  }
  const expires = new Date(Date.now() + SESSION_TTL_MS);
  try {
    await createSession(user.id, hashToken(raw), headerValue(req, "user-agent"), clientIP(req), expires);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, status, { token: raw, expiresAt: expires, user });
}

// Local bridge to the subscription slice: redeeming a squad invite grants 30
// days of Pro. A missing/failed module is logged and never blocks sign-up.
async function redeemSquadInvite(userId: string, code: string): Promise<boolean> {
  const spec = "../store/subscription.js";
  const mod: any = await import(spec);
  if (!mod || typeof mod.redeemSquadInvite !== "function") return false;
  return Boolean(await mod.redeemSquadInvite(userId, code));
}

// A new calendar month gives every account a fresh paid-lab allowance even if
// the reaper has not swept yet.
async function resetMonthlyLabUsageFor(userId: string): Promise<void> {
  await resetMonthlyLabUsage(userId);
}

// --------------------------------------------------------------------------
// handlers

async function handleRegister(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const limited = rateLimited(
    api,
    reply,
    "register:" + clientIP(req),
    10,
    10 * 60 * 1000,
    "Too many sign-up attempts. Try again later.",
  );
  if (limited) return limited;

  const body = readAuthBody(req, ["email", "password", "handle", "invite"]);
  if (!body) return invalidBody(reply);
  body.email = normalizeEmail(body.email);
  body.handle = body.handle.trim();

  if (!validEmail(body.email)) {
    return sendError(reply, 422, "invalid_email", "Enter a valid email address.");
  }
  if (!signupEmailAllowed(body.email)) {
    return sendError(
      reply,
      422,
      "email_domain_not_allowed",
      "Sign up with a Gmail, skelersecurity.com, .edu.pk or .edu.in address.",
    );
  }
  if (byteLen(body.password) < 8) {
    return sendError(reply, 422, "weak_password", "Use at least 8 characters for your password.");
  }
  if (byteLen(body.password) > 72) {
    return sendError(reply, 422, "weak_password", "Password must be 72 bytes or fewer.");
  }
  if (body.handle !== "" && !handlePattern.test(body.handle)) {
    return sendError(
      reply,
      422,
      "invalid_handle",
      "Handles are 3–24 characters: letters, digits, dot, dash or underscore.",
    );
  }

  const autoHandle = body.handle === "";
  if (autoHandle) {
    body.handle = handleFromEmail(body.email);
  }

  let hash: string;
  try {
    hash = await bcrypt.hash(body.password, 10);
  } catch (err) {
    return fail(reply, err);
  }

  let user: User;
  try {
    user = await createUser(
      body.email,
      body.handle,
      hash,
      "member",
      browserClientID(req),
      autoHandle,
    );
  } catch (err) {
    if (isStoreError(err, E.emailTaken)) {
      return sendError(reply, 409, "email_taken", "That email is already registered. Sign in instead.");
    }
    if (isStoreError(err, E.handleTaken)) {
      return sendError(reply, 409, "handle_taken", "That handle is already in use. Pick another one.");
    }
    return fail(reply, err);
  }

  // Invite attribution is best-effort: a wrong or stale code never blocks a
  // registration. The code is validated and resolved inside the store. A
  // squad code additionally grants 30 days of Pro access, so the account is
  // re-read before it is returned in the session.
  const invite = normalizeInvite(body.invite);
  if (invite !== "") {
    try {
      await attachInvite(user.id, invite);
    } catch (err) {
      log.error("attach invite", { user: user.id, err: errorText(err) });
    }
    try {
      const redeemed = await redeemSquadInvite(user.id, invite);
      if (redeemed) {
        try {
          user = await userByID(user.id);
        } catch {
          // keep the original user row
        }
      }
    } catch (err) {
      log.error("redeem squad invite", { user: user.id, err: errorText(err) });
    }
  }
  await touchLogin(user.id);
  user.lastLoginAt = new Date();

  // The account works immediately; verification only proves the address and
  // unlocks payment mail. A mail failure must never lose the registration.
  try {
    const token = await createEmailVerificationToken(user.id);
    sendVerificationEmail(api, user, token);
  } catch (err) {
    log.error("issue verification token", { user: user.id, err: errorText(err) });
  }

  return issueSession(reply, req, user, 201);
}

// handleVerifyEmail consumes the one-time link sent at registration. It works
// signed in or signed out, so a link opened on another device still verifies.
async function handleVerifyEmail(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const limited = rateLimited(
    api,
    reply,
    "verify-email:" + clientIP(req),
    20,
    10 * 60 * 1000,
    "Too many verification attempts. Wait a few minutes.",
  );
  if (limited) return limited;

  const body = readAuthBody(req, ["token"]);
  if (!body) return invalidBody(reply);

  let user: User;
  try {
    user = await verifyEmail(body.token);
  } catch (err) {
    if (isStoreError(err, E.verificationInvalid)) {
      return sendError(
        reply,
        422,
        "invalid_token",
        "This verification link is invalid, expired, or already used. Request a new one from Account → Email verification.",
      );
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, {
    user,
    message: "Email verified. Your account is confirmed.",
  });
}

// handleResendVerification issues a fresh link, invalidating older ones.
async function handleResendVerification(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to verify your email.");
  }
  if (user.emailVerifiedAt !== undefined) {
    return sendJson(reply, 200, {
      ok: true,
      alreadyVerified: true,
      user,
      message: "This email is already verified.",
    });
  }
  if (!api.mailer.enabled()) {
    return sendError(
      reply,
      503,
      "email_unavailable",
      "Email delivery is not configured yet. Contact support to verify manually.",
    );
  }
  // A verified account can only be asked once per click, but a scripted caller
  // could otherwise aim the resend at an inbox that is not theirs. The per-IP
  // ceiling bounds that regardless of how many accounts are used.
  const limitedIp = rateLimited(
    api,
    reply,
    "verify-resend-ip:" + clientIP(req),
    10,
    60 * 60 * 1000,
    "Too many verification emails from this network. Try again later.",
  );
  if (limitedIp) return limitedIp;
  const limitedUser = rateLimited(
    api,
    reply,
    "verify-resend:" + user.id,
    3,
    15 * 60 * 1000,
    "A link was sent recently. Check your inbox, then try again in a few minutes.",
  );
  if (limitedUser) return limitedUser;

  let token: string;
  try {
    token = await createEmailVerificationToken(user.id);
  } catch (err) {
    return fail(reply, err);
  }
  sendVerificationEmail(api, user, token);

  return sendJson(reply, 200, {
    ok: true,
    email: user.email,
    expiresInHours: EMAIL_VERIFICATION_TTL_HOURS,
    message: "Verification email sent. Check your inbox and spam folder.",
  });
}

async function handleLogin(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const body = readAuthBody(req, ["email", "password"]);
  if (!body) return invalidBody(reply);
  body.email = normalizeEmail(body.email);

  const limited = rateLimited(
    api,
    reply,
    "login:" + clientIP(req) + ":" + body.email,
    10,
    5 * 60 * 1000,
    "Too many sign-in attempts. Wait a few minutes.",
  );
  if (limited) return limited;

  let user: User;
  let hash: string;
  try {
    [user, hash] = await userByEmail(body.email);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      const dummy = await dummyPasswordHashPromise;
      await bcrypt.compare(body.password, dummy).catch(() => false);
      return sendError(reply, 401, "invalid_credentials", "Email or password is incorrect.");
    }
    return fail(reply, err);
  }

  const matches = await bcrypt.compare(body.password, hash).catch(() => false);
  if (!matches) {
    return sendError(reply, 401, "invalid_credentials", "Email or password is incorrect.");
  }
  if (user.status !== "active") {
    return sendError(
      reply,
      403,
      "account_suspended",
      "This account is suspended. Contact an administrator.",
    );
  }

  // Progress earned on this browser before signing in follows the account.
  const local = browserClientID(req);
  if (local !== "") {
    try {
      await mergeClientProgress(local, user.clientId);
    } catch (err) {
      return fail(reply, err);
    }
  }

  await touchLogin(user.id);
  // A new calendar month gives every account a fresh paid-lab allowance even
  // if the reaper has not swept yet.
  try {
    await resetMonthlyLabUsageFor(user.id);
  } catch {
    // ignored in Go
  }
  user.lastLoginAt = new Date();
  return issueSession(reply, req, user, 200);
}

async function handleLogout(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const hash = sessionHash(req);
  if (hash !== "") {
    try {
      await deleteSession(hash);
    } catch (err) {
      return fail(reply, err);
    }
  }
  return sendJson(reply, 200, { ok: true });
}

async function handleMe(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    reply.header("WWW-Authenticate", `Bearer realm="skeler-labs"`);
    return sendError(reply, 401, "unauthorized", "Not signed in.");
  }
  return sendJson(reply, 200, { user });
}

async function handleUpdateProfile(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to continue.");
  }

  const body = readAuthBody(req, ["handle"]);
  if (!body) return invalidBody(reply);
  body.handle = body.handle.trim();
  if (!handlePattern.test(body.handle)) {
    return sendError(
      reply,
      422,
      "invalid_handle",
      "Handles are 3–24 characters: letters, digits, dot, dash or underscore.",
    );
  }

  let updated: User;
  try {
    updated = await updateHandle(user.id, body.handle);
  } catch (err) {
    if (isStoreError(err, E.handleTaken)) {
      return sendError(reply, 409, "handle_taken", "That handle is already in use. Pick another one.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, { user: updated });
}

async function handleChangePassword(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to continue.");
  }

  const body = readAuthBody(req, ["currentPassword", "newPassword"]);
  if (!body) return invalidBody(reply);
  if (body.currentPassword === "") {
    return sendError(reply, 422, "invalid_password", "Enter your current password.");
  }
  if (byteLen(body.newPassword) < 8) {
    return sendError(reply, 422, "weak_password", "Use at least 8 characters for the new password.");
  }
  if (byteLen(body.newPassword) > 72) {
    return sendError(reply, 422, "weak_password", "Password must be 72 bytes or fewer.");
  }
  if (body.newPassword === body.currentPassword) {
    return sendError(
      reply,
      422,
      "same_password",
      "Choose a password you have not used here before.",
    );
  }

  let account: User;
  let stored: string;
  try {
    [account, stored] = await userByEmail(user.email);
  } catch (err) {
    return fail(reply, err);
  }
  const matches = await bcrypt.compare(body.currentPassword, stored).catch(() => false);
  if (!matches) {
    return sendError(reply, 401, "invalid_credentials", "Current password is incorrect.");
  }

  let hash: string;
  try {
    hash = await bcrypt.hash(body.newPassword, 10);
  } catch (err) {
    return fail(reply, err);
  }
  try {
    await updatePassword(account.id, hash);
  } catch (err) {
    return fail(reply, err);
  }
  // Keep the current browser signed in; revoke every other session.
  try {
    await deleteOtherSessions(account.id, sessionHash(req));
  } catch {
    // ignored in Go
  }

  return sendJson(reply, 200, {
    ok: true,
    message: "Password updated. Other sessions were signed out.",
  });
}

// handleForgotPassword starts a reset without confirming whether the address
// is registered. Unknown, suspended and rate-limited accounts all receive the
// same 200 response, so the endpoint cannot be used to probe for members.
async function handleForgotPassword(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const limited = rateLimited(
    api,
    reply,
    "password-forgot-ip:" + clientIP(req),
    8,
    15 * 60 * 1000,
    "Too many reset requests from this network. Try again later.",
  );
  if (limited) return limited;

  const body = readAuthBody(req, ["email"]);
  if (!body) return invalidBody(reply);
  body.email = normalizeEmail(body.email);
  if (!validEmail(body.email)) {
    return sendError(reply, 422, "invalid_email", "Enter a valid email address.");
  }
  if (!api.mailer.enabled()) {
    return sendError(
      reply,
      503,
      "email_unavailable",
      "Email delivery is not configured yet. Contact support to reset access.",
    );
  }

  const accepted = {
    ok: true,
    expiresInMinutes: PASSWORD_RESET_TTL_MINUTES,
    message:
      "If that address belongs to an account, a reset link is on its way. Check your inbox and spam folder.",
  };

  let user: User;
  try {
    [user] = await userByEmail(body.email);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendJson(reply, 200, accepted);
    }
    return fail(reply, err);
  }
  if (user.status !== "active") {
    return sendJson(reply, 200, accepted);
  }
  // One mailbox per account, three links per quarter hour. A caller who
  // hammers the form for someone else's address gets the same generic answer
  // instead of a 429 that would confirm the account exists.
  if (!api.limiter.allow("password-forgot:" + user.id, 3, 15 * 60 * 1000).allowed) {
    return sendJson(reply, 200, accepted);
  }

  let token: string;
  try {
    token = await createPasswordResetToken(user.id);
  } catch (err) {
    return fail(reply, err);
  }
  sendPasswordResetEmail(api, user, token);
  return sendJson(reply, 200, accepted);
}

// handleResetPassword consumes an emailed link and signs every device out. It
// works signed in or signed out, so a link opened on another device still works.
async function handleResetPassword(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const limited = rateLimited(
    api,
    reply,
    "password-reset-ip:" + clientIP(req),
    10,
    15 * 60 * 1000,
    "Too many reset attempts. Wait a few minutes.",
  );
  if (limited) return limited;

  const body = readAuthBody(req, ["token", "password"]);
  if (!body) return invalidBody(reply);
  body.token = body.token.trim();
  if (body.token === "") {
    return sendError(
      reply,
      422,
      "invalid_token",
      "This reset link is incomplete. Request a new one from the sign-in page.",
    );
  }
  if (byteLen(body.password) < 8) {
    return sendError(reply, 422, "weak_password", "Use at least 8 characters for the new password.");
  }
  if (byteLen(body.password) > 72) {
    return sendError(reply, 422, "weak_password", "Password must be 72 bytes or fewer.");
  }

  let hash: string;
  try {
    hash = await bcrypt.hash(body.password, 10);
  } catch (err) {
    return fail(reply, err);
  }

  let user: User;
  try {
    user = await resetPassword(body.token, hash);
  } catch (err) {
    if (isStoreError(err, E.resetInvalid)) {
      return sendError(
        reply,
        422,
        "invalid_token",
        "This reset link is invalid, expired, or already used. Request a new one from the sign-in page.",
      );
    }
    return fail(reply, err);
  }

  return sendJson(reply, 200, {
    ok: true,
    email: user.email,
    message: "Password updated. Every device was signed out — sign in with the new password.",
  });
}

function adminFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "Lab not found.");
  }
  if (isStoreError(err, E.slugTaken)) {
    return sendError(reply, 409, "slug_taken", "That slug is already in use. Pick another.");
  }
  if (isStoreError(err, E.flagRequired)) {
    return sendError(reply, 422, "flag_required", "A challenge must have a flag. Enter one to continue.");
  }
  if (isStoreError(err, E.flagsRequired)) {
    return sendError(reply, 422, "flags_required", "Hosted and download labs need both a user flag and a root flag.");
  }
  if (isStoreError(err, E.invalidTrack)) {
    return sendError(reply, 422, "invalid_track", "One of the selected tracks no longer exists.");
  }
  return fail(reply, err);
}

async function handleAdminUsers(reply: FastifyReply): Promise<FastifyReply> {
  let users: AdminUser[];
  try {
    users = await adminUsers();
  } catch (err) {
    return adminFail(reply, err);
  }
  return sendJson(reply, 200, { items: users });
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    default:
      return 0;
  }
}

// parseRFC3339 mirrors Go's time.Parse(time.RFC3339, raw).
function parseRFC3339(raw: string): Date | null {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (m[8] !== "Z") {
    const oh = Number(m[8].slice(1, 3));
    const om = Number(m[8].slice(4, 6));
    if (oh > 23 || om > 59) return null;
  }
  const ms = Date.parse(raw);
  if (isNaN(ms)) return null;
  return new Date(ms);
}

// parsePlainDate mirrors Go's time.Parse("2006-01-02", raw) in UTC.
function parsePlainDate(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

async function handleAdminUpdateUser(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid account identifier.");
  }

  const body = readAuthBody(req, ["role", "status", "plan", "planExpiresAt"]);
  if (!body) {
    return invalidBody(reply, "Send a JSON body with role and status.");
  }
  body.role = body.role.trim().toLowerCase();
  body.status = body.status.trim().toLowerCase();
  body.plan = body.plan.trim().toLowerCase();
  body.planExpiresAt = body.planExpiresAt.trim();
  if (body.plan === "") body.plan = "free";
  if (body.role !== "admin" && body.role !== "member") {
    return sendError(reply, 422, "invalid_role", "Role must be admin or member.");
  }
  if (body.status !== "active" && body.status !== "suspended") {
    return sendError(reply, 422, "invalid_status", "Status must be active or suspended.");
  }
  if (body.plan !== "free" && body.plan !== "premium") {
    return sendError(reply, 422, "invalid_plan", "Plan must be free or premium.");
  }

  let planExpires: Date | null = null;
  if (body.plan === "premium" && body.planExpiresAt !== "") {
    let expires = parseRFC3339(body.planExpiresAt);
    if (expires === null) {
      const plain = parsePlainDate(body.planExpiresAt);
      if (plain !== null) {
        // A plain date covers the whole day.
        expires = new Date(plain.getTime() + (24 * 60 * 60 * 1000 - 1000));
      }
    }
    if (expires === null) {
      return sendError(
        reply,
        422,
        "invalid_expiry",
        "Plan expiry must be YYYY-MM-DD or an RFC3339 timestamp.",
      );
    }
    planExpires = new Date(expires.getTime());
  }

  const me = userFrom(req);
  if (me && me.id === id) {
    return sendError(reply, 422, "self_lockout", "You cannot change your own role or status.");
  }

  let user: User;
  try {
    user = await adminUpdateUser(id, body.role, body.status, body.plan, planExpires);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "Account not found.");
    }
    return adminFail(reply, err);
  }
  return sendJson(reply, 200, user);
}

// --------------------------------------------------------------------------
// routes

export function registerAuthRoutes(app: FastifyInstance, api: Api): void {
  app.post("/api/auth/register", (req, reply) => handleRegister(req, reply, api));
  app.post("/api/auth/login", (req, reply) => handleLogin(req, reply, api));
  app.post("/api/auth/logout", (req, reply) => handleLogout(req, reply));
  app.get("/api/auth/me", (req, reply) => handleMe(req, reply));
  app.patch("/api/auth/profile", { preHandler: requireAuth }, (req, reply) =>
    handleUpdateProfile(req, reply),
  );
  app.post("/api/auth/password", { preHandler: requireAuth }, (req, reply) =>
    handleChangePassword(req, reply),
  );
  app.post("/api/auth/password/forgot", (req, reply) => handleForgotPassword(req, reply, api));
  app.post("/api/auth/password/reset", (req, reply) => handleResetPassword(req, reply, api));
  app.post("/api/auth/verify-email", (req, reply) => handleVerifyEmail(req, reply, api));
  app.post("/api/auth/verification/resend", { preHandler: requireAuth }, (req, reply) =>
    handleResendVerification(req, reply, api),
  );
  app.get("/api/admin/users", { preHandler: requireAdmin }, (_req, reply) =>
    handleAdminUsers(reply),
  );
  app.patch("/api/admin/users/:id", { preHandler: requireAdmin }, (req, reply) =>
    handleAdminUpdateUser(req, reply),
  );
}
