// Membership plan routes, ported from api/internal/httpapi/plans.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  fail,
  pathParam,
  requireAdmin,
  sendError,
  sendJson,
  slugPattern,
} from "../http.js";
import {
  adminPlans,
  adminUpdatePlan,
  plans,
  type PlanInput,
} from "../store/plans.js";
import { bodyTooLarge, isThumbnailURL } from "./admin.js";

function byteLen(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface planPayload {
  name: string;
  tagline: string;
  pricePkr: number;
  periodDays: number;
  features: string[];
  paymentTill: string;
  paymentQr: string;
  paymentNote: string;
  isActive: boolean;
}

const PLAN_FIELD_KINDS: Record<string, "string" | "int" | "bool" | "strings"> = {
  name: "string",
  tagline: "string",
  pricePkr: "int",
  periodDays: "int",
  features: "strings",
  paymentTill: "string",
  paymentQr: "string",
  paymentNote: "string",
  isActive: "bool",
};

function emptyPlanPayload(): planPayload {
  return {
    name: "",
    tagline: "",
    pricePkr: 0,
    periodDays: 0,
    features: [],
    paymentTill: "",
    paymentQr: "",
    paymentNote: "",
    isActive: false,
  };
}

// decodePlanPayload mirrors Go's json.Decoder with DisallowUnknownFields.
function decodePlanPayload(req: FastifyRequest): planPayload | null {
  if (bodyTooLarge(req, 16 << 10)) return null;
  const body: unknown = req.body;
  if (body === null) return emptyPlanPayload();
  if (!isPlainObject(body)) return null;

  const out = emptyPlanPayload() as unknown as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    const kind = PLAN_FIELD_KINDS[key];
    if (!kind) return null;
    const value = body[key];
    if (value === null) continue;
    switch (kind) {
      case "string":
        if (typeof value !== "string") return null;
        out[key] = value;
        break;
      case "int":
        if (
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          !Number.isSafeInteger(value)
        ) {
          return null;
        }
        out[key] = value;
        break;
      case "bool":
        if (typeof value !== "boolean") return null;
        out[key] = value;
        break;
      case "strings": {
        if (!Array.isArray(value)) return null;
        const items: string[] = [];
        for (const item of value) {
          if (item === null) {
            items.push("");
            continue;
          }
          if (typeof item !== "string") return null;
          items.push(item);
        }
        out[key] = items;
        break;
      }
    }
  }
  return out as unknown as planPayload;
}

// --------------------------------------------------------------------------
// handlers

// handlePlans lists the active membership catalogue. Pricing is public so the
// upgrade CTAs can always quote the current amount.
async function handlePlans(reply: FastifyReply): Promise<FastifyReply> {
  let items;
  try {
    items = await plans();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

async function handleAdminPlans(reply: FastifyReply): Promise<FastifyReply> {
  let items;
  try {
    items = await adminPlans();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

function buildPlanInput(p: planPayload): { input: PlanInput; msg: string } {
  const empty: PlanInput = {
    name: "",
    tagline: "",
    pricePkr: 0,
    periodDays: 0,
    features: [],
    paymentTill: "",
    paymentQr: "",
    paymentNote: "",
    isActive: false,
  };

  const name = p.name.trim();
  const tagline = p.tagline.trim();
  const paymentTill = p.paymentTill.trim();
  const paymentQr = p.paymentQr.trim();
  const paymentNote = p.paymentNote.trim();

  const features: string[] = [];
  for (const rawFeature of p.features) {
    const feature = rawFeature.trim();
    if (feature === "") continue;
    if (byteLen(feature) > 160) {
      return { input: empty, msg: "Each benefit must be 160 characters or fewer." };
    }
    features.push(feature);
  }

  if (name === "") {
    return { input: empty, msg: "Plan name is required." };
  }
  if (byteLen(name) > 80) {
    return { input: empty, msg: "Plan name must be 80 characters or fewer." };
  }
  if (byteLen(tagline) > 240) {
    return { input: empty, msg: "Tagline must be 240 characters or fewer." };
  }
  if (p.pricePkr < 0 || p.pricePkr > 10_000_000) {
    return { input: empty, msg: "Price must be between 0 and 10,000,000 PKR." };
  }
  if (p.periodDays < 1 || p.periodDays > 365) {
    return { input: empty, msg: "Billing period must be between 1 and 365 days." };
  }
  if (features.length > 12) {
    return { input: empty, msg: "A plan can list at most 12 benefits." };
  }
  if (byteLen(paymentTill) > 32) {
    return { input: empty, msg: "The till ID must be 32 characters or fewer." };
  }
  if (paymentQr !== "" && !isThumbnailURL(paymentQr)) {
    return {
      input: empty,
      msg: "Payment QR must be an http(s) URL or a site-relative path.",
    };
  }
  if (byteLen(paymentNote) > 500) {
    return {
      input: empty,
      msg: "Payment instructions must be 500 characters or fewer.",
    };
  }

  return {
    input: {
      name,
      tagline,
      pricePkr: p.pricePkr,
      periodDays: p.periodDays,
      features,
      paymentTill,
      paymentQr,
      paymentNote,
      isActive: p.isActive,
    },
    msg: "",
  };
}

async function handleAdminUpdatePlan(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const slug = pathParam(req, "slug").trim().toLowerCase();
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid plan slug.");
  }

  const p = decodePlanPayload(req);
  if (!p) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }

  const { input, msg } = buildPlanInput(p);
  if (msg !== "") {
    return sendError(reply, 422, "invalid_plan", msg);
  }

  let plan;
  try {
    plan = await adminUpdatePlan(slug, input);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "Plan not found.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, plan);
}

export function registerPlanRoutes(app: FastifyInstance, api: Api): void {
  void api;
  app.get("/api/plans", async (_req, reply) => handlePlans(reply));
  app.get("/api/admin/plans", { preHandler: requireAdmin }, async (_req, reply) =>
    handleAdminPlans(reply),
  );
  app.put(
    "/api/admin/plans/:slug",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminUpdatePlan(req, reply),
  );
}
