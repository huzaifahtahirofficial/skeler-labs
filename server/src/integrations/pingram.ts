// Transactional SMS through the Pingram API.
//
// The API takes a dashboard-configured notification type plus the recipient
// and message: POST /sms with {"type","to","message"}. The type is what maps a
// send to a template and sender on Pingram's side.

import { Buffer } from "node:buffer";

const DEFAULT_BASE_URL = "https://api.pingram.io";
const DEFAULT_NOTIFICATION_TYPE = "otp";
const REQUEST_TIMEOUT_MS = 12_000;

export class PingramDisabledError extends Error {
  constructor(message = "sms delivery is not configured") {
    super(message);
    this.name = "PingramDisabledError";
  }
}

export interface PingramOptions {
  apiKey: string;
  baseUrl: string;
  notificationType: string;
  sender: string;
}

interface CallOpts {
  signal?: AbortSignal;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function trimRightSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

async function readLimited(res: Response, limit: number): Promise<Buffer> {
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
    // return what was read so far for the error excerpt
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

export class PingramClient {
  private apiKey: string;
  private baseUrl: string;
  private notificationType: string;
  private sender: string;

  constructor(opts: PingramOptions) {
    const base = trimRightSlash((opts.baseUrl ?? "").trim());
    this.baseUrl = base === "" ? DEFAULT_BASE_URL : base;
    const kind = (opts.notificationType ?? "").trim();
    this.notificationType = kind === "" ? DEFAULT_NOTIFICATION_TYPE : kind;
    this.apiKey = (opts.apiKey ?? "").trim();
    this.sender = (opts.sender ?? "").trim();
  }

  enabled(): boolean {
    return this.apiKey !== "";
  }

  async send(to: string, message: string, opts?: CallOpts): Promise<void> {
    if (!this.enabled()) throw new PingramDisabledError();

    const payload: Record<string, string> = {};
    if (this.sender !== "") payload["from"] = this.sender;
    payload["message"] = message;
    payload["to"] = to;
    payload["type"] = this.notificationType;
    const body = JSON.stringify(payload);

    let req: Request;
    try {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const combined = opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      req = new Request(this.baseUrl + "/sms", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + this.apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body,
        signal: combined,
      });
    } catch (err) {
      throw new Error(`pingram request: ${errMessage(err)}`);
    }

    let res: Response;
    try {
      res = await fetch(req);
    } catch (err) {
      throw new Error(`pingram send: ${errMessage(err)}`);
    }

    if (res.status >= 200 && res.status < 300) {
      await readLimited(res, 4096);
      return;
    }
    const excerpt = await readLimited(res, 200);
    throw new Error(
      `pingram rejected the message: status ${res.status}: ${excerpt.toString("utf8").trim()}`,
    );
  }
}
