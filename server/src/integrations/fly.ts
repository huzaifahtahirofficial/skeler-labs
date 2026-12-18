// Fly Machines API client for the lab orchestrator.
//
// It only implements the operations Skeler Labs needs: create one Machine in a
// pre-created slot app, poll until it is started, list the machines in a slot,
// and force-destroy a machine.

import { Buffer } from "node:buffer";

const DEFAULT_BASE_URL = "https://api.machines.dev/v1";

// Keeps a malformed or hostile upstream response from filling memory during an
// incident.
const MAX_API_RESPONSE = 1 << 20;

const REQUEST_TIMEOUT_MS = 30_000;

const ZERO_TIME = new Date("0001-01-01T00:00:00.000Z");

export class FlyNotConfiguredError extends Error {
  constructor(message = "fly: not configured") {
    super(message);
    this.name = "FlyNotConfiguredError";
  }
}

export class FlyMachineNotFoundError extends Error {
  constructor(message = "fly: machine not found") {
    super(message);
    this.name = "FlyMachineNotFoundError";
  }
}

export class FlyApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message === "" ? `fly: api returned ${status}` : `fly: api returned ${status}: ${message}`);
    this.status = status;
    this.name = "FlyApiError";
  }
}

export interface FlyOptions {
  token: string;
  baseUrl?: string;
}

export interface MachineSpec {
  app: string;
  name: string;
  region: string;
  image: string;
  memoryMb: number;
  cpus: number;
  env: Record<string, string>;
  internalPort: number;
  ttlMs: number;
}

export interface Machine {
  id: string;
  name: string;
  state: string;
  region: string;
  instanceId: string;
  privateIp: string;
  createdAt: Date;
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

function pathEscape(s: string): string {
  const bytes = Buffer.from(s, "utf8");
  let out = "";
  for (const b of bytes) {
    if (
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x2d || // -
      b === 0x5f || // _
      b === 0x2e || // .
      b === 0x7e || // ~
      b === 0x24 || // $
      b === 0x26 || // &
      b === 0x2b || // +
      b === 0x3a || // :
      b === 0x3d || // =
      b === 0x40 // @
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

function zeroMachine(): Machine {
  return {
    id: "",
    name: "",
    state: "",
    region: "",
    instanceId: "",
    privateIp: "",
    createdAt: ZERO_TIME,
  };
}

function decodeString(value: unknown, field: string): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new Error(`fly: decode response: invalid ${field}`);
  }
  return value;
}

function parseMachine(raw: unknown): Machine {
  if (raw === undefined || raw === null) return zeroMachine();
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("fly: decode response: expected object");
  }
  const obj = raw as Record<string, unknown>;
  let createdAt = ZERO_TIME;
  if (obj.created_at !== undefined && obj.created_at !== null) {
    if (typeof obj.created_at !== "string") {
      throw new Error("fly: decode response: invalid created_at");
    }
    if (obj.created_at !== "") {
      const parsed = new Date(obj.created_at);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error("fly: decode response: invalid created_at");
      }
      createdAt = parsed;
    }
  }
  return {
    id: decodeString(obj.id, "id"),
    name: decodeString(obj.name, "name"),
    state: decodeString(obj.state, "state"),
    region: decodeString(obj.region, "region"),
    instanceId: decodeString(obj.instance_id, "instance_id"),
    privateIp: decodeString(obj.private_ip, "private_ip"),
    createdAt,
  };
}

export class FlyClient {
  private token: string;
  private baseUrl: string;

  constructor(opts: FlyOptions) {
    const base = trimRightSlash((opts.baseUrl ?? "").trim());
    this.baseUrl = base === "" ? DEFAULT_BASE_URL : base;
    this.token = opts.token.trim();
  }

  enabled(): boolean {
    return this.token !== "";
  }

  async createMachine(spec: MachineSpec, opts?: CallOpts): Promise<Machine> {
    if (!this.enabled()) throw new FlyNotConfiguredError();
    if (spec.app === "" || spec.image === "" || spec.name === "") {
      throw new Error("fly: app, name and image are required");
    }

    let internalPort = spec.internalPort;
    if (internalPort === 0) internalPort = 8080;
    let memory = spec.memoryMb;
    if (memory <= 0) memory = 256;
    let cpus = spec.cpus;
    if (cpus <= 0) cpus = 1;

    const env = spec.env;
    const body: Record<string, unknown> = {
      name: spec.name,
      region: spec.region,
      config: {
        image: spec.image,
        guest: { cpu_kind: "shared", cpus, memory_mb: memory },
        ...(env && Object.keys(env).length > 0 ? { env } : {}),
        auto_destroy: true,
        restart: { policy: "no" },
        services: [
          {
            protocol: "tcp",
            internal_port: internalPort,
            ports: [
              { port: 80, handlers: ["http"], force_https: true },
              { port: 443, handlers: ["tls", "http"] },
            ],
            autostart: true,
            autostop: "off",
          },
        ],
      },
    };

    const raw = await this.doJSON(
      "POST",
      "/apps/" + pathEscape(spec.app) + "/machines",
      body,
      true,
      opts?.signal,
    );
    return parseMachine(raw);
  }

