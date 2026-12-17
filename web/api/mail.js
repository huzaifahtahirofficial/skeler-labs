"use strict";

/*
 * Skeler Labs — transactional mail relay.
 *
 * Render's free web services cannot open outbound SMTP connections, so the Go
 * API posts a template name and its parameters here over HTTPS. This function
 * is the only place that holds the mailbox credentials.
 *
 * Hardening rules:
 *   - The caller cannot supply HTML, a subject, or (for operator alerts) the
 *     recipient. Only fixed templates below can be sent.
 *   - The sender is fixed from MAIL_FROM; the relay never derives it from the
 *     request.
 *   - Every request is signed with HMAC-SHA256 over a canonical string that
 *     includes a Unix timestamp, so a captured request cannot be replayed after
 *     five minutes or redirected to another recipient.
 *   - Requests are rate limited per client IP and per template.
 */

const crypto = require("crypto");
const nodemailer = require("nodemailer");

const MAX_BODY = 64 * 1024;
const MAX_CLOCK_SKEW_SECONDS = 300;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

let transport = null;

function getTransport() {
  if (transport) return transport;
  const host = process.env.SMTP_HOST || "smtp.stackmail.com";
  const port = Number(process.env.SMTP_PORT || 465);
  transport = nodemailer.createTransport({
    host: host,
    port: port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: { minVersion: "TLSv1.2" },
  });
  return transport;
}

/* ------------------------------------------------------------- signatures */

function canonicalRequest(timestamp, template, recipient, data) {
  const keys = Object.keys(data || {}).sort();
  let out = timestamp + "\n" + template + "\n" + recipient + "\n";
  for (const key of keys) {
    const value = String(data[key] == null ? "" : data[key]);
    out += key + ":" + Buffer.byteLength(value, "utf8") + ":" + value + "\n";
  }
  return out;
}

function verifySignature(req, template, recipient, data) {
  const secret = process.env.MAIL_RELAY_SECRET || "";
  if (secret.length < 32) return "not_configured";

  const timestamp = String(req.headers["x-skeler-timestamp"] || "").trim();
  const signature = String(req.headers["x-skeler-signature"] || "").trim();
  if (!/^\d{9,12}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)) {
    return "unauthorized";
  }

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) {
    return "stale_request";
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(canonicalRequest(timestamp, template, recipient, data))
    .digest();
  const got = Buffer.from(signature, "hex");
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) {
    return "unauthorized";
  }
  return "";
}

/* ----------------------------------------------------------- rate limits */

const RATE_WINDOW_MS = 60 * 1000;
const limits = new Map();

