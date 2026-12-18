// Ported from api/internal/httpapi/paths.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import {
  clientID,
  fail,
  pathParam,
  requireAdmin,
  sendError,
  sendJson,
  slugPattern,
} from "../http.js";
import { retrySeconds } from "../limiter.js";
import { isStoreError, E } from "../errors.js";
import type {
  AdminCollectionInput,
  RecommendedSlideInput,
} from "../models.js";
import {
  TRACK_COLLECTION,
  PATH_COLLECTION,
  adminCollections,
  adminCreateCollection,
  adminUpdateCollection,
  adminDeleteCollection,
  recommendedSlides,
  labSlugExists,
  createRecommendedSlide,
  updateRecommendedSlide,
  deleteRecommendedSlide,
  type CollectionKind,
} from "../store/paths-admin.js";
import {
  toggleCollectionLike,
  toggleCollectionEnrollment,
} from "../store/collections-social.js";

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

function readInt(obj: JsonObject, key: string): number {
  const v = obj[key];
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new PayloadError(key);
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

function readStringArray(obj: JsonObject, key: string): string[] {
  const v = obj[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((item) => typeof item !== "string")) {
    throw new PayloadError(key);
  }
  return v as string[];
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

function adminFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "Lab not found.");
  }
  if (isStoreError(err, E.slugTaken)) {
    return sendError(reply, 409, "slug_taken", "That slug is already in use. Pick another.");
  }
  if (isStoreError(err, E.flagRequired)) {
    return sendError(
      reply,
      422,
      "flag_required",
      "A challenge must have a flag. Enter one to continue.",
    );
  }
  if (isStoreError(err, E.flagsRequired)) {
    return sendError(
      reply,
      422,
      "flags_required",
      "Hosted and download labs need both a user flag and a root flag.",
    );
  }
  if (isStoreError(err, E.invalidTrack)) {
    return sendError(
      reply,
      422,
      "invalid_track",
      "One of the selected tracks no longer exists.",
    );
  }
  return fail(reply, err);
}

function collectionFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "That collection no longer exists.");
  }
  if (isStoreError(err, E.invalidCollectionLab)) {
    return sendError(
      reply,
      422,
      "invalid_lab",
      "One of the selected labs no longer exists.",
    );
  }
  return adminFail(reply, err);
}

interface CollectionPayload {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  difficulty: string;
  image: string;
  icon: string;
  accent: string;
  sortOrder: number;
  labIds: string[];
}

interface RecommendedPayload {
  position?: number;
  labSlug: string;
  eyebrow: string;
  title: string;
  body: string;
  imageUrl: string;
  imageAlt: string;
  ctaLabel: string;
  isActive?: boolean;
}

const COLLECTION_KEYS = [
  "slug",
  "title",
  "tagline",
  "description",
  "difficulty",
  "image",
  "icon",
  "accent",
  "sortOrder",
  "labIds",
];

const RECOMMENDED_KEYS = [
  "position",
  "labSlug",
  "eyebrow",
  "title",
  "body",
  "imageUrl",
  "imageAlt",
  "ctaLabel",
  "isActive",
];

function decodeCollectionPayload(body: unknown): CollectionPayload | null {
  const obj = parseObject(body, COLLECTION_KEYS);
  if (!obj) return null;
  try {
    return {
      slug: readString(obj, "slug"),
      title: readString(obj, "title"),
      tagline: readString(obj, "tagline"),
      description: readString(obj, "description"),
      difficulty: readString(obj, "difficulty"),
      image: readString(obj, "image"),
      icon: readString(obj, "icon"),
      accent: readString(obj, "accent"),
      sortOrder: readInt(obj, "sortOrder"),
      labIds: readStringArray(obj, "labIds"),
    };
  } catch (err) {
    if (err instanceof PayloadError) return null;
    throw err;
  }
}

function decodeRecommendedPayload(body: unknown): RecommendedPayload | null {
  const obj = parseObject(body, RECOMMENDED_KEYS);
  if (!obj) return null;
  try {
    return {
      position: readOptInt(obj, "position"),
      labSlug: readString(obj, "labSlug"),
      eyebrow: readString(obj, "eyebrow"),
      title: readString(obj, "title"),
      body: readString(obj, "body"),
      imageUrl: readString(obj, "imageUrl"),
      imageAlt: readString(obj, "imageAlt"),
      ctaLabel: readString(obj, "ctaLabel"),
      isActive: readOptBool(obj, "isActive"),
    };
  } catch (err) {
    if (err instanceof PayloadError) return null;
    throw err;
  }
}

