// Northflank Deployment Service client for paid lab sessions.
//
// Each paid session becomes one short-lived deployment service created from a
// public container image. The service carries the per-session LAB_FLAG, a
// public HTTP port on 8080, and an expiry so a lost database row cannot leave a
// container running indefinitely.

import { Buffer } from "node:buffer";

const DEFAULT_BASE_URL = "https://api.northflank.com/v1";

// Keeps a malformed or hostile upstream response from filling memory during an
// incident.
const MAX_API_RESPONSE = 1 << 20;

// Bounds how long the launcher waits for the edge hostname to answer after the
// container itself is healthy.
const PUBLIC_URL_WAIT_MS = 90_000;

// Pause between public reachability probes.
const PUBLIC_URL_INTERVAL_MS = 1_000;

// The provider does not publish an official rate limit, so the client paces
// itself. Reads and writes use separate buckets so a wall of status polls can
// never starve a launch's create call.
const READ_RATE_PER_SECOND = 8.0;
const READ_BURST = 8.0;
const WRITE_RATE_PER_SECOND = 6.0;
const WRITE_BURST = 6.0;

// Caps how many times a rate-limited create is tried.
const CREATE_RETRY_ATTEMPTS = 4;
const CREATE_RETRY_BASE_MS = 500;
const CREATE_RETRY_CAP_MS = 8_000;

// Keeps an absurd Retry-After value from stalling a launch past its own budget.
const MAX_RETRY_AFTER_MS = 30_000;

// Staggers status polls so many simultaneous launches do not arrive at the
// provider in lockstep.
const DEPLOY_POLL_BASE_MS = 3_000;
const DEPLOY_POLL_JITTER_MS = 1_000;

const REQUEST_TIMEOUT_MS = 30_000;
const PUBLIC_URL_PROBE_TIMEOUT_MS = 5_000;

export class NorthflankNotConfiguredError extends Error {
  constructor(message = "northflank: not configured") {
    super(message);
    this.name = "NorthflankNotConfiguredError";
  }
}

export class NorthflankServiceNotFoundError extends Error {
  constructor(message = "northflank: service not found") {
    super(message);
    this.name = "NorthflankServiceNotFoundError";
  }
}

export class NorthflankApiError extends Error {
  status: number;
  retryAfterMs: number;
  constructor(status: number, message: string, retryAfterMs = 0) {
    super(
      message === ""
        ? `northflank: api returned ${status}`
        : `northflank: api returned ${status}: ${message}`,
    );
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.name = "NorthflankApiError";
  }
}

export interface NorthflankOptions {
  apiKey: string;
  baseUrl?: string;
  projectId: string;
}

export interface DeploySpec {
  name: string;
  description: string;
  image: string;
  plan: string;
  instances: number;
  internalPort: number;
  portName: string;
  env: Record<string, string>;
  ttlMs: number;
  healthPath: string;
}

export interface Deployment {
  id: string;
  name: string;
  description?: string;
  status?: string;
  url?: string;
  createdAt?: Date;
}

interface CallOpts {
  signal?: AbortSignal;
}

interface PortData {
  name?: unknown;
  internalPort?: unknown;
  public?: unknown;
  protocol?: unknown;
  dns?: unknown;
}

interface ServiceData {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  ports?: unknown;
  createdAt?: unknown;
  status?: unknown;
}

interface ServiceEnvelope {
  data?: ServiceData | null;
}

interface ServiceListEnvelope {
  data?: { services?: unknown } | null;
  pagination?: { hasNextPage?: unknown; count?: unknown } | null;
}

interface PortsEnvelope {
  data?: { ports?: unknown } | null;
}

