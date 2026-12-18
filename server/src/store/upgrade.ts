// Ported from api/internal/store/upgrade.go.

import crypto from "node:crypto";
import { q, one, exec, tx } from "../db.js";
import { str, num, bool, date, optDate, bytes, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";
import type { User } from "../models.js";
import { userByID } from "./auth.js";

// Voucher is an operator-issued code that grants Pro months.
export interface Voucher {
  id: string;
  code: string;
  label: string;
  planSlug: string;
  months: number;
  maxRedemptions: number;
  redeemed: number;
  expiresAt?: Date;
  isActive: boolean;
  createdAt: Date;
}

// VoucherInput is the validated admin payload for a new voucher.
export interface VoucherInput {
  label: string;
  months: number;
  maxRedemptions: number;
  expiresAt?: Date;
}

// PaymentProof is one manual payment submission. The screenshot lives in a
// separate query so list responses stay small. Screenshots are deleted after
// three business days; the row itself is kept for accounting and audit.
export interface PaymentProof {
  id: string;
  userId: string;
  email: string;
  handle: string;
  planSlug: string;
  months: number;
  amountPkr: number;
  method: string;
  reference: string;
  note: string;
  status: string;
  reviewNote: string;
  reviewedAt?: Date;
  createdAt: Date;
  purgeAfter: Date;
  purgedAt?: Date;
  // RefundDeadline closes 48 hours after the payment was submitted. RefundOpen
  // is evaluated when the receipt is read, so the admin queue can show it live.
  refundDeadline: Date;
  refundOpen: boolean;
}

// ReceiptRetentionBusinessDays is how long a payment screenshot is kept.
export const RECEIPT_RETENTION_BUSINESS_DAYS = 3;
// RefundWindowHours is the only window in which a refund can be requested.
export const REFUND_WINDOW_HOURS = 48;
// receiptPurgeInterval throttles opportunistic purges during reads.
export const RECEIPT_PURGE_INTERVAL_MS = 10 * 60 * 1000;

// Module-scope throttle matching Go's Store.lastReceiptPurge atomic. A value of
// 0 means the sweep has never run in this process.
let lastReceiptPurge = 0;

const ZERO_TIME = new Date("0001-01-01T00:00:00.000Z");

const voucherColumns = `
    v.id::text as id, v.code, v.label, v.plan_slug, v.months, v.max_redemptions,
    (select count(*)::int from voucher_redemptions r where r.voucher_id = v.id) as redeemed,
    v.expires_at, v.is_active, v.created_at`;

function mapVoucher(row: Row): Voucher {
  const v: Voucher = {
    id: str(row.id),
    code: str(row.code),
    label: str(row.label),
    planSlug: str(row.plan_slug),
    months: num(row.months),
    maxRedemptions: num(row.max_redemptions),
    redeemed: num(row.redeemed),
    isActive: bool(row.is_active),
    createdAt: date(row.created_at),
  };
  const expiresAt = optDate(row.expires_at);
  if (expiresAt !== undefined) v.expiresAt = expiresAt;
  return v;
}

function newVoucherCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const buf = crypto.randomBytes(8);
  let out = "SKELER-";
  for (let i = 0; i < buf.length; i++) {
    if (i === 4) out += "-";
    out += alphabet[buf[i] % alphabet.length];
  }
  return out;
}

// adminVouchers lists every code, newest first.
export async function adminVouchers(): Promise<Voucher[]> {
  const rows = await q<Row>(`select ${voucherColumns} from vouchers v order by v.created_at desc`);
  return rows.map(mapVoucher);
}

// createVoucher issues a new code with a server-generated value.
export async function createVoucher(adminId: string, input: VoucherInput): Promise<Voucher> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = newVoucherCode();
    const inserted = await one<Row>(
      `
      insert into vouchers (code, label, plan_slug, months, max_redemptions, expires_at, created_by)
      values ($1, $2, 'pro', $3, $4, $5, nullif($6, '')::uuid)
      on conflict (code) do nothing
      returning id::text as id`,
      [
        code,
        input.label,
        input.months,
        input.maxRedemptions,
        input.expiresAt ?? null,
        adminId,
      ],
    );
    if (!inserted) continue;
    const row = await one<Row>(
      `select ${voucherColumns} from vouchers v where v.id::text = $1`,
      [str(inserted.id)],
    );
    if (!row) throw new StoreError(E.notFound);
    return mapVoucher(row);
  }
  throw new Error("create voucher: could not allocate a unique code");
}

// setVoucherActive enables or retires a code.
export async function setVoucherActive(id: string, active: boolean): Promise<Voucher> {
  const row = await one<Row>(
    `
    update vouchers v set is_active = $2 where v.id::text = $1 returning ${voucherColumns}`,
    [id, active],
  );
  if (!row) throw new StoreError(E.notFound);
  return mapVoucher(row);
}

