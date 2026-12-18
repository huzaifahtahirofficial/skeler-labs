// Ported from api/internal/httpapi/onboarding.go.

import type { FastifyInstance, FastifyReply } from "fastify";
import type { Api } from "../api.js";
import { fail, pathParam, requireAdmin, sendError, sendJson } from "../http.js";
import { isStoreError, E } from "../errors.js";
import {
  onboardingCards,
  createOnboardingCard,
  updateOnboardingCard,
  deleteOnboardingCard,
  moveOnboardingCard,
  type OnboardingInput,
} from "../store/onboarding.js";

const uuidPattern =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

type JsonObject = Record<string, unknown>;

class PayloadError extends Error {}

function parseObject(body: unknown, allowed: readonly string[]): JsonObject | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const obj = body as JsonObject;
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) return null;
  }
  return obj;
}

function readString(obj: JsonObject, key: string): string {
  const v = obj[key];
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw new PayloadError(key);
  return v;
}

function readOptInt(obj: JsonObject, key: string): number | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new PayloadError(key);
  return v;
}

function readOptBool(obj: JsonObject, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new PayloadError(key);
  return v;
}

function byteLen(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function isHTTPURL(raw: string): boolean {
  return raw.startsWith("https://") || raw.startsWith("http://");
}

function isThumbnailURL(raw: string): boolean {
  if (isHTTPURL(raw)) return true;
  if (!raw.startsWith("/") || raw.startsWith("//")) return false;
  return !raw.includes("..");
}

interface OnboardingPayload {
  position?: number;
  title: string;
  body: string;
  imageUrl: string;
  imageAlt: string;
  ctaLabel: string;
  ctaUrl: string;
  isActive?: boolean;
}

const ONBOARDING_KEYS = [
  "position",
  "title",
  "body",
  "imageUrl",
  "imageAlt",
  "ctaLabel",
  "ctaUrl",
  "isActive",
];

function decodeOnboardingPayload(body: unknown): OnboardingPayload | null {
  const obj = parseObject(body, ONBOARDING_KEYS);
  if (!obj) return null;
  try {
    return {
      position: readOptInt(obj, "position"),
      title: readString(obj, "title"),
      body: readString(obj, "body"),
      imageUrl: readString(obj, "imageUrl"),
      imageAlt: readString(obj, "imageAlt"),
      ctaLabel: readString(obj, "ctaLabel"),
      ctaUrl: readString(obj, "ctaUrl"),
      isActive: readOptBool(obj, "isActive"),
    };
  } catch (err) {
    if (err instanceof PayloadError) return null;
    throw err;
  }
}

function decodeMovePayload(body: unknown): { direction: string } | null {
  const obj = parseObject(body, ["direction"]);
  if (!obj) return null;
  try {
    return { direction: readString(obj, "direction") };
  } catch (err) {
    if (err instanceof PayloadError) return null;
    throw err;
  }
}

function buildOnboardingInput(p: OnboardingPayload): OnboardingInput | string {
  const title = p.title.trim();
  const body = p.body.trim();
  const imageUrl = p.imageUrl.trim();
  const imageAlt = p.imageAlt.trim();
  const ctaLabel = p.ctaLabel.trim();
  const ctaUrl = p.ctaUrl.trim();
  const position = p.position;

  if (title === "") return "A card needs a title.";
  if (byteLen(title) > 140) return "Titles are limited to 140 characters.";
  if (byteLen(body) > 8000) return "Card text is limited to 8000 characters.";
  if (byteLen(imageUrl) > 2048) return "The image URL is too long.";
  if (imageUrl !== "" && !isThumbnailURL(imageUrl)) {
    return "Image must be an http(s) URL or a site path starting with /.";
  }
  if (byteLen(imageAlt) > 200) return "Alt text is limited to 200 characters.";
  if (byteLen(ctaLabel) > 40) return "The button label is limited to 40 characters.";
  if (byteLen(ctaUrl) > 1024) return "The button link is too long.";
  if (ctaUrl !== "" && !isThumbnailURL(ctaUrl)) {
    return "Button links must be an http(s) URL or a site path starting with /.";
  }
  if ((ctaLabel === "") !== (ctaUrl === "")) {
    return "A call to action needs both a label and a link.";
  }
  if (position !== undefined && (position < 0 || position > 10000)) {
    return "Order must be between 0 and 10000.";
  }

  const active = p.isActive === undefined ? true : p.isActive;

  return {
    position,
    title,
    body,
    imageUrl,
    imageAlt,
    ctaLabel,
    ctaUrl,
    isActive: active,
  };
}

function adminFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "Lab not found.");
  }
  if (isStoreError(err, E.slugTaken)) {
    return sendError(reply, 409, "slug_taken", "That slug is already in use. Pick another.");
  }
  return fail(reply, err);
}

export function registerOnboardingRoutes(app: FastifyInstance, api: Api): void {
  void api;

  // handleOnboarding is the public deck. It returns active cards only, in the
  // order an administrator arranged them.
  app.get("/api/onboarding", async (_req, reply) => {
    try {
      const cards = await onboardingCards(false);
      return sendJson(reply, 200, { items: cards, total: cards.length });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get(
    "/api/admin/onboarding",
    { preHandler: requireAdmin },
    async (_req, reply) => {
      try {
        const cards = await onboardingCards(true);
        return sendJson(reply, 200, { items: cards, total: cards.length });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );

  app.post(
    "/api/admin/onboarding",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const payload = decodeOnboardingPayload(req.body);
      if (!payload) {
        return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
      }
      const built = buildOnboardingInput(payload);
      if (typeof built === "string") {
        return sendError(reply, 422, "invalid_card", built);
      }

      try {
        const card = await createOnboardingCard(built);
        return sendJson(reply, 201, card);
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );

  app.put(
    "/api/admin/onboarding/:id",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid card identifier.");
      }
      const payload = decodeOnboardingPayload(req.body);
      if (!payload) {
        return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
      }
      const built = buildOnboardingInput(payload);
      if (typeof built === "string") {
        return sendError(reply, 422, "invalid_card", built);
      }

      try {
        const card = await updateOnboardingCard(id, built);
        return sendJson(reply, 200, card);
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );

  app.delete(
    "/api/admin/onboarding/:id",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid card identifier.");
      }

      try {
        await deleteOnboardingCard(id);
        return sendJson(reply, 200, { deleted: true });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );

  app.post(
    "/api/admin/onboarding/:id/move",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid card identifier.");
      }
      const payload = decodeMovePayload(req.body);
      if (!payload) {
        return sendError(reply, 400, "invalid_body", 'Send {direction: "up"|"down"}.');
      }
      const direction = payload.direction.trim().toLowerCase();
      if (direction !== "up" && direction !== "down") {
        return sendError(reply, 422, "invalid_direction", "Direction must be up or down.");
      }

      try {
        await moveOnboardingCard(id, direction);
      } catch (err) {
        if (isStoreError(err, E.onboardingEdge)) {
          return sendError(
            reply,
            422,
            "at_edge",
            "That card is already at the edge of the deck.",
          );
        }
        return adminFail(reply, err);
      }
      try {
        const cards = await onboardingCards(true);
        return sendJson(reply, 200, { items: cards, total: cards.length });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );
}
