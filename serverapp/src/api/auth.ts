/**
 * Authentication (SPEC §9, Q21). Hackathon: API keys `cg_<env>_<id>_<secret>` with an argon2id
 * hash of the secret. OAuth 2.1 + PKCE for the apps follows with the clients; it will produce
 * the same Principal.
 */
import type { SQL } from "bun";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./env";
import { ApiProblem } from "./problem";

export interface Principal {
  kind: "api_key" | "anonymous_demo";
  keyId: string | null;
  orgId: string;
  roles: string[];
  scopes: string[];
}

const KEY_RE = /^cg_(live|test)_([0-9a-z]{12})_([A-Za-z0-9_-]{32,})$/;
const cache = new Map<string, { p: Principal; until: number }>();

export function auth(
  sql: SQL,
  opts: { public: (path: string, method: string) => boolean },
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (opts.public(c.req.path, c.req.method)) {
      c.set("principal", {
        kind: "anonymous_demo",
        keyId: null,
        orgId: "org_demo",
        roles: [],
        scopes: ["demo"],
      } satisfies Principal);
      return next();
    }
    const h = c.req.header("authorization") ?? "";
    const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    const m = KEY_RE.exec(token);
    if (!m)
      throw new ApiProblem(
        401,
        "unauthenticated",
        "Authentication required",
        "Send Authorization: Bearer <API key>.",
      );
    const hit = cache.get(token);
    if (hit && hit.until > Date.now()) {
      // The cache only saves the argon2 verification; revocation is still checked on every request.
      const [k] = await sql`SELECT revoked_at FROM api_keys WHERE id = ${hit.p.keyId}`;
      if (!k || k.revoked_at) {
        cache.delete(token);
        throw new ApiProblem(
          401,
          "unauthenticated",
          "Authentication required",
          "The API key is invalid or revoked.",
        );
      }
      c.set("principal", hit.p);
      return next();
    }
    const [row] =
      await sql`SELECT id, org_id, secret_hash, scopes, roles, revoked_at FROM api_keys WHERE id = ${m[2]} AND env = ${m[1]}`;
    if (!row || row.revoked_at || !(await Bun.password.verify(m[3] as string, row.secret_hash))) {
      throw new ApiProblem(
        401,
        "unauthenticated",
        "Authentication required",
        "The API key is invalid or revoked.",
      );
    }
    const p: Principal = {
      kind: "api_key",
      keyId: row.id,
      orgId: row.org_id,
      roles: row.roles,
      scopes: row.scopes,
    };
    cache.set(token, { p, until: Date.now() + 60_000 }); // argon2 at most once a minute per key
    await sql`UPDATE api_keys SET last_used_at = now() WHERE id = ${row.id}`;
    c.set("principal", p);
    return next();
  };
}

export function requireScope(scope: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const p = c.get("principal");
    if (!p.scopes.includes(scope) && !p.scopes.includes("admin")) {
      throw new ApiProblem(
        403,
        "forbidden",
        "Forbidden",
        `This operation needs the '${scope}' scope.`,
      );
    }
    return next();
  };
}