type TransportError = Error & { transport?: boolean };

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function trimRightSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function pathEscape(s: string): string {
  const bytes = Buffer.from(s, "utf8");
  let out = "";
  for (const b of bytes) {
    if (
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x2d ||
      b === 0x5f ||
      b === 0x2e ||
      b === 0x7e ||
      b === 0x24 ||
      b === 0x26 ||
      b === 0x2b ||
      b === 0x3a ||
      b === 0x3d ||
      b === 0x40
    ) {
      out += String.fromCharCode(b);
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const err = new Error("This operation was aborted");
  err.name = "AbortError";
  return err;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortReason(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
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
      if (total >= limit) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        break;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  return Buffer.concat(chunks, total);
}

function transportError(err: unknown): TransportError {
  const wrapped = new Error(`northflank: request: ${errMessage(err)}`, { cause: err }) as TransportError;
  wrapped.transport = true;
  return wrapped;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const ZERO_TIME = new Date("0001-01-01T00:00:00.000Z");

function parseCreatedAt(value: unknown): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new Error("northflank: decode response: invalid createdAt");
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`northflank: decode response: parsing time ${JSON.stringify(value)}`);
  }
  if (date.getTime() === ZERO_TIME.getTime()) return undefined;
  return date;
}

function serviceStatus(data: ServiceData | null | undefined): string {
  if (!data || typeof data.status !== "object" || data.status === null) return "";
  const status = data.status as Record<string, unknown>;
  const deployment = status.deployment;
  if (!deployment || typeof deployment !== "object") return "";
  return asString((deployment as Record<string, unknown>).status);
}

function toDeployment(
  data: ServiceData | null | undefined,
  includeUrl: boolean,
  includeCreatedAt: boolean,
): Deployment {
  const d = data ?? {};
  const out: Deployment = {
    id: asString(d.id),
    name: asString(d.name),
    description: asString(d.description),
    status: serviceStatus(d),
    url: includeUrl ? publicURL(asPorts(d.ports)) : "",
  };
  if (includeCreatedAt) {
    out.createdAt = parseCreatedAt(d.createdAt);
  }
  return out;
}

function asPorts(value: unknown): PortData[] {
  if (!Array.isArray(value)) return [];
  return value as PortData[];
}

function publicURL(ports: PortData[]): string {
  for (const port of ports) {
    if (!port || typeof port !== "object") continue;
    if (port.public !== true) continue;
    const dns = typeof port.dns === "string" ? port.dns.trim() : "";
    if (dns === "") continue;
    if (dns.startsWith("https://") || dns.startsWith("http://")) return dns;
    return "https://" + dns;
  }
  return "";
}

// Formats milliseconds the way Go's time.Duration.String does for the values
// used in error messages.
function goDuration(ms: number): string {
  if (ms === 0) return "0s";
  const neg = ms < 0;
  let rest = Math.abs(ms);
  const hours = Math.floor(rest / 3_600_000);
  rest -= hours * 3_600_000;
  const minutes = Math.floor(rest / 60_000);
  rest -= minutes * 60_000;
  const formatSeconds = (value: number): string => {
    const sec = value / 1000;
    if (Number.isInteger(sec)) return `${sec}s`;
    let text = sec.toFixed(3);
    text = text.replace(/0+$/, "").replace(/\.$/, "");
    return `${text}s`;
  };
  let out = "";
  if (hours > 0) {
    out += `${hours}h${minutes}m${formatSeconds(rest)}`;
  } else if (minutes > 0) {
    out += `${minutes}m${formatSeconds(rest)}`;
  } else if (rest >= 1000) {
    out += formatSeconds(rest);
  } else {
    out += `${rest}ms`;
  }
  return (neg ? "-" : "") + out;
}

function parseRetryAfter(value: string | null): number {
  if (value === null) return 0;
  const trimmed = value.trim();
  if (trimmed === "") return 0;
  let delay = 0;
  if (/^[+-]?\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(seconds) || seconds <= 0) return 0;
    delay = seconds * 1000;
  } else {
    const when = Date.parse(trimmed);
    if (Number.isNaN(when)) return 0;
    delay = when - Date.now();
    if (delay <= 0) return 0;
  }
  if (delay > MAX_RETRY_AFTER_MS) return MAX_RETRY_AFTER_MS;
  return delay;
}

