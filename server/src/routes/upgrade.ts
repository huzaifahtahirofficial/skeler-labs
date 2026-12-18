// Ported from api/internal/httpapi/upgrade.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  sendJson,
  sendError,
  sendBytes,
  fail,
  headerValue,
  pathParam,
  userFrom,
  requireAuth,
  requireAdmin,
  requireMaintenance,
  slugPattern,
} from "../http.js";
import { retrySeconds } from "../limiter.js";
import { parseMultipartBody } from "../multipart.js";
import type { Plan, User } from "../models.js";
import { planBySlug } from "../store/plans.js";
import {
  adminVouchers,
  createVoucher,
  setVoucherActive,
  deleteVoucher,
  redeemVoucher,
  createPaymentProof,
  userPayments,
  adminPayments,
  paymentImage,
  purgePaymentReceipts,
  purgePaymentReceiptsIfDue,
  approvePayment,
  rejectPayment,
  RECEIPT_RETENTION_BUSINESS_DAYS,
  REFUND_WINDOW_HOURS,
  type PaymentProof,
  type Voucher,
} from "../store/upgrade.js";
import {
  sendPaymentReceived,
  sendPaymentAlert,
  sendPaymentApproved,
  sendPaymentRejected,
} from "./notify.js";
import { triggerMailDrain } from "./outbox.js";

const MAX_RECEIPT_BYTES = 5 << 20; // 5 MB
const MAX_UPGRADE_BODY = 6 << 20;

export const validPayMethods = new Set(["qr", "till", "transfer", "other"]);

export const uuidPattern =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function byteLen(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// receiptMIME mirrors Go's http.DetectContentType check for the three allowed
// receipt formats.
export function receiptMIME(data: Uint8Array): string | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return "image/png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    data.length >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

// parseIntValue mirrors Go's parseInt helper: an empty field falls back, any
// non-digit or oversized value is rejected with null.
export function parseIntValue(raw: string, fallback: number): number | null {
  const value = raw.trim();
  if (value === "") return fallback;
  let n = 0;
  for (const ch of value) {
    if (ch < "0" || ch > "9") return null;
    n = n * 10 + (ch.charCodeAt(0) - 48);
    if (n > 100000) return null;
  }
  return n;
}

// --------------------------------------------------------------------------
// date parsing (mirrors Go time.Parse for RFC3339 and "2006-01-02")

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  }
  const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1];
}

function validDateParts(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

function utcDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
}

export function parseDateOnly(raw: string): Date | null {
  const m = DATE_ONLY_RE.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!validDateParts(year, month, day)) return null;
  return utcDate(year, month, day);
}

export function parseRFC3339(raw: string): Date | null {
  const m = RFC3339_RE.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (!validDateParts(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const frac = m[7] ?? "";
  const ms = frac === "" ? 0 : Number(frac.slice(0, 3).padEnd(3, "0"));
  const zone = m[8];
  let offsetMin = 0;
  if (zone !== "Z") {
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(4, 6));
    if (oh > 23 || om > 59) return null;
    offsetMin = (zone[0] === "-" ? -1 : 1) * (oh * 60 + om);
  }
  const dt = utcDate(year, month, day, hour, minute, second, ms);
  return new Date(dt.getTime() - offsetMin * 60000);
}

// --------------------------------------------------------------------------
// JSON body decoding (Fastify has already parsed the JSON)

export type FieldKind = "string" | "int" | "bool";

// decodeBody mirrors Go's json.Decoder with DisallowUnknownFields: unknown
// keys and wrong field types fail the decode; JSON null yields the zero struct.
export function decodeBody(
  raw: unknown,
  kinds: Record<string, FieldKind>,
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(kinds)) {
    out[key] = kind === "string" ? "" : kind === "int" ? 0 : false;
  }
  if (raw === null) return out;
  if (!isPlainObject(raw)) return null;
  for (const key of Object.keys(raw)) {
    const kind = kinds[key as keyof typeof kinds];
    if (!kind) return null;
    const value = raw[key];
    if (value === null) continue;
    switch (kind) {
      case "string":
        if (typeof value !== "string") return null;
        out[key] = value;
        break;
      case "int":
        if (typeof value !== "number" || !Number.isInteger(value) || !Number.isSafeInteger(value)) {
          return null;
        }
        out[key] = value;
        break;
      case "bool":
        if (typeof value !== "boolean") return null;
        out[key] = value;
        break;
    }
  }
  return out;
}

