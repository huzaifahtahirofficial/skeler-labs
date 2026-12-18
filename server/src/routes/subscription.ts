// Ported from api/internal/httpapi/subscription.go.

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
} from "../http.js";
import { retrySeconds } from "../limiter.js";
import { parseMultipartBody } from "../multipart.js";
import { userTier, type Plan, type User } from "../models.js";
import { planBySlug } from "../store/plans.js";
import { RECEIPT_RETENTION_BUSINESS_DAYS } from "../store/upgrade.js";
import {
  createSubscriptionRequest,
  mySubscriptionRequests,
  adminSubscriptionRequests,
  subscriptionScreenshot,
  purgeSubscriptionScreenshotsIfDue,
  approveSubscription,
  rejectSubscription,
  squadInvites,
  type SubscriptionRequest,
  type SubscriptionRequestInput,
  type SquadInvite,
} from "../store/subscription.js";
import {
  byteLen,
  isPlainObject,
  uuidPattern,
  receiptMIME,
  validPayMethods,
  parseIntValue,
} from "./upgrade.js";

// maxUpgradeScreenshot matches the legacy receipt limit.
const MAX_UPGRADE_SCREENSHOT = 5 << 20;
const MAX_UPGRADE_REQUEST_BODY = 6 << 20;
// upgradeMonthsMax bounds a single manual grant so a typo cannot buy years.
export const UPGRADE_MONTHS_MAX = 24;

interface ParseError {
  status: number;
  code: string;
  message: string;
}

function firstValue(...values: string[]): string {
  for (const value of values) {
    if (value.trim() !== "") return value;
  }
  return "";
}

function validScreenshotURL(raw: string): boolean {
  if (byteLen(raw) > 500) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && parsed.host !== "";
  } catch {
    return false;
  }
}

// --------------------------------------------------------------------------
// body decoders (Fastify has already parsed the JSON)

interface UpgradeJsonBody {
  planTier: string;
  plan_tier: string;
  months: number;
  method: string;
  reference: string;
  note: string;
  screenshotUrl: string;
  screenshot_url: string;
  discount: string;
  discountCode: string;
}

// decodeUpgradeJson mirrors Go's decoder without DisallowUnknownFields: known
// fields are type-checked, unknown keys are skipped, JSON null yields zeros.
function decodeUpgradeJson(raw: unknown): UpgradeJsonBody | null {
  const out: Record<string, unknown> = {
    planTier: "",
    plan_tier: "",
    months: 0,
    method: "",
    reference: "",
    note: "",
    screenshotUrl: "",
    screenshot_url: "",
    discount: "",
    discountCode: "",
  };
  if (raw === null) return out as unknown as UpgradeJsonBody;
  if (!isPlainObject(raw)) return null;
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined) continue;
    switch (key) {
      case "planTier":
      case "plan_tier":
      case "method":
      case "reference":
      case "note":
      case "screenshotUrl":
      case "screenshot_url":
      case "discount":
      case "discountCode":
        if (typeof value !== "string") return null;
        out[key] = value;
        break;
      case "months":
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          !Number.isSafeInteger(value)
        ) {
          return null;
        }
        out.months = value;
        break;
      default:
        // Go decoder has no DisallowUnknownFields: unknown keys are ignored.
        break;
    }
  }
  return out as unknown as UpgradeJsonBody;
}

interface ApproveUpgradeBody {
  requestId: string;
  request_id: string;
}

function decodeApproveUpgradeBody(raw: unknown): ApproveUpgradeBody | null {
  const out: ApproveUpgradeBody = { requestId: "", request_id: "" };
  if (raw === null) return out;
  if (!isPlainObject(raw)) return null;
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined) continue;
    if (key === "requestId") {
      if (typeof value !== "string") return null;
      out.requestId = value;
    } else if (key === "request_id") {
      if (typeof value !== "string") return null;
      out.request_id = value;
    }
  }
  return out;
}