  async getMachine(app: string, machineId: string, opts?: CallOpts): Promise<Machine> {
    const path = "/apps/" + pathEscape(app) + "/machines/" + pathEscape(machineId);
    const raw = await this.doJSON("GET", path, undefined, true, opts?.signal);
    return parseMachine(raw);
  }

  async waitForState(
    app: string,
    machineId: string,
    want: string,
    timeoutMs: number,
    opts?: CallOpts,
  ): Promise<Machine> {
    let timeout = timeoutMs;
    if (!(timeout > 0)) timeout = 90_000;
    const deadline = Date.now() + timeout;
    const signal = opts?.signal;

    let last = zeroMachine();
    for (;;) {
      try {
        const machine = await this.getMachine(app, machineId, opts);
        last = machine;
        if (machine.state === want) return machine;
        if (machine.state === "failed" || machine.state === "destroyed" || machine.state === "destroying") {
          throw new Error(`fly: machine entered ${machine.state} while waiting for ${want}`);
        }
      } catch (err) {
        if (!(err instanceof FlyMachineNotFoundError)) throw err;
      }

      if (!(Date.now() < deadline)) {
        if (last.state === "") {
          throw new Error(`fly: timed out waiting for ${want}`);
        }
        throw new Error(`fly: timed out waiting for ${want} (last state ${last.state})`);
      }

      await sleepWithSignal(2_000, signal);
    }
  }

  async listMachines(app: string, opts?: CallOpts): Promise<Machine[]> {
    const raw = await this.doJSON("GET", "/apps/" + pathEscape(app) + "/machines", undefined, true, opts?.signal);
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw new Error("fly: decode response: expected array");
    }
    return raw.map((entry) => parseMachine(entry));
  }

  async destroyMachine(app: string, machineId: string, opts?: CallOpts): Promise<void> {
    const path = "/apps/" + pathEscape(app) + "/machines/" + pathEscape(machineId) + "?force=true";
    await this.doJSON("DELETE", path, undefined, false, opts?.signal);
  }

  private async doJSON(
    method: string,
    path: string,
    input: unknown,
    hasOut: boolean,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    let payload: string | undefined;
    if (input !== null && input !== undefined) {
      try {
        payload = JSON.stringify(input);
      } catch (err) {
        throw new Error(`fly: encode request: ${errMessage(err)}`);
      }
    }

    let req: Request;
    try {
      const headers: Record<string, string> = {
        Authorization: "Bearer " + this.token,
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
      throw new Error(`fly: build request: ${errMessage(err)}`);
    }

    let res: Response;
    try {
      res = await fetch(req);
    } catch (err) {
      throw new Error(`fly: request: ${errMessage(err)}`);
    }

    let buf: Buffer;
    try {
      buf = await readLimited(res, MAX_API_RESPONSE);
    } catch (err) {
      throw new Error(`fly: read response: ${errMessage(err)}`);
    }

    if (res.status === 404) {
      throw new FlyMachineNotFoundError();
    }
    if (res.status < 200 || res.status > 299) {
      const text = buf.toString("utf8");
      let message = text.trim();
      try {
        const apiErr = JSON.parse(text) as unknown;
        if (apiErr && typeof apiErr === "object") {
          const apiMessage = (apiErr as Record<string, unknown>).error;
          if (typeof apiMessage === "string" && apiMessage !== "") {
            message = apiMessage;
          }
        }
      } catch {
        // keep the raw body as the message
      }
      if (Buffer.byteLength(message, "utf8") > 300) {
        message = Buffer.from(message, "utf8").subarray(0, 300).toString("utf8");
      }
      throw new FlyApiError(res.status, message);
    }

    if (!hasOut || buf.length === 0) return undefined;
    try {
      return JSON.parse(buf.toString("utf8")) as unknown;
    } catch (err) {
      throw new Error(`fly: decode response: ${errMessage(err)}`);
    }
  }
}
