// Admin lab/session routes, ported from api/internal/httpapi/admin.go.
// requireAdmin, requireMaintenance, tokenMatches and bearerToken live in
// ../http.ts.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import {
  fail,
  headerValue,
  pathParam,
  requireAdmin,
  sendError,
  sendJson,
  slugPattern,
  userFrom,
  validDiffs,
  validOS,
  validTypes,
} from "../http.js";
import {
  adminCreateLab,
  adminDeleteLab,
  adminLabs,
  adminOverview,
  adminTracks,
  adminUpdateLab,
  hashFlag,
} from "../store/admin.js";
import type { AdminLabInput } from "../models.js";

// adminLabPayload is the JSON shape the admin portal posts. Flag is plaintext
// on the wire (over TLS in production) and is hashed before it reaches the
// database; the hash is never returned to the client.
export interface adminLabPayload {
  slug: string;
  title: string;
  tagline: string;
  description: string;
  narrative: string;
  objective: string;
  thumbnail: string;
  labType: string;
  difficulty: string;
  os: string;
  category: string;
  points: number;
  rating: number;
  badge: string;
  releaseDate: string;
  releaseAt: string;
  accessTier: string;
  featured: boolean;
  isActive: boolean;
  isDemo: boolean;
  publicOpen: boolean;

  downloadUrl: string;
  downloadFormat: string;
  downloadSizeMb: number;
  downloadSha256: string;
  downloadKey: string;

  hostedUrl: string;
  hostedProvider: string;

  flag: string;
  userFlag: string;
  rootFlag: string;
  hints: string[];
  tracks: string[];
}

export const uuidPattern =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const adminMaxHints = 12;
const adminMaxTracks = 24;

// payloadKeyPattern mirrors the keys minted by handleAdminPresignUpload:
// payloads/<lab-slug>/<unix-millis>-<safe-filename>.
export const payloadKeyPattern =
  /^payloads\/[a-z0-9][a-z0-9-]{1,80}\/[0-9]{10,16}-[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

function byteLen(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

// bodyTooLarge mirrors http.MaxBytesReader's limit check using the request's
// Content-Length header.
export function bodyTooLarge(req: FastifyRequest, limit: number): boolean {
  const raw = headerValue(req, "content-length").trim();
  if (raw === "") return false;
  const n = Number(raw);
  return Number.isFinite(n) && n > limit;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ADMIN_FIELD_KINDS: Record<string, "string" | "int" | "float" | "bool" | "strings"> = {
  slug: "string",
  title: "string",
  tagline: "string",
  description: "string",
  narrative: "string",
  objective: "string",
  thumbnail: "string",
  labType: "string",
  difficulty: "string",
  os: "string",
  category: "string",
  points: "int",
  rating: "float",
  badge: "string",
  releaseDate: "string",
  releaseAt: "string",
  accessTier: "string",
  featured: "bool",
  isActive: "bool",
  isDemo: "bool",
  publicOpen: "bool",
  downloadUrl: "string",
  downloadFormat: "string",
  downloadSizeMb: "int",
  downloadSha256: "string",
  downloadKey: "string",
  hostedUrl: "string",
  hostedProvider: "string",
  flag: "string",
  userFlag: "string",
  rootFlag: "string",
  hints: "strings",
  tracks: "strings",
};

function emptyAdminPayload(): adminLabPayload {
  return {
    slug: "",
    title: "",
    tagline: "",
    description: "",
    narrative: "",
    objective: "",
    thumbnail: "",
    labType: "",
    difficulty: "",
    os: "",
    category: "",
    points: 0,
    rating: 0,
    badge: "",
    releaseDate: "",
    releaseAt: "",
    accessTier: "",
    featured: false,
    isActive: false,
    isDemo: false,
    publicOpen: false,
    downloadUrl: "",
    downloadFormat: "",
    downloadSizeMb: 0,
    downloadSha256: "",
    downloadKey: "",
    hostedUrl: "",
    hostedProvider: "",
    flag: "",
    userFlag: "",
    rootFlag: "",
    hints: [],
    tracks: [],
  };
}

// decodeAdminPayload mirrors Go's json.Decoder with DisallowUnknownFields.
// Fastify has already parsed the JSON body, so the payload is validated here.
export function decodeAdminPayload(req: FastifyRequest): adminLabPayload | null {
  if (bodyTooLarge(req, 128 * 1024)) return null;
  const raw: unknown = req.body;
  // Go decodes JSON null into the zero-value struct without an error.
  if (raw === null) return emptyAdminPayload();
  if (!isPlainObject(raw)) return null;

  const out = emptyAdminPayload() as unknown as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    const kind = ADMIN_FIELD_KINDS[key];
    if (!kind) return null;
    const value = raw[key];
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
      case "float":
        if (typeof value !== "number" || !Number.isFinite(value)) return null;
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
  return out as unknown as adminLabPayload;
}

// --------------------------------------------------------------------------
// date helpers

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  }
  const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1];
}

