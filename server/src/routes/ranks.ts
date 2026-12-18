// Rank ladder routes, ported from api/internal/httpapi/ranks.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  fail,
  pathParam,
  requireAdmin,
  sendError,
  sendJson,
} from "../http.js";
import {
  canonicalRank,
  clearRankIcon,
  rankIcons,
  setRankIcon,
} from "../store/ranks.js";
import { bodyTooLarge, isThumbnailURL } from "./admin.js";

function byteLen(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeRankIconBody(req: FastifyRequest): { iconUrl: string } | null {
  if (bodyTooLarge(req, 8 << 10)) return null;
  const body: unknown = req.body;
  if (body === null) return { iconUrl: "" };
  if (!isPlainObject(body)) return null;
  const value = body.iconUrl;
  if (value === undefined || value === null) return { iconUrl: "" };
  if (typeof value !== "string") return null;
  return { iconUrl: value };
}

// handleRanks lists the whole ladder in order, including each rank's level
// milestones and its icon artwork. The same payload backs the public ladder
// and the admin Ranks tab.
async function handleRanks(reply: FastifyReply): Promise<FastifyReply> {
  let items;
  try {
    items = await rankIcons();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items });
}

async function handleAdminSetRankIcon(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const rank = pathParam(req, "rank");
  if (!canonicalRank(rank).ok) {
    return sendError(reply, 404, "unknown_rank", "That rank is not on the ladder.");
  }

  const body = decodeRankIconBody(req);
  if (!body) {
    return sendError(
      reply,
      422,
      "invalid_rank_icon",
      "Could not read the rank payload.",
    );
  }
  const iconURL = body.iconUrl.trim();

  if (iconURL === "") {
    return sendError(
      reply,
      422,
      "invalid_rank_icon",
      "An image URL is required. Use clear to remove an icon.",
    );
  }
  if (byteLen(iconURL) > 500) {
    return sendError(
      reply,
      422,
      "invalid_rank_icon",
      "Image URLs must be 500 characters or fewer.",
    );
  }
  if (!isThumbnailURL(iconURL)) {
    return sendError(
      reply,
      422,
      "invalid_rank_icon",
      "Use an http(s) image URL or a site-relative path such as /assets/img/ranks/ghost.webp.",
    );
  }

  let item;
  try {
    item = await setRankIcon(rank, iconURL);
  } catch (err) {
    if (isStoreError(err, E.unknownRank)) {
      return sendError(reply, 404, "unknown_rank", "That rank is not on the ladder.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, item);
}

async function handleAdminClearRankIcon(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  try {
    await clearRankIcon(pathParam(req, "rank"));
  } catch (err) {
    if (isStoreError(err, E.unknownRank)) {
      return sendError(reply, 404, "unknown_rank", "That rank is not on the ladder.");
    }
    return fail(reply, err);
  }
  return reply.code(204).send();
}

export function registerRankRoutes(app: FastifyInstance, api: Api): void {
  void api;
  app.get("/api/ranks", async (_req, reply) => handleRanks(reply));
  app.get("/api/admin/ranks", { preHandler: requireAdmin }, async (_req, reply) =>
    handleRanks(reply),
  );
  app.put(
    "/api/admin/ranks/:rank",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminSetRankIcon(req, reply),
  );
  app.delete(
    "/api/admin/ranks/:rank",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminClearRankIcon(req, reply),
  );
}
