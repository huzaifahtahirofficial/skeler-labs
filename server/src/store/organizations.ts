// Ported from api/internal/store/organizations.go.

import { q, one, exec, tx, type Tx } from "../db.js";
import {
  str,
  optStr,
  num,
  bool,
  date,
  strArr,
  isUniqueViolation,
  type Row,
} from "../row.js";
import { StoreError, E } from "../errors.js";
import type {
  University,
  Organization,
  OrganizationInput,
  OrganizationApplication,
  OrganizationApplicationInput,
  ProfileOrganization,
} from "../models.js";

const organizationColumns = `
    o.id::text, o.slug, o.name, o.kind, o.country, o.website_url, o.logo_url, o.about,
    o.seats, o.seat_price_pkr, o.seat_period_days, o.billing_email,
    o.is_public, o.is_active, o.created_at`;

const organizationStats = `
    select od.organization_id, u.client_id, coalesce(sum(sv.points), 0)::int as xp
    from organization_domains od
    join users u on u.status = 'active'
        and split_part(u.email_key, '@', 2) = od.domain
    left join solves sv on sv.client_id = u.client_id
    group by od.organization_id, u.client_id`;

function mapUniversity(row: Row): University {
  const u: University = {
    slug: str(row.slug),
    name: str(row.name),
    kind: str(row.kind),
    country: str(row.country),
    members: num(row.members),
    respects: num(row.respects),
  };
  const websiteUrl = optStr(row.website_url);
  if (websiteUrl !== undefined) u.websiteUrl = websiteUrl;
  const logoUrl = optStr(row.logo_url);
  if (logoUrl !== undefined) u.logoUrl = logoUrl;
  const about = optStr(row.about);
  if (about !== undefined) u.about = about;
  return u;
}

function mapOrganization(row: Row): Organization {
  const o: Organization = {
    id: str(row.id),
    slug: str(row.slug),
    name: str(row.name),
    kind: str(row.kind),
    country: str(row.country),
    seats: num(row.seats),
    seatPricePkr: num(row.seat_price_pkr),
    seatPeriodDays: num(row.seat_period_days),
    isPublic: bool(row.is_public),
    isActive: bool(row.is_active),
    domains: strArr(row.domains),
    members: num(row.members),
    respects: num(row.respects),
    createdAt: date(row.created_at),
  };
  const websiteUrl = optStr(row.website_url);
  if (websiteUrl !== undefined) o.websiteUrl = websiteUrl;
  const logoUrl = optStr(row.logo_url);
  if (logoUrl !== undefined) o.logoUrl = logoUrl;
  const about = optStr(row.about);
  if (about !== undefined) o.about = about;
  const billingEmail = optStr(row.billing_email);
  if (billingEmail !== undefined) o.billingEmail = billingEmail;
  return o;
}

function mapOrganizationApplication(row: Row): OrganizationApplication {
  return {
    id: str(row.id),
    name: str(row.name),
    kind: str(row.kind),
    country: str(row.country),
    domain: str(row.domain),
    contactName: str(row.contact_name),
    contactEmail: str(row.contact_email),
    seats: num(row.seats),
    message: str(row.message),
    status: str(row.status),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

// pgInfo extracts the PostgreSQL error code and constraint name from a raw
// query error, walking Prisma's wrapper/cause/meta fields.
function pgInfo(err: unknown): { code: string; constraint: string } {
  let code = "";
  let constraint = "";
  const visit = (v: unknown, depth: number): void => {
    if (!v || depth > 6 || typeof v !== "object") return;
    const e = v as Record<string, unknown>;
    if (!code && typeof e.code === "string") {
      if (/^\d{5}$/.test(e.code)) code = e.code;
      else if (e.code === "P2002") code = "23505";
    }
    if (!constraint && typeof e.constraint === "string" && e.constraint !== "") {
      constraint = e.constraint;
    }
    if (!constraint && typeof e.message === "string") {
      const m = /constraint "([^"]+)"/.exec(e.message);
      if (m) constraint = m[1];
    }
    if (e.meta && typeof e.meta === "object") {
      const meta = e.meta as Record<string, unknown>;
      if (!code && typeof meta.code === "string" && /^\d{5}$/.test(meta.code)) {
        code = meta.code;
      }
      if (!constraint && typeof meta.constraint === "string" && meta.constraint !== "") {
        constraint = meta.constraint;
      }
      if (!constraint) {
        if (typeof meta.target === "string" && meta.target !== "") constraint = meta.target;
        else if (Array.isArray(meta.target) && typeof meta.target[0] === "string") {
          constraint = meta.target[0];
        }
      }
    }
    visit(e.cause, depth + 1);
  };
  visit(err, 0);
  return { code, constraint };
}