function validDateParts(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

function utcDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
): Date {
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  dt.setUTCHours(hour, minute, second, ms);
  return dt;
}

function formatDateUTC(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateOnly(raw: string): Date | null {
  const m = DATE_ONLY_RE.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!validDateParts(year, month, day)) return null;
  return utcDate(year, month, day);
}

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

function parseRFC3339(raw: string): Date | null {
  const m = RFC3339_RE.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (!validDateParts(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const frac = m[7] ?? "";
  const ms = frac === "" ? 0 : Number(frac.slice(0, 3).padEnd(3, "0"));
  const zone = m[8];
  let offsetMin = 0;
  if (zone !== "Z") {
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(4, 6));
    if (oh > 23 || om > 59) return null;
    offsetMin = (zone[0] === "-" ? -1 : 1) * (oh * 60 + om);
  }
  const dt = utcDate(year, month, day, hour, minute, second, ms);
  return new Date(dt.getTime() - offsetMin * 60000);
}

const NAIVE_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

function parseNaiveDateTime(raw: string): Date | null {
  const m = NAIVE_DATETIME_RE.exec(raw);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (!validDateParts(year, month, day)) return null;
  if (hour > 23 || minute > 59) return null;
  return utcDate(year, month, day, hour, minute);
}

// --------------------------------------------------------------------------
// payload validation

export interface BuildAdminResult {
  input: AdminLabInput;
  msg: string;
}

// buildAdminInput validates and normalises a payload. It returns a human
// readable message on failure.
export function buildAdminInput(
  payload: adminLabPayload,
  isCreate: boolean,
): BuildAdminResult {
  const p: adminLabPayload = {
    ...payload,
    hints: [...payload.hints],
    tracks: [...payload.tracks],
  };

  p.slug = p.slug.trim().toLowerCase();
  p.title = p.title.trim();
  p.tagline = p.tagline.trim();
  p.description = p.description.trim();
  p.narrative = p.narrative.trim();
  p.objective = p.objective.trim();
  p.thumbnail = p.thumbnail.trim();
  p.labType = p.labType.trim().toLowerCase();
  p.difficulty = p.difficulty.trim().toLowerCase();
  p.os = p.os.trim().toLowerCase();
  p.category = p.category.trim();
  p.badge = p.badge.trim();
  p.releaseDate = p.releaseDate.trim();
  p.releaseAt = p.releaseAt.trim();
  p.accessTier = p.accessTier.trim().toLowerCase();
  p.downloadUrl = p.downloadUrl.trim();
  p.downloadFormat = p.downloadFormat.trim();
  p.downloadSha256 = p.downloadSha256.trim().toLowerCase();
  p.downloadKey = p.downloadKey.trim();
  p.hostedUrl = p.hostedUrl.trim();
  p.hostedProvider = p.hostedProvider.trim();
  p.flag = p.flag.trim();

  let msg = "";
  if (!slugPattern.test(p.slug)) {
    msg =
      "Slug must be 2–81 lowercase letters, digits or hyphens and start with a letter or digit.";
  } else if (p.title === "") {
    msg = "Title is required.";
  } else if (byteLen(p.title) > 140) {
    msg = "Title must be 140 characters or fewer.";
  } else if (byteLen(p.tagline) > 240) {
    msg = "Tagline must be 240 characters or fewer.";
  } else if (byteLen(p.description) > 20000) {
    msg = "Description is too long.";
  } else if (byteLen(p.narrative) > 4000) {
    msg = "Narrative must be 4000 characters or fewer.";
  } else if (byteLen(p.objective) > 800) {
    msg = "Objective must be 800 characters or fewer.";
  } else if (byteLen(p.thumbnail) > 2048) {
    msg = "Icon URL must be 2048 characters or fewer.";
  } else if (p.thumbnail !== "" && !isThumbnailURL(p.thumbnail)) {
    msg = "Icon must be an http(s) URL or a site path starting with /.";
  } else if (!validTypes.has(p.labType)) {
    msg = "Delivery must be download, hosted or challenge.";
  } else if (!validDiffs.has(p.difficulty)) {
    msg = "Choose a valid difficulty.";
  } else if (!validOS.has(p.os)) {
    msg = "Choose a valid platform.";
  } else if (byteLen(p.category) > 80) {
    msg = "Category must be 80 characters or fewer.";
  } else if (p.points < 0 || p.points > 100000) {
    msg = "Points must be between 0 and 100000.";
  } else if (p.rating < 0 || p.rating > 5) {
    msg = "Rating must be between 0 and 5.";
  } else if (byteLen(p.badge) > 40) {
    msg = "Badge must be 40 characters or fewer.";
  } else if (p.accessTier !== "" && p.accessTier !== "free" && p.accessTier !== "premium") {
    msg = "Access must be free or premium.";
  } else if (p.downloadSizeMb < 0 || p.downloadSizeMb > 1048576) {
    msg = "Download size is out of range.";
  } else if (byteLen(p.downloadSha256) > 128) {
    msg = "Checksum is too long.";
  } else if (p.downloadKey !== "" && !payloadKeyPattern.test(p.downloadKey)) {
    msg = "The uploaded payload reference is invalid. Upload the file again.";
  } else if (p.downloadKey !== "" && p.downloadUrl !== "") {
    msg = "Choose either an uploaded payload or an external download URL, not both.";
  } else if (p.flag !== "" && byteLen(p.flag) > 200) {
    msg = "Flag must be 200 characters or fewer.";
  } else if (p.userFlag !== "" && byteLen(p.userFlag) > 200) {
    msg = "User flag must be 200 characters or fewer.";
  } else if (p.rootFlag !== "" && byteLen(p.rootFlag) > 200) {
    msg = "Root flag must be 200 characters or fewer.";
  }
  if (msg !== "") return { input: {} as AdminLabInput, msg };

  if (p.accessTier === "") {
    p.accessTier = "free";
  }

  if (p.releaseDate === "") {
    p.releaseDate = formatDateUTC(new Date());
  }
  const parsedReleaseDate = parseDateOnly(p.releaseDate);
  if (!parsedReleaseDate) {
    return {
      input: {} as AdminLabInput,
      msg: "Release date must use the YYYY-MM-DD format.",
    };
  }

  // releaseAt is the authoritative timestamp: paid subscribers get access
  // from this moment, free accounts after the seven-day early window. Accept
  // RFC3339 from the browser and a naive YYYY-MM-DDTHH:MM as a fallback.
  let releaseAt: Date;
  if (p.releaseAt !== "") {
    let parsed = parseRFC3339(p.releaseAt);
    if (!parsed) parsed = parseNaiveDateTime(p.releaseAt);
    if (!parsed) {
      return {
        input: {} as AdminLabInput,
        msg: "Release time must be an RFC3339 timestamp.",
      };
    }
    releaseAt = parsed;
  } else {
    releaseAt = parsedReleaseDate;
  }
  p.releaseDate = formatDateUTC(releaseAt);

  // category was free text historically; the standard fixes it to four
  // canonical domains so the catalog filters stay meaningful.
  switch (p.category.toLowerCase()) {
    case "":
      p.category = "Web";
      break;
    case "web":
      p.category = "Web";
      break;
    case "network":
      p.category = "Network";
      break;
    case "linux":
      p.category = "Linux";
      break;
    case "windows":
      p.category = "Windows";
      break;
    default:
      return {
        input: {} as AdminLabInput,
        msg: "Category must be Web, Network, Linux or Windows.",
      };
  }

  switch (p.labType) {
    case "download":
      if (p.downloadFormat === "") {
        return {
          input: {} as AdminLabInput,
          msg: "Download format is required (for example OVA or Docker Compose).",
        };
      }
      if (isCreate && (p.userFlag === "" || p.rootFlag === "")) {
        return {
          input: {} as AdminLabInput,
          msg: "Download labs need both a user flag and a root flag.",
        };
      }
      p.hostedUrl = "";
      p.hostedProvider = "";
      p.flag = "";
      break;
    case "hosted":
      // fly and northflank are session runtimes: the API builds a container
      // per operator, so there is no fixed launch URL and no static flags.
      if (!sessionHosted(p.labType, p.hostedProvider) && !isHTTPURL(p.hostedUrl)) {
        return {
          input: {} as AdminLabInput,
          msg: "Hosted labs need an http(s) launch URL unless the provider is fly or northflank.",
        };
      }
      if (
        isCreate &&
        !sessionHosted(p.labType, p.hostedProvider) &&
        (p.userFlag === "" || p.rootFlag === "")
      ) {
        return {
          input: {} as AdminLabInput,
          msg: "Hosted labs need both a user flag and a root flag.",
        };
      }
      p.downloadUrl = "";
      p.downloadFormat = "";
      p.downloadSizeMb = 0;
      p.downloadSha256 = "";
      p.downloadKey = "";
      p.flag = "";
      break;
    case "challenge":
      if (isCreate && p.flag === "") {
        return {
          input: {} as AdminLabInput,
          msg: "A challenge needs a flag on creation.",
        };
      }
      p.downloadUrl = "";
      p.downloadFormat = "";
      p.downloadSizeMb = 0;
      p.downloadSha256 = "";
      p.downloadKey = "";
      p.hostedUrl = "";
      p.hostedProvider = "";
      p.userFlag = "";
      p.rootFlag = "";
      break;
  }

  const hints: string[] = [];
  for (const rawHint of p.hints) {
    const hint = rawHint.trim();
    if (hint === "") continue;
    if (byteLen(hint) > 600) {
      return {
        input: {} as AdminLabInput,
        msg: "Each hint must be 600 characters or fewer.",
      };
    }
    hints.push(hint);
  }
  if (hints.length > adminMaxHints) {
    return { input: {} as AdminLabInput, msg: "A lab can carry at most 12 hints." };
  }

  const tracks: string[] = [];
  const seen = new Set<string>();
  for (const rawSlug of p.tracks) {
    const trackSlug = rawSlug.trim();
    if (trackSlug === "" || seen.has(trackSlug)) continue;
    if (!slugPattern.test(trackSlug)) {
      return { input: {} as AdminLabInput, msg: "Invalid track slug." };
    }
    seen.add(trackSlug);
    tracks.push(trackSlug);
  }
  if (tracks.length > adminMaxTracks) {
    return {
      input: {} as AdminLabInput,
      msg: "A lab can belong to at most 24 tracks.",
    };
  }

  const input: AdminLabInput = {
    slug: p.slug,
    title: p.title,
    tagline: p.tagline,
    description: p.description,
    narrative: p.narrative,
    objective: p.objective,
    thumbnail: p.thumbnail,
    labType: p.labType,
    difficulty: p.difficulty,
    os: p.os,
    category: p.category,
    points: p.points,
    rating: p.rating,
    badge: p.badge,
    releaseDate: p.releaseDate,
    releaseAt,
    accessTier: p.accessTier,
    featured: p.featured,
    isActive: p.isActive,
    isDemo: p.isDemo,
    publicOpen: p.publicOpen,
    downloadUrl: p.downloadUrl,
    downloadFormat: p.downloadFormat,
    downloadSizeMb: p.downloadSizeMb,
    downloadSha256: p.downloadSha256,
    downloadKey: p.downloadKey,
    hostedUrl: p.hostedUrl,
    hostedProvider: p.hostedProvider,
    flagHash: "",
    userFlagHash: "",
    rootFlagHash: "",
    hints,
    tracks,
  };
  if (p.flag !== "") {
    input.flagHash = hashFlag(p.flag);
  }
  if (p.userFlag !== "") {
    input.userFlagHash = hashFlag(p.userFlag);
  }
  if (p.rootFlag !== "") {
    input.rootFlagHash = hashFlag(p.rootFlag);
  }
  return { input, msg: "" };
}

export function isHTTPURL(raw: string): boolean {
  return raw.startsWith("https://") || raw.startsWith("http://");
}

// sessionHosted reports whether a hosted lab is served by the session
// orchestrator rather than a fixed external URL.
export function sessionHosted(labType: string, provider: string): boolean {
  return labType === "hosted" && (provider === "fly" || provider === "northflank");
}

// isThumbnailURL accepts an absolute http(s) image link or a site-relative
// path such as /assets/img/bone-vault.webp. Protocol-relative //host and
// traversal paths are rejected.
export function isThumbnailURL(raw: string): boolean {
  if (isHTTPURL(raw)) {
    return true;
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) {
    return false;
  }
  return !raw.includes("..");
}

export function adminFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "Lab not found.");
  }
  if (isStoreError(err, E.slugTaken)) {
    return sendError(
      reply,
      409,
      "slug_taken",
      "That slug is already in use. Pick another.",
    );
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

// --------------------------------------------------------------------------
// handlers

function handleAdminSession(api: Api, req: FastifyRequest, reply: FastifyReply): FastifyReply {
  const payload: Record<string, unknown> = {
    ok: true,
    version: api.cfg.version,
    environment: api.cfg.environment,
    mode: "token",
  };
  const user = userFrom(req);
  if (user) {
    payload["mode"] = "account";
    payload["user"] = user;
  }
  return sendJson(reply, 200, payload);
}

async function handleAdminLabs(reply: FastifyReply): Promise<FastifyReply> {
  let labs;
  let tracks;
  let overview;
  try {
    labs = await adminLabs();
  } catch (err) {
    return adminFail(reply, err);
  }
  try {
    tracks = await adminTracks();
  } catch (err) {
    return adminFail(reply, err);
  }
  try {
    overview = await adminOverview();
  } catch (err) {
    return adminFail(reply, err);
  }

  return sendJson(reply, 200, {
    items: labs,
    tracks,
    overview,
  });
}

async function handleAdminCreateLab(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const payload = decodeAdminPayload(req);
  if (!payload) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }
  const { input, msg } = buildAdminInput(payload, true);
  if (msg !== "") {
    return sendError(reply, 422, "invalid_lab", msg);
  }

  let lab;
  try {
    lab = await adminCreateLab(input);
  } catch (err) {
    return adminFail(reply, err);
  }
  return sendJson(reply, 201, lab);
}

