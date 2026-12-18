// Ported from api/internal/store/subscription.go.

import crypto from "node:crypto";
import { q, one, exec, tx, type Tx } from "../db.js";
import { str, optStr, num, bool, date, optDate, bytes, isUniqueViolation, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import type { User } from "../models.js";
import { userByID } from "./auth.js";
import { consumeDiscount, releaseDiscount } from "./discounts.js";
import { REFUND_WINDOW_HOURS, RECEIPT_PURGE_INTERVAL_MS } from "./upgrade.js";

// SubscriptionRequest is one manual upgrade submission. The screenshot bytes
// follow the same three-business-day retention as payment receipts.
export interface SubscriptionRequest {
  id: string;
  userId: string;
  email: string;
  handle: string;
  planTier: string;
  months: number;
  amountPkr: number;
  discountCode?: string;
  discountPkr: number;
  method: string;
  reference: string;
  note: string;
  screenshotUrl?: string;
  hasScreenshot: boolean;
  status: string;
  reviewNote: string;
  reviewedAt?: Date;
  purgeAfter: Date;
  purgedAt?: Date;
  createdAt: Date;
  // RefundDeadline closes 48 hours after submission, matching the legacy
  // payment flow; the refund itself is still handled manually.
  refundDeadline: Date;
  refundOpen: boolean;
}

// SubscriptionRequestInput is the validated payload for a new request. It
// carries either an uploaded image or a hosted screenshot URL.
export interface SubscriptionRequestInput {
  userId: string;
  planTier: string;
  months: number;
  amountPkr: number;
  discountCode: string;
  method: string;
  reference: string;
  note: string;
  screenshotUrl: string;
  mime: string;
  image: Uint8Array;
}

// SquadInvite is one friend code minted by a squad subscription.
export interface SquadInvite {
  code: string;
  requestId?: string;
  redeemedBy?: string;
  redeemedAt?: Date;
  expiresAt: Date;
  createdAt: Date;
}

// Module-scope throttle matching Go's Store.lastUpgradePurge atomic.
let lastUpgradePurge = 0;

const subscriptionRequestColumns = `
    r.id::text as id, r.user_id::text as user_id, u.email, u.handle, r.plan_tier, r.months,
    r.amount_pkr, r.discount_code, r.discount_pkr, r.method, r.reference,
    r.note, r.screenshot_url, (r.image_data is not null) as has_screenshot, r.status,
    r.review_note, r.reviewed_at, coalesce(r.purge_after, r.created_at) as purge_after,
    r.purged_at, r.created_at`;

function mapSubscriptionRequest(row: Row): SubscriptionRequest {
  const createdAt = date(row.created_at);
  const refundDeadline = new Date(
    createdAt.getTime() + REFUND_WINDOW_HOURS * 60 * 60 * 1000,
  );
  const r: SubscriptionRequest = {
    id: str(row.id),
    userId: str(row.user_id),
    email: str(row.email),
    handle: str(row.handle),
    planTier: str(row.plan_tier),
    months: num(row.months),
    amountPkr: num(row.amount_pkr),
    discountPkr: num(row.discount_pkr),
    method: str(row.method),
    reference: str(row.reference),
    note: str(row.note),
    hasScreenshot: bool(row.has_screenshot),
    status: str(row.status),
    reviewNote: str(row.review_note),
    purgeAfter: date(row.purge_after),
    createdAt,
    refundDeadline,
    refundOpen: Date.now() < refundDeadline.getTime(),
  };
  const discountCode = optStr(row.discount_code);
  if (discountCode !== undefined) r.discountCode = discountCode;
  const screenshotUrl = optStr(row.screenshot_url);
  if (screenshotUrl !== undefined) r.screenshotUrl = screenshotUrl;
  const reviewedAt = optDate(row.reviewed_at);
  if (reviewedAt !== undefined) r.reviewedAt = reviewedAt;
  const purgedAt = optDate(row.purged_at);
  if (purgedAt !== undefined) r.purgedAt = purgedAt;
  return r;
}

// createSubscriptionRequest records a receipt and marks the account pending.
export async function createSubscriptionRequest(
  input: SubscriptionRequestInput,
): Promise<SubscriptionRequest> {
  const id = await tx(async (c) => {
    let amount = input.amountPkr;
    const discountCode = input.discountCode.trim().toUpperCase();
    let discountPkr = 0;
    if (discountCode !== "") {
      const quote = await consumeDiscount(
        c,
        discountCode,
        input.planTier,
        input.months,
        input.amountPkr,
      );
      amount = quote.totalPkr;
      discountPkr = quote.discountPkr;
    }

    const imageParam =
      input.image && input.image.length > 0 ? Buffer.from(input.image) : null;

    let inserted: Row | null;
    try {
      inserted = await c.one<Row>(
        `
        insert into subscription_requests
          (user_id, plan_tier, months, amount_pkr, discount_code, discount_pkr,
           method, reference, note, screenshot_url, image_mime, image_data)
        values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                nullif($11, ''), $12)
        returning id::text as id`,
        [
          input.userId,
          input.planTier,
          input.months,
          amount,
          discountCode,
          discountPkr,
          input.method,
          input.reference,
          input.note,
          input.screenshotUrl,
          input.mime,
          imageParam,
        ],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw new StoreError(E.upgradePending);
      throw err;
    }
    if (!inserted) throw new Error("create upgrade request: no row returned");

    await c.exec(
      `
      update users set payment_status = 'pending', updated_at = now()
       where id::text = $1`,
      [input.userId],
    );
    return str(inserted.id);
  });
  return subscriptionRequestByID(id);
}

export async function subscriptionRequestByID(id: string): Promise<SubscriptionRequest> {
  const row = await one<Row>(
    `select ${subscriptionRequestColumns}
       from subscription_requests r join users u on u.id = r.user_id
      where r.id::text = $1`,
    [id],
  );
  if (!row) throw new StoreError(E.notFound);
  return mapSubscriptionRequest(row);
}

// mySubscriptionRequests lists one account's submissions, newest first.
export async function mySubscriptionRequests(userId: string): Promise<SubscriptionRequest[]> {
  const rows = await q<Row>(
    `select ${subscriptionRequestColumns}
       from subscription_requests r join users u on u.id = r.user_id
      where r.user_id = $1::uuid
      order by r.created_at desc limit 20`,
    [userId],
  );
  return rows.map(mapSubscriptionRequest);
}

// adminSubscriptionRequests lists every submission, pending first.
export async function adminSubscriptionRequests(): Promise<SubscriptionRequest[]> {
  const rows = await q<Row>(
    `select ${subscriptionRequestColumns}
       from subscription_requests r join users u on u.id = r.user_id
      order by (r.status = 'pending') desc, r.created_at desc limit 200`,
  );
  return rows.map(mapSubscriptionRequest);
}

// subscriptionScreenshot serves a stored receipt within its retention window.
export async function subscriptionScreenshot(
  id: string,
): Promise<{ mime: string; data: Uint8Array }> {
  const row = await one<Row>(
    `
    select image_mime, image_data
      from subscription_requests
     where id::text = $1
       and image_data is not null
       and image_mime is not null
       and purge_after > now()`,
    [id],
  );
  if (!row) throw new StoreError(E.notFound);
  return { mime: str(row.image_mime), data: bytes(row.image_data) };
}

// purgeSubscriptionScreenshots deletes receipt bytes past their window.
export async function purgeSubscriptionScreenshots(): Promise<number> {
  return exec(`
    update subscription_requests set
      image_data = null,
      image_mime = null,
      purged_at = coalesce(purged_at, now())
    where image_data is not null
      and purge_after <= now()`);
}

// purgeSubscriptionScreenshotsIfDue throttles the sweep during reads. It runs
// at most once per receiptPurgeInterval per process.
export async function purgeSubscriptionScreenshotsIfDue(): Promise<number> {
  const now = Date.now();
  const last = lastUpgradePurge;
  if (last !== 0 && now - last < RECEIPT_PURGE_INTERVAL_MS) {
    return 0;
  }
  // Claim the slot before awaiting, mirroring Go's CompareAndSwap.
  lastUpgradePurge = now;
  try {
    return await purgeSubscriptionScreenshots();
  } catch (err) {
    lastUpgradePurge = 0;
    throw err;
  }
}

// approveSubscription grants the requested tier for 30 days per month bought.
// Both the tier columns and the legacy plan columns are updated together so
// the older access checks cannot disagree. A squad approval mints two invite
// codes for friends.
export async function approveSubscription(
  requestID: string,
  reviewerID: string,
): Promise<{ request: SubscriptionRequest; user: User; codes: string[] | null }> {
  const result = await tx(async (c) => {
    const row = await c.one<Row>(
      `
      select user_id::text as user_id, plan_tier, months, status
        from subscription_requests
       where id::text = $1
       for update`,
      [requestID],
    );
    if (!row) throw new StoreError(E.notFound);
    const userID = str(row.user_id);
    const tier = str(row.plan_tier);
    const months = num(row.months);
    if (str(row.status) !== "pending") throw new StoreError(E.alreadyReviewed);

    await c.exec(
      `
      update subscription_requests set
        status = 'approved', reviewed_by = nullif($2, '')::uuid,
        reviewed_at = now(), review_note = ''
      where id::text = $1`,
      [requestID, reviewerID],
    );

    // Extending from the later of today and the current expiry means an early
    // renewal never loses paid days.
    await c.exec(
      `
      update users set
        plan_tier = $2,
        payment_status = 'active',
        subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
          + make_interval(days => 30 * $3),
        plan = 'premium',
        plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
          + make_interval(days => 30 * $3),
        updated_at = now()
      where id::text = $1`,
      [userID, tier, months],
    );

    let codes: string[] | null = null;
    if (tier === "squad") {
      codes = await createSquadInvites(c, userID, requestID, months);
    }
    return { userID, codes };
  });

  const request = await subscriptionRequestByID(requestID);
  const user = await userByID(result.userID);
  return { request, user, codes: result.codes };
}

// rejectSubscription closes a request without granting access.
export async function rejectSubscription(
  requestID: string,
  reviewerID: string,
  note: string,
): Promise<SubscriptionRequest> {
  await tx(async (c) => {
    const row = await c.one<Row>(
      `
      select user_id::text as user_id, status, discount_code from subscription_requests
       where id::text = $1 for update`,
      [requestID],
    );
    if (!row) throw new StoreError(E.notFound);
    const userID = str(row.user_id);
    const discountCode = str(row.discount_code);
    if (str(row.status) !== "pending") throw new StoreError(E.alreadyReviewed);

    await c.exec(
      `
      update subscription_requests set
        status = 'rejected', reviewed_by = nullif($2, '')::uuid,
        reviewed_at = now(), review_note = $3
      where id::text = $1`,
      [requestID, reviewerID, note],
    );
    await c.exec(
      `
      update users set payment_status = 'rejected', updated_at = now()
       where id::text = $1 and payment_status = 'pending'`,
      [userID],
    );
    await releaseDiscount(c, discountCode);
  });
  return subscriptionRequestByID(requestID);
}

// --------------------------------------------------------------------------
// squad invites

// newSquadCode returns a 10-character code. The "SQ" prefix cannot collide
// with the hex invite codes on existing accounts.
function newSquadCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const buf = crypto.randomBytes(8);
  let out = "SQ";
  for (let i = 0; i < buf.length; i++) {
    out += alphabet[buf[i] % alphabet.length];
  }
  return out;
}

async function createSquadInvites(
  client: Tx,
  ownerId: string,
  requestId: string,
  months: number,
): Promise<string[]> {
  if (months < 1) months = 1;
  const codes: string[] = [];
  for (let i = 0; i < 2; i++) {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = newSquadCode();
      try {
        await client.exec(
          `
          insert into squad_invites (code, owner_id, request_id, expires_at)
          values ($1, $2::uuid, nullif($3, '')::uuid,
                  now() + make_interval(days => 30 * $4))`,
          [code, ownerId, requestId, months],
        );
        codes.push(code);
        lastErr = null;
        break;
      } catch (err) {
        if (isUniqueViolation(err)) {
          lastErr = err;
          continue;
        }
        throw err;
      }
    }
    if (lastErr !== null) throw lastErr;
  }
  return codes;
}