function organizationError(err: unknown): unknown {
  const info = pgInfo(err);
  if (info.code === "23505" || isUniqueViolation(err)) {
    if (info.constraint.includes("organization_domains")) {
      return new StoreError(E.domainTaken, "email domain already registered");
    }
    return new StoreError(E.slugTaken, "slug already exists");
  }
  return err;
}

// publicUniversities ranks listed organizations by the XP their members have
// earned. Domains are never returned on this surface.
export async function publicUniversities(): Promise<University[]> {
  const rows = await q<Row>(`
    with member_xp as (${organizationStats})
    select o.slug, o.name, o.kind, o.country, o.website_url, o.logo_url, o.about,
           count(mx.client_id)::int as members, coalesce(sum(mx.xp), 0)::int as respects
    from organizations o
    left join member_xp mx on mx.organization_id = o.id
    where o.is_active and o.is_public
    group by o.id
    order by coalesce(sum(mx.xp), 0) desc, count(mx.client_id) desc, o.name`);
  return rows.map(mapUniversity);
}

// organizationForClient resolves the affiliation from the account's verified
// email domain. It returns null when the domain is not enrolled.
export async function organizationForClient(
  clientID: string,
): Promise<ProfileOrganization | null> {
  const row = await one<Row>(
    `select o.slug, o.name, o.kind
     from users u
     join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
     join organizations o on o.id = od.organization_id
     where u.client_id = $1 and o.is_active
     limit 1`,
    [clientID],
  );
  if (!row) return null;
  return {
    slug: str(row.slug),
    name: str(row.name),
    kind: str(row.kind),
  };
}

// adminOrganizations lists every organization with seat usage and respects.
export async function adminOrganizations(): Promise<Organization[]> {
  const rows = await q<Row>(`
    with member_xp as (${organizationStats}),
    stats as (
      select organization_id, count(*)::int as members, sum(xp)::int as respects
      from member_xp group by organization_id
    )
    select ${organizationColumns},
           coalesce((select array_agg(domain order by domain)
                     from organization_domains od where od.organization_id = o.id), '{}') as domains,
           coalesce(st.members, 0) as members, coalesce(st.respects, 0) as respects
    from organizations o
    left join stats st on st.organization_id = o.id
    order by o.name`);
  return rows.map(mapOrganization);
}

async function adminOrganization(id: string): Promise<Organization> {
  const row = await one<Row>(
    `with member_xp as (${organizationStats}),
    stats as (
      select organization_id, count(*)::int as members, sum(xp)::int as respects
      from member_xp group by organization_id
    )
    select ${organizationColumns},
           coalesce((select array_agg(domain order by domain)
                     from organization_domains od where od.organization_id = o.id), '{}') as domains,
           coalesce(st.members, 0) as members, coalesce(st.respects, 0) as respects
    from organizations o
    left join stats st on st.organization_id = o.id
    where o.id::text = $1`,
    [id],
  );
  if (!row) throw new StoreError(E.notFound, "not found");
  return mapOrganization(row);
}

