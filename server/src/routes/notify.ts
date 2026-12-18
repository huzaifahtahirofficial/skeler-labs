// Ported from api/internal/httpapi/notify.go.

import { log } from "../logger.js";
import type { Api } from "../api.js";
import type { User, Plan } from "../models.js";
import { enqueueEmail } from "../store/email-outbox.js";
import { triggerMailDrain } from "./outbox.js";

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function toDate(t: Date | string | number): Date {
  if (t instanceof Date) return isNaN(t.getTime()) ? new Date(0) : t;
  const d = new Date(t);
  return isNaN(d.getTime()) ? new Date(0) : d;
}

function pktParts(t: Date | string | number): {
  day: string;
  month: string;
  year: number;
  hour: string;
  minute: string;
} {
  const d = new Date(toDate(t).getTime() + PKT_OFFSET_MS);
  return {
    day: String(d.getUTCDate()).padStart(2, "0"),
    month: SHORT_MONTHS[d.getUTCMonth()],
    year: d.getUTCFullYear(),
    hour: String(d.getUTCHours()).padStart(2, "0"),
    minute: String(d.getUTCMinutes()).padStart(2, "0"),
  };
}

// Go layout: "02 Jan 2006, 15:04 PKT" in the fixed PKT zone.
export function formatPKT(t: Date | string | number): string {
  const p = pktParts(t);
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} PKT`;
}

// Go layout: "02 Jan 2006" in the fixed PKT zone.
export function formatDatePKT(t: Date | string | number): string {
  const p = pktParts(t);
  return `${p.day} ${p.month} ${p.year}`;
}

export function formatPKR(amount: number): string {
  const digits = String(Math.trunc(amount));
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
    out += digits[i];
  }
  return "Rs " + out;
}

export function planLabel(slug: string): string {
  if (slug === "pro") return "Skeler Pro";
  if (slug === "") return "Membership";
  return slug.slice(0, 1).toUpperCase() + slug.slice(1);
}

export function methodLabel(method: string): string {
  switch (method) {
    case "qr":
      return "QR transfer";
    case "till":
      return "Till / POS";
    case "transfer":
      return "Bank transfer";
    default:
      return "Other";
  }
}

export function monthsLabel(months: number): string {
  if (months === 1) return "1 month";
  return `${months} months`;
}

export function shortRef(id: string): string {
  if (id.length > 8) return id.slice(0, 8).toUpperCase();
  return id.toUpperCase();
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

// sendMail delivers non-payment mail (email verification, delivery alerts)
// without blocking the request. It retries a couple of times because these
// messages are short-lived: a verification link is useless an hour later.
export function sendMail(
  api: Api,
  template: string,
  to: string,
  data: Record<string, string>,
): void {
  if (!api.mailer || !api.mailer.enabled()) {
    log.warn("email skipped: delivery is not configured", { to, template });
    return;
  }
  void (async () => {
    let last: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        await sleep(attempt * 4000);
      }
      try {
        await api.mailer.send({ template, to, data });
        return;
      } catch (err) {
        last = err;
      }
    }
    log.error("email delivery failed", { to, template, err: errorText(last) });
  })();
}

// enqueueMail persists a payment message before the request returns, then
// nudges the worker. The outbox is the record that the customer was promised a
// receipt: if the relay is down, the job survives and retries.
export async function enqueueMail(
  api: Api,
  template: string,
  to: string,
  data: Record<string, string>,
): Promise<void> {
  if (!api.mailer || !api.mailer.enabled()) {
    log.warn("payment email not queued: delivery is not configured", { to, template });
    return;
  }
  try {
    await enqueueEmail(template, to, data);
  } catch (err) {
    log.error("could not queue payment email", { to, template, err: errorText(err) });
    return;
  }
  triggerMailDrain(api);
}

/* ------------------------------------------------------------ verification */

export function sendVerificationEmail(api: Api, user: User, token: string): void {
  // The token rides in the fragment so it never reaches Vercel's request log.
  // The page turns it into a POST only when the operator presses Confirm.
  const link = api.cfg.publicWebUrl + "/verify-email#token=" + token;
  sendMail(api, "verification", user.email, {
    handle: user.handle,
    email: user.email,
    link,
  });
}

/* ----------------------------------------------------------- password reset */

export function sendPasswordResetEmail(api: Api, user: User, token: string): void {
  // The token rides in the fragment so it never reaches Vercel's request log.
  // The page turns it into a POST only when the operator submits a new password.
  const link = api.cfg.publicWebUrl + "/reset-password#token=" + token;
  sendMail(api, "password_reset", user.email, {
    handle: user.handle,
    email: user.email,
    link,
  });
}

/* ----------------------------------------------------------------- payments */

// Payment proof rows are produced by the upgrade slice; fields are read
// defensively so either the camelCase JSON shape or a Go-style struct works.
function proofField(proof: any, ...keys: string[]): any {
  if (!proof || typeof proof !== "object") return undefined;
  for (const key of keys) {
    if (proof[key] !== undefined && proof[key] !== null) return proof[key];
  }
  return undefined;
}

function proofAmount(proof: any): number {
  const v = proofField(proof, "amountPkr", "amountPKR", "amount");
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function proofMonths(proof: any): number {
  const n = Number(proofField(proof, "months"));
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function proofReference(proof: any): string {
  const ref = proofField(proof, "reference");
  if (typeof ref === "string" && ref !== "") return ref;
  const id = proofField(proof, "id");
  return shortRef(typeof id === "string" ? id : String(id ?? ""));
}

export function sendPaymentReceived(api: Api, user: User, plan: Plan, proof: any): void {
  const reference = proofReference(proof);
  void enqueueMail(api, "payment_received", user.email, {
    plan: plan.name,
    months: monthsLabel(proofMonths(proof)),
    amount: formatPKR(proofAmount(proof)),
    method: methodLabel(String(proofField(proof, "method") ?? "")),
    reference,
    submitted: formatPKT(proofField(proof, "createdAt")),
    refundUntil: formatPKT(proofField(proof, "refundDeadline")),
    purgeOn: formatDatePKT(proofField(proof, "purgeAfter")),
  });
}

// sendPaymentAlert tells the operator that a new receipt is waiting, so the
// admin queue does not depend on someone refreshing the portal.
export function sendPaymentAlert(api: Api, plan: Plan, proof: any): void {
  if (api.cfg.mailAdmin === "") return;
  const reference = proofReference(proof);
  const handle = String(proofField(proof, "handle") ?? "");
  const email = String(proofField(proof, "email") ?? "");
  void enqueueMail(api, "payment_alert", api.cfg.mailAdmin, {
    handle,
    operator: handle + " · " + email,
    plan: plan.name,
    months: monthsLabel(proofMonths(proof)),
    amount: formatPKR(proofAmount(proof)),
    method: methodLabel(String(proofField(proof, "method") ?? "")),
    reference,
    submitted: formatPKT(proofField(proof, "createdAt")),
    refundUntil: formatPKT(proofField(proof, "refundDeadline")),
    note: String(proofField(proof, "note") ?? ""),
    queueUrl: api.cfg.publicWebUrl + "/admin#billing",
  });
}

export function sendPaymentApproved(
  api: Api,
  user: User,
  planSlug: string,
  proof: any,
): void {
  let expiry = "your plan expiry";
  if (user.planExpiresAt !== undefined) {
    expiry = formatDatePKT(user.planExpiresAt);
  }
  void enqueueMail(api, "payment_approved", user.email, {
    plan: planLabel(planSlug),
    months: monthsLabel(proofMonths(proof)),
    amount: formatPKR(proofAmount(proof)),
    expiry,
    accountUrl: api.cfg.publicWebUrl + "/account",
  });
}

export function sendPaymentRejected(api: Api, proof: any, note: string): void {
  const reference = proofReference(proof);
  const email = String(proofField(proof, "email") ?? "");
  const planSlug = String(proofField(proof, "planSlug") ?? "");
  void enqueueMail(api, "payment_rejected", email, {
    plan: planLabel(planSlug),
    months: monthsLabel(proofMonths(proof)),
    amount: formatPKR(proofAmount(proof)),
    reference,
    reason: note,
  });
}
