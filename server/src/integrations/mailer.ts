// Transactional email delivery for Skeler Labs.
//
// Two transports exist because the API may be hosted where outbound SMTP ports
// are blocked. In production the API posts a template name and its parameters
// to a small Vercel function over HTTPS; local development and hosts that
// allow submission can use the direct SMTP path instead.
//
// The relay never accepts rendered HTML or a subject. Every request carries an
// HMAC-SHA256 signature over the timestamp, template, recipient and canonical
// parameters, so a leaked secret alone cannot be replayed indefinitely or used
// to send arbitrary bodies from skelersecurity.com.

import { Buffer } from "node:buffer";
import { createHmac, randomBytes } from "node:crypto";
import { createTransport } from "nodemailer";

const TIMESTAMP_HEADER = "X-Skeler-Timestamp";
const SIGNATURE_HEADER = "X-Skeler-Signature";
const RELAY_TIMEOUT_MS = 20_000;
const SMTP_CONNECTION_TIMEOUT_MS = 15_000;
const SMTP_GREETING_TIMEOUT_MS = 15_000;
const SMTP_SOCKET_TIMEOUT_MS = 30_000;

export class MailerDisabledError extends Error {
  constructor(message = "email delivery is not configured") {
    super(message);
    this.name = "MailerDisabledError";
  }
}

export interface MailOptions {
  from: string;
  relayUrl: string;
  relaySecret: string;
  smtpHost: string;
  smtpPort: string;
  smtpUser: string;
  smtpPass: string;
}

export interface Outbound {
  template: string;
  to: string;
  data: Record<string, string>;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readLimitedSafe(res: Response, limit: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = limit - total;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      total += chunk.byteLength;
      if (total >= limit) break;
    }
  } catch {
    // A body read failure still returns whatever was read so far.
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  return Buffer.concat(chunks, total);
}

function validTemplate(name: string): boolean {
  if (Buffer.byteLength(name, "utf8") < 3 || Buffer.byteLength(name, "utf8") > 40) return false;
  let index = 0;
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x61 && code <= 0x7a) {
      // lowercase letter
    } else if (code === 0x5f && index > 0) {
      // underscore after the first character
    } else {
      return false;
    }
    index += Buffer.byteLength(ch, "utf8");
  }
  return true;
}

function isAtextChar(ch: string): boolean {
  return /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]$/.test(ch);
}

function isDotAtom(value: string): boolean {
  if (value === "") return false;
  if (value.startsWith(".") || value.endsWith(".")) return false;
  for (const part of value.split(".")) {
    if (part === "") return false;
    for (const ch of part) {
      if (!isAtextChar(ch)) return false;
    }
  }
  return true;
}

interface ParsedAddress {
  name: string;
  address: string;
}

function validateAddrSpec(addr: string): void {
  if (addr === "") throw new Error("mail: no address");
  if (/[\r\n]/.test(addr)) throw new Error("mail: invalid string");
  let at = -1;
  if (addr.startsWith('"')) {
    let i = 1;
    for (; i < addr.length; i++) {
      if (addr[i] === "\\") {
        i++;
        continue;
      }
      if (addr[i] === '"') break;
    }
    if (i >= addr.length) throw new Error("mail: invalid string");
    if (addr[i + 1] !== "@") throw new Error("mail: missing '@' or angle-addr");
    at = i + 1;
    for (let j = 1; j < i; j++) {
      const code = addr.charCodeAt(j);
      if (code < 0x20 || code === 0x7f) throw new Error("mail: invalid string");
    }
  } else {
    at = addr.indexOf("@");
    if (at !== addr.lastIndexOf("@")) throw new Error("mail: expected single address");
    if (at <= 0 || at === addr.length - 1) throw new Error("mail: missing '@' or angle-addr");
    if (!isDotAtom(addr.slice(0, at))) throw new Error("mail: invalid string");
  }
  if (at <= 0 || at === addr.length - 1) throw new Error("mail: missing '@' or angle-addr");
  const domain = addr.slice(at + 1);
  if (domain.startsWith("[") && domain.endsWith("]") && domain.length > 2) {
    if (/[\r\n]/.test(domain)) throw new Error("mail: invalid string");
    return;
  }
  if (!isDotAtom(domain)) throw new Error("mail: invalid string");
}

