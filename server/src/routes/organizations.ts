// Ported from api/internal/httpapi/organizations.go.

import type { FastifyInstance, FastifyReply } from "fastify";
import type { Api } from "../api.js";
import {
  clientIP,
  fail,
  pathParam,
  requireAdmin,
  sendError,
  sendJson,
} from "../http.js";
import { retrySeconds } from "../limiter.js";
import { isStoreError, E } from "../errors.js";
import type {
  OrganizationInput,
  OrganizationApplicationInput,
} from "../models.js";
import {
  publicUniversities,
  adminOrganizations,
  adminCreateOrganization,
  adminUpdateOrganization,
  adminDeleteOrganization,
  organizationApplications,
  createOrganizationApplication,
  setOrganizationApplicationStatus,
  approveOrganizationApplication,
  deleteOrganizationApplication,
} from "../store/organizations.js";

// domainPattern accepts a lower-case host name with at least one dot. Seat
// attribution compares it to the part of a user's email after "@".
const domainPattern =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

// organizationSlugPattern mirrors the database check constraint exactly so a
// two-character or trailing-dash slug never reaches Postgres as a 500.
const organizationSlugPattern = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

const uuidPattern =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

type JsonObject = Record<string, unknown>;

class PayloadError extends Error {}

function parseObject(body: unknown, allowed?: readonly string[]): JsonObject | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const obj = body as JsonObject;
  if (allowed) {
    for (const key of Object.keys(obj)) {
      if (!allowed.includes(key)) return null;
    }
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

function validEmail(email: string): boolean {
  return byteLen(email) <= 254 && emailPattern.test(email);
}

interface OrganizationPayload {
  slug: string;
  name: string;
  kind: string;
  country: string;
  websiteUrl: string;
  logoUrl: string;
  about: string;
  seats: number;
  seatPricePkr: number;
  seatPeriodDays: number;
  billingEmail: string;
  isPublic?: boolean;
  isActive?: boolean;
  domains: string[];
}

interface UniversityApplicationPayload {
  name: string;
  kind: string;
  country: string;
  domain: string;
  contactName: string;
  contactEmail: string;
  seats: number;
  message: string;
}

const ORGANIZATION_KEYS = [
  "slug",
  "name",
  "kind",
  "country",
  "websiteUrl",
  "logoUrl",
  "about",
  "seats",
  "seatPricePkr",
  "seatPeriodDays",
  "billingEmail",
  "isPublic",
  "isActive",
  "domains",
];

const APPLICATION_KEYS = [
  "name",
  "kind",
  "country",
  "domain",
  "contactName",
  "contactEmail",
  "seats",
  "message",
];

function decodeOrganizationPayload(body: unknown): OrganizationPayload | null {
  const obj = parseObject(body, ORGANIZATION_KEYS);
  if (!obj) return null;
  try {
    return {
      slug: readString(obj, "slug"),
      name: readString(obj, "name"),
      kind: readString(obj, "kind"),
      country: readString(obj, "country"),
      websiteUrl: readString(obj, "websiteUrl"),
      logoUrl: readString(obj, "logoUrl"),
      about: readString(obj, "about"),
      seats: readInt(obj, "seats"),
      seatPricePkr: readInt(obj, "seatPricePkr"),
      seatPeriodDays: readInt(obj, "seatPeriodDays"),
      billingEmail: readString(obj, "billingEmail"),
      isPublic: readOptBool(obj, "isPublic"),
      isActive: readOptBool(obj, "isActive"),
      domains: readStringArray(obj, "domains"),
    };
  } catch (err) {
    if (err instanceof PayloadError) return null;
    throw err;
  }
}

function decodeUniversityApplicationPayload(
  body: unknown,
): UniversityApplicationPayload | null {
  const obj = parseObject(body, APPLICATION_KEYS);
  if (!obj) return null;
  try {
    return {
      name: readString(obj, "name"),
      kind: readString(obj, "kind"),
      country: readString(obj, "country"),
      domain: readString(obj, "domain"),
      contactName: readString(obj, "contactName"),
      contactEmail: readString(obj, "contactEmail"),
      seats: readInt(obj, "seats"),
      message: readString(obj, "message"),
    };
  } catch (err) {
    if (err instanceof PayloadError) return null;
    throw err;
  }
}

function decodeStatusPayload(body: unknown): { status: string } | null {
  const obj = parseObject(body);
  if (!obj) return null;
  try {
    return { status: readString(obj, "status") };
  } catch (err) {
    if (err instanceof PayloadError) return null;
    throw err;
  }
}

function buildOrganizationInput(p: OrganizationPayload): OrganizationInput | string {
  const slug = p.slug.trim().toLowerCase();
  const name = p.name.trim();
  let kind = p.kind.trim().toLowerCase();
  const country = p.country.trim();
  const websiteUrl = p.websiteUrl.trim();
  const logoUrl = p.logoUrl.trim();
  const about = p.about.trim();
  const billingEmail = p.billingEmail.trim().toLowerCase();
  const seats = p.seats;
  let seatPricePkr = p.seatPricePkr;
  let seatPeriodDays = p.seatPeriodDays;

  if (kind === "") kind = "university";
  if (seatPeriodDays === 0) seatPeriodDays = 365;
  if (seatPricePkr < 0) seatPricePkr = 0;

  const domains: string[] = [];
  const seen = new Set<string>();
  for (const raw of p.domains) {
    const domain = normalizeDomain(raw);
    if (domain === "" || seen.has(domain)) continue;
    seen.add(domain);
    domains.push(domain);
  }

  if (!organizationSlugPattern.test(slug)) {
    return "Slug must be 3-80 lowercase letters, numbers and dashes, starting and ending with a letter or number.";
  }
  if (byteLen(name) < 2 || byteLen(name) > 120) {
    return "Name must be between 2 and 120 characters.";
  }
  if (kind !== "university" && kind !== "company") {
    return "Kind must be university or company.";
  }
  if (byteLen(country) > 80) {
    return "Country is limited to 80 characters.";
  }
  if (byteLen(websiteUrl) > 500) {
    return "The website link is too long.";
  }
  if (websiteUrl !== "" && !isHTTPURL(websiteUrl)) {
    return "Website must start with http:// or https://.";
  }
  if (byteLen(logoUrl) > 500) {
    return "The logo link is too long.";
  }
  if (logoUrl !== "" && !isThumbnailURL(logoUrl)) {
    return "Logo must be an http(s) link or a site path starting with /.";
  }
  if (byteLen(about) > 1000) {
    return "About is limited to 1000 characters.";
  }
  if (seats < 0 || seats > 100000) {
    return "Seats must be between 0 and 100000.";
  }
  if (seatPricePkr > 100000000) {
    return "Seat price is out of range.";
  }
  if (seatPeriodDays < 1 || seatPeriodDays > 3650) {
    return "Seat period must be between 1 and 3650 days.";
  }
  if (billingEmail !== "" && !validEmail(billingEmail)) {
    return "Enter a valid billing email.";
  }
  if (domains.length === 0) {
    return "Add at least one email domain so accounts can be attributed.";
  }
  if (domains.length > 12) {
    return "An organization can hold at most 12 domains.";
  }
  for (const domain of domains) {
    if (byteLen(domain) > 120 || !domainPattern.test(domain)) {
      return "One of the domains is not a valid email domain.";
    }
  }

  const isPublic = p.isPublic === undefined ? true : p.isPublic;
  const isActive = p.isActive === undefined ? true : p.isActive;

  return {
    slug,
    name,
    kind,
    country,
    websiteUrl,
    logoUrl,
    about,
    seats,
    seatPricePkr,
    seatPeriodDays,
    billingEmail,
    isPublic,
    isActive,
    domains,
  };
}

function buildOrganizationApplicationInput(
  p: UniversityApplicationPayload,
): OrganizationApplicationInput | string {
  const name = p.name.trim();
  let kind = p.kind.trim().toLowerCase();
  const country = p.country.trim();
  const contactName = p.contactName.trim();
  const contactEmail = p.contactEmail.trim().toLowerCase();
  const message = p.message.trim();
  const domain = normalizeDomain(p.domain);
  if (kind === "") kind = "university";

  if (byteLen(name) < 2 || byteLen(name) > 120) {
    return "Organization name must be between 2 and 120 characters.";
  }
  if (kind !== "university" && kind !== "company") {
    return "Choose university or company.";
  }
  if (byteLen(country) > 80) {
    return "Country is limited to 80 characters.";
  }
  if (!domainPattern.test(domain) || byteLen(domain) > 120) {
    return "Enter the email domain your members sign up with, such as university.edu.";
  }
  if (byteLen(contactName) > 120) {
    return "Contact name is limited to 120 characters.";
  }
  if (!validEmail(contactEmail)) {
    return "Enter a valid contact email.";
  }
  if (p.seats < 0 || p.seats > 100000) {
    return "Seats must be between 0 and 100000.";
  }
  if (byteLen(message) > 1500) {
    return "Message is limited to 1500 characters.";
  }

  return {
    name,
    kind,
    country,
    domain,
    contactName,
    contactEmail,
    seats: p.seats,
    message,
  };
}

// normalizeDomain reduces a pasted website or email domain to the bare host
// that is compared against the domain part of users.email_key.
function normalizeDomain(raw: string): string {
  let d = raw.trim().toLowerCase();
  d = d.replace(/^https:\/\//, "");
  d = d.replace(/^http:\/\//, "");
  const cut = d.search(/[/?#]/);
  if (cut >= 0) d = d.slice(0, cut);
  d = d.replace(/^www\./, "");
  d = d.replace(/\.$/, "");
  const colon = d.indexOf(":");
  if (colon >= 0) d = d.slice(0, colon);
  return d;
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

function organizationFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "That record no longer exists.");
  }
  if (isStoreError(err, E.slugTaken)) {
    return sendError(reply, 409, "slug_taken", "That slug is already in use. Pick another.");
  }
  if (isStoreError(err, E.domainTaken)) {
    return sendError(
      reply,
      409,
      "domain_taken",
      "That email domain already belongs to another organization.",
    );
  }
  if (isStoreError(err, E.applicationHandled)) {
    return sendError(
      reply,
      409,
      "application_handled",
      "This request has already been approved.",
    );
  }
  return adminFail(reply, err);
}

export function registerOrganizationRoutes(app: FastifyInstance, api: Api): void {
  /* ------------------------------------------------------------------ public */

  // handleUniversities is the public education directory. It never returns
  // domains, billing details or member identities.
  app.get("/api/universities", async (_req, reply) => {
    try {
      const items = await publicUniversities();
      return sendJson(reply, 200, { items, total: items.length });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // handleUniversityApply records an inbound seat request. It is public and
  // rate limited per IP because it writes a row.
  app.post("/api/universities/apply", async (req, reply) => {
    const limit = api.limiter.allow(
      "university-apply:" + clientIP(req),
      5,
      10 * 60 * 1000,
    );
    if (!limit.allowed) {
      reply.header("Retry-After", retrySeconds(limit.retryAfterMs));
      return sendError(
        reply,
        429,
        "rate_limited",
        "Too many requests. Try again in a few minutes.",
      );
    }

    const payload = decodeUniversityApplicationPayload(req.body);
    if (!payload) {
      return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
    }
    const built = buildOrganizationApplicationInput(payload);
    if (typeof built === "string") {
      return sendError(reply, 422, "invalid_application", built);
    }

    try {
      await createOrganizationApplication(built);
      return sendJson(reply, 201, {
        received: true,
        message:
          "Your seat request is in. Our team replies from the billing address you shared.",
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ------------------------------------------------------------- admin: orgs */

  app.get(
    "/api/admin/organizations",
    { preHandler: requireAdmin },
    async (_req, reply) => {
      try {
        const items = await adminOrganizations();
        return sendJson(reply, 200, { items, total: items.length });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );

  app.post(
    "/api/admin/organizations",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const payload = decodeOrganizationPayload(req.body);
      if (!payload) {
        return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
      }
      const built = buildOrganizationInput(payload);
      if (typeof built === "string") {
        return sendError(reply, 422, "invalid_organization", built);
      }

      try {
        const org = await adminCreateOrganization(built);
        return sendJson(reply, 201, org);
      } catch (err) {
        return organizationFail(reply, err);
      }
    },
  );

  app.put(
    "/api/admin/organizations/:id",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid identifier.");
      }
      const payload = decodeOrganizationPayload(req.body);
      if (!payload) {
        return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
      }
      const built = buildOrganizationInput(payload);
      if (typeof built === "string") {
        return sendError(reply, 422, "invalid_organization", built);
      }

      try {
        const org = await adminUpdateOrganization(id, built);
        return sendJson(reply, 200, org);
      } catch (err) {
        return organizationFail(reply, err);
      }
    },
  );

  app.delete(
    "/api/admin/organizations/:id",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid identifier.");
      }

      try {
        await adminDeleteOrganization(id);
        return sendJson(reply, 200, { deleted: true });
      } catch (err) {
        return organizationFail(reply, err);
      }
    },
  );

  /* ----------------------------------------------------- admin: applications */

  app.get(
    "/api/admin/organization-applications",
    { preHandler: requireAdmin },
    async (_req, reply) => {
      try {
        const items = await organizationApplications();
        return sendJson(reply, 200, { items, total: items.length });
      } catch (err) {
        return adminFail(reply, err);
      }
    },
  );

  app.patch(
    "/api/admin/organization-applications/:id",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid identifier.");
      }
      const payload = decodeStatusPayload(req.body);
      if (!payload) {
        return sendError(reply, 400, "invalid_body", "Send a valid JSON payload.");
      }
      const status = payload.status.trim().toLowerCase();
      if (status !== "new" && status !== "contacted" && status !== "declined") {
        return sendError(
          reply,
          422,
          "invalid_status",
          "Status must be new, contacted or declined. Approve converts the request instead.",
        );
      }

      try {
        const appRow = await setOrganizationApplicationStatus(id, status);
        return sendJson(reply, 200, appRow);
      } catch (err) {
        return organizationFail(reply, err);
      }
    },
  );

  app.post(
    "/api/admin/organization-applications/:id/approve",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid identifier.");
      }

      try {
        const org = await approveOrganizationApplication(id);
        return sendJson(reply, 201, org);
      } catch (err) {
        return organizationFail(reply, err);
      }
    },
  );

  app.delete(
    "/api/admin/organization-applications/:id",
    { preHandler: requireAdmin },
    async (req, reply) => {
      const id = pathParam(req, "id").trim();
      if (!uuidPattern.test(id)) {
        return sendError(reply, 400, "invalid_id", "Invalid identifier.");
      }

      try {
        await deleteOrganizationApplication(id);
        return sendJson(reply, 200, { deleted: true });
      } catch (err) {
        return organizationFail(reply, err);
      }
    },
  );
}