function buildCollectionInput(
  p: CollectionPayload,
  defaultIcon: string,
): AdminCollectionInput | string {
  const slug = p.slug.trim().toLowerCase();
  const title = p.title.trim();
  const tagline = p.tagline.trim();
  const description = p.description.trim();
  const difficulty = p.difficulty.trim().toLowerCase();
  const image = p.image.trim();
  let icon = p.icon.trim();
  let accent = p.accent.trim().toLowerCase();
  if (icon === "") icon = defaultIcon;
  if (accent === "") accent = "blood";

  if (!slugPattern.test(slug)) {
    return "Slug must be lowercase letters, numbers and dashes.";
  }
  if (title === "") {
    return "A title is required.";
  }
  if (byteLen(title) > 120) {
    return "Titles are limited to 120 characters.";
  }
  if (byteLen(tagline) > 200) {
    return "Taglines are limited to 200 characters.";
  }
  if (byteLen(description) > 2000) {
    return "Descriptions are limited to 2000 characters.";
  }
  if (difficulty !== "easy" && difficulty !== "medium" && difficulty !== "hard") {
    return "Difficulty must be easy, medium or hard.";
  }
  if (byteLen(image) > 2048) {
    return "The image URL is too long.";
  }
  if (image !== "" && !isThumbnailURL(image)) {
    return "Image must be an http(s) URL or a site path starting with /.";
  }
  if (byteLen(icon) > 40) {
    return "Icon names are limited to 40 characters.";
  }
  if (accent !== "blood" && accent !== "amber" && accent !== "bone") {
    return "Accent must be blood, amber or bone.";
  }
  if (p.sortOrder < 0 || p.sortOrder > 10000) {
    return "Order must be between 0 and 10000.";
  }
  if (p.labIds.length > 60) {
    return "A collection can hold at most 60 labs.";
  }
  for (const labID of p.labIds) {
    if (!uuidPattern.test(labID.trim())) {
      return "One of the selected lab identifiers is invalid.";
    }
  }

  return {
    slug,
    title,
    tagline,
    description,
    difficulty,
    image,
    icon,
    accent,
    sortOrder: p.sortOrder,
    labIds: p.labIds,
  };
}

function buildRecommendedInput(p: RecommendedPayload): RecommendedSlideInput | string {
  const labSlug = p.labSlug.trim().toLowerCase();
  const eyebrow = p.eyebrow.trim();
  const title = p.title.trim();
  const body = p.body.trim();
  const imageUrl = p.imageUrl.trim();
  const imageAlt = p.imageAlt.trim();
  const ctaLabel = p.ctaLabel.trim();
  const position = p.position;

  if (title === "") {
    return "A slide needs a title.";
  }
  if (byteLen(title) > 120) {
    return "Titles are limited to 120 characters.";
  }
  if (byteLen(body) > 400) {
    return "Slide copy is limited to 400 characters.";
  }
  if (byteLen(eyebrow) > 60) {
    return "The eyebrow is limited to 60 characters.";
  }
  if (byteLen(imageUrl) > 2048) {
    return "The image URL is too long.";
  }
  if (imageUrl !== "" && !isThumbnailURL(imageUrl)) {
    return "Image must be an http(s) URL or a site path starting with /.";
  }
  if (byteLen(imageAlt) > 200) {
    return "Alt text is limited to 200 characters.";
  }
  if (byteLen(ctaLabel) > 40) {
    return "The button label is limited to 40 characters.";
  }
  if (labSlug !== "" && !slugPattern.test(labSlug)) {
    return "The lab slug must be lowercase letters, numbers and dashes.";
  }
  if (position !== undefined && (position < 0 || position > 10000)) {
    return "Order must be between 0 and 10000.";
  }

  const active = p.isActive === undefined ? true : p.isActive;

  return {
    position,
    labSlug,
    eyebrow,
    title,
    body,
    imageUrl,
    imageAlt,
    ctaLabel,
    isActive: active,
  };
}

