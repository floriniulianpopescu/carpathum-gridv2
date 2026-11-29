/** Token bucket per principal (or per IP for anonymous demo calls), RateLimit-* headers (Q23). */
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./env";

import { ApiProblem } from "./problem";

interface Bucket {
  tokens: number;
  updated: number;
}

export function rateLimit(opts: {
  perMinute: number;
  demoPerMinute: number;
}): MiddlewareHandler<AppEnv> {
  const buckets = new Map<string, Bucket>();
  return async (c, next) => {
    const p = c.get("principal");
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    const key = p.keyId ? `k:${p.keyId}` : `ip:${ip}`;
    const cap = p.keyId ? opts.perMinute : opts.demoPerMinute;
    const now = Date.now();
    const b = buckets.get(key) ?? { tokens: cap, updated: now };
    b.tokens = Math.min(cap, b.tokens + ((now - b.updated) / 60_000) * cap);
    b.updated = now;
    const reset = Math.ceil(((1 - (b.tokens % 1)) * 60) / cap);
    c.header("RateLimit-Limit", String(cap));
    if (b.tokens < 1) {
      buckets.set(key, b);
      c.header("RateLimit-Remaining", "0");
      c.header("RateLimit-Reset", String(reset));
      c.header("Retry-After", String(reset));
      throw new ApiProblem(
        429,
        "rate-limited",
        "Too many requests",
        `Limit ${cap} requests per minute.`,
      );
    }
    b.tokens -= 1;
    buckets.set(key, b);
    c.header("RateLimit-Remaining", String(Math.floor(b.tokens)));
    c.header("RateLimit-Reset", String(reset));
    return next();
  };
}
