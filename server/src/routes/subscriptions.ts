// Admin subscription routes, ported from
// api/internal/httpapi/subscriptions.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  pathParam,
  requireAdmin,
  sendError,
  sendJson,
} from "../http.js";
import { adminUsers } from "../store/auth.js";
import { grantSubscription, revokeSubscription } from "../store/subscriptions.js";
import { userPremium, type AdminUser } from "../models.js";
import { adminFail, bodyTooLarge, uuidPattern } from "./admin.js";

interface subscriptionStats {
  active: number;
  expired: number;
  expiring: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeGrantBody(
  req: FastifyRequest,
): { userId: string; months: number } | null {
  if (bodyTooLarge(req, 4096)) return null;
  const body: unknown = req.body;
  if (body === null) return { userId: "", months: 0 };
  if (!isPlainObject(body)) return null;
  for (const key of Object.keys(body)) {
    if (key !== "userId" && key !== "months") return null;
  }
  let userId = "";
  let months = 0;
  const rawUserId = body.userId;
  if (rawUserId !== undefined && rawUserId !== null) {
    if (typeof rawUserId !== "string") return null;
    userId = rawUserId;
  }
  const rawMonths = body.months;
  if (rawMonths !== undefined && rawMonths !== null) {
    if (
      typeof rawMonths !== "number" ||
      !Number.isInteger(rawMonths) ||
      !Number.isSafeInteger(rawMonths)
    ) {
      return null;
    }
    months = rawMonths;
  }
  return { userId, months };
}

// handleAdminSubscriptions lists accounts carrying a paid plan. Access is
// stored on the account itself, so this is a directory rather than a separate
// subscription ledger.
async function handleAdminSubscriptions(reply: FastifyReply): Promise<FastifyReply> {
  let users: AdminUser[];
  try {
    users = await adminUsers();
  } catch (err) {
    return adminFail(reply, err);
  }

  const now = new Date();
  const items: AdminUser[] = [];
  const stats: subscriptionStats = { active: 0, expired: 0, expiring: 0 };
  const weekAhead = now.getTime() + 7 * 24 * 60 * 60 * 1000;
  for (const user of users) {
    if (user.plan !== "premium") {
      continue;
    }
    items.push(user);
    if (userPremium(user, now)) {
      stats.active++;
      if (
        user.planExpiresAt !== undefined &&
        user.planExpiresAt.getTime() < weekAhead
      ) {
        stats.expiring++;
      }
    } else {
      stats.expired++;
    }
  }

  return sendJson(reply, 200, {
    items,
    stats,
  });
}

// handleAdminGrantSubscription gives an account Pro access for N months.
async function handleAdminGrantSubscription(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const body = decodeGrantBody(req);
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a JSON body with userId and months.");
  }
  const userId = body.userId.trim();
  if (!uuidPattern.test(userId)) {
    return sendError(reply, 400, "invalid_user", "Choose an account to grant access.");
  }
  if (body.months < 1 || body.months > 24) {
    return sendError(reply, 422, "invalid_months", "Grant between 1 and 24 months.");
  }

  let user;
  try {
    user = await grantSubscription(userId, body.months);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "Account not found.");
    }
    return adminFail(reply, err);
  }
  return sendJson(reply, 200, { user });
}

// handleAdminRevokeSubscription returns an account to the free plan.
async function handleAdminRevokeSubscription(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid account identifier.");
  }

  let user;
  try {
    user = await revokeSubscription(id);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "Account not found.");
    }
    return adminFail(reply, err);
  }
  return sendJson(reply, 200, { user });
}

export function registerSubscriptionsRoutes(app: FastifyInstance, api: Api): void {
  void api;
  app.get("/api/admin/subscriptions", { preHandler: requireAdmin }, async (_req, reply) =>
    handleAdminSubscriptions(reply),
  );
  app.post(
    "/api/admin/subscriptions",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminGrantSubscription(req, reply),
  );
  app.delete(
    "/api/admin/subscriptions/:id",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminRevokeSubscription(req, reply),
  );
}