async function replaceOrganizationDomains(
  c: Tx,
  organizationID: string,
  domains: string[],
): Promise<void> {
  await c.exec(`delete from organization_domains where organization_id::text = $1`, [
    organizationID,
  ]);
  const seen = new Set<string>();
  for (const domain of domains) {
    if (domain === "" || seen.has(domain)) continue;
    seen.add(domain);
    try {
      await c.exec(
        `insert into organization_domains (organization_id, domain) values ($1::uuid, $2)`,
        [organizationID, domain],
      );
    } catch (err) {
      throw organizationError(err);
    }
  }
}

// adminCreateOrganization inserts an organization and its domains in one
// transaction. Existing accounts on those domains are attributed immediately
// because membership is derived from the domain table.
export async function adminCreateOrganization(
  inp: OrganizationInput,
): Promise<Organization> {
  const id = await tx(async (c) => {
    let orgID = "";
    try {
      const row = await c.one<Row>(
        `insert into organizations
            (slug, name, kind, country, website_url, logo_url, about,
             seats, seat_price_pkr, seat_period_days, billing_email, is_public, is_active)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         returning id::text as id`,
        [
          inp.slug,
          inp.name,
          inp.kind,
          inp.country,
          inp.websiteUrl,
          inp.logoUrl,
          inp.about,
          inp.seats,
          inp.seatPricePkr,
          inp.seatPeriodDays,
          inp.billingEmail,
          inp.isPublic,
          inp.isActive,
        ],
      );
      if (!row) throw new Error("insert organization: no row returned");
      orgID = str(row.id);
    } catch (err) {
      throw organizationError(err);
    }
    await replaceOrganizationDomains(c, orgID, inp.domains);
    return orgID;
  });
  return adminOrganization(id);
}

// adminUpdateOrganization replaces the editable fields and domain set.
export async function adminUpdateOrganization(
  id: string,
  inp: OrganizationInput,
): Promise<Organization> {
  await tx(async (c) => {
    let affected = 0;
    try {
      affected = await c.exec(
        `update organizations set
            slug = $2, name = $3, kind = $4, country = $5, website_url = $6,
            logo_url = $7, about = $8, seats = $9, seat_price_pkr = $10,
            seat_period_days = $11, billing_email = $12, is_public = $13,
            is_active = $14, updated_at = now()
         where id::text = $1`,
        [
          id,
          inp.slug,
          inp.name,
          inp.kind,
          inp.country,
          inp.websiteUrl,
          inp.logoUrl,
          inp.about,
          inp.seats,
          inp.seatPricePkr,
          inp.seatPeriodDays,
          inp.billingEmail,
          inp.isPublic,
          inp.isActive,
        ],
      );
    } catch (err) {
      throw organizationError(err);
    }
    if (affected === 0) throw new StoreError(E.notFound, "not found");
    await replaceOrganizationDomains(c, id, inp.domains);
  });
  return adminOrganization(id);
}

// adminDeleteOrganization removes the organization, its domains and any
// derived attribution. Accounts are untouched.
export async function adminDeleteOrganization(id: string): Promise<void> {
  const affected = await exec(`delete from organizations where id::text = $1`, [id]);
  if (affected === 0) throw new StoreError(E.notFound, "not found");
}

// organizationApplications lists incoming seat requests, newest first with
// unhandled requests on top.
export async function organizationApplications(): Promise<OrganizationApplication[]> {
  const rows = await q<Row>(`
    select id::text as id, name, kind, country, domain, contact_name, contact_email,
           seats, message, status, created_at, updated_at
    from organization_applications
    order by case status when 'new' then 0 when 'contacted' then 1 else 2 end,
             created_at desc`);
  return rows.map(mapOrganizationApplication);
}