// deleteVoucher removes a code and its redemption log.
export async function deleteVoucher(id: string): Promise<void> {
  const affected = await exec(`delete from vouchers where id::text = $1`, [id]);
  if (affected === 0) throw new StoreError(E.notFound);
}

// redeemVoucher grants the voucher's months on top of the account's existing
// expiry. The voucher row is locked so concurrent redemptions cannot overshoot
// max_redemptions.
export async function redeemVoucher(
  userId: string,
  code: string,
): Promise<{ user: User; voucher: Voucher }> {
  const normalized = code.trim().toUpperCase();
  const voucher = await tx(async (c) => {
    const row = await c.one<Row>(
      `
      select v.id::text as id, v.code, v.label, v.plan_slug, v.months, v.max_redemptions,
             (select count(*)::int from voucher_redemptions r where r.voucher_id = v.id) as redeemed,
             v.expires_at, v.is_active, v.created_at
        from vouchers v
       where v.code = $1
       for update`,
      [normalized],
    );
    if (!row) throw new StoreError(E.voucherInvalid);
    const v = mapVoucher(row);
    if (
      !v.isActive ||
      v.redeemed >= v.maxRedemptions ||
      (v.expiresAt !== undefined && Date.now() >= v.expiresAt.getTime())
    ) {
      throw new StoreError(E.voucherInvalid);
    }

    const usedRow = await c.one<Row>(
      `
      select exists (
        select 1 from voucher_redemptions
         where voucher_id = $1::uuid and user_id = $2::uuid
      ) as used`,
      [v.id, userId],
    );
    if (bool(usedRow?.used)) throw new StoreError(E.voucherInvalid);

    await c.exec(
      `
      insert into voucher_redemptions (voucher_id, user_id, months)
      values ($1::uuid, $2::uuid, $3)`,
      [v.id, userId, v.months],
    );

    const affected = await c.exec(
      `
      update users set
        plan = 'premium',
        plan_tier = case when plan_tier = 'squad' then 'squad' else 'pro' end,
        payment_status = 'active',
        plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
          + make_interval(months => $2),
        subscription_ends_at = greatest(coalesce(subscription_ends_at, now()), now())
          + make_interval(months => $2),
        updated_at = now()
      where id::text = $1`,
      [userId, v.months],
    );
    if (affected === 0) throw new StoreError(E.notFound);
    return v;
  });

  const user = await userByID(userId);
  voucher.redeemed++;
  return { user, voucher };
}

// createPaymentProof stores a receipt screenshot and its metadata.
export async function createPaymentProof(
  userId: string,
  planSlug: string,
  months: number,
  amountPkr: number,
  method: string,
  reference: string,
  note: string,
  mime: string,
  image: Uint8Array,
): Promise<PaymentProof> {
  const row = await one<Row>(
    `
    insert into payment_proofs
      (user_id, plan_slug, months, amount_pkr, method, reference, note, image_mime, image_data)
    values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)
    returning id::text as id`,
    [
      userId,
      planSlug,
      months,
      amountPkr,
      method,
      reference,
      note,
      mime,
      Buffer.from(image),
    ],
  );
  if (!row) throw new Error("create payment proof: no row returned");
  return paymentByID(str(row.id));
}

const paymentColumns = `
    p.id::text as id, p.user_id::text as user_id, u.email, u.handle, p.plan_slug, p.months,
    p.amount_pkr, p.method, p.reference, p.note, p.status, p.review_note,
    p.reviewed_at, p.created_at, p.purge_after, p.purged_at`;

function mapPayment(row: Row): PaymentProof {
  const createdAt = date(row.created_at);
  const refundDeadline = new Date(
    createdAt.getTime() + REFUND_WINDOW_HOURS * 60 * 60 * 1000,
  );
  const p: PaymentProof = {
    id: str(row.id),
    userId: str(row.user_id),
    email: str(row.email),
    handle: str(row.handle),
    planSlug: str(row.plan_slug),
    months: num(row.months),
    amountPkr: num(row.amount_pkr),
    method: str(row.method),
    reference: str(row.reference),
    note: str(row.note),
    status: str(row.status),
    reviewNote: str(row.review_note),
    createdAt,
    purgeAfter: optDate(row.purge_after) ?? ZERO_TIME,
    refundDeadline,
    refundOpen: Date.now() < refundDeadline.getTime(),
  };
  const reviewedAt = optDate(row.reviewed_at);
  if (reviewedAt !== undefined) p.reviewedAt = reviewedAt;
  const purgedAt = optDate(row.purged_at);
  if (purgedAt !== undefined) p.purgedAt = purgedAt;
  return p;
}

