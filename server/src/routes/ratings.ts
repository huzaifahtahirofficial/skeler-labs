// Ported from api/internal/httpapi/ratings.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { retrySeconds } from "../limiter.js";
import { E, isStoreError } from "../errors.js";
import {
  clientID,
  fail,
  pathParam,
  requireAuth,
  sendError,
  sendJson,
  slugPattern,
} from "../http.js";
import { rateLab } from "../store/ratings.js";

async function handleRateLab(api: Api, req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const slug = pathParam(req, "slug");
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid lab slug.");
  }

  const client = clientID(req);
  if (client === "") {
    return sendError(reply, 401, "unauthorized", "Sign in to rate a lab.");
  }

  const body = req.body;
  if (body === null || body === undefined || typeof body !== "object" || Array.isArray(body)) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with a stars field.");
  }
  const rawStars = (body as Record<string, unknown>).stars;
  let stars = 0;
  if (rawStars === undefined || rawStars === null) {
    stars = 0;
  } else if (typeof rawStars === "number" && Number.isInteger(rawStars)) {
    stars = rawStars;
  } else {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with a stars field.");
  }
  if (stars < 1 || stars > 5) {
    return sendError(reply, 422, "invalid_rating", "Choose a rating from 1 to 5.");
  }

  const lim = api.limiter.allow("rate:" + client, 40, 60 * 60 * 1000);
  if (!lim.allowed) {
    reply.header("Retry-After", retrySeconds(lim.retryAfterMs));
    return sendError(reply, 429, "rate_limited", "Too many rating changes. Try again later.");
  }

  let summary;
  try {
    summary = await rateLab(slug, client, stars);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "Lab not found.");
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, summary);
}

export function registerRatingRoutes(app: FastifyInstance, api: Api): void {
  app.post("/api/labs/:slug/rate", { preHandler: requireAuth }, async (req, reply) =>
    handleRateLab(api, req, reply),
  );
}