async function handleAdminUpdateLab(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid lab identifier.");
  }

  const payload = decodeAdminPayload(req);
  if (!payload) {
    return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
  }
  const { input, msg } = buildAdminInput(payload, false);
  if (msg !== "") {
    return sendError(reply, 422, "invalid_lab", msg);
  }

  let lab;
  try {
    lab = await adminUpdateLab(id, input);
  } catch (err) {
    return adminFail(reply, err);
  }
  return sendJson(reply, 200, lab);
}

async function handleAdminDeleteLab(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const id = pathParam(req, "id").trim();
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid lab identifier.");
  }

  try {
    await adminDeleteLab(id);
  } catch (err) {
    return adminFail(reply, err);
  }
  return sendJson(reply, 200, { deleted: true });
}

export function registerAdminRoutes(app: FastifyInstance, api: Api): void {
  app.get(
    "/api/admin/session",
    { preHandler: requireAdmin },
    async (req, reply) => handleAdminSession(api, req, reply),
  );
  app.get("/api/admin/labs", { preHandler: requireAdmin }, async (_req, reply) =>
    handleAdminLabs(reply),
  );
  app.post("/api/admin/labs", { preHandler: requireAdmin }, async (req, reply) =>
    handleAdminCreateLab(req, reply),
  );
  app.put("/api/admin/labs/:id", { preHandler: requireAdmin }, async (req, reply) =>
    handleAdminUpdateLab(req, reply),
  );
  app.delete("/api/admin/labs/:id", { preHandler: requireAdmin }, async (req, reply) =>
    handleAdminDeleteLab(req, reply),
  );
}