class RequestLimiter {
  private rate: number;
  private burst: number;
  private tokens: number;
  private last: number;

  constructor(rate: number, burst: number) {
    this.rate = rate;
    this.burst = burst;
    this.tokens = burst;
    this.last = Date.now();
  }

  async wait(signal?: AbortSignal): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const waitMs = Math.max(1, Math.floor(((1 - this.tokens) / this.rate) * 1000));
      await sleepWithSignal(waitMs, signal);
    }
  }
}

function retryAfterOf(err: unknown): number {
  if (err instanceof NorthflankApiError) return err.retryAfterMs;
  return 0;
}

function isRateLimited(err: unknown): boolean {
  return err instanceof NorthflankApiError && err.status === 429;
}

function retryableError(err: unknown): boolean {
  if (err instanceof NorthflankApiError) {
    return err.status === 429 || err.status >= 500;
  }
  return Boolean(err && typeof err === "object" && (err as TransportError).transport === true);
}

// AWS "Decorrelated Jitter": min(cap, random_between(base, previous*3)).
function decorrelatedJitter(base: number, prev: number, cap: number): number {
  let upper = prev * 3;
  if (upper > cap) upper = cap;
  if (upper <= base) return base;
  return base + Math.floor(Math.random() * (upper - base + 1));
}

function pollDelay(lastErr: unknown): number {
  let delay =
    DEPLOY_POLL_BASE_MS -
    DEPLOY_POLL_JITTER_MS +
    Math.floor(Math.random() * (2 * DEPLOY_POLL_JITTER_MS + 1));
  const after = retryAfterOf(lastErr);
  if (after > 0) {
    delay = after + Math.floor(Math.random() * 500);
  }
  return delay;
}

async function retryRateLimited(signal: AbortSignal | undefined, fn: () => Promise<void>): Promise<void> {
  let prev = CREATE_RETRY_BASE_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      await fn();
      return;
    } catch (err) {
      if (!isRateLimited(err) || attempt >= CREATE_RETRY_ATTEMPTS) {
        throw err;
      }
      let delay = decorrelatedJitter(CREATE_RETRY_BASE_MS, prev, CREATE_RETRY_CAP_MS);
      prev = delay;
      const after = retryAfterOf(err);
      if (after > 0) {
        delay = after + Math.floor(Math.random() * 500);
      }
      await sleepWithSignal(delay, signal);
    }
  }
}

async function probePublicURL(rawURL: string, signal: AbortSignal | undefined): Promise<void> {
  let req: Request;
  try {
    const timeout = AbortSignal.timeout(PUBLIC_URL_PROBE_TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    req = new Request(rawURL, {
      method: "GET",
      headers: { "User-Agent": "skeler-labs-readiness" },
      redirect: "manual",
      signal: combined,
    });
  } catch (err) {
    throw err instanceof Error ? err : new Error(String(err));
  }

  let res: Response;
  try {
    res = await fetch(req);
  } catch (err) {
    throw err instanceof Error ? err : new Error(String(err));
  }

  try {
    if (res.status >= 500) {
      const status = res.statusText ? `${res.status} ${res.statusText}` : String(res.status);
      throw new Error(`edge returned ${status}`);
    }
  } finally {
    try {
      await res.body?.cancel();
    } catch {
      // ignore
    }
  }
}

async function waitForPublicURL(
  signal: AbortSignal | undefined,
  rawURL: string,
  timeoutMs: number,
  intervalMs: number,
): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawURL.trim());
  } catch {
    throw new Error(`northflank: invalid public url ${JSON.stringify(rawURL)}`);
  }
  if (parsed.hostname === "") {
    throw new Error(`northflank: invalid public url ${JSON.stringify(rawURL)}`);
  }
  let timeout = timeoutMs;
  if (!(timeout > 0)) timeout = PUBLIC_URL_WAIT_MS;
  let interval = intervalMs;
  if (!(interval > 0)) interval = PUBLIC_URL_INTERVAL_MS;

  const deadline = Date.now() + timeout;
  for (;;) {
    let lastErr: unknown;
    try {
      await probePublicURL(rawURL, signal);
      return;
    } catch (err) {
      lastErr = err;
    }
    if (signal?.aborted) {
      throw abortReason(signal);
    }
    if (!(Date.now() < deadline)) {
      throw new Error(
        `northflank: public url did not become reachable within ${goDuration(timeout)}: ${errMessage(lastErr)}`,
      );
    }
    await sleepWithSignal(interval, signal);
  }
}