// redeemSquadInvite links a new account to a friend code and grants 30 days of
// Pro access. Unknown, used or expired codes are ignored.
export async function redeemSquadInvite(userId: string, code: string): Promise<boolean> {
  const normalized = code.trim().toUpperCase();
  if (normalized.length < 6 || normalized.length > 16) return false;
  return tx(async (c) => {
    const row = await c.one<Row>(
      `
      select id::text as id, owner_id::text as owner_id
        from squad_invites
       where code = $1 and redeemed_by is null and expires_at > now()
       for update`,
      [normalized],
    );
    if (!row) return false;
    const inviteID = str(row.id);
    const ownerID = str(row.owner_id);
    if (ownerID === userId) return false;

    await c.exec(
      `
      update squad_invites set redeemed_by = $2::uuid, redeemed_at = now()
       where id::text = $1`,
      [inviteID, userId],
    );
    await c.exec(
      `
      update users set
        plan = 'premium',
        plan_tier = case when plan_tier = 'squad' then 'squad' else 'pro' end,
        payment_status = 'active',
        subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
          + interval '30 days',
        plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
          + interval '30 days',
        updated_at = now()
      where id::text = $1`,
      [userId],
    );
    return true;
  });
}

function mapSquadInvite(row: Row): SquadInvite {
  const invite: SquadInvite = {
    code: str(row.code),
    expiresAt: date(row.expires_at),
    createdAt: date(row.created_at),
  };
  const requestId = optStr(row.request_id);
  if (requestId !== undefined) invite.requestId = requestId;
  const redeemedBy = optStr(row.redeemed_by);
  if (redeemedBy !== undefined) invite.redeemedBy = redeemedBy;
  const redeemedAt = optDate(row.redeemed_at);
  if (redeemedAt !== undefined) invite.redeemedAt = redeemedAt;
  return invite;
}

// squadInvites lists the codes minted for one owner, newest first.
export async function squadInvites(ownerId: string): Promise<SquadInvite[]> {
  const rows = await q<Row>(
    `
    select code, coalesce(request_id::text, '') as request_id,
           coalesce(redeemed_by::text, '') as redeemed_by,
           redeemed_at, expires_at, created_at
      from squad_invites
     where owner_id = $1::uuid
     order by created_at desc limit 10`,
    [ownerId],
  );
  return rows.map(mapSquadInvite);
}