function parseMailAddress(input: string): ParsedAddress {
  const trimmed = input.trim();
  if (trimmed === "") throw new Error("mail: no address");

  let name = "";
  let address = "";

  const less = trimmed.indexOf("<");
  if (less >= 0) {
    const greater = trimmed.indexOf(">", less);
    if (greater < 0) throw new Error("mail: unclosed angle-addr");
    if (trimmed.indexOf(">", greater + 1) >= 0) {
      throw new Error("mail: expected single address");
    }
    name = trimmed.slice(0, less).trim();
    address = trimmed.slice(less + 1, greater).trim();
    const rest = trimmed.slice(greater + 1).trim();
    if (rest !== "") {
      if (!(rest.startsWith("(") && rest.endsWith(")"))) {
        throw new Error(`mail: expected single address, got ${JSON.stringify(input)}`);
      }
    }
  } else {
    if (trimmed.includes(">")) throw new Error("mail: no angle-addr");
    const comment = /^([^\s()]+)\s*\(([^()]*)\)$/.exec(trimmed);
    if (comment) {
      address = comment[1];
      name = comment[2];
    } else {
      address = trimmed;
    }
  }

  validateAddrSpec(address);
  return { name, address };
}

function sanitizeHeader(value: string): string {
  return value.trim().replace(/\r/g, " ").replace(/\n/g, " ");
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&#34;");
}

function randomToken(bytesLen: number): string {
  try {
    return randomBytes(bytesLen).toString("hex");
  } catch {
    return `${Date.now()}`;
  }
}

interface FallbackDoc {
  subject: string;
  title: string;
  intro: string;
  facts: [string, string][];
  outro: string;
  link: string;
  linkCap: string;
}

interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

