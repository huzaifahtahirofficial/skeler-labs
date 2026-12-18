// Ported from api/internal/store/discounts.go.

import { q, one, exec, type Tx } from "../db.js";
import { str, num, bool, date, optDate, isUniqueViolation, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";

// DiscountCode is an operator-issued code that lowers the amount owed on a
// manual Pro or Squad purchase.
export interface DiscountCode {
  id: string;
  code: string;
  label: string;
  kind: string;
  percentOff: number;
  amountOffPkr: number;
  planTier: string;
  maxUses: number;
  timesUsed: number;
  expiresAt?: Date;
  isActive: boolean;
  createdAt: Date;
}

// DiscountInput is the validated admin payload for a new code.
export interface DiscountInput {
  code: string;
  label: string;
  kind: string;
  percentOff: number;
  amountOffPkr: number;
  planTier: string;
  maxUses: number;
  expiresAt?: Date;
}

// DiscountQuote is the price arithmetic for one plan and month count.
export interface DiscountQuote {
  code: string;
  label: string;
  kind: string;
  percentOff: number;
  amountOffPkr: number;
  planTier: string;
  months: number;
  basePkr: number;
  discountPkr: number;
  totalPkr: number;
}

const discountColumns = `
    d.id::text as id, d.code, d.label, d.kind, d.percent_off, d.amount_off_pkr,
    d.plan_tier, d.max_uses, d.times_used, d.expires_at, d.is_active, d.created_at`;

function mapDiscount(row: Row): DiscountCode {
  const d: DiscountCode = {
    id: str(row.id),
    code: str(row.code),
    label: str(row.label),
    kind: str(row.kind),
    percentOff: num(row.percent_off),
    amountOffPkr: num(row.amount_off_pkr),
    planTier: str(row.plan_tier),
    maxUses: num(row.max_uses),
    timesUsed: num(row.times_used),
    isActive: bool(row.is_active),
    createdAt: date(row.created_at),
  };
  const expiresAt = optDate(row.expires_at);
  if (expiresAt !== undefined) d.expiresAt = expiresAt;
  return d;
}

function discountUsable(d: DiscountCode, planTier: string, now: Date): boolean {
  if (!d.isActive) return false;
  if (d.expiresAt !== undefined && !(now.getTime() < d.expiresAt.getTime())) return false;
  if (d.maxUses > 0 && d.timesUsed >= d.maxUses) return false;
  if (d.planTier !== "" && d.planTier.toLowerCase() !== planTier.toLowerCase()) return false;
  return true;
}

// quote prices the discount against a base amount. A purchase always keeps at
// least one PKR due so a manual receipt still proves the transfer.
function quoteFor(d: DiscountCode, basePkr: number, months: number): DiscountQuote {
  const quote: DiscountQuote = {
    code: d.code,
    label: d.label,
    kind: d.kind,
    percentOff: d.percentOff,
    amountOffPkr: d.amountOffPkr,
    planTier: d.planTier,
    months,
    basePkr,
    discountPkr: 0,
    totalPkr: 0,
  };
  if (basePkr <= 0) return quote;
  let discount = d.amountOffPkr;
  if (d.kind === "percent") {
    discount = Math.trunc((basePkr * d.percentOff) / 100);
  }
  if (discount > basePkr - 1) discount = basePkr - 1;
  if (discount < 0) discount = 0;
  quote.discountPkr = discount;
  quote.totalPkr = basePkr - discount;
  return quote;
}

// adminDiscountCodes lists every code, newest first.
export async function adminDiscountCodes(): Promise<DiscountCode[]> {
  const rows = await q<Row>(
    `select ${discountColumns} from discount_codes d order by d.created_at desc`,
  );
  return rows.map(mapDiscount);
}

// createDiscountCode stores an operator-defined code.
export async function createDiscountCode(
  adminId: string,
  input: DiscountInput,
): Promise<DiscountCode> {
  let row: Row | null;
  try {
    row = await one<Row>(
      `
      insert into discount_codes as d
        (code, label, kind, percent_off, amount_off_pkr, plan_tier, max_uses, expires_at, created_by)
      values ($1, $2, $3, $4, $5, $6, $7, $8, nullif($9, '')::uuid)
      returning ${discountColumns}`,
      [
        input.code.toUpperCase(),
        input.label,
        input.kind,
        input.percentOff,
        input.amountOffPkr,
        input.planTier,
        input.maxUses,
        input.expiresAt ?? null,
        adminId,
      ],
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw new StoreError(E.discountExists);
    throw err;
  }
  if (!row) throw new Error("create discount code: no row returned");
  return mapDiscount(row);
}

// setDiscountCodeActive enables or pauses a code.
export async function setDiscountCodeActive(
  id: string,
  active: boolean,
): Promise<DiscountCode> {
  const row = await one<Row>(
    `
    update discount_codes d set is_active = $2, updated_at = now()
     where d.id::text = $1 returning ${discountColumns}`,
    [id, active],
  );
  if (!row) throw new StoreError(E.notFound);
  return mapDiscount(row);
}

// deleteDiscountCode removes a code. Submitted requests keep its code and
// discount amount for accounting.
export async function deleteDiscountCode(id: string): Promise<void> {
  const affected = await exec(`delete from discount_codes where id::text = $1`, [id]);
  if (affected === 0) throw new StoreError(E.notFound);
}

// quoteDiscount prices a code without consuming it, for the upgrade preview.
export async function quoteDiscount(
  code: string,
  planTier: string,
  months: number,
  basePkr: number,
): Promise<DiscountQuote> {
  const row = await one<Row>(
    `select ${discountColumns} from discount_codes d where d.code = $1`,
    [code.trim().toUpperCase()],
  );
  if (!row) throw new StoreError(E.discountInvalid);
  const d = mapDiscount(row);
  if (!discountUsable(d, planTier, new Date())) throw new StoreError(E.discountInvalid);
  return quoteFor(d, basePkr, months);
}

// consumeDiscount locks the row, re-checks every rule and reserves one use. It
// runs inside the caller's transaction so a failed insert leaves no use behind.
export async function consumeDiscount(
  client: Tx,
  code: string,
  planTier: string,
  months: number,
  basePkr: number,
): Promise<DiscountQuote> {
  const row = await client.one<Row>(
    `select ${discountColumns} from discount_codes d
      where d.code = $1 for update`,
    [code.trim().toUpperCase()],
  );
  if (!row) throw new StoreError(E.discountInvalid);
  const d = mapDiscount(row);
  if (!discountUsable(d, planTier, new Date())) throw new StoreError(E.discountInvalid);
  await client.exec(
    `
    update discount_codes set times_used = times_used + 1, updated_at = now()
     where id::text = $1`,
    [d.id],
  );
  return quoteFor(d, basePkr, months);
}

// releaseDiscount returns a reserved use when a receipt is rejected.
export async function releaseDiscount(client: Tx, code: string): Promise<void> {
  if (code.trim() === "") return;
  await client.exec(
    `
    update discount_codes set times_used = greatest(times_used - 1, 0), updated_at = now()
     where code = $1`,
    [code.trim().toUpperCase()],
  );
}
