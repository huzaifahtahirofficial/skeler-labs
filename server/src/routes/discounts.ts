// Ported from api/internal/httpapi/discounts.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import { sendJson, sendError, fail, pathParam, userFrom, requireAdmin, clientIP } from "../http.js";
import { retrySeconds } from "../limiter.js";
import type { Plan } from "../models.js";
import { planBySlug } from "../store/plans.js";
import {
  adminDiscountCodes,
  createDiscountCode,
  setDiscountCodeActive,
  deleteDiscountCode,
  quoteDiscount,
  type DiscountCode,
  type DiscountQuote,
} from "../store/discounts.js";
import {
  byteLen,
  isPlainObject,
  uuidPattern,
  decodeBody,
  parseDateOnly,
  parseRFC3339,
} from "./upgrade.js";
import { UPGRADE_MONTHS_MAX } from "./subscription.js";

const discountCodePattern = /^[A-Z0-9][A-Z0-9-]{2,39}$/;

// handleQuoteDiscount prices a code for the chosen plan and months. It is a
// read-only preview; the amount is recomputed again when the receipt arrives.
async function handleQuoteDiscount(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const limit = api.limiter.allow("discount:" + clientIP(req), 20, 10 * 60 * 1000);
  if (!limit.allowed) {
    reply.header("Retry-After", retrySeconds(limit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many code checks. Try again in a few minutes.",
    );
  }

  const body = decodeBody(req.body, { code: "string", planTier: "string", months: "int" });
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with the code.");
  }

  const code = String(body.code).trim().toUpperCase();
  if (!discountCodePattern.test(code)) {
    return sendError(reply, 422, "invalid_code", "Enter a valid discount code.");
  }
  const tier = String(body.planTier).trim().toLowerCase();
  if (tier !== "pro" && tier !== "squad") {
    return sendError(reply, 422, "invalid_plan", "Choose the Pro or Squad plan.");
  }
  let months = Number(body.months);
  if (months === 0) months = 1;
  if (months < 1 || months > UPGRADE_MONTHS_MAX) {
    return sendError(reply, 422, "invalid_months", "Choose between 1 and 24 months.");
  }

  let plan: Plan;
  try {
    plan = await planBySlug(tier);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 422, "invalid_plan", "That membership plan is not available.");
    }
    return fail(reply, err);
  }
  if (!plan.isActive) {
    return sendError(reply, 422, "invalid_plan", "That membership plan is not available.");
  }

  let quote: DiscountQuote;
  try {
    quote = await quoteDiscount(code, tier, months, plan.pricePkr * months);
  } catch (err) {
    if (isStoreError(err, E.discountInvalid)) {
      return sendError(reply, 422, "discount_invalid", "That code is not valid for this plan.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, { quote });
}

// --------------------------------------------------------------------------
// admin discount codes

async function handleAdminDiscounts(
  _req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  let items: DiscountCode[];
  try {
    items = await adminDiscountCodes();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

async function handleAdminCreateDiscount(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const body = decodeBody(req.body, {
    code: "string",
    label: "string",
    kind: "string",
    percentOff: "int",
    amountOffPkr: "int",
    planTier: "string",
    maxUses: "int",
    expiresAt: "string",
  });
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }

  const code = String(body.code).trim().toUpperCase();
  const label = String(body.label).trim();
  let kind = String(body.kind).trim().toLowerCase();
  const tier = String(body.planTier).trim().toLowerCase();
  let percentOff = Number(body.percentOff);
  let amountOffPkr = Number(body.amountOffPkr);
  const maxUses = Number(body.maxUses);

  if (!discountCodePattern.test(code)) {
    return sendError(
      reply,
      422,
      "invalid_code",
      "Use 3–40 letters, digits or dashes, starting with a letter or digit.",
    );
  } else if (byteLen(label) > 80) {
    return sendError(reply, 422, "invalid_label", "Label must be 80 characters or fewer.");
  } else if (kind === "") {
    kind = "percent";
  } else if (kind !== "percent" && kind !== "flat") {
    return sendError(reply, 422, "invalid_kind", "Choose a percentage or flat discount.");
  } else if (tier !== "" && tier !== "pro" && tier !== "squad") {
    return sendError(reply, 422, "invalid_plan", "Choose all plans, Pro or Squad.");
  } else if (maxUses < 0 || maxUses > 100000) {
    return sendError(reply, 422, "invalid_limit", "Max uses must be between 0 and 100000.");
  }

  if (kind === "percent") {
    amountOffPkr = 0;
    if (percentOff < 1 || percentOff > 90) {
      return sendError(reply, 422, "invalid_percent", "Percentage must be between 1 and 90.");
    }
  } else {
    percentOff = 0;
    if (amountOffPkr < 1 || amountOffPkr > 1000000) {
      return sendError(
        reply,
        422,
        "invalid_amount",
        "Flat discount must be between 1 and 1,000,000 PKR.",
      );
    }
  }

  let expiresAt: Date | undefined;
  const rawExpires = String(body.expiresAt).trim();
  if (rawExpires !== "") {
    let parsed = parseRFC3339(rawExpires);
    let dateOnly = false;
    if (!parsed) {
      parsed = parseDateOnly(rawExpires);
      dateOnly = true;
    }
    if (!parsed) {
      return sendError(
        reply,
        422,
        "invalid_expiry",
        "Expiry must be a date or RFC3339 timestamp.",
      );
    }
    // A date picker names a day, not an instant: keep the code live through it.
    if (dateOnly) {
      parsed = new Date(parsed.getTime() + 24 * 60 * 60 * 1000 - 1000);
    }
    expiresAt = parsed;
  }

  const user = userFrom(req);
  const adminID = user ? user.id : "";

  let created: DiscountCode;
  try {
    created = await createDiscountCode(adminID, {
      code,
      label,
      kind,
      percentOff,
      amountOffPkr,
      planTier: tier,
      maxUses,
      expiresAt,
    });
  } catch (err) {
    if (isStoreError(err, E.discountExists)) {
      return sendError(reply, 409, "code_exists", "That discount code already exists.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 201, created);
}

async function handleAdminUpdateDiscount(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid discount identifier.");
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

  let code: DiscountCode;
  try {
    code = await setDiscountCodeActive(id, isActive);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, code);
}

async function handleAdminDeleteDiscount(
  req: FastifyRequest,
  reply: FastifyReply,
  _api: Api,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid discount identifier.");
  }
  try {
    await deleteDiscountCode(id);
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { deleted: true });
}

export function registerDiscountRoutes(app: FastifyInstance, api: Api): void {
  app.post("/api/upgrade/discount", (req, reply) => handleQuoteDiscount(req, reply, api));

  app.get(
    "/api/admin/discounts",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminDiscounts(req, reply, api),
  );
  app.post(
    "/api/admin/discounts",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminCreateDiscount(req, reply, api),
  );
  app.patch(
    "/api/admin/discounts/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminUpdateDiscount(req, reply, api),
  );
  app.delete(
    "/api/admin/discounts/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleAdminDeleteDiscount(req, reply, api),
  );
}
