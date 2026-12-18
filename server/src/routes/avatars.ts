// Avatar routes, ported from api/internal/httpapi/avatars.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  fail,
  pathParam,
  requireAdmin,
  requireAuth,
  sendError,
  sendJson,
  slugPattern,
  userFrom,
} from "../http.js";
import {
  adminAvatars,
  adminCreateAvatar,
  adminDeleteAvatar,
  adminUpdateAvatar,
  avatars,
} from "../store/avatars.js";
import { setUserAvatar } from "../store/auth.js";
import type { AvatarInput } from "../models.js";
import { bodyTooLarge, isThumbnailURL, uuidPattern } from "./admin.js";

function byteLen(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// avatarPayload is the JSON shape posted by the admin avatar editor.
interface avatarPayload {
  slug: string;
  name: string;
  imageUrl: string;
  sortOrder: number;
  isActive: boolean;
}

// readAvatarPayload mirrors Go's readAvatarPayload: it decodes (without
// rejecting unknown fields) and validates the avatar payload.
function readAvatarPayload(req: FastifyRequest): { input: AvatarInput; msg: string } {
  const fail = (msg: string): { input: AvatarInput; msg: string } => ({
    input: { slug: "", name: "", imageUrl: "", sortOrder: 0, isActive: false },
    msg,
  });
  const decodeFail = () => fail("Could not read the avatar payload.");
  if (bodyTooLarge(req, 16 << 10)) return decodeFail();
  const body: unknown = req.body;

  let raw: Record<string, unknown>;
  if (body === null) {
    raw = {};
  } else if (isPlainObject(body)) {
    raw = body;
  } else {
    return decodeFail();
  }

  const p: avatarPayload = {
    slug: "",
    name: "",
    imageUrl: "",
    sortOrder: 0,
    isActive: false,
  };

  if (raw.slug !== undefined && raw.slug !== null) {
    if (typeof raw.slug !== "string") return decodeFail();
    p.slug = raw.slug;
  }
  if (raw.name !== undefined && raw.name !== null) {
    if (typeof raw.name !== "string") return decodeFail();
    p.name = raw.name;
  }
  if (raw.imageUrl !== undefined && raw.imageUrl !== null) {
    if (typeof raw.imageUrl !== "string") return decodeFail();
    p.imageUrl = raw.imageUrl;
  }
  if (raw.sortOrder !== undefined && raw.sortOrder !== null) {
    if (
      typeof raw.sortOrder !== "number" ||
      !Number.isInteger(raw.sortOrder) ||
      !Number.isSafeInteger(raw.sortOrder)
    ) {
      return decodeFail();
    }
    p.sortOrder = raw.sortOrder;
  }
  if (raw.isActive !== undefined && raw.isActive !== null) {
    if (typeof raw.isActive !== "boolean") return decodeFail();
    p.isActive = raw.isActive;
  }

  p.slug = p.slug.trim().toLowerCase();
  p.name = p.name.trim();
  p.imageUrl = p.imageUrl.trim();

  if (!slugPattern.test(p.slug)) {
    return fail("Slug must be lowercase letters, digits or dashes (2–81 characters).");
  }
  if (p.name === "") {
    return fail("Give the avatar a display name.");
  }
  if (byteLen(p.name) > 60) {
    return fail("Avatar names must be 60 characters or fewer.");
  }
  if (p.imageUrl === "") {
    return fail("An image URL is required.");
  }
  if (byteLen(p.imageUrl) > 500) {
    return fail("Image URLs must be 500 characters or fewer.");
  }
  if (!isThumbnailURL(p.imageUrl)) {
    return fail(
      "Use an http(s) image URL or a site-relative path such as /assets/img/avatars/split-skull.webp.",
    );
  }
  if (p.sortOrder < 0 || p.sortOrder > 1000) {
    return fail("Sort order must be between 0 and 1000.");
  }
  return {
    input: {
      slug: p.slug,
      name: p.name,
      imageUrl: p.imageUrl,
      sortOrder: p.sortOrder,
      isActive: p.isActive,
    },
    msg: "",
  };
}

// decodeAvatarBody mirrors Go's decodeAuthBody for the small avatarId struct:
// unknown fields and wrong types are rejected.
function decodeAvatarBody(req: FastifyRequest): { avatarId: string } | null {
  if (bodyTooLarge(req, 8 * 1024)) return null;
  const body: unknown = req.body;
  if (body === null) return { avatarId: "" };
  if (!isPlainObject(body)) return null;
  for (const key of Object.keys(body)) {
    if (key !== "avatarId") return null;
  }
  const value = body.avatarId;
  if (value === undefined || value === null) return { avatarId: "" };
  if (typeof value !== "string") return null;
  return { avatarId: value };
}

function avatarFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.avatarSlugTaken)) {
    return sendError(reply, 409, "slug_taken", "Another avatar already uses that slug.");
  }
  return fail(reply, err);
}

