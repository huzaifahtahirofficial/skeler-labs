// Ported from api/internal/store/otp.go.

import { one, exec, tx } from "../db.js";
import { str, bool, date, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import { userByID } from "./auth.js";
import type { User } from "../models.js";

// PhoneOTPTTL is how long a one-time code stays usable.
export const PHONE_OTP_TTL_SECONDS = 10 * 60;
export const PHONE_OTP_TTL_MS = PHONE_OTP_TTL_SECONDS * 1000;
// PhoneTrialDays is the free Pro window a verified US/Canada number adds.
export const PHONE_TRIAL_DAYS = 7;

// normalizePhone reduces a typed number to E.164 form (+ and 8-15 digits).
// Spaces, dashes, dots, parentheses and a leading 00 are accepted so common
// local formats do not bounce.
export function normalizePhone(raw: string): [string, boolean] {
  let digits = "";
  for (const r of raw.trim()) {
    if (r >= "0" && r <= "9") {
      digits += r;
    } else if (r === "+" || r === " " || r === "-" || r === "." || r === "(" || r === ")") {
      continue;
    } else {
      return ["", false];
    }
  }
  let value = digits;
  if (value.startsWith("00")) value = value.slice(2);
  if (value.length < 8 || value.length > 15) return ["", false];
  return ["+" + value, true];
}

// maskPhone renders a number for UI copy without exposing every digit.
export function maskPhone(phone: string): string {
  if (phone.length < 5) return phone;
  return phone.slice(0, 3) + "•".repeat(phone.length - 5) + phone.slice(phone.length - 2);
}

// isNorthAmericanPhone reports whether a normalized number falls in the +1
// NANP range. Pingram, the SMS provider, only delivers there.
export function isNorthAmericanPhone(phone: string): boolean {
  return phone.startsWith("+1") && phone.length === 12;
}

function pgIsUnique(err: unknown): boolean {
  let cur: any = err;
  for (let i = 0; i < 6 && cur; i++) {
    if (typeof cur === "object") {
      if (cur.code === "23505" || cur.code === "P2002") return true;
      if (cur.meta && typeof cur.meta === "object" && cur.meta.code === "23505") return true;
    }
    cur = cur.cause;
  }
  return false;
}

// setPhoneOTP stores a new challenge. A number already verified elsewhere is
// refused; an unverified claim on another account is released, so a stale or
// malicious claim cannot block the real owner.
export async function setPhoneOTP(
  userId: string,
  phone: string,
  hash: string,
  expires: Date,
): Promise<void> {
  await tx(async (c) => {
    const owner = await c.one<Row>(
      `select exists (
          select 1 from users
           where phone_number = $1 and is_phone_verified and id::text <> $2
       ) as verified_elsewhere`,
      [phone, userId],
    );
    if (owner && bool(owner.verified_elsewhere)) throw new StoreError(E.phoneTaken);

    await c.exec(
      `update users
          set phone_number = null, otp_hash = null, otp_expires_at = null, updated_at = now()
        where phone_number = $1 and not is_phone_verified and id::text <> $2`,
      [phone, userId],
    );

    let rows = 0;
    try {
      rows = await c.exec(
        `update users
            set phone_number = $2, is_phone_verified = false,
                otp_hash = $3, otp_expires_at = $4, updated_at = now()
          where id::text = $1`,
        [userId, phone, hash, expires],
      );
    } catch (err) {
      if (pgIsUnique(err)) throw new StoreError(E.phoneTaken);
      throw err;
    }
    if (rows === 0) throw new StoreError(E.notFound);
  });
}

// phoneChallenge returns the pending number, code hash and expiry for one
// account. An empty hash means no code was requested.
export async function phoneChallenge(userId: string): Promise<[string, string, Date]> {
  const row = await one<Row>(
    `select coalesce(phone_number, '') as phone, coalesce(otp_hash, '') as hash,
            coalesce(otp_expires_at, to_timestamp(0)) as expires_at
       from users where id::text = $1`,
    [userId],
  );
  if (!row) throw new StoreError(E.notFound);
  return [str(row.phone), str(row.hash), date(row.expires_at)];
}

// confirmPhone marks the pending number verified and clears the code. A
// verified number grants a free week of Pro unless the account already has
// paid time, in which case the paid window is left alone. The partial unique
// index is the final guard against two accounts confirming the same number at
// once.
export async function confirmPhone(userId: string): Promise<User> {
  // Every CASE reads the pre-update row, so the "already paid" test is
  // consistent across the columns it guards.
  const paidFor = `plan_tier in ('pro', 'squad')
       and (subscription_ends_at is null or subscription_ends_at > now())`;
  let rows = 0;
  try {
    rows = await exec(
      `update users set
          is_phone_verified = true, otp_hash = null, otp_expires_at = null,
          plan_tier = case when ${paidFor} then plan_tier else 'pro' end,
          subscription_ends_at = case when ${paidFor} then subscription_ends_at
              else now() + make_interval(days => $2) end,
          plan = case when ${paidFor} then plan else 'premium' end,
          plan_expires_at = case when ${paidFor} then plan_expires_at
              else now() + make_interval(days => $2) end,
          payment_status = case when ${paidFor} then payment_status else 'active' end,
          updated_at = now()
        where id::text = $1 and phone_number is not null and otp_hash is not null`,
      [userId, PHONE_TRIAL_DAYS],
    );
  } catch (err) {
    if (pgIsUnique(err)) throw new StoreError(E.phoneTaken);
    throw err;
  }
  if (rows === 0) throw new StoreError(E.otpInvalid);
  return userByID(userId);
}
