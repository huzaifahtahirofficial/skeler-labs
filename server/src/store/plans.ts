// Membership plan store, ported from api/internal/store/plans.go.

import { q, one } from "../db.js";
import { StoreError, E } from "../errors.js";
import { str, optStr, num, bool, strArr, type Row } from "../row.js";
import type { Plan } from "../models.js";

export interface PlanInput {
  name: string;
  tagline: string;
  pricePkr: number;
  periodDays: number;
  features: string[];
  paymentTill: string;
  paymentQr: string;
  paymentNote: string;
  isActive: boolean;
}

const planColumns = `
    slug, name, tagline, price_pkr, period_days, features,
    payment_till, payment_qr_url, payment_note, is_active`;

export function scanPlan(row: Row): Plan {
  return {
    slug: str(row.slug),
    name: str(row.name),
    tagline: str(row.tagline),
    pricePkr: num(row.price_pkr),
    periodDays: num(row.period_days),
    features: strArr(row.features),
    paymentTill: optStr(row.payment_till),
    paymentQr: optStr(row.payment_qr_url),
    paymentNote: optStr(row.payment_note),
    isActive: bool(row.is_active),
  };
}

// PlanBySlug resolves one entry, active or retired.
export async function planBySlug(slug: string): Promise<Plan> {
  const row = await one(
    `select ` + planColumns + ` from plans where slug = $1`,
    [slug],
  );
  if (!row) {
    throw new StoreError(E.notFound);
  }
  return scanPlan(row);
}

// Plans lists the public membership catalogue.
export async function plans(): Promise<Plan[]> {
  return listPlans(true);
}

// AdminPlans lists every plan, retired ones included.
export async function adminPlans(): Promise<Plan[]> {
  return listPlans(false);
}

async function listPlans(publicOnly: boolean): Promise<Plan[]> {
  const filter = publicOnly ? " where is_active" : "";
  let rows: Row[];
  try {
    rows = await q(
      `
		select ` + planColumns + ` from plans` + filter + ` order by price_pkr asc, slug asc`,
    );
  } catch (err) {
    throw new Error(`plans: ${errMessage(err)}`);
  }

  const items: Plan[] = [];
  for (const row of rows) {
    items.push(scanPlan(row));
  }
  return items;
}

// AdminUpdatePlan edits the public price, period, benefits and payment route.
export async function adminUpdatePlan(slug: string, input: PlanInput): Promise<Plan> {
  let row: Row | null;
  try {
    row = await one(
      `
		update plans set
			name = $2, tagline = $3, price_pkr = $4, period_days = $5,
			features = $6, payment_till = $7, payment_qr_url = $8,
			payment_note = $9, is_active = $10, updated_at = now()
		where slug = $1
		returning ` + planColumns,
      [
        slug,
        input.name,
        input.tagline,
        input.pricePkr,
        input.periodDays,
        input.features,
        input.paymentTill,
        input.paymentQr,
        input.paymentNote,
        input.isActive,
      ],
    );
  } catch (err) {
    throw new Error(`update plan: ${errMessage(err)}`);
  }
  if (!row) {
    throw new StoreError(E.notFound);
  }
  return scanPlan(row);
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