// --------------------------------------------------------------------------
// user voucher + payment handlers

// handleRedeemVoucher applies a code to the signed-in account. Redemptions are
// rate limited per account so a stolen code cannot be brute-forced.
async function handleRedeemVoucher(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to redeem a voucher.");
  }
  const limit = api.limiter.allow("voucher:" + user.id, 8, 10 * 60 * 1000);
  if (!limit.allowed) {
    reply.header("Retry-After", retrySeconds(limit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many voucher attempts. Try again in a few minutes.",
    );
  }

  const body = decodeBody(req.body, { code: "string" });
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with the voucher code.");
  }
  const code = String(body.code).trim().toUpperCase();
  if (code === "" || code.length > 40) {
    return sendError(reply, 422, "invalid_code", "Enter a valid voucher code.");
  }

  let result: { user: User; voucher: Voucher };
  try {
    result = await redeemVoucher(user.id, code);
  } catch (err) {
    if (isStoreError(err, E.voucherInvalid)) {
      return sendError(
        reply,
        422,
        "voucher_invalid",
        "That code is not valid, already used, or has reached its limit.",
      );
    }
    return fail(reply, err);
  }

  return sendJson(reply, 200, {
    user: result.user,
    voucher: result.voucher,
    message: "Voucher redeemed. Pro access is active on this account.",
  });
}

// handleCreatePayment accepts a multipart receipt upload. Only the screenshot
// and the payment metadata are trusted; the amount is recomputed from the plan
// so a client cannot ask for a cheaper grant.
async function handleCreatePayment(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to submit a payment.");
  }
  // A receipt can grant months of access and carries refund instructions. The
  // address must be confirmed first, or a typo sends both to a stranger.
  if (user.emailVerifiedAt === undefined) {
    return sendError(
      reply,
      403,
      "email_unverified",
      "Verify your email address before submitting a payment. Open Account → Email verification to send a confirmation link.",
    );
  }
  const limit = api.limiter.allow("payment:" + user.id, 5, 60 * 60 * 1000);
  if (!limit.allowed) {
    reply.header("Retry-After", retrySeconds(limit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many payment uploads. Wait before trying again.",
    );
  }

  const contentType = headerValue(req, "content-type");
  const rawBody: unknown = req.body;
  if (
    !contentType.startsWith("multipart/form-data") ||
    !Buffer.isBuffer(rawBody) ||
    rawBody.length > MAX_UPGRADE_BODY
  ) {
    return sendError(reply, 413, "upload_too_large", "Receipts must be a single image under 5 MB.");
  }
  const parsed = parseMultipartBody(rawBody, contentType);
  const fields = parsed.fields;

  let planSlug = (fields["plan"] ?? "").trim().toLowerCase();
  if (planSlug === "") planSlug = "pro";
  if (!slugPattern.test(planSlug)) {
    return sendError(reply, 400, "invalid_plan", "Unknown membership plan.");
  }

  const months = parseIntValue(fields["months"] ?? "", 1);
  if (months === null || months < 1 || months > 24) {
    return sendError(reply, 422, "invalid_months", "Choose between 1 and 24 months.");
  }

  let method = (fields["method"] ?? "").trim().toLowerCase();
  if (method === "") method = "qr";
  if (!validPayMethods.has(method)) {
    return sendError(reply, 422, "invalid_method", "Choose QR, till, transfer or other.");
  }

  const reference = (fields["reference"] ?? "").trim();
  const note = (fields["note"] ?? "").trim();
  if (byteLen(reference) > 120) {
    return sendError(reply, 422, "invalid_reference", "Reference must be 120 characters or fewer.");
  }
  if (byteLen(note) > 500) {
    return sendError(reply, 422, "invalid_note", "Note must be 500 characters or fewer.");
  }

  const file = parsed.files["screenshot"];
  if (!file) {
    return sendError(reply, 422, "missing_screenshot", "Attach a screenshot of the payment receipt.");
  }
  const data = file.data;
  if (data.length > MAX_RECEIPT_BYTES) {
    return sendError(reply, 413, "upload_too_large", "Receipts must be 5 MB or smaller.");
  }
  if (data.length === 0) {
    return sendError(reply, 422, "empty_screenshot", "The attached image is empty.");
  }
  const mime = receiptMIME(data);
  if (mime === null) {
    return sendError(reply, 422, "invalid_image", "Receipts must be a PNG, JPEG or WebP image.");
  }

  let plan: Plan;
  try {
    plan = await planBySlug(planSlug);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 422, "invalid_plan", "That membership plan is not available.");
    }
    return fail(reply, err);
  }
  if (!plan.isActive) {
    return sendError(reply, 422, "invalid_plan", "That membership plan is not available.");
  }

  let proof: PaymentProof;
  try {
    proof = await createPaymentProof(
      user.id,
      plan.slug,
      months,
      plan.pricePkr * months,
      method,
      reference,
      note,
      mime,
      data,
    );
  } catch (err) {
    return fail(reply, err);
  }

  sendPaymentReceived(api, user, plan, proof);
  sendPaymentAlert(api, plan, proof);

  return sendJson(reply, 201, {
    payment: proof,
    message: "Receipt received. Access is granted once an administrator verifies the payment.",
    retention: {
      screenshotPurgeAfter: proof.purgeAfter,
      retentionBusinessDays: RECEIPT_RETENTION_BUSINESS_DAYS,
      refundWindowHours: REFUND_WINDOW_HOURS,
      refundDeadline: proof.refundDeadline,
    },
  });
}