// --------------------------------------------------------------------------
// handlers

async function handleAvatarsList(reply: FastifyReply): Promise<FastifyReply> {
  let options;
  try {
    options = await avatars();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items: options });
}

// handleUpdateAvatar points the signed-in account at a library option. An
// empty avatarId clears the choice.
async function handleUpdateAvatar(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to continue.");
  }

  const body = decodeAvatarBody(req);
  if (!body) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON body.");
  }
  const avatarId = body.avatarId.trim();
  if (avatarId !== "" && !uuidPattern.test(avatarId)) {
    return sendError(reply, 400, "invalid_avatar", "That avatar id is not valid.");
  }

  let updated;
  try {
    updated = await setUserAvatar(user.id, avatarId);
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(
        reply,
        404,
        "avatar_not_found",
        "That avatar is no longer available. Pick another from the library.",
      );
    }
    return fail(reply, err);
  }
  return sendJson(reply, 200, { user: updated });
}

async function handleAdminAvatars(reply: FastifyReply): Promise<FastifyReply> {
  let options;
  try {
    options = await adminAvatars();
  } catch (err) {
    return fail(reply, err);
  }
  return sendJson(reply, 200, { items: options });
}

async function handleAdminCreateAvatar(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const { input, msg } = readAvatarPayload(req);
  if (msg !== "") {
    return sendError(reply, 422, "invalid_avatar", msg);
  }

  let option;
  try {
    option = await adminCreateAvatar(input);
  } catch (err) {
    return avatarFail(reply, err);
  }
  return sendJson(reply, 201, option);
}

async function handleAdminUpdateAvatar(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id");
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid avatar id.");
  }
  const { input, msg } = readAvatarPayload(req);
  if (msg !== "") {
    return sendError(reply, 422, "invalid_avatar", msg);
  }

  let option;
  try {
    option = await adminUpdateAvatar(id, input);
  } catch (err) {
    return avatarFail(reply, err);
  }
  return sendJson(reply, 200, option);
}

async function handleAdminDeleteAvatar(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id");
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid avatar id.");
  }

  try {
    await adminDeleteAvatar(id);
  } catch (err) {
    return avatarFail(reply, err);
  }
  return reply.code(204).send();
}

export function registerAvatarRoutes(app: FastifyInstance, api: Api): void {
  void api;
  app.get("/api/avatars", async (_req, reply) => handleAvatarsList(reply));
  app.patch(
    "/api/auth/profile/avatar",
    { preHandler: requireAuth },
    async (req, reply) => handleUpdateAvatar(req, reply),
  );
  app.get("/api/admin/avatars", { preHandler: requireAdmin }, async (_req, reply) =>
    handleAdminAvatars(reply),
  );
  app.post("/api/admin/avatars", { preHandler: requireAdmin }, async (req, reply) =>
    handleAdminCreateAvatar(req, reply),
  );
  app.put("/api/admin/avatars/:id", { preHandler: requireAdmin }, async (req, reply) =>
    handleAdminUpdateAvatar(req, reply),
  );
  app.delete("/api/admin/avatars/:id", { preHandler: requireAdmin }, async (req, reply) =>
    handleAdminDeleteAvatar(req, reply),
  );
}