function decodeNoteBody(raw: unknown): { note: string } | null {
  const out = { note: "" };
  if (raw === null) return out;
  if (!isPlainObject(raw)) return null;
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined) continue;
    if (key === "note") {
      if (typeof value !== "string") return null;
      out.note = value;
    }
  }
  return out;
}

// --------------------------------------------------------------------------
// upgrade request upload parsing

function parseUpgradeUpload(
  req: FastifyRequest,
  input: SubscriptionRequestInput,
): ParseError | null {
  const contentType = headerValue(req, "content-type");
  const rawBody: unknown = req.body;
  if (!Buffer.isBuffer(rawBody) || rawBody.length > MAX_UPGRADE_REQUEST_BODY) {
    return {
      status: 413,
      code: "upload_too_large",
      message: "Receipts must be a single image under 5 MB.",
    };
  }
  const parsed = parseMultipartBody(rawBody, contentType);
  const fields = parsed.fields;

  input.planTier = firstValue(fields["planTier"] ?? "", fields["plan_tier"] ?? "");
  input.method = (fields["method"] ?? "").trim().toLowerCase();
  input.reference = (fields["reference"] ?? "").trim();
  input.note = (fields["note"] ?? "").trim();
  input.screenshotUrl = firstValue(
    fields["screenshotUrl"] ?? "",
    fields["screenshot_url"] ?? "",
  ).trim();
  input.discountCode = firstValue(
    fields["discount"] ?? "",
    fields["discountCode"] ?? "",
  )
    .trim()
    .toUpperCase();
  const months = parseIntValue(fields["months"] ?? "", 1);
  if (months !== null) input.months = months;

  const file = parsed.files["screenshot"];
  if (!file) {
    if (input.screenshotUrl !== "") return null;
    return {
      status: 422,
      code: "missing_screenshot",
      message: "Attach a screenshot of the payment receipt.",
    };
  }
  const data = file.data;
  if (data.length > MAX_UPGRADE_SCREENSHOT) {
    return {
      status: 413,
      code: "upload_too_large",
      message: "Receipts must be 5 MB or smaller.",
    };
  }
  if (data.length === 0) {
    return {
      status: 422,
      code: "empty_screenshot",
      message: "The attached image is empty.",
    };
  }
  const mime = receiptMIME(data);
  if (mime === null) {
    return {
      status: 422,
      code: "invalid_image",
      message: "Receipts must be a PNG, JPEG or WebP image.",
    };
  }
  input.mime = mime;
  input.image = data;
  return null;
}

