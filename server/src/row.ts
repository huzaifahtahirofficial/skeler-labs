// Row coercion helpers. Prisma raw queries surface PostgreSQL types as JS
// values (int8 as BigInt, numeric as Decimal, bytea as Uint8Array, timestamps
// as Date); these helpers normalise them the way Go's pgx Scan did.

export type Row = Record<string, any>;

export function str(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString();
  const anyV = v as any;
  if (typeof anyV.toString === "function") return anyV.toString();
  return String(v);
}

// optStr mirrors Go's `json:"...,omitempty"` on string fields: empty -> undefined.
export function optStr(v: unknown): string | undefined {
  const s = str(v);
  return s === "" ? undefined : s;
}

export function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  const anyV = v as any;
  if (typeof anyV?.toNumber === "function") {
    const n = Number(anyV.toNumber());
    return Number.isFinite(n) ? n : 0;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function bool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "bigint") return v !== 0n;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    return s === "t" || s === "true" || s === "1";
  }
  return false;
}

const EPOCH = new Date(0);

export function date(v: unknown): Date {
  if (v instanceof Date) return v;
  if (typeof v === "string" || typeof v === "number") {
    const d = new Date(v);
    if (!isNaN(d.getTime())) return d;
  }
  return EPOCH;
}

// optDate maps SQL NULL (or Go zero time) to undefined.
export function optDate(v: unknown): Date | undefined {
  if (v === null || v === undefined) return undefined;
  if (v instanceof Date) {
    if (v.getTime() <= 0) return undefined;
    return v;
  }
  const d = new Date(String(v));
  if (isNaN(d.getTime()) || d.getTime() <= 0) return undefined;
  return d;
}

export function strArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => str(x));
  if (typeof v === "string") return v === "" ? [] : [v];
  return [];
}

export function bytes(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (Buffer.isBuffer(v)) return new Uint8Array(v);
  if (typeof v === "string") return Buffer.from(v, "binary");
  return new Uint8Array();
}

export function json<T = unknown>(v: unknown): T | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }
  return v as T;
}

export function isUniqueViolation(err: unknown): boolean {
  let cur: any = err;
  for (let i = 0; i < 5 && cur; i++) {
    if (cur.code === "23505" || cur.code === "P2002") return true;
    cur = cur.cause;
  }
  return false;
}