export class NorthflankClient {
  private apiKey: string;
  private baseUrl: string;
  private projectIdValue: string;
  private readLimiter: RequestLimiter;
  private writeLimiter: RequestLimiter;

  constructor(opts: NorthflankOptions) {
    const base = trimRightSlash((opts.baseUrl ?? "").trim());
    this.baseUrl = base === "" ? DEFAULT_BASE_URL : base;
    this.apiKey = opts.apiKey.trim();
    this.projectIdValue = opts.projectId.trim();
    this.readLimiter = new RequestLimiter(READ_RATE_PER_SECOND, READ_BURST);
    this.writeLimiter = new RequestLimiter(WRITE_RATE_PER_SECOND, WRITE_BURST);
  }

  enabled(): boolean {
    return this.apiKey !== "" && this.projectIdValue !== "";
  }

  projectId(): string {
    return this.projectIdValue;
  }

  async createDeployment(spec: DeploySpec, opts?: CallOpts): Promise<Deployment> {
    if (!this.enabled()) throw new NorthflankNotConfiguredError();
    if (spec.name.trim() === "" || spec.image.trim() === "") {
      throw new Error("northflank: name and image are required");
    }

    let port = spec.internalPort;
    if (port === 0) port = 8080;
    let portName = spec.portName.trim();
    if (portName === "") portName = "web";
    let plan = spec.plan.trim();
    if (plan === "") plan = "nf-compute-20";
    let instances = spec.instances;
    if (instances <= 0) instances = 1;
    let healthPath = spec.healthPath.trim();
    if (healthPath === "") healthPath = "/";

    const body: Record<string, unknown> = {
      name: spec.name,
      ...(spec.description !== "" ? { description: spec.description } : {}),
      billing: { deploymentPlan: plan },
      deployment: {
        instances,
        external: { imagePath: spec.image },
        docker: { configType: "default" },
      },
      ports: [
        {
          name: portName,
          internalPort: port,
          public: true,
          vpcAccessible: false,
          protocol: "HTTP",
        },
      ],
      ...(spec.env && Object.keys(spec.env).length > 0 ? { runtimeEnvironment: spec.env } : {}),
      healthChecks: [
        {
          protocol: "HTTP",
          type: "readinessProbe",
          path: healthPath,
          port,
          initialDelaySeconds: 5,
          periodSeconds: 10,
          timeoutSeconds: 3,
          failureThreshold: 6,
          successThreshold: 1,
        },
      ],
    };
    if (spec.ttlMs > 0) {
      body.createOptions = { expiryTime: Math.trunc(spec.ttlMs / 1000) };
    }

    const path = "/projects/" + pathEscape(this.projectIdValue) + "/services/deployment";
    let envelope: ServiceEnvelope | undefined;
    await retryRateLimited(opts?.signal, async () => {
      envelope = undefined;
      const raw = await this.doJSON("POST", path, body, true, opts?.signal);
      envelope = (raw ?? {}) as ServiceEnvelope;
    });

    const data = envelope?.data;
    const id = asString(data?.id);
    if (id === "") {
      throw new Error("northflank: create returned no service id");
    }
    return {
      id,
      name: asString(data?.name),
      description: asString(data?.description),
      status: serviceStatus(data),
      url: publicURL(asPorts(data?.ports)),
    };
  }