function allow(key, limit) {
  const now = Date.now();
  if (limits.size > 2000) {
    for (const [k, v] of limits) {
      if (v.reset <= now) limits.delete(k);
    }
  }
  const bucket = limits.get(key);
  if (!bucket || bucket.reset <= now) {
    limits.set(key, { count: 1, reset: now + RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

/* ----------------------------------------------------------------- helpers */

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function factsTable(rows) {
  const items = rows.filter(function (row) {
    return row && row[1] !== undefined && row[1] !== null && String(row[1]).trim() !== "";
  });
  if (!items.length) return "";
  let out =
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ' +
    'style="border:1px solid #262626;border-radius:6px;background:#0b0b0b;">';
  items.forEach(function (row, index) {
    const top = index > 0 ? "border-top:1px solid #1f1f1f;" : "";
    out +=
      '<tr><td style="padding:10px 14px;' + top + 'font-size:12px;color:#7f7f7f;width:42%;">' +
      esc(row[0]) + "</td><td style=\"padding:10px 14px;" + top +
      'font-size:13px;color:#ededed;">' + esc(row[1]) + "</td></tr>";
  });
  return out + "</table>";
}

function button(href, label) {
  if (!href) return "";
  return (
    '<p style="margin:20px 0 0;"><a href="' + esc(href) + '" ' +
    'style="display:inline-block;background:#e11d2e;color:#ffffff;text-decoration:none;font-weight:700;' +
    'font-size:14px;padding:12px 22px;border-radius:6px;">' + esc(label) + "</a></p>"
  );
}

function frame(title, preheader, body, note) {
  const footerNote = note
    ? '<tr><td style="padding:0 32px 22px;font-size:12px;line-height:1.6;color:#7f7f7f;">' + esc(note) + "</td></tr>"
    : "";
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    "<title>" + esc(title) + "</title></head>" +
    '<body style="margin:0;padding:0;background:#080808;">' +
    '<div style="display:none;max-height:0;overflow:hidden;opacity:0;">' + esc(preheader) + "</div>" +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#080808;padding:32px 12px;">' +
    '<tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ' +
    'style="max-width:560px;background:#101010;border:1px solid #262626;border-radius:8px;overflow:hidden;' +
    'font-family:Arial,Helvetica,sans-serif;">' +
    '<tr><td style="height:4px;background:#e11d2e;font-size:0;line-height:0;">&nbsp;</td></tr>' +
    '<tr><td style="padding:26px 32px 0;font-family:\'Courier New\',monospace;font-size:12px;letter-spacing:0.28em;">' +
    '<span style="color:#8a8a8a;">SKELER</span><span style="color:#e11d2e;">LABS</span></td></tr>' +
    '<tr><td style="padding:18px 32px 0;"><h1 style="margin:0;font-size:23px;line-height:1.3;color:#ffffff;' +
    'font-family:Arial,Helvetica,sans-serif;font-weight:700;">' + esc(title) + "</h1></td></tr>" +
    '<tr><td style="padding:14px 32px 26px;font-size:15px;line-height:1.65;color:#c9c9c9;' +
    'font-family:Arial,Helvetica,sans-serif;">' + body + "</td></tr>" +
    footerNote +
    '<tr><td style="padding:18px 32px 26px;border-top:1px solid #222;font-size:11px;line-height:1.7;color:#7a7a7a;' +
    "font-family:Arial,Helvetica,sans-serif;\">Skeler Security · " +
    '<a href="https://skelerlabs.vercel.app" style="color:#9a9a9a;">skelerlabs.vercel.app</a><br>' +
    'Support: <a href="https://wa.me/923292244004" style="color:#9a9a9a;">WhatsApp +92 329 2244004</a><br>' +
    "This is a transactional message about your Skeler Labs account.</td></tr>" +
    "</table></td></tr></table></body></html>"
  );
}

const SUPPORT = "https://wa.me/923292244004";

/* --------------------------------------------------------------- templates */

const TEMPLATES = {
  verification: {
    audience: "customer",
    subject: () => "Verify your Skeler Labs email",
    render: function (d) {
      const link = d.link || "";
      const text =
        "Welcome to Skeler Labs, " + (d.handle || "operator") + ".\n\n" +
        "Confirm " + (d.email || "your address") + " to finish setting up your operator account:\n\n" +
        link + "\n\n" +
        "The link expires in 24 hours and can only be used once.\n" +
        "If you did not create this account, ignore this email — no access is granted until the address is confirmed.\n\n" +
        "— Skeler Labs\nhttps://skelerlabs.vercel.app\nSupport: +92 329 2244004";

      const body =
        '<p style="margin:0 0 16px;">Welcome to the range, <strong>' + esc(d.handle) + "</strong>.</p>" +
        '<p style="margin:0 0 18px;">Confirm <strong>' + esc(d.email) + "</strong> to finish setting up your operator account.</p>" +
        button(link, "Verify email") +
        '<p style="margin:18px 0 6px;font-size:12px;color:#8a8a8a;">Button not working? Paste this link into your browser:</p>' +
        '<p style="margin:0;font-size:12px;color:#8a8a8a;word-break:break-all;"><a href="' + esc(link) +
        '" style="color:#e11d2e;">' + esc(link) + "</a></p>" +
        '<p style="margin:18px 0 0;font-size:13px;color:#8a8a8a;">This link expires in 24 hours and works once. ' +
        "If you did not create this account, ignore this email — no access is granted until the address is confirmed.</p>";

      return { text: text, html: frame("Confirm your email", "One click confirms your address for Skeler Labs.", body) };
    },
  },

  password_reset: {
    audience: "customer",
    subject: () => "Reset your Skeler Labs password",
    render: function (d) {
      const link = d.link || "";
      const text =
        "A password reset was requested for " + (d.email || "your account") + ".\n\n" +
        "Choose a new password here:\n\n" +
        link + "\n\n" +
        "The link expires in 60 minutes and can only be used once. Every device is signed out when the password changes.\n" +
        "If you did not request this, ignore this email — the password stays unchanged.\n\n" +
        "— Skeler Labs\nhttps://skelerlabs.vercel.app\nSupport: +92 329 2244004";

      const body =
        '<p style="margin:0 0 16px;">A password reset was requested for <strong>' + esc(d.handle || "your account") + "</strong>.</p>" +
        '<p style="margin:0 0 18px;">Choose a new password for <strong>' + esc(d.email) + "</strong>. " +
        "Every signed-in device is pushed out when it changes.</p>" +
        button(link, "Choose a new password") +
        '<p style="margin:18px 0 6px;font-size:12px;color:#8a8a8a;">Button not working? Paste this link into your browser:</p>' +
        '<p style="margin:0;font-size:12px;color:#8a8a8a;word-break:break-all;"><a href="' + esc(link) +
        '" style="color:#e11d2e;">' + esc(link) + "</a></p>" +
        '<p style="margin:18px 0 0;font-size:13px;color:#8a8a8a;">This link expires in 60 minutes and works once. ' +
        "If you did not request it, ignore this email — the password is unchanged.</p>";

      return { text: text, html: frame("Reset your password", "Choose a new password for Skeler Labs.", body) };
    },
  },

  payment_received: {
    audience: "customer",
    subject: (d) => "Receipt received — " + (d.plan || "Membership") + " · " + (d.months || ""),
    render: function (d) {
      const rows = [
        ["Plan", d.plan],
        ["Term", d.months],
        ["Amount", d.amount],
        ["Method", d.method],
        ["Reference", d.reference],
        ["Submitted", d.submitted],
        ["Refund window", d.refundUntil ? "Until " + d.refundUntil : ""],
        ["Screenshot deleted", d.purgeOn],
      ];
      const text =
        "Receipt received.\n\n" +
        "We have your receipt for " + (d.amount || "") + " (" + (d.plan || "") + ", " + (d.months || "") + ").\n" +
        "An administrator reviews the screenshot and amount before access is granted.\n\n" +
        rows.filter((r) => r[1]).map((r) => r[0] + ": " + r[1]).join("\n") + "\n\n" +
        "Refunds can only be requested within 48 hours of payment. The screenshot is deleted after 3 business days — keep your own copy.\n\n" +
        "Questions? WhatsApp +92 329 2244004 and quote reference " + (d.reference || "") + ".\n\n" +
        "— Skeler Labs\nhttps://skelerlabs.vercel.app";

      const body =
        '<p style="margin:0 0 16px;">We have your receipt and it is queued for review.</p>' +
        factsTable(rows) +
        '<p style="margin:18px 0 0;font-size:13px;color:#b5b5b5;">An administrator checks the screenshot and amount before access is granted. ' +
        "You will get another email when the payment is approved.</p>" +
        '<p style="margin:12px 0 0;font-size:13px;color:#8a8a8a;">Refunds can only be requested within 48 hours of payment' +
        (d.refundUntil ? " (until <strong style=\"color:#d0d0d0;\">" + esc(d.refundUntil) + "</strong>)" : "") +
        ". The screenshot is deleted after 3 business days" +
        (d.purgeOn ? ", on " + esc(d.purgeOn) : "") + ". Keep your own copy for your records.</p>" +
        '<p style="margin:12px 0 0;font-size:13px;color:#8a8a8a;">Need help? Message <a href="' + SUPPORT +
        '" style="color:#e11d2e;">+92 329 2244004</a>' +
        (d.reference ? " and quote reference <span style=\"font-family:'Courier New',monospace;color:#d0d0d0;\">" + esc(d.reference) + "</span>" : "") +
        ".</p>";

      return { text: text, html: frame("Receipt received", "Your payment is queued for manual verification.", body) };
    },
  },

  payment_alert: {
    audience: "admin",
    subject: (d) => "New receipt — " + (d.handle || "operator") + " · " + (d.amount || ""),
    render: function (d) {
      const rows = [
        ["Operator", d.operator],
        ["Plan", d.plan],
        ["Term", d.months],
        ["Amount", d.amount],
        ["Method", d.method],
        ["Reference", d.reference],
        ["Submitted", d.submitted],
        ["Refund until", d.refundUntil],
        ["Note", d.note],
      ];
      const text =
        "New payment receipt.\n\n" +
        rows.filter((r) => r[1]).map((r) => r[0] + ": " + r[1]).join("\n") + "\n\n" +
        "Review it: " + (d.queueUrl || "") + "\n\n— Skeler Labs";

      const body =
        '<p style="margin:0 0 16px;">A receipt is waiting in the billing queue.</p>' +
        factsTable(rows) +
        button(d.queueUrl, "Open billing queue");

      return {
        text: text,
        html: frame(
          "New receipt submitted",
          (d.handle || "An operator") + " paid " + (d.amount || "") + " by " + (d.method || "transfer") + ".",
          body
        ),
      };
    },
  },

  payment_approved: {
    audience: "customer",
    subject: () => "Pro access activated — Skeler Labs",
    render: function (d) {
      const rows = [
        ["Plan", d.plan],
        ["Term", d.months],
        ["Amount", d.amount],
        ["Active until", d.expiry],
      ];
      const text =
        "Payment approved. Pro access is active.\n\n" +
        rows.filter((r) => r[1]).map((r) => r[0] + ": " + r[1]).join("\n") + "\n\n" +
        "Every lab, monthly drop and the retired premium archive are open on your account.\n" +
        "Manage it here: " + (d.accountUrl || "") + "\n\n— Skeler Labs\nhttps://skelerlabs.vercel.app";

      const body =
        '<p style="margin:0 0 16px;">Your payment was verified. <strong>Pro access is active.</strong></p>' +
        factsTable(rows) +
        '<p style="margin:18px 0 0;font-size:13px;color:#b5b5b5;">Every lab, monthly drop and the retired premium archive are open on your account.</p>' +
        button(d.accountUrl, "View membership");

      return { text: text, html: frame("Pro access is active", "Your payment was verified.", body) };
    },
  },

  payment_rejected: {
    audience: "customer",
    subject: () => "Receipt could not be verified — Skeler Labs",
    render: function (d) {
      const rows = [
        ["Plan", d.plan],
        ["Term", d.months],
        ["Amount", d.amount],
        ["Reference", d.reference],
        ["Reason", d.reason],
      ];
      const text =
        "We could not verify your payment receipt.\n\n" +
        rows.filter((r) => r[1]).map((r) => r[0] + ": " + r[1]).join("\n") + "\n\n" +
        "Send a clearer screenshot — showing the amount, date and transaction reference — on WhatsApp +92 329 2244004, " +
        "or submit a new receipt from the upgrade page.\n\n— Skeler Labs\nhttps://skelerlabs.vercel.app";

      const body =
        '<p style="margin:0 0 16px;">The receipt could not be verified, so no access was granted.</p>' +
        factsTable(rows) +
        '<p style="margin:18px 0 0;font-size:13px;color:#b5b5b5;">Send a clearer screenshot — showing the amount, date and ' +
        "transaction reference — on WhatsApp, or submit a new receipt from the upgrade page.</p>" +
        button(SUPPORT, "Message support");

      return { text: text, html: frame("Receipt could not be verified", "No access was granted.", body) };
    },
  },

  delivery_failure: {
    audience: "admin",
    subject: (d) => "Mail delivery failed — " + (d.template || "unknown"),
    render: function (d) {
      const rows = [
        ["Template", d.template],
        ["Recipient", d.recipient],
        ["Attempts", d.attempts],
        ["Last error", d.lastError],
        ["Detected", d.when],
      ];
      const text =
        "A transactional email exhausted its retries.\n\n" +
        rows.filter((r) => r[1]).map((r) => r[0] + ": " + r[1]).join("\n") + "\n\n" +
        "The account state is unaffected; only the notification is missing.\n\n— Skeler Labs";

      const body =
        '<p style="margin:0 0 16px;">A queued message exhausted its retries and was not delivered.</p>' +
        factsTable(rows) +
        '<p style="margin:18px 0 0;font-size:13px;color:#b5b5b5;">The account state is unaffected. Check the mailbox ' +
        "credentials, the relay deployment and the recipient address.</p>";

      return { text: text, html: frame("Transactional mail did not go out", "A queued message failed.", body) };
    },
  },
};

/* ------------------------------------------------------------------ input */

async function readPayload(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string" && req.body.length) return JSON.parse(req.body);
  if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString("utf8") || "{}");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("payload_too_large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function readData(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  const keys = Object.keys(raw);
  if (keys.length > 20) return null;
  for (const key of keys) {
    if (!/^[a-z][a-z0-9_]{1,40}$/i.test(key)) return null;
    const value = raw[key];
    if (value !== null && typeof value !== "string") return null;
    if (value && value.length > 2000) return null;
    out[key] = value == null ? "" : value;
  }
  return out;
}

function clientIP(req) {
  // Vercel sets x-real-ip at the edge. Fall back to the last x-forwarded-for
  // hop, which is the one the proxy appended, rather than the client-supplied
  // first entry that would let a caller rotate rate-limit buckets.
  const real = String(req.headers["x-real-ip"] || "").trim();
  if (real) return real;
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",");
  const last = forwarded[forwarded.length - 1].trim();
  return last || String(req.socket && req.socket.remoteAddress) || "unknown";
}

function validRecipient(to) {
  return to.length <= 254 && EMAIL_RE.test(to);
}

/* ----------------------------------------------------------------- handler */

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const from = String(process.env.MAIL_FROM || "").trim();
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS || !from) {
    res.status(503).json({ error: "mail_not_configured" });
    return;
  }

  let payload;
  try {
    payload = await readPayload(req);
  } catch (err) {
    res.status(400).json({ error: "invalid_body" });
    return;
  }

  const templateName = String((payload && payload.template) || "").trim();
  const template = TEMPLATES[templateName];
  if (!template) {
    res.status(422).json({ error: "unknown_template" });
    return;
  }

  const data = readData(payload && payload.data);
  if (!data) {
    res.status(422).json({ error: "invalid_data" });
    return;
  }

  const requestedTo = String((payload && payload.to) || "").trim();
  const recipient = template.audience === "admin" ? String(process.env.MAIL_ADMIN || "").trim() : requestedTo;
  if (!recipient || !validRecipient(recipient)) {
    res.status(422).json({ error: template.audience === "admin" ? "admin_recipient_missing" : "invalid_recipient" });
    return;
  }

  const authError = verifySignature(req, templateName, requestedTo, data);
  if (authError) {
    res.status(authError === "stale_request" ? 408 : authError === "not_configured" ? 503 : 401).json({ error: authError });
    return;
  }

  const ip = clientIP(req);
  if (!allow("ip:" + ip, 60) || !allow("tpl:" + templateName, 30) || !allow("global", 150)) {
    res.setHeader("Retry-After", "60");
    res.status(429).json({ error: "rate_limited" });
    return;
  }

  const rendered = template.render(data);
  const subject = String(template.subject(data) || "Skeler Labs").slice(0, 200).replace(/[\r\n]/g, " ").trim();
  if (!subject) {
    res.status(422).json({ error: "invalid_subject" });
    return;
  }

  try {
    await getTransport().sendMail({
      from: from,
      to: recipient,
      replyTo: process.env.MAIL_REPLY_TO || undefined,
      subject: subject,
      text: rendered.text,
      html: rendered.html,
      headers: {
        "Auto-Submitted": "auto-generated",
        "X-Mailer": "Skeler Labs",
      },
    });
  } catch (err) {
    console.error("mail relay failed", templateName, err && err.message ? err.message : err);
    res.status(502).json({ error: "delivery_failed" });
    return;
  }

  res.status(200).json({ ok: true, template: templateName });
};

// Exported for the parity test that keeps the Go signer and this canonical
// form byte-for-byte identical.
module.exports.canonicalRequest = canonicalRequest;
