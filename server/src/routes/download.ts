// Ported from api/internal/httpapi/download.go (download ticket handler).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { applyAccess } from "../models.js";
import {
  fail,
  pathParam,
  planFor,
  requireAuth,
  sendError,
  sendJson,
  slugPattern,
  userFrom,
} from "../http.js";
import { DOWNLOAD_TICKET_TTL_MS, signDownloadTicket } from "../tickets.js";
import { getLab } from "../store/store.js";

async function handleDownloadTicket(
  api: Api,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const slug = pathParam(req, "slug");
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid lab slug.");
  }
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to download this lab.");
  }

  let lab;
  try {
    lab = await getLab(slug, user.clientId, user.role === "admin");
  } catch (err) {
    return fail(reply, err);
  }
  const now = new Date();
  const admin = user.role === "admin";
  const plan = planFor(user, now);
  applyAccess(lab, now, plan, admin);
  if (lab.labType !== "download" || !lab.download) {
    return sendError(reply, 400, "not_downloadable", "This lab is not distributed as a download.");
  }
  if (!lab.access || lab.access.state !== "open") {
    return sendError(reply, 403, "lab_locked", "This download is not available on your current plan.");
  }

  const expires = new Date(now.getTime() + DOWNLOAD_TICKET_TTL_MS);
  const ticket = signDownloadTicket(api.ticketKey, slug, user.clientId, plan, admin, expires);
  return sendJson(reply, 200, {
    url: `/api/labs/${slug}/download?ticket=${ticket}`,
    expiresAt: expires,
  });
}

export function registerDownloadRoutes(app: FastifyInstance, api: Api): void {
  app.post("/api/labs/:slug/download-ticket", { preHandler: requireAuth }, async (req, reply) =>
    handleDownloadTicket(api, req, reply),
  );
}