  async getDeployment(projectId: string, serviceId: string, opts?: CallOpts): Promise<Deployment> {
    if (!this.enabled()) throw new NorthflankNotConfiguredError();
    if (serviceId.trim() === "") {
      throw new Error("northflank: service id is required");
    }

    const path =
      "/projects/" +
      pathEscape(this.projectFor(projectId)) +
      "/services/" +
      pathEscape(serviceId);
    const raw = await this.doJSON("GET", path, undefined, true, opts?.signal);
    const envelope = (raw ?? {}) as ServiceEnvelope;
    const deployment = toDeployment(envelope.data, true, true);
    if (!deployment.url) {
      try {
        const ports = await this.servicePorts(projectId, serviceId, opts?.signal);
        deployment.url = publicURL(ports);
      } catch (err) {
        if (!(err instanceof NorthflankServiceNotFoundError)) throw err;
      }
    }
    return deployment;
  }

  async waitForDeployment(
    projectId: string,
    serviceId: string,
    timeoutMs: number,
    opts?: CallOpts,
  ): Promise<Deployment> {
    let timeout = timeoutMs;
    if (!(timeout > 0)) timeout = 120_000;
    const deadline = Date.now() + timeout;
    const signal = opts?.signal;

    let last: Deployment = {
      id: "",
      name: "",
      description: "",
      status: "",
      url: "",
    };
    let lastErr: unknown = null;

    for (;;) {
      try {
        const deployment = await this.getDeployment(projectId, serviceId, opts);
        last = deployment;
        lastErr = null;
        if (deployment.status === "FAILED") {
          throw new Error("northflank: deployment failed");
        }
        if (deployment.status === "COMPLETED") {
          if (deployment.url) return deployment;
        } else if (deployment.status === "") {
          if (deployment.url) return deployment;
        }
      } catch (err) {
        if (err instanceof NorthflankServiceNotFoundError) {
          lastErr = err;
        } else if (retryableError(err)) {
          lastErr = err;
        } else {
          throw err;
        }
      }

      if (!(Date.now() < deadline)) {
        if (last.status) {
          throw new Error(`northflank: timed out waiting for deployment (last status ${last.status})`);
        }
        if (lastErr !== null) {
          throw new Error(`northflank: timed out waiting for deployment: ${errMessage(lastErr)}`);
        }
        throw new Error("northflank: timed out waiting for deployment");
      }

      let delay = pollDelay(lastErr);
      const remaining = deadline - Date.now();
      if (delay > remaining) delay = remaining;
      await sleepWithSignal(delay, signal);
    }
  }

  async waitForPublicUrl(rawUrl: string, opts?: CallOpts): Promise<void> {
    return waitForPublicURL(opts?.signal, rawUrl, PUBLIC_URL_WAIT_MS, PUBLIC_URL_INTERVAL_MS);
  }

  async deleteDeployment(projectId: string, serviceId: string, opts?: CallOpts): Promise<void> {
    if (!this.enabled()) throw new NorthflankNotConfiguredError();
    if (serviceId.trim() === "") {
      throw new Error("northflank: service id is required");
    }
    const path =
      "/projects/" +
      pathEscape(this.projectFor(projectId)) +
      "/services/" +
      pathEscape(serviceId);
    await this.doJSON("DELETE", path, undefined, false, opts?.signal);
  }