// handleRequestUpgrade accepts a manual upgrade request. It reads either a
// multipart upload (the browser flow) or JSON carrying a hosted screenshot
// URL, and records the tier the account wants. The tier only changes when an
// administrator approves the request.
async function handleRequestUpgrade(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to request an upgrade.");
  }
  if (user.emailVerifiedAt === undefined && user.role !== "admin") {
    return sendError(
      reply,
      403,
      "email_unverified",
      "Verify your email address before requesting an upgrade. Use Account → Email verification to send a link.",
    );
  }
  const limit = api.limiter.allow("upgrade-request:" + user.id, 4, 60 * 60 * 1000);
  if (!limit.allowed) {
    reply.header("Retry-After", retrySeconds(limit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many upgrade requests. Wait before submitting another receipt.",
    );
  }

  const input: SubscriptionRequestInput = {
    userId: user.id,
    planTier: "",
    months: 0,
    amountPkr: 0,
    discountCode: "",
    method: "",
    reference: "",
    note: "",
    screenshotUrl: "",
    mime: "",
    image: new Uint8Array(),
  };

  if (headerValue(req, "content-type").startsWith("multipart/form-data")) {
    const perr = parseUpgradeUpload(req, input);
    if (perr) return sendError(reply, perr.status, perr.code, perr.message);
  } else {
    const body = decodeUpgradeJson(req.body);
    if (!body) {
      return sendError(
        reply,
        400,
        "invalid_body",
        "Send a JSON body with planTier and screenshotUrl, or upload a screenshot.",
      );
    }
    input.planTier = firstValue(body.planTier, body.plan_tier);
    input.months = body.months;
    if (input.months === 0) input.months = 1;
    input.method = body.method.trim().toLowerCase();
    input.reference = body.reference.trim();
    input.note = body.note.trim();
    input.screenshotUrl = firstValue(body.screenshotUrl, body.screenshot_url).trim();
    input.discountCode = firstValue(body.discount, body.discountCode).trim().toUpperCase();
  }

  input.planTier = input.planTier.trim().toLowerCase();
  // Ordered like Go's expressionless switch: the first matching branch runs
  // and the rest are skipped.
  if (input.planTier !== "pro" && input.planTier !== "squad") {
    return sendError(reply, 422, "invalid_plan", "Choose the Pro or Squad plan.");
  } else if (input.months < 1 || input.months > UPGRADE_MONTHS_MAX) {
    return sendError(reply, 422, "invalid_months", "Choose between 1 and 24 months.");
  } else if (input.method === "") {
    input.method = "qr";
  } else if (!validPayMethods.has(input.method)) {
    return sendError(reply, 422, "invalid_method", "Choose QR, till, transfer or other.");
  } else if (byteLen(input.reference) > 120) {
    return sendError(reply, 422, "invalid_reference", "Reference must be 120 characters or fewer.");
  } else if (byteLen(input.note) > 500) {
    return sendError(reply, 422, "invalid_note", "Note must be 500 characters or fewer.");
  } else if (input.screenshotUrl !== "" && !validScreenshotURL(input.screenshotUrl)) {
    return sendError(
      reply,
      422,
      "invalid_screenshot_url",
      "Show a screenshot by uploading an image or linking an https image URL.",
    );
  } else if (input.image.length === 0 && input.screenshotUrl === "") {
    return sendError(
      reply,
      422,
      "missing_screenshot",
      "Attach a screenshot of the payment receipt or link one.",
    );
  }

  let plan: Plan;
  try {
    plan = await planBySlug(input.planTier);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 422, "invalid_plan", "That membership plan is not available.");
    }
    return fail(reply, err);
  }
  if (!plan.isActive) {
    return sendError(reply, 422, "invalid_plan", "That membership plan is not available.");
  }
  // The amount is always recomputed from the catalogue so a client cannot
  // ask for a cheaper grant.
  input.amountPkr = plan.pricePkr * input.months;

  let request: SubscriptionRequest;
  try {
    request = await createSubscriptionRequest(input);
  } catch (err) {
    if (isStoreError(err, E.upgradePending)) {
      return sendError(
        reply,
        409,
        "upgrade_pending",
        "You already have an upgrade request waiting for review. Wait for an administrator to approve or reject it.",
      );
    }
    if (isStoreError(err, E.discountInvalid)) {
      return sendError(
        reply,
        422,
        "discount_invalid",
        "That discount code is no longer valid. Remove it and submit the receipt again.",
      );
    }
    return fail(reply, err);
  }

  return sendJson(reply, 201, {
    request,
    message: "Receipt received. Your plan changes once an administrator verifies the payment.",
    retention: {
      screenshotPurgeAfter: request.purgeAfter,
      retentionBusinessDays: RECEIPT_RETENTION_BUSINESS_DAYS,
    },
  });
}

// handleMyUpgradeRequests lists the account's own submissions and tier state.
async function handleMyUpgradeRequests(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to view your upgrade requests.");
  }
  try {
    await purgeSubscriptionScreenshotsIfDue();
  } catch {
    // Best effort.
  }

  let items: SubscriptionRequest[];
  try {
    items = await mySubscriptionRequests(user.id);
  } catch (err) {
    return fail(reply, err);
  }
  let invites: SquadInvite[];
  try {
    invites = await squadInvites(user.id);
  } catch (err) {
    return fail(reply, err);
  }
  const now = new Date();
  return sendJson(reply, 200, {
    items,
    tier: userTier(user, now),
    paymentStatus: user.paymentStatus,
    squadInvites: invites,
    subscriptionEndsAt: user.subscriptionEndsAt,
  });
}

