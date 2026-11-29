/** Token bucket per principal (or per IP for anonymous demo calls), RateLimit-* headers (Q23). */
import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "hono/bun";
import type { AppEnv } from "./env";

import { ApiProblem } from "./problem";

/**
 * Client IP for per-IP limits. X-Forwarded-For is client-controlled, so it is used only behind our
 * own reverse proxy (TRUST_PROXY=true) and then only its LAST entry (the one the proxy appended).
 * Otherwise the socket address from Bun is used.
 */
export function clientIp(c: Context<AppEnv>): string {
  if (process.env.TRUST_PROXY === "true") {
    const last = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (last) return last;
  }
  try {
    return getConnInfo(c).remote.address ?? "local";
  } catch {
    return "local"; // in-process requests (tests) have no socket
  }
}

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
    const ip = clientIp(c);
    const who = p.keyId ?? p.userId ?? null;
    const key = who ? `k:${who}` : `ip:${ip}`;
    const cap = who ? opts.perMinute : opts.demoPerMinute;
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