function renderFallback(out: Outbound): RenderedMail {
  const data = out.data;
  const get = (key: string): string => {
    const value = data[key];
    return typeof value === "string" ? value.trim() : "";
  };
  const facts = (labels: [string, string][]): [string, string][] => {
    const items: [string, string][] = [];
    for (const [label, key] of labels) {
      const value = get(key);
      if (value !== "") items.push([label, value]);
    }
    return items;
  };

  let doc: FallbackDoc = {
    subject: "",
    title: "",
    intro: "",
    facts: [],
    outro: "",
    link: "",
    linkCap: "",
  };

  switch (out.template) {
    case "verification":
      doc = {
        subject: "Verify your Skeler Labs email",
        title: "Confirm your email",
        intro:
          "Welcome to the range, " +
          get("handle") +
          ". Confirm " +
          get("email") +
          " to finish setting up your operator account.",
        facts: [],
        outro:
          "The link expires in 24 hours and works once. If you did not create this account, ignore this email.",
        link: get("link"),
        linkCap: "Verify email",
      };
      break;
    case "password_reset":
      doc = {
        subject: "Reset your Skeler Labs password",
        title: "Choose a new password",
        intro:
          "A reset was requested for " +
          get("email") +
          ". Use the link below to set a new password.",
        facts: [],
        outro:
          "The link expires in 60 minutes and works once. If you did not request this, ignore this email — the password is unchanged.",
        link: get("link"),
        linkCap: "Choose a new password",
      };
      break;
    case "payment_received":
      doc = {
        subject: "Receipt received — " + get("plan") + " · " + get("months"),
        title: "Receipt received",
        intro: "Your payment is queued for manual verification.",
        facts: facts([
          ["Plan", "plan"],
          ["Term", "months"],
          ["Amount", "amount"],
          ["Method", "method"],
          ["Reference", "reference"],
          ["Submitted", "submitted"],
          ["Refund window", "refundUntil"],
          ["Screenshot deleted", "purgeOn"],
        ]),
        outro: "An administrator checks the screenshot and amount before access is granted.",
        link: "",
        linkCap: "",
      };
      break;
    case "payment_alert":
      doc = {
        subject: "New receipt — " + get("handle") + " · " + get("amount"),
        title: "New receipt submitted",
        intro: get("handle") + " paid " + get("amount") + " by " + get("method") + ".",
        facts: facts([
          ["Operator", "operator"],
          ["Plan", "plan"],
          ["Term", "months"],
          ["Amount", "amount"],
          ["Method", "method"],
          ["Reference", "reference"],
          ["Submitted", "submitted"],
          ["Refund until", "refundUntil"],
        ]),
        outro: "Review it in the billing queue.",
        link: get("queueUrl"),
        linkCap: "Open billing queue",
      };
      break;
    case "payment_approved":
      doc = {
        subject: "Pro access activated — Skeler Labs",
        title: "Pro access is active",
        intro: "Your payment was verified. Pro access is active.",
        facts: facts([
          ["Plan", "plan"],
          ["Term", "months"],
          ["Amount", "amount"],
          ["Active until", "expiry"],
        ]),
        outro: "Every lab, monthly drop and the retired premium archive are open on your account.",
        link: get("accountUrl"),
        linkCap: "View membership",
      };
      break;
    case "payment_rejected":
      doc = {
        subject: "Receipt could not be verified — Skeler Labs",
        title: "Receipt could not be verified",
        intro: "The receipt could not be verified, so no access was granted.",
        facts: facts([
          ["Plan", "plan"],
          ["Term", "months"],
          ["Amount", "amount"],
          ["Reference", "reference"],
          ["Reason", "reason"],
        ]),
        outro:
          "Send a clearer screenshot showing the amount, date and transaction reference, or submit a new receipt.",
        link: "",
        linkCap: "",
      };
      break;
    case "delivery_failure":
      doc = {
        subject: "Mail delivery failed — " + get("template"),
        title: "Transactional mail did not go out",
        intro: "A queued message exhausted its retries.",
        facts: facts([
          ["Template", "template"],
          ["Recipient", "recipient"],
          ["Attempts", "attempts"],
          ["Last error", "lastError"],
        ]),
        outro: "The account state is unaffected; only the notification is missing.",
        link: "",
        linkCap: "",
      };
      break;
    default:
      doc = {
        subject: "Skeler Labs notice",
        title: "Skeler Labs notice",
        intro: "A transactional message was generated for your account.",
        facts: [],
        outro: "",
        link: "",
        linkCap: "",
      };
      break;
  }

  let text = doc.intro + "\n\n";
  for (const fact of doc.facts) {
    text += fact[0] + ": " + fact[1] + "\n";
  }
  if (doc.facts.length > 0) text += "\n";
  if (doc.link !== "") text += doc.link + "\n\n";
  text += doc.outro + "\n\n— Skeler Labs\nhttps://skelerlabs.vercel.app\n";

  let body = `<p style="margin:0 0 16px;">${htmlEscape(doc.intro)}</p>`;
  if (doc.facts.length > 0) {
    body +=
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
      `style="border:1px solid #262626;border-radius:6px;background:#0b0b0b;">`;
    doc.facts.forEach((fact, i) => {
      const top = i > 0 ? "border-top:1px solid #1f1f1f;" : "";
      body +=
        `<tr><td style="padding:10px 14px;${top}font-size:12px;color:#7f7f7f;width:42%;">` +
        htmlEscape(fact[0]) +
        `</td><td style="padding:10px 14px;${top}font-size:13px;color:#ededed;">` +
        htmlEscape(fact[1]) +
        `</td></tr>`;
    });
    body += `</table>`;
  }
  if (doc.link !== "") {
    body +=
      `<p style="margin:20px 0 0;"><a href="${htmlEscape(doc.link)}" ` +
      `style="display:inline-block;background:#e11d2e;color:#ffffff;text-decoration:none;font-weight:700;` +
      `font-size:14px;padding:12px 22px;border-radius:6px;">${htmlEscape(doc.linkCap)}</a></p>`;
  }
  body += `<p style="margin:18px 0 0;font-size:13px;color:#8a8a8a;">${htmlEscape(doc.outro)}</p>`;

  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"></head>` +
    `<body style="margin:0;padding:0;background:#080808;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#080808;padding:32px 12px;">` +
    `<tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
    `style="max-width:560px;background:#101010;border:1px solid #262626;border-radius:8px;overflow:hidden;` +
    `font-family:Arial,Helvetica,sans-serif;">` +
    `<tr><td style="height:4px;background:#e11d2e;font-size:0;line-height:0;">&nbsp;</td></tr>` +
    `<tr><td style="padding:26px 32px 0;font-family:'Courier New',monospace;font-size:12px;letter-spacing:0.28em;">` +
    `<span style="color:#8a8a8a;">SKELER</span><span style="color:#e11d2e;">LABS</span></td></tr>` +
    `<tr><td style="padding:18px 32px 0;"><h1 style="margin:0;font-size:23px;line-height:1.3;color:#ffffff;font-weight:700;">` +
    htmlEscape(doc.title) +
    `</h1></td></tr>` +
    `<tr><td style="padding:14px 32px 26px;font-size:15px;line-height:1.65;color:#c9c9c9;">${body}</td></tr>` +
    `<tr><td style="padding:18px 32px 26px;border-top:1px solid #222;font-size:11px;line-height:1.7;color:#7a7a7a;">` +
    `Skeler Security · skelerlabs.vercel.app<br>This is a transactional message about your Skeler Labs account.</td></tr>` +
    `</table></td></tr></table></body></html>`;

  return {
    subject: sanitizeHeader(doc.subject),
    text,
    html,
  };
}