  async listDeployments(projectId: string, opts?: CallOpts): Promise<Deployment[]> {
    if (!this.enabled()) throw new NorthflankNotConfiguredError();

    const perPage = 100;
    const out: Deployment[] = [];
    for (let page = 1; page <= 50; page++) {
      const path =
        "/projects/" +
        pathEscape(this.projectFor(projectId)) +
        "/services?per_page=" +
        perPage +
        "&page=" +
        page;
      const raw = await this.doJSON("GET", path, undefined, true, opts?.signal);
      const envelope = (raw ?? {}) as ServiceListEnvelope;
      const servicesRaw = envelope.data?.services;
      const services = Array.isArray(servicesRaw) ? (servicesRaw as ServiceData[]) : [];
      for (const service of services) {
        out.push(toDeployment(service, false, true));
      }
      const hasNextPage = envelope.pagination?.hasNextPage === true;
      if (!hasNextPage || services.length === 0) break;
    }
    return out;
  }

  private async servicePorts(
    projectId: string,
    serviceId: string,
    signal: AbortSignal | undefined,
  ): Promise<PortData[]> {
    const path =
      "/projects/" +
      pathEscape(this.projectFor(projectId)) +
      "/services/" +
      pathEscape(serviceId) +
      "/ports";
    const raw = await this.doJSON("GET", path, undefined, true, signal);
    const envelope = (raw ?? {}) as PortsEnvelope;
    return asPorts(envelope.data?.ports);
  }

  private projectFor(projectId: string): string {
    const trimmed = projectId.trim();
    if (trimmed !== "") return trimmed;
    return this.projectIdValue;
  }

  private limiterFor(method: string): RequestLimiter {
    if (method === "GET" || method === "HEAD") return this.readLimiter;
    return this.writeLimiter;
  }

  private async doJSON(
    method: string,
    path: string,
    input: unknown,
    hasOut: boolean,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    try {
      await this.limiterFor(method).wait(signal);
    } catch (err) {
      throw new Error(`northflank: request pacing: ${errMessage(err)}`, { cause: err });
    }

    let payload: string | undefined;
    if (input !== null && input !== undefined) {
      try {
        payload = JSON.stringify(input);
      } catch (err) {
        throw new Error(`northflank: encode request: ${errMessage(err)}`);
      }
    }

    let req: Request;
    try {
      const headers: Record<string, string> = {
        Authorization: "Bearer " + this.apiKey,
        Accept: "application/json",
      };
      if (payload !== undefined) headers["Content-Type"] = "application/json";
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      req = new Request(this.baseUrl + path, {
        method,
        headers,
        body: payload,
        signal: combined,
      });
    } catch (err) {
      throw new Error(`northflank: build request: ${errMessage(err)}`);
    }

    let res: Response;
    try {
      res = await fetch(req);
    } catch (err) {
      throw transportError(err);
    }

    let buf: Buffer;
    try {
      buf = await readLimited(res, MAX_API_RESPONSE);
    } catch (err) {
      throw new Error(`northflank: read response: ${errMessage(err)}`);
    }

    if (res.status === 404) {
      throw new NorthflankServiceNotFoundError();
    }
    if (res.status < 200 || res.status > 299) {
      const text = buf.toString("utf8");
      let message = text.trim();
      try {
        const apiErr = JSON.parse(text) as unknown;
        if (apiErr && typeof apiErr === "object") {
          const record = apiErr as Record<string, unknown>;
          const apiMessage = record.message;
          const apiError = record.error;
          if (typeof apiMessage === "string" && apiMessage !== "") {
            message = apiMessage;
          } else if (typeof apiError === "string" && apiError !== "") {
            message = apiError;
          }
        }
      } catch {
        // keep the raw body as the message
      }
      if (Buffer.byteLength(message, "utf8") > 300) {
        message = Buffer.from(message, "utf8").subarray(0, 300).toString("utf8");
      }
      throw new NorthflankApiError(
        res.status,
        message,
        parseRetryAfter(res.headers.get("retry-after")),
      );
    }

    if (!hasOut || buf.length === 0) return undefined;
    try {
      return JSON.parse(buf.toString("utf8")) as unknown;
    } catch (err) {
      throw new Error(`northflank: decode response: ${errMessage(err)}`);
    }
  }
}
