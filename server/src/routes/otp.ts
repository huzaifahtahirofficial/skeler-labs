// Ported from api/internal/httpapi/otp.go.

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
  userFrom,
  clientIP,
  requireAuth,
} from "../http.js";
import { retrySeconds } from "../limiter.js";
import type { User } from "../models.js";
import {
  normalizePhone,
  maskPhone,
  isNorthAmericanPhone,
  setPhoneOTP,
  phoneChallenge,
  confirmPhone,
  PHONE_OTP_TTL_MS,
  PHONE_OTP_TTL_SECONDS,
} from "../store/otp.js";

type Body = Record<string, string>;

function readOTPBody(req: FastifyRequest, keys: string[]): Body | null {
  const raw = (req as { body?: unknown }).body;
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

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// newOTPCode returns a uniformly random six-digit code, zero padded.
function newOTPCode(): string {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}

// handleSendOTP issues a six-digit code for the signed-in account's phone.
// The code is stored as a bcrypt hash with a ten-minute lifetime; only the
// recipient ever sees the plaintext.
async function handleSendOTP(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to verify your phone.");
  }

  const body = readOTPBody(req, ["phone"]);
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON body.");
  }
  const [phone, ok] = normalizePhone(body.phone);
  if (!ok) {
    return sendError(
      reply,
      422,
      "invalid_phone",
      "Enter a valid phone number in international format, for example +14155550123.",
    );
  }
  // Pingram only delivers to the US and Canada, so any other number would
  // fail after the request was already accepted.
  if (!isNorthAmericanPhone(phone)) {
    return sendError(
      reply,
      422,
      "phone_region_unsupported",
      "Phone verification is available for US and Canada numbers only.",
    );
  }

  if (user.phoneVerified && user.phoneNumber === phone) {
    return sendJson(reply, 200, {
      ok: true,
      alreadyVerified: true,
      phone: maskPhone(phone),
      user,
      message: "This phone number is already verified.",
    });
  }

  const sendLimit = api.limiter.allow("otp-send:" + user.id, 5, 10 * 60 * 1000);
  if (!sendLimit.allowed) {
    reply.header("Retry-After", retrySeconds(sendLimit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many codes requested. Wait a few minutes before trying again.",
    );
  }
  const ipLimit = api.limiter.allow("otp-send-ip:" + clientIP(req), 15, 60 * 60 * 1000);
  if (!ipLimit.allowed) {
    reply.header("Retry-After", retrySeconds(ipLimit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many codes requested from this network. Try again later.",
    );
  }

  let code: string;
  try {
    code = newOTPCode();
  } catch (err) {
    return fail(reply, err);
  }
  let hash: string;
  try {
    hash = await bcrypt.hash(code, 10);
  } catch (err) {
    return fail(reply, err);
  }

  const expires = new Date(Date.now() + PHONE_OTP_TTL_MS);
  try {
    await setPhoneOTP(user.id, phone, hash, expires);
  } catch (err) {
    if (isStoreError(err, E.phoneTaken)) {
      return sendError(reply, 409, "phone_taken", "That phone number is already verified on another account.");
    }
    return fail(reply, err);
  }

  const message = `Skeler Labs: your verification code is ${code}. It expires in ${Math.trunc(PHONE_OTP_TTL_MS / 60000)} minutes. Never share this code.`;

  if (!api.pingram.enabled()) {
    if (api.cfg.environment !== "production") {
      // Local development has no SMS credentials. The code goes to the
      // server log so the flow can still be exercised end to end.
      log.warn("sms delivery disabled; development one-time code issued", {
        user: user.id,
        phone: maskPhone(phone),
        code,
      });
    } else {
      return sendError(
        reply,
        503,
        "sms_unavailable",
        "Phone verification is not configured on this deployment yet. Contact support.",
      );
    }
  } else {
    try {
      await api.pingram.send(phone, message);
    } catch (err) {
      log.error("send phone otp", { user: user.id, err: errorText(err) });
      return sendError(
        reply,
        502,
        "sms_failed",
        "The verification message could not be delivered. Check the number and try again.",
      );
    }
  }

  return sendJson(reply, 200, {
    ok: true,
    phone: maskPhone(phone),
    expiresIn: PHONE_OTP_TTL_SECONDS,
    message: "Verification code sent. Check your messages.",
  });
}

// handleVerifyOTP checks the code and marks the number verified.
async function handleVerifyOTP(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to verify your phone.");
  }
  if (user.phoneVerified) {
    return sendJson(reply, 200, {
      ok: true,
      already: true,
      user,
      message: "This phone number is already verified.",
    });
  }

  const body = readOTPBody(req, ["code"]);
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON body.");
  }
  body.code = body.code.trim();
  if (body.code.length !== 6) {
    return sendError(reply, 422, "otp_invalid", "Enter the six-digit code from the message.");
  }

  const verifyLimit = api.limiter.allow("otp-verify:" + user.id, 8, 10 * 60 * 1000);
  if (!verifyLimit.allowed) {
    reply.header("Retry-After", retrySeconds(verifyLimit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many attempts. Wait a few minutes, then request a new code.",
    );
  }

  let phone: string;
  let hash: string;
  let expiresAt: Date;
  try {
    [phone, hash, expiresAt] = await phoneChallenge(user.id);
  } catch (err) {
    return fail(reply, err);
  }
  if (phone === "" || hash === "") {
    return sendError(
      reply,
      422,
      "otp_missing",
      "Request a code first, then enter the six digits from the message.",
    );
  }
  if (new Date().getTime() > expiresAt.getTime()) {
    return sendError(reply, 422, "otp_expired", "That code has expired. Request a new one.");
  }
  const matches = await bcrypt.compare(body.code, hash).catch(() => false);
  if (!matches) {
    return sendError(
      reply,
      422,
      "otp_invalid",
      "That code is not correct. Check the message and try again.",
    );
  }

  let updated: User;
  try {
    updated = await confirmPhone(user.id);
  } catch (err) {
    if (isStoreError(err, E.phoneTaken)) {
      return sendError(reply, 409, "phone_taken", "That phone number is already verified on another account.");
    }
    if (isStoreError(err, E.otpInvalid)) {
      return sendError(reply, 422, "otp_invalid", "That code is no longer valid. Request a new one.");
    }
    return fail(reply, err);
  }

  return sendJson(reply, 200, {
    user: updated,
    message: "Phone verified.",
  });
}

export function registerOtpRoutes(app: FastifyInstance, api: Api): void {
  app.post("/api/auth/send-otp", { preHandler: requireAuth }, (req, reply) =>
    handleSendOTP(req, reply, api),
  );
  app.post("/api/auth/verify-otp", { preHandler: requireAuth }, (req, reply) =>
    handleVerifyOTP(req, reply, api),
  );
}