// handleSquadInvites lists the friend codes minted for the signed-in owner.
async function handleSquadInvites(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to view your squad codes.");
  }
  let items: SquadInvite[];
  try {
    items = await squadInvites(user.id);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

// --------------------------------------------------------------------------
// admin

async function handleAdminSubscriptionRequests(
  _req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  try {
    await purgeSubscriptionScreenshotsIfDue();
  } catch {
    // Best effort.
  }
  let items: SubscriptionRequest[];
  try {
    items = await adminSubscriptionRequests();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

async function handleAdminSubscriptionImage(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid request identifier.");
  }

  let image: { mime: string; data: Uint8Array };
  try {
    image = await subscriptionScreenshot(id);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(
        reply,
        404,
        "not_found",
        "Screenshot not found, or it was deleted after the 3-business-day retention window.",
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

// handleAdminApproveUpgrade grants the requested tier and, for Squad, returns
// the two friend codes it minted.
async function handleAdminApproveUpgrade(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const body = decodeApproveUpgradeBody(req.body);
  if (!body) {
    return sendError(reply, 400, "invalid_body", 'Send {"requestId": "..."}.');
  }
  const id = firstValue(body.requestId, body.request_id).trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid request identifier.");
  }
  const user = userFrom(req);
  const reviewer = user ? user.id : "";

  let result: { request: SubscriptionRequest; user: User; codes: string[] | null };
  try {
    result = await approveSubscription(id, reviewer);
  } catch (err) {
    if (isStoreError(err, E.alreadyReviewed)) {
      return sendError(
        reply,
        409,
        "already_reviewed",
        "This request has already been reviewed.",
      );
    }
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "Upgrade request not found.");
    }
    return fail(reply, err);
  }

  return sendJson(reply, 200, {
    request: result.request,
    user: result.user,
    squadInvites: result.codes,
    message: "Upgrade approved.",
  });
}

async function handleAdminRejectUpgrade(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid request identifier.");
  }
  const body = decodeNoteBody(req.body);
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with an optional note.");
  }
  let note = body.note.trim();
  if (byteLen(note) > 500) {
    return sendError(reply, 422, "invalid_note", "Note must be 500 characters or fewer.");
  }
  if (note === "") note = "The receipt could not be verified.";
  const user = userFrom(req);
  const reviewer = user ? user.id : "";

  let request: SubscriptionRequest;
  try {
    request = await rejectSubscription(id, reviewer, note);
  } catch (err) {
    if (isStoreError(err, E.alreadyReviewed)) {
      return sendError(
        reply,
        409,
        "already_reviewed",
        "This request has already been reviewed.",
      );
    }
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "Upgrade request not found.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, {
    request,
    message: "Upgrade request rejected.",
  });
}

export function registerSubscriptionRequestRoutes(app: FastifyInstance, api: Api): void {
  app.post(
    "/api/subscription/request-upgrade",
    { preHandler: requireAuth },
    (req, reply) => handleRequestUpgrade(req, reply, api),
  );
  app.get(
    "/api/subscription/requests",
    { preHandler: requireAuth },
    (req, reply) => handleMyUpgradeRequests(req, reply, api),
  );
  app.get(
    "/api/subscription/squad-invites",
    { preHandler: requireAuth },
    (req, reply) => handleSquadInvites(req, reply, api),
  );

  app.get(
    "/api/admin/subscription-requests",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminSubscriptionRequests(req, reply, api),
  );
  app.get(
    "/api/admin/subscription-requests/:id/image",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminSubscriptionImage(req, reply, api),
  );
  app.post(
    "/api/admin/approve-upgrade",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminApproveUpgrade(req, reply, api),
  );
  app.post(
    "/api/admin/subscription-requests/:id/reject",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminRejectUpgrade(req, reply, api),
  );
}