async function checkSlideLab(slug: string): Promise<string> {
  if (slug === "") return "";
  let exists: boolean;
  try {
    exists = await labSlugExists(slug);
  } catch {
    return "The lab link could not be checked. Try again.";
  }
  if (!exists) return "That lab slug is not in the catalog.";
  return "";
}

async function handleLike(
  api: Api,
  req: FastifyRequest,
  reply: FastifyReply,
  kind: CollectionKind,
): Promise<FastifyReply> {
  const client = clientID(req);
  if (client === "") {
    return sendError(
      reply,
      401,
      "unauthorized",
      "Enable browser storage or sign in to like a module.",
    );
  }
  const slug = pathParam(req, "slug").trim();
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid collection slug.");
  }
  const limit = api.limiter.allow("like:" + client, 120, 60 * 60 * 1000);
  if (!limit.allowed) {
    reply.header("Retry-After", retrySeconds(limit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many reactions. Try again later.",
    );
  }

  try {
    const result = await toggleCollectionLike(kind, slug, client);
    return sendJson(reply, 200, { likes: result.likes, liked: result.liked });
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "That collection no longer exists.");
    }
    return fail(reply, err);
  }
}

async function handleEnroll(
  api: Api,
  req: FastifyRequest,
  reply: FastifyReply,
  kind: CollectionKind,
): Promise<FastifyReply> {
  const client = clientID(req);
  if (client === "") {
    return sendError(
      reply,
      401,
      "unauthorized",
      "Enable browser storage or sign in to enroll in a module.",
    );
  }
  const slug = pathParam(req, "slug").trim();
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid collection slug.");
  }
  const limit = api.limiter.allow("enroll:" + client, 60, 60 * 60 * 1000);
  if (!limit.allowed) {
    reply.header("Retry-After", retrySeconds(limit.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "Too many enrollment changes. Try again later.",
    );
  }

  try {
    const enrolled = await toggleCollectionEnrollment(kind, slug, client);
    return sendJson(reply, 200, { enrolled });
  } catch (err) {
    if (isStoreError(err, E.notFound)) {
      return sendError(reply, 404, "not_found", "That collection no longer exists.");
    }
    return fail(reply, err);
  }
}

async function handleCreateCollection(
  req: FastifyRequest,
  reply: FastifyReply,
  kind: CollectionKind,
  defaultIcon: string,
): Promise<FastifyReply> {
  const payload = decodeCollectionPayload(req.body);
  if (!payload) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }
  const built = buildCollectionInput(payload, defaultIcon);
  if (typeof built === "string") {
    return sendError(reply, 422, "invalid_collection", built);
  }

  try {
    const item = await adminCreateCollection(kind, built);
    return sendJson(reply, 201, item);
  } catch (err) {
    return collectionFail(reply, err);
  }
}

async function handleUpdateCollection(
  req: FastifyRequest,
  reply: FastifyReply,
  kind: CollectionKind,
  defaultIcon: string,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid identifier.");
  }
  const payload = decodeCollectionPayload(req.body);
  if (!payload) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }
  const built = buildCollectionInput(payload, defaultIcon);
  if (typeof built === "string") {
    return sendError(reply, 422, "invalid_collection", built);
  }

  try {
    const item = await adminUpdateCollection(kind, id, built);
    return sendJson(reply, 200, item);
  } catch (err) {
    return collectionFail(reply, err);
  }
}

async function handleDeleteCollection(
  req: FastifyRequest,
  reply: FastifyReply,
  kind: CollectionKind,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid identifier.");
  }

  try {
    await adminDeleteCollection(kind, id);
    return sendJson(reply, 200, { deleted: true });
  } catch (err) {
    return collectionFail(reply, err);
  }
}

async function handleCreateRecommended(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const payload = decodeRecommendedPayload(req.body);
  if (!payload) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }
  const built = buildRecommendedInput(payload);
  if (typeof built === "string") {
    return sendError(reply, 422, "invalid_slide", built);
  }
  const msg = await checkSlideLab(built.labSlug);
  if (msg !== "") {
    return sendError(reply, 422, "invalid_lab", msg);
  }

  try {
    const slide = await createRecommendedSlide(built);
    return sendJson(reply, 201, slide);
  } catch (err) {
    return adminFail(reply, err);
  }
}

