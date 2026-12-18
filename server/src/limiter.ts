// In-memory fixed-window rate limiter, matching the Go implementation.

interface Bucket {
  count: number;
  reset: number;
}

export interface AllowResult {
  allowed: boolean;
  retryAfterMs: number;
}

export class Limiter {
  private buckets = new Map<string, Bucket>();

  allow(key: string, limit: number, windowMs: number): AllowResult {
    const now = Date.now();
    if (this.buckets.size > 10000) {
      for (const [k, b] of this.buckets) {
        if (now > b.reset) this.buckets.delete(k);
      }
    }
    const b = this.buckets.get(key);
    if (!b || now > b.reset) {
      this.buckets.set(key, { count: 1, reset: now + windowMs });
      return { allowed: true, retryAfterMs: windowMs };
    }
    if (b.count >= limit) {
      return { allowed: false, retryAfterMs: Math.max(0, b.reset - now) };
    }
    b.count++;
    return { allowed: true, retryAfterMs: Math.max(0, b.reset - now) };
  }
}

// retrySeconds mirrors Go's retrySeconds: whole seconds plus one, minimum 1.
export function retrySeconds(ms: number): string {
  let seconds = Math.floor(ms / 1000) + 1;
  if (seconds < 1) seconds = 1;
  return String(seconds);
}