// handleUserPayments lists the signed-in account's own submissions.
async function handleUserPayments(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to view your payments.");
  }

  // Sweep expired receipts opportunistically so the retention window is
  // honoured even when nobody opens the admin queue.
  try {
    await purgePaymentReceiptsIfDue();
  } catch {
    // Best effort: the sweep must never break the listing.
  }

  let items: PaymentProof[];
  try {
    items = await userPayments(user.id);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

// --------------------------------------------------------------------------
// admin vouchers

async function handleAdminVouchers(
  _req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  let items: Voucher[];
  try {
    items = await adminVouchers();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

async function handleAdminCreateVoucher(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const body = decodeBody(req.body, {
    label: "string",
    months: "int",
    maxRedemptions: "int",
    expiresAt: "string",
  });
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }

  const label = String(body.label).trim();
  if (byteLen(label) > 80) {
    return sendError(reply, 422, "invalid_label", "Label must be 80 characters or fewer.");
  }
  const months = Number(body.months);
  if (months < 1 || months > 24) {
    return sendError(reply, 422, "invalid_months", "Grant between 1 and 24 months.");
  }
  let maxRedemptions = Number(body.maxRedemptions);
  if (maxRedemptions === 0) maxRedemptions = 1;
  if (maxRedemptions < 1 || maxRedemptions > 500) {
    return sendError(
      reply,
      422,
      "invalid_limit",
      "Max redemptions must be between 1 and 500.",
    );
  }

  let expiresAt: Date | undefined;
  const rawExpires = String(body.expiresAt).trim();
  if (rawExpires !== "") {
    let parsed = parseRFC3339(rawExpires);
    if (!parsed) parsed = parseDateOnly(rawExpires);
    if (!parsed) {
      return sendError(
        reply,
        422,
        "invalid_expiry",
        "Expiry must be a date or RFC3339 timestamp.",
      );
    }
    expiresAt = parsed;
  }

  const user = userFrom(req);
  const adminID = user ? user.id : "";

  let voucher: Voucher;
  try {
    voucher = await createVoucher(adminID, { label, months, maxRedemptions, expiresAt });
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 201, voucher);
}

async function handleAdminUpdateVoucher(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid voucher identifier.");
  }

  const raw: unknown = req.body;
  let isActive: boolean | null = null;
  if (isPlainObject(raw)) {
    let valid = true;
    for (const key of Object.keys(raw)) {
      if (key !== "isActive") valid = false;
    }
    if (valid && typeof raw["isActive"] === "boolean") {
      isActive = raw["isActive"];
    }
  }
  if (isActive === null) {
    return sendError(reply, 400, "invalid_body", 'Send {"isActive": true|false}.');
  }

  let voucher: Voucher;
  try {
    voucher = await setVoucherActive(id, isActive);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, voucher);
}

async function handleAdminDeleteVoucher(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid voucher identifier.");
  }
  try {
    await deleteVoucher(id);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { deleted: true });
}

// --------------------------------------------------------------------------
// admin payments