async function handleUpdateRecommended(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid slide identifier.");
  }
  const payload = decodeRecommendedPayload(req.body);
  if (!payload) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }
  const built = buildRecommendedInput(payload);
  if (typeof built === "string") {
    return sendError(reply, 422, "invalid_slide", built);
  }
  const msg = await checkSlideLab(built.labSlug);
  if (msg !== "") {
    return sendError(reply, 422, "invalid_lab", msg);
  }

  try {
    const slide = await updateRecommendedSlide(id, built);
    return sendJson(reply, 200, slide);
  } catch (err) {
    return adminFail(reply, err);
  }
}

async function handleDeleteRecommended(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid slide identifier.");
  }

  try {
    await deleteRecommendedSlide(id);
    return sendJson(reply, 200, { deleted: true });
  } catch (err) {
    return adminFail(reply, err);
  }
}

export function registerPathsRoutes(app: FastifyInstance, api: Api): void {
  /* ------------------------------------------------------------- public slider */

  // handleRecommended is the dashboard carousel. Only active slides whose lab is
  // still in the catalog are returned.
  app.get("/api/recommended", async (_req, reply) => {
    try {
      const slides = await recommendedSlides(false);
      return sendJson(reply, 200, { items: slides, total: slides.length });
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ------------------------------------------------- public reactions */

  // Likes and enrollment are collection reactions, so tracks and paths share the
  // same handlers with the kind fixed by the route.
  app.post("/api/tracks/:slug/like", (req, reply) =>
    handleLike(api, req, reply, TRACK_COLLECTION),
  );
  app.post("/api/paths/:slug/like", (req, reply) =>
    handleLike(api, req, reply, PATH_COLLECTION),
  );
  app.post("/api/tracks/:slug/enroll", (req, reply) =>
    handleEnroll(api, req, reply, TRACK_COLLECTION),
  );
  app.post("/api/paths/:slug/enroll", (req, reply) =>
    handleEnroll(api, req, reply, PATH_COLLECTION),
  );

  /* ------------------------------------------------------------ admin: tracks */

  app.get(
    "/api/admin/tracks",
    { preHandler: requireAdmin },
    async (_req, reply) => {
      try {
        const items = await adminCollections(TRACK_COLLECTION);
        return sendJson(reply, 200, { items, total: items.length });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );
  app.post(
    "/api/admin/tracks",
    { preHandler: requireAdmin },
    (req, reply) => handleCreateCollection(req, reply, TRACK_COLLECTION, "layers"),
  );
  app.put(
    "/api/admin/tracks/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleUpdateCollection(req, reply, TRACK_COLLECTION, "layers"),
  );
  app.delete(
    "/api/admin/tracks/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleDeleteCollection(req, reply, TRACK_COLLECTION),
  );

  /* ------------------------------------------------------------- admin: paths */

  app.get(
    "/api/admin/paths",
    { preHandler: requireAdmin },
    async (_req, reply) => {
      try {
        const items = await adminCollections(PATH_COLLECTION);
        return sendJson(reply, 200, { items, total: items.length });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );
  app.post(
    "/api/admin/paths",
    { preHandler: requireAdmin },
    (req, reply) => handleCreateCollection(req, reply, PATH_COLLECTION, "route"),
  );
  app.put(
    "/api/admin/paths/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleUpdateCollection(req, reply, PATH_COLLECTION, "route"),
  );
  app.delete(
    "/api/admin/paths/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleDeleteCollection(req, reply, PATH_COLLECTION),
  );

  /* ------------------------------------------------------ admin: slider slides */

  app.get(
    "/api/admin/recommended",
    { preHandler: requireAdmin },
    async (_req, reply) => {
      try {
        const slides = await recommendedSlides(true);
        return sendJson(reply, 200, { items: slides, total: slides.length });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );
  app.post(
    "/api/admin/recommended",
    { preHandler: requireAdmin },
    (req, reply) => handleCreateRecommended(req, reply),
  );
  app.put(
    "/api/admin/recommended/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleUpdateRecommended(req, reply),
  );
  app.delete(
    "/api/admin/recommended/:id",
    { preHandler: requireAdmin },
    (req, reply) => handleDeleteRecommended(req, reply),
  );
}
