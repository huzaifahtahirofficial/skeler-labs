// Short-lived Cloudflare R2 (S3-compatible) URL signer.
//
// Payloads live in a private bucket. Nothing is served publicly: the API
// authorises a viewer with the normal plan/ticket checks and only then hands
// out a presigned GET that expires in minutes. Administrators upload directly
// from the browser with a presigned PUT, so multi-gigabyte appliances never
// pass through the API process.

import { Buffer } from "node:buffer";
import { createHash, createHmac } from "node:crypto";

const ALGORITHM = "AWS4-HMAC-SHA256";
const SERVICE = "s3";
const UNSIGNED_HASH = "UNSIGNED-PAYLOAD";
const MAX_EXPIRES_SEC = 7 * 24 * 60 * 60;
const REGION = "auto";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  jurisdiction: string;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Rejects configurations with only some of the four core fields set; returns
// null when all four core fields are empty.
export function createR2(cfg: R2Config): R2 | null {
  const account = (cfg.accountId ?? "").trim();
  const access = (cfg.accessKeyId ?? "").trim();
  const secret = (cfg.secretAccessKey ?? "").trim();
  const bucket = (cfg.bucket ?? "").trim();
  const jurisdiction = (cfg.jurisdiction ?? "").trim().toLowerCase();

  if (account === "" && access === "" && secret === "" && bucket === "") {
    return null;
  }
  if (account === "" || access === "" || secret === "" || bucket === "") {
    throw new Error(
      "R2 configuration is incomplete: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET together",
    );
  }
  if (/[/. ]/.test(account)) {
    throw new Error("R2_ACCOUNT_ID must be the bare account id");
  }
  if (bucket.length < 3 || bucket.length > 63) {
    throw new Error("R2_BUCKET must be 3–63 characters");
  }
  if (jurisdiction !== "" && jurisdiction !== "eu" && jurisdiction !== "fedramp") {
    throw new Error("R2_JURISDICTION must be empty, eu or fedramp");
  }

  let host = account + ".r2.cloudflarestorage.com";
  if (jurisdiction !== "") {
    // EU and FedRAMP buckets answer on a jurisdiction-specific host, and the
    // host is part of the signature, so presigning must use it too.
    host = account + "." + jurisdiction + ".r2.cloudflarestorage.com";
  }

  return new R2(host, bucket, access, secret);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function amzDate(now: Date): string {
  return (
    pad(now.getUTCFullYear(), 4) +
    pad(now.getUTCMonth() + 1, 2) +
    pad(now.getUTCDate(), 2) +
    "T" +
    pad(now.getUTCHours(), 2) +
    pad(now.getUTCMinutes(), 2) +
    pad(now.getUTCSeconds(), 2) +
    "Z"
  );
}

function dateStamp(now: Date): string {
  return (
    pad(now.getUTCFullYear(), 4) +
    pad(now.getUTCMonth() + 1, 2) +
    pad(now.getUTCDate(), 2)
  );
}

function hmacSHA256(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function hexSHA256(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function signingKey(secret: string, date: string, region: string, svc: string): Buffer {
  const kDate = hmacSHA256(Buffer.from("AWS4" + secret, "utf8"), date);
  const kRegion = hmacSHA256(kDate, region);
  const kService = hmacSHA256(kRegion, svc);
  return hmacSHA256(kService, "aws4_request");
}

// uriEncode follows the AWS SigV4 rules: unreserved characters stay, every
// other byte is percent-encoded in uppercase. Slashes are preserved for object
// paths and encoded inside query values.
function uriEncode(raw: string, encodeSlash: boolean): string {
  const bytes = Buffer.from(raw, "utf8");
  let out = "";
  for (const b of bytes) {
    if (
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x2d || // -
      b === 0x5f || // _
      b === 0x2e || // .
      b === 0x7e // ~
    ) {
      out += String.fromCharCode(b);
    } else if (b === 0x2f && !encodeSlash) {
      out += "/";
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function canonicalQuery(params: Record<string, string>): string {
  const keys = Object.keys(params).sort(byteCompare);
  const parts: string[] = [];
  for (const key of keys) {
    parts.push(uriEncode(key, true) + "=" + uriEncode(params[key], true));
  }
  return parts.join("&");
}

function isTSpecial(c: number): boolean {
  switch (c) {
    case 0x28: // (
    case 0x29: // )
    case 0x3c: // <
    case 0x3e: // >
    case 0x40: // @
    case 0x2c: // ,
    case 0x3b: // ;
    case 0x3a: // :
    case 0x5c: // \
    case 0x22: // "
    case 0x2f: // /
    case 0x5b: // [
    case 0x5d: // ]
    case 0x3f: // ?
    case 0x3d: // =
      return true;
    default:
      return false;
  }
}

function isTokenChar(c: number): boolean {
  if (c >= 0x30 && c <= 0x39) return true;
  if (c >= 0x61 && c <= 0x7a) return true;
  if (c >= 0x41 && c <= 0x5a) return true;
  switch (c) {
    case 0x21: // !
    case 0x23: // #
    case 0x24: // $
    case 0x25: // %
    case 0x26: // &
    case 0x27: // '
    case 0x2a: // *
    case 0x2b: // +
    case 0x2d: // -
    case 0x2e: // .
    case 0x5e: // ^
    case 0x5f: // _
    case 0x60: // `
    case 0x7b: // {
    case 0x7c: // |
    case 0x7d: // }
    case 0x7e: // ~
      return true;
    default:
      return false;
  }
}

function isToken(s: string): boolean {
  if (s === "") return false;
  for (const b of Buffer.from(s, "utf8")) {
    if (!isTokenChar(b)) return false;
  }
  return true;
}

function needsEncoding(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if ((cp < 0x20 || cp > 0x7e) && cp !== 0x09) return true;
  }
  return false;
}

// Mirrors Go's mime.FormatMediaType.
function formatMediaType(t: string, param: Record<string, string>): string {
  let out = "";
  const slash = t.indexOf("/");
  if (slash < 0) {
    if (!isToken(t)) return "";
    out += t.toLowerCase();
  } else {
    const major = t.slice(0, slash);
    const sub = t.slice(slash + 1);
    if (!isToken(major) || !isToken(sub)) return "";
    out += major.toLowerCase() + "/" + sub.toLowerCase();
  }

  for (const attribute of Object.keys(param).sort(byteCompare)) {
    const value = param[attribute] ?? "";
    out += "; ";
    if (!isToken(attribute)) return "";
    out += attribute.toLowerCase();

    const needEnc = needsEncoding(value);
    if (needEnc) out += "*";
    out += "=";

    if (needEnc) {
      out += "utf-8''";
      const bytes = Buffer.from(value, "utf8");
      let offset = 0;
      for (let index = 0; index < bytes.length; index++) {
        const ch = bytes[index];
        if (
          ch <= 0x20 ||
          ch >= 0x7f ||
          ch === 0x2a ||
          ch === 0x27 ||
          ch === 0x25 ||
          isTSpecial(ch)
        ) {
          out += bytes.subarray(offset, index).toString("utf8");
          offset = index + 1;
          out += "%" + ch.toString(16).toUpperCase().padStart(2, "0");
        }
      }
      out += bytes.subarray(offset).toString("utf8");
      continue;
    }

    if (isToken(value)) {
      out += value;
      continue;
    }

    out += '"';
    let offset = 0;
    for (let index = 0; index < value.length; index++) {
      const character = value[index];
      if (character === '"' || character === "\\") {
        out += value.slice(offset, index);
        offset = index;
        out += "\\";
      }
    }
    out += value.slice(offset);
    out += '"';
  }
  return out;
}

export class R2 {
  private readonly host: string;
  private readonly bucketName: string;
  private readonly accessKey: string;
  private readonly secretKey: string;

  constructor(host: string, bucket: string, accessKey: string, secretKey: string) {
    this.host = host;
    this.bucketName = bucket;
    this.accessKey = accessKey;
    this.secretKey = secretKey;
  }

  bucket(): string {
    return this.bucketName;
  }

  // Returns a URL the browser can PUT a file body to. The body is not hashed,
  // which is what makes streaming a large appliance from the browser possible.
  presignPut(
    key: string,
    contentType: string,
    ttlMs: number,
  ): { url: string; expiresAt: Date } {
    void contentType;
    return this.presign("PUT", key, {}, ttlMs);
  }

  // Returns a URL that downloads one object. filename, when set, is returned
  // as an attachment name with a generic binary content type.
  presignGet(
    key: string,
    filename: string,
    ttlMs: number,
  ): { url: string; expiresAt: Date } {
    const extra: Record<string, string> = {};
    if (filename !== "") {
      extra["response-content-disposition"] = formatMediaType("attachment", {
        filename,
      });
      extra["response-content-type"] = "application/octet-stream";
    }
    return this.presign("GET", key, extra, ttlMs);
  }

  private presign(
    method: string,
    key: string,
    extra: Record<string, string>,
    ttlMs: number,
  ): { url: string; expiresAt: Date } {
    const rawKey = key.trim().replace(/^\/+/, "");
    if (rawKey === "" || rawKey.includes("..")) {
      throw new Error("invalid object key");
    }
    let ttl = ttlMs;
    if (!(ttl > 0)) ttl = 10 * 60 * 1000;
    if (ttl > MAX_EXPIRES_SEC * 1000) ttl = MAX_EXPIRES_SEC * 1000;

    const now = new Date();
    const amz = amzDate(now);
    const stamp = dateStamp(now);
    const scope = stamp + "/" + REGION + "/" + SERVICE + "/aws4_request";

    const canonicalURI =
      "/" + uriEncode(this.bucketName, false) + "/" + uriEncode(rawKey, false);
    const query: Record<string, string> = {
      "X-Amz-Algorithm": ALGORITHM,
      "X-Amz-Credential": this.accessKey + "/" + scope,
      "X-Amz-Date": amz,
      "X-Amz-Expires": String(Math.trunc(ttl / 1000)),
      "X-Amz-SignedHeaders": "host",
    };
    for (const [k, v] of Object.entries(extra)) {
      query[k] = v;
    }
    const cq = canonicalQuery(query);

    const canonicalHeaders = "host:" + this.host + "\n";
    const signedHeaders = "host";
    const canonicalRequest = [
      method,
      canonicalURI,
      cq,
      canonicalHeaders,
      signedHeaders,
      UNSIGNED_HASH,
    ].join("\n");

    const stringToSign = [
      ALGORITHM,
      amz,
      scope,
      hexSHA256(canonicalRequest),
    ].join("\n");

    const signature = hmacSHA256(
      signingKey(this.secretKey, stamp, REGION, SERVICE),
      stringToSign,
    ).toString("hex");

    const rawURL =
      "https://" +
      this.host +
      canonicalURI +
      "?" +
      cq +
      "&X-Amz-Signature=" +
      signature;
    try {
      new URL(rawURL);
    } catch (err) {
      throw new Error(`build presigned url: ${errMessage(err)}`);
    }
    return { url: rawURL, expiresAt: new Date(now.getTime() + ttl) };
  }
}