async function handleAdminPayments(
  _req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  // Keep the queue honest: expired screenshots are swept before the list is
  // built, so the thumbnail state matches the retention policy.
  try {
    await purgePaymentReceiptsIfDue();
  } catch {
    // Best effort.
  }

  // Opening the billing queue also flushes any payment mail that is waiting
  // for a retry, so a relay outage does not need a separate operator action.
  triggerMailDrain(api);

  let items: PaymentProof[];
  try {
    items = await adminPayments();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

// handleAdminPurgePayments deletes every receipt past its retention window.
// The retention workflow calls it daily so deletion does not depend on anyone
// opening the portal.
async function handleAdminPurgePayments(
  _req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  let removed: number;
  try {
    removed = await purgePaymentReceipts();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, {
    purged: removed,
    retentionBusinessDays: RECEIPT_RETENTION_BUSINESS_DAYS,
    refundWindowHours: REFUND_WINDOW_HOURS,
  });
}

// handleAdminPaymentImage streams the stored receipt. Receipts can contain
// personal data, so the response is private and never cached.
async function handleAdminPaymentImage(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid payment identifier.");
  }

  try {
    await purgePaymentReceiptsIfDue();
  } catch {
    // Best effort.
  }

  let image: { mime: string; data: Uint8Array };
  try {
    image = await paymentImage(id);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(
        reply,
        404,
        "not_found",
        "Receipt not found, or it was deleted after the 3-business-day retention window.",
      );
    }
    return fail(reply, err);
  }

  return sendBytes(reply, 200, image.mime, image.data, {
    "Content-Length": String(image.data.length),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
  });
}

async function handleAdminApprovePayment(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid payment identifier.");
  }
  const user = userFrom(req);
  const reviewer = user ? user.id : "";

  let result: { proof: PaymentProof; user: User };
  try {
    result = await approvePayment(id, reviewer);
  } catch (err) {
    if (isStoreError(err, E.alreadyReviewed)) {
      return sendError(
        reply,
        409,
        "already_reviewed",
        "This payment has already been reviewed.",
      );
    }
    return fail(reply, err);
  }
  sendPaymentApproved(api, result.user, result.proof.planSlug, result.proof);
  return sendJson(reply, 200, {
    payment: result.proof,
    user: result.user,
    message: "Payment approved and access granted.",
  });
}

async function handleAdminRejectPayment(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid payment identifier.");
  }

  const body = decodeBody(req.body, { note: "string" });
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with an optional note.");
  }
  let note = String(body.note).trim();
  if (byteLen(note) > 500) {
    return sendError(reply, 422, "invalid_note", "Note must be 500 characters or fewer.");
  }
  if (note === "") note = "The receipt could not be verified.";

  const user = userFrom(req);
  const reviewer = user ? user.id : "";

  let proof: PaymentProof;
  try {
    proof = await rejectPayment(id, reviewer, note);
  } catch (err) {
    if (isStoreError(err, E.alreadyReviewed)) {
      return sendError(
        reply,
        409,
        "already_reviewed",
        "This payment has already been reviewed.",
      );
    }
    return fail(reply, err);
  }
  sendPaymentRejected(api, proof, note);
  return sendJson(reply, 200, {
    payment: proof,
    message: "Payment rejected.",
  });
}

export function registerUpgradeRoutes(app: FastifyInstance, api: Api): void {
  app.post(
    "/api/upgrade/voucher",
    { preHandler: requireAuth },
    (req, reply) => handleRedeemVoucher(req, reply, api),
  );
  app.post(
    "/api/upgrade/payment",
    { preHandler: requireAuth },
    (req, reply) => handleCreatePayment(req, reply, api),
  );
  app.get(
    "/api/upgrade/payments",
    { preHandler: requireAuth },
    (req, reply) => handleUserPayments(req, reply, api),
  );

  app.get(
    "/api/admin/vouchers",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminVouchers(req, reply, api),
  );
  app.post(
    "/api/admin/vouchers",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminCreateVoucher(req, reply, api),
  );
  app.patch(
    "/api/admin/vouchers/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminUpdateVoucher(req, reply, api),
  );
  app.delete(
    "/api/admin/vouchers/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminDeleteVoucher(req, reply, api),
  );

  app.get(
    "/api/admin/payments",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminPayments(req, reply, api),
  );
  app.post(
    "/api/admin/payments/purge",
    { preHandler: requireMaintenance },
    (req, reply) => handleAdminPurgePayments(req, reply, api),
  );
  app.get(
    "/api/admin/payments/:id/image",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminPaymentImage(req, reply, api),
  );
  app.post(
    "/api/admin/payments/:id/approve",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminApprovePayment(req, reply, api),
  );
  app.post(
    "/api/admin/payments/:id/reject",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminRejectPayment(req, reply, api),
  );
}