// createOrganizationApplication records a public seat request.
export async function createOrganizationApplication(
  inp: OrganizationApplicationInput,
): Promise<OrganizationApplication> {
  const row = await one<Row>(
    `insert into organization_applications
        (name, kind, country, domain, contact_name, contact_email, seats, message)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id::text as id, name, kind, country, domain, contact_name, contact_email,
               seats, message, status, created_at, updated_at`,
    [
      inp.name,
      inp.kind,
      inp.country,
      inp.domain,
      inp.contactName,
      inp.contactEmail,
      inp.seats,
      inp.message,
    ],
  );
  if (!row) throw new Error("create organization application: no row returned");
  return mapOrganizationApplication(row);
}

// setOrganizationApplicationStatus marks a request as contacted, declined or
// new again. Approval is a separate conversion step.
export async function setOrganizationApplicationStatus(
  id: string,
  status: string,
): Promise<OrganizationApplication> {
  const row = await one<Row>(
    `update organization_applications set status = $2, updated_at = now()
     where id::text = $1
     returning id::text as id, name, kind, country, domain, contact_name, contact_email,
               seats, message, status, created_at, updated_at`,
    [id, status],
  );
  if (!row) throw new StoreError(E.notFound, "not found");
  return mapOrganizationApplication(row);
}

// deleteOrganizationApplication removes a request after it has been handled.
export async function deleteOrganizationApplication(id: string): Promise<void> {
  const affected = await exec(
    `delete from organization_applications where id::text = $1`,
    [id],
  );
  if (affected === 0) throw new StoreError(E.notFound, "not found");
}

function slugFromName(name: string): string {
  let out = "";
  let dash = false;
  for (const r of name.toLowerCase()) {
    if ((r >= "a" && r <= "z") || (r >= "0" && r <= "9")) {
      out += r;
      dash = false;
    } else if (!dash && out.length > 0) {
      out += "-";
      dash = true;
    }
    if (out.length >= 60) break;
  }
  const slug = out.replace(/^-+/, "").replace(/-+$/, "");
  if (slug.length < 3) return "organization";
  return slug;
}

async function uniqueOrganizationSlug(c: Tx, name: string): Promise<string> {
  const base = slugFromName(name);
  for (let attempt = 1; attempt <= 50; attempt++) {
    let candidate = base;
    if (attempt > 1) {
      candidate = `${base}-${attempt}`;
    }
    const row = await c.one<Row>(
      `select exists (select 1 from organizations where slug = $1) as found`,
      [candidate],
    );
    if (!bool(row?.found)) return candidate;
  }
  throw new Error(`no free organization slug for "${name}"`);
}

// approveOrganizationApplication converts a request into a live organization
// in one transaction. Existing accounts on the domain attach immediately.
export async function approveOrganizationApplication(id: string): Promise<Organization> {
  const orgID = await tx(async (c) => {
    const app = await c.one<Row>(
      `select name, kind, country, domain, contact_name, contact_email, seats, status
       from organization_applications where id::text = $1 for update`,
      [id],
    );
    if (!app) throw new StoreError(E.notFound, "not found");
    if (str(app.status) === "approved") {
      throw new StoreError(E.applicationHandled, "application already handled");
    }

    const slug = await uniqueOrganizationSlug(c, str(app.name));
    let createdID = "";
    try {
      const row = await c.one<Row>(
        `insert into organizations
            (slug, name, kind, country, seats, billing_email, is_public, is_active)
         values ($1, $2, $3, $4, $5, $6, true, true)
         returning id::text as id`,
        [
          slug,
          str(app.name),
          str(app.kind),
          str(app.country),
          num(app.seats),
          str(app.contact_email),
        ],
      );
      if (!row) throw new Error("insert organization: no row returned");
      createdID = str(row.id);
    } catch (err) {
      throw organizationError(err);
    }
    try {
      await c.exec(
        `insert into organization_domains (organization_id, domain) values ($1::uuid, $2)`,
        [createdID, str(app.domain)],
      );
    } catch (err) {
      throw organizationError(err);
    }
    await c.exec(
      `update organization_applications set status = 'approved', updated_at = now()
       where id::text = $1`,
      [id],
    );
    return createdID;
  });
  return adminOrganization(orgID);
}