async function paymentByID(id: string): Promise<PaymentProof> {
  const row = await one<Row>(
    `select ${paymentColumns}
       from payment_proofs p join users u on u.id = p.user_id
      where p.id::text = $1`,
    [id],
  );
  if (!row) throw new StoreError(E.notFound);
  return mapPayment(row);
}

// userPayments lists one account's submissions, newest first.
export async function userPayments(userId: string): Promise<PaymentProof[]> {
  const rows = await q<Row>(
    `select ${paymentColumns}
       from payment_proofs p join users u on u.id = p.user_id
      where p.user_id = $1::uuid
      order by p.created_at desc limit 20`,
    [userId],
  );
  return rows.map(mapPayment);
}

// adminPayments lists every submission, pending first.
export async function adminPayments(): Promise<PaymentProof[]> {
  const rows = await q<Row>(
    `select ${paymentColumns}
       from payment_proofs p join users u on u.id = p.user_id
      order by (p.status = 'pending') desc, p.created_at desc limit 200`,
  );
  return rows.map(mapPayment);
}

// paymentImage returns the stored receipt bytes for the admin viewer. The
// retention window is enforced here as well as by the purge job, so an expired
// screenshot is never served even if the bytes have not been swept yet.
export async function paymentImage(id: string): Promise<{ mime: string; data: Uint8Array }> {
  const row = await one<Row>(
    `
    select image_mime, image_data
      from payment_proofs
     where id::text = $1
       and image_data is not null
       and image_mime is not null
       and purge_after > now()`,
    [id],
  );
  if (!row) throw new StoreError(E.notFound);
  return { mime: str(row.image_mime), data: bytes(row.image_data) };
}

// purgePaymentReceipts deletes receipt bytes whose three-business-day window
// has closed. The payment row survives for accounting, and purged_at records
// when the screenshot was removed.
export async function purgePaymentReceipts(): Promise<number> {
  return exec(`
    update payment_proofs set
      image_data = null,
      image_mime = null,
      purged_at = coalesce(purged_at, now())
    where image_data is not null
      and purge_after <= now()`);
}

// purgePaymentReceiptsIfDue rate-limits opportunistic purges so ordinary reads
// stay cheap. It runs at most once per receiptPurgeInterval per process.
export async function purgePaymentReceiptsIfDue(): Promise<number> {
  const now = Date.now();
  const last = lastReceiptPurge;
  if (last !== 0 && now - last < RECEIPT_PURGE_INTERVAL_MS) {
    return 0;
  }
  // JS is single-threaded; claiming the slot before awaiting mirrors Go's
  // CompareAndSwap so concurrent readers skip the sweep.
  lastReceiptPurge = now;
  try {
    return await purgePaymentReceipts();
  } catch (err) {
    lastReceiptPurge = 0;
    throw err;
  }
}

// approvePayment marks a proof approved and grants its months of Pro access.
export async function approvePayment(
  id: string,
  reviewerId: string,
): Promise<{ proof: PaymentProof; user: User }> {
  const userID = await tx(async (c) => {
    const row = await c.one<Row>(
      `
      select user_id::text as user_id, status, months
        from payment_proofs
       where id::text = $1
       for update`,
      [id],
    );
    if (!row) throw new StoreError(E.notFound);
    if (str(row.status) !== "pending") throw new StoreError(E.alreadyReviewed);
    const userId = str(row.user_id);
    const months = num(row.months);

    await c.exec(
      `
      update payment_proofs set
        status = 'approved', reviewed_by = nullif($2, '')::uuid,
        reviewed_at = now(), review_note = ''
      where id::text = $1`,
      [id, reviewerId],
    );
    await c.exec(
      `
      update users set
        plan = 'premium',
        plan_expires_at = greatest(coalesce(plan_expires_at, now()), now())
          + make_interval(months => $2),
        updated_at = now()
      where id::text = $1`,
      [userId, months],
    );
    return userId;
  });

  const proof = await paymentByID(id);
  const user = await userByID(userID);
  return { proof, user };
}

// rejectPayment closes a proof without granting access.
export async function rejectPayment(
  id: string,
  reviewerId: string,
  note: string,
): Promise<PaymentProof> {
  const row = await one<Row>(`select status from payment_proofs where id::text = $1`, [id]);
  if (!row) throw new StoreError(E.notFound);
  if (str(row.status) !== "pending") throw new StoreError(E.alreadyReviewed);
  await exec(
    `
    update payment_proofs set
      status = 'rejected', reviewed_by = nullif($2, '')::uuid,
      reviewed_at = now(), review_note = $3
    where id::text = $1`,
    [id, reviewerId, note],
  );
  return paymentByID(id);
}
