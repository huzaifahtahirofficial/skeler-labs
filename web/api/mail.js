"use strict";

/*
 * Skeler Labs — transactional mail relay.
 *
 * Render's free web services cannot open outbound SMTP connections, so the Go
 * API posts an already-rendered message here over HTTPS. This function is the
 * only place that holds the mailbox credentials, and it authenticates the API
 * with a shared secret. Deployed on Vercel (Node runtime), where 465/587 are
 * reachable.
 */

const crypto = require("crypto");
const nodemailer = require("nodemailer");

const MAX_TEXT = 200 * 1024;
const MAX_HTML = 400 * 1024;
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

function authorized(req) {
  const expected = process.env.MAIL_RELAY_SECRET || "";
  if (expected.length < 24) return false;
  const header = String(req.headers.authorization || "");
  if (!header.startsWith("Bearer ")) return false;
  const got = Buffer.from(header.slice(7), "utf8");
  const want = Buffer.from(expected, "utf8");
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

async function readPayload(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.length) return JSON.parse(req.body);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error("payload_too_large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  if (!authorized(req)) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) {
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

  const to = String((payload && payload.to) || "").trim();
  const subject = String((payload && payload.subject) || "").trim();
  const text = String((payload && payload.text) || "");
  const html = String((payload && payload.html) || "");

  if (to.length > 254 || !EMAIL_RE.test(to)) {
    res.status(422).json({ error: "invalid_recipient" });
    return;
  }
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) {
    res.status(422).json({ error: "invalid_subject" });
    return;
  }
  if (text.length > MAX_TEXT || html.length > MAX_HTML) {
    res.status(413).json({ error: "message_too_large" });
    return;
  }

  const from = process.env.MAIL_FROM || '"Skeler Labs" <' + user + ">";

  try {
    await getTransport().sendMail({
      from: from,
      to: to,
      subject: subject,
      text: text,
      html: html || undefined,
      headers: {
        "Auto-Submitted": "auto-generated",
        "X-Mailer": "Skeler Labs",
      },
    });
  } catch (err) {
    console.error("mail relay failed", err && err.message ? err.message : err);
    res.status(502).json({ error: "delivery_failed" });
    return;
  }

  res.status(200).json({ ok: true });
};