// signRequest is the canonical form both sides hash: the timestamp, template
// and recipient, then each parameter as key:length:value in sorted key order.
function signRequest(
  secret: string,
  ts: string,
  template: string,
  to: string,
  data: Record<string, string>,
): string {
  let canonical = ts + "\n" + template + "\n" + to + "\n";
  const keys = Object.keys(data).sort();
  for (const key of keys) {
    const value = data[key] ?? "";
    canonical += key + ":" + Buffer.byteLength(value, "utf8") + ":" + value + "\n";
  }
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

function sortedRecord(data: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(data).sort()) {
    out[key] = data[key] ?? "";
  }
  return out;
}

export class MailSender {
  private opts: MailOptions;

  constructor(opts: MailOptions) {
    this.opts = opts;
  }

  enabled(): boolean {
    if (this.opts.relayUrl !== "" && this.opts.relaySecret !== "") return true;
    return this.opts.smtpHost !== "" && this.opts.smtpUser !== "" && this.opts.smtpPass !== "";
  }

  async send(out: Outbound): Promise<void> {
    if (!this.enabled()) throw new MailerDisabledError();
    const template = out.template.trim();
    if (!validTemplate(template)) {
      throw new Error(`mailer: invalid template ${JSON.stringify(template)}`);
    }
    const data = out.data ?? {};
    const msg: Outbound = { template, to: out.to, data };
    if (this.opts.relayUrl !== "" && this.opts.relaySecret !== "") {
      return this.sendRelay(msg);
    }
    return this.sendSMTP(msg);
  }

  private async sendRelay(out: Outbound): Promise<void> {
    try {
      parseMailAddress(out.to);
    } catch (err) {
      throw new Error(`mailer: invalid recipient: ${errMessage(err)}`, { cause: err });
    }

    const payload = JSON.stringify({
      data: sortedRecord(out.data),
      template: out.template,
      to: out.to,
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const signature = signRequest(this.opts.relaySecret, ts, out.template, out.to, out.data);

    let req: Request;
    try {
      req = new Request(this.opts.relayUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          [TIMESTAMP_HEADER]: ts,
          [SIGNATURE_HEADER]: signature,
        },
        body: payload,
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`mailer: build relay request: ${errMessage(err)}`);
    }

    let res: Response;
    try {
      res = await fetch(req);
    } catch (err) {
      throw new Error(`mailer: relay request: ${errMessage(err)}`);
    }

    if (res.status >= 200 && res.status < 300) {
      await readLimitedSafe(res, 4 << 10);
      return;
    }
    const body = await readLimitedSafe(res, 2 << 10);
    throw new Error(`mailer: relay returned ${res.status}: ${body.toString("utf8").trim()}`);
  }

  private async sendSMTP(out: Outbound): Promise<void> {
    const doc = renderFallback(out);

    try {
      parseMailAddress(this.opts.from);
    } catch (err) {
      throw new Error(`mailer: invalid sender: ${errMessage(err)}`, { cause: err });
    }

    const host = this.opts.smtpHost;
    const port = this.opts.smtpPort === "" ? "465" : this.opts.smtpPort;
    const secure = port === "465";

    const transporter = createTransport({
      host,
      port: Number(port),
      secure,
      requireTLS: !secure,
      auth: {
        user: this.opts.smtpUser,
        pass: this.opts.smtpPass,
      },
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      tls: {
        minVersion: "TLSv1.2",
      },
    });

    try {
      await transporter.sendMail({
        from: this.opts.from,
        to: out.to,
        subject: doc.subject,
        text: doc.text,
        html: doc.html,
        messageId: `<${randomToken(16)}@skelerlabs.vercel.app>`,
        headers: {
          "Auto-Submitted": "auto-generated",
          "X-Mailer": "Skeler Labs",
        },
      });
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      const message = errMessage(err);
      if (code === "EAUTH") {
        throw new Error(`mailer: smtp auth: ${message}`, { cause: err });
      }
      if (code === "ETLS") {
        throw new Error(`mailer: smtp starttls: ${message}`, { cause: err });
      }
      if (code === "ECONNECTION" || code === "ETIMEDOUT" || code === "EDNS" || code === "ECONNREFUSED") {
        throw new Error(`mailer: smtp dial: ${message}`, { cause: err });
      }
      throw new Error(`mailer: smtp: ${message}`, { cause: err });
    }
  }
}
