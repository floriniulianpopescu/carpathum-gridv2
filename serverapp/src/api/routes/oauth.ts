/**
 * Built-in OAuth 2.1 issuer: Authorization Code + PKCE (S256 only), public clients, rotating
 * refresh tokens with reuse detection, RFC 7009 revocation, RFC 8414 metadata (SPEC §9, D5, A6).
 * A self-hosted IdP can replace it later without client changes (same endpoints and tokens).
 */
import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { allowedScopes, CLIENTS } from "../../auth/clients";
import { ACCESS_TTL_S, AUDIENCE, ISSUER, issueAccessToken } from "../../auth/jwt";
import { audit } from "../../lib/audit";
import { newId } from "../../lib/ids";
import type { AppEnv, Deps } from "../env";

const REQUEST_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 60_000;
const REFRESH_TTL_MS = 30 * 86_400_000;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const rnd = (n = 32) => randomBytes(n).toString("base64url");
const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string,
  );

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f6f9;color:#1b2430;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;padding:28px 32px;border-radius:8px;box-shadow:0 2px 12px #0001;width:min(360px,90vw)}h1{font-size:20px;margin:0 0 4px}
p{color:#55606e;font-size:14px}label{display:block;font-size:13px;margin:12px 0 4px}input{width:100%;box-sizing:border-box;padding:9px;border:1px solid #c7ced8;border-radius:5px;font-size:15px}
button{margin-top:18px;width:100%;padding:10px;border:0;border-radius:5px;background:#1b2430;color:#fff;font-size:15px}.err{color:#b3412f;font-size:14px}</style></head>
<body><main>${body}</main></body></html>`;
}

/** Errors about the client or redirect URI are shown, never redirected (RFC 6749 §4.1.2.1). */
const errorPage = (msg: string) =>
  page("Sign-in error", `<h1>Cannot sign in</h1><p class="err">${esc(msg)}</p>`);

function redirectWith(uri: string, params: Record<string, string>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export function oauthRoutes(d: Deps) {
  const app = new Hono<AppEnv>();
  const { sql } = d;

  // RFC 8414 authorization server metadata (used by AppAuth on Android).
  app.get("/.well-known/oauth-authorization-server", (c) => {
    const base = new URL(c.req.url).origin;
    return c.json({
      issuer: ISSUER,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["read", "assess", "watch", "admin"],
    });
  });

  app.get("/oauth/authorize", async (c) => {
    const q = c.req.query();
    const client = CLIENTS[q.client_id ?? ""];
    if (!client) return c.html(errorPage("Unknown application."), 400, PAGE_HEADERS);
    if (!q.redirect_uri || !client.redirectOk(q.redirect_uri))
      return c.html(
        errorPage("The redirect address is not registered for this application."),
        400,
        PAGE_HEADERS,
      );
    const fail = (error: string, description: string) =>
      c.redirect(
        redirectWith(q.redirect_uri as string, {
          error,
          error_description: description,
          ...(q.state ? { state: q.state } : {}),
        }),
        302,
      );
    if (q.response_type !== "code")
      return fail("unsupported_response_type", "only response_type=code");
    if (q.code_challenge_method !== "S256")
      return fail("invalid_request", "PKCE with S256 is required");
    if (!q.code_challenge || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge))
      return fail("invalid_request", "code_challenge must be a base64url SHA-256");
    if (!q.state || q.state.length > 512) return fail("invalid_request", "state is required");
    const scope = (q.scope ?? "read").split(" ").filter(Boolean);
    if (scope.some((s) => !["read", "assess", "watch", "admin"].includes(s)))
      return fail("invalid_scope", "unknown scope");
    const id = rnd(24);
    await sql`INSERT INTO oauth_requests (id, client_id, redirect_uri, code_challenge, state, scope, expires_at)
              VALUES (${id}, ${client.id}, ${q.redirect_uri}, ${q.code_challenge}, ${q.state}, ${scope.join(" ")}, ${new Date(Date.now() + REQUEST_TTL_MS)})`;
    return c.html(loginForm(id, client.name, ""), 200, PAGE_HEADERS);
  });

  const loginForm = (requestId: string, appName: string, error: string) =>
    page(
      "Sign in · Carpathum Grid",
      `<h1>Carpathum Grid</h1><p>Sign in to continue to <b>${esc(appName)}</b>.</p>${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize"><input type="hidden" name="request" value="${esc(requestId)}">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Sign in</button></form>`,
    );

  app.post("/oauth/authorize", async (c) => {
    const f = await c.req.parseBody();
    const requestId = String(f.request ?? "");
    const [r] =
      await sql`SELECT * FROM oauth_requests WHERE id = ${requestId} AND used_at IS NULL AND expires_at > now()`;
    if (!r)
      return c.html(
        errorPage("This sign-in request has expired. Start again from the application."),
        400,
        PAGE_HEADERS,
      );
    const client = CLIENTS[r.client_id];
    if (!client) return c.html(errorPage("Unknown application."), 400, PAGE_HEADERS);
    const email = String(f.email ?? "")
      .trim()
      .toLowerCase();
    const [u] =
      await sql`SELECT id, org_id, password_hash, roles, extra_scopes, disabled_at FROM users WHERE email = ${email}`;
    // Constant work whether or not the user exists (no account enumeration via timing).
    // For an unknown email, verify against a dummy hash anyway, then fail.
    const hashMatches = await Bun.password.verify(
      String(f.password ?? ""),
      u ? u.password_hash : DUMMY_HASH,
    );
    const ok = Boolean(u) && hashMatches;
    if (!u || !ok || u.disabled_at) {
      await audit(sql, {
        actor: "oauth",
        action: "login.failed",
        subject: null,
        details: { client_id: r.client_id },
      });
      return c.html(
        loginForm(requestId, client.name, "Email or password is incorrect."),
        401,
        PAGE_HEADERS,
      );
    }
    await sql`UPDATE oauth_requests SET used_at = now() WHERE id = ${requestId}`;
    const allowed = allowedScopes(u.roles, u.extra_scopes);
    const granted = [
      ...new Set([...r.scope.split(" ").filter((s: string) => allowed.has(s)), ...u.extra_scopes]),
    ].join(" ");
    const code = rnd(32);
    await sql`INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, user_id, scope, expires_at)
              VALUES (${sha(code)}, ${r.client_id}, ${r.redirect_uri}, ${r.code_challenge}, ${u.id}, ${granted}, ${new Date(Date.now() + CODE_TTL_MS)})`;
    await audit(sql, {
      actor: u.id,
      action: "login.succeeded",
      subject: u.id,
      details: { client_id: r.client_id },
    });
    return c.redirect(redirectWith(r.redirect_uri, { code, state: r.state }), 302);
  });

  const tokenError = (error: string, description: string, status: 400 | 401 = 400) =>
    new Response(JSON.stringify({ error, error_description: description }), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  async function issue(userId: string, clientId: string, scope: string, familyId: string) {
    const [u] = await sql`SELECT org_id, roles, disabled_at FROM users WHERE id = ${userId}`;
    if (!u || u.disabled_at) return null;
    const { token, expiresIn } = issueAccessToken({
      sub: userId,
      org: u.org_id,
      roles: u.roles,
      scope,
      client_id: clientId,
    });
    const refresh = rnd(32);
    await sql`INSERT INTO refresh_tokens (id, token_hash, family_id, user_id, client_id, scope, expires_at)
              VALUES (${newId("job").slice(4)}, ${sha(refresh)}, ${familyId}, ${userId}, ${clientId}, ${scope}, ${new Date(Date.now() + REFRESH_TTL_MS)})`;
    return {
      access_token: token,
      token_type: "Bearer",
      expires_in: expiresIn,
      refresh_token: refresh,
      scope,
    };
  }

  app.post("/oauth/token", async (c) => {
    const f = await c.req.parseBody();
    const client = CLIENTS[String(f.client_id ?? "")];
    if (!client) return tokenError("invalid_client", "unknown client", 401);
    if (f.grant_type === "authorization_code") {
      const code = String(f.code ?? "");
      const [row] =
        await sql`UPDATE oauth_codes SET used_at = now() WHERE code_hash = ${sha(code)} AND used_at IS NULL RETURNING *`;
      if (!row || new Date(row.expires_at).getTime() < Date.now())
        return tokenError("invalid_grant", "code is invalid, expired or already used");
      if (row.client_id !== client.id || row.redirect_uri !== String(f.redirect_uri ?? ""))
        return tokenError("invalid_grant", "client or redirect_uri mismatch");
      const verifier = String(f.code_verifier ?? "");
      if (
        !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
        createHash("sha256").update(verifier).digest("base64url") !== row.code_challenge
      ) {
        return tokenError("invalid_grant", "PKCE verification failed");
      }
      const out = await issue(row.user_id, client.id, row.scope, rnd(16));
      return out
        ? c.json(out, 200, { "Cache-Control": "no-store" })
        : tokenError("invalid_grant", "user disabled");
    }
    if (f.grant_type === "refresh_token") {
      const presented = String(f.refresh_token ?? "");
      const [rt] = await sql`SELECT * FROM refresh_tokens WHERE token_hash = ${sha(presented)}`;
      if (!rt || rt.client_id !== client.id)
        return tokenError("invalid_grant", "unknown refresh token");
      if (rt.used_at || rt.revoked_at) {
        // Reuse of a rotated token: assume theft, revoke the whole family.
        await sql`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = ${rt.family_id} AND revoked_at IS NULL`;
        await audit(sql, {
          actor: "oauth",
          action: "refresh_token.reuse_detected",
          subject: rt.user_id,
          details: { family_id: rt.family_id, client_id: client.id },
        });
        return tokenError(
          "invalid_grant",
          "refresh token was already used; the session has been revoked",
        );
      }
      if (new Date(rt.expires_at).getTime() < Date.now())
        return tokenError("invalid_grant", "refresh token expired");
      const [claimed] =
        await sql`UPDATE refresh_tokens SET used_at = now() WHERE id = ${rt.id} AND used_at IS NULL RETURNING id`;
      if (!claimed) return tokenError("invalid_grant", "refresh token was already used");
      const out = await issue(rt.user_id, client.id, rt.scope, rt.family_id);
      return out
        ? c.json(out, 200, { "Cache-Control": "no-store" })
        : tokenError("invalid_grant", "user disabled");
    }
    return tokenError("unsupported_grant_type", "use authorization_code or refresh_token");
  });

  // RFC 7009: always 200, whether or not the token existed.
  app.post("/oauth/revoke", async (c) => {
    const f = await c.req.parseBody();
    const t = String(f.token ?? "");
    const [rt] = await sql`SELECT family_id FROM refresh_tokens WHERE token_hash = ${sha(t)}`;
    if (rt)
      await sql`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = ${rt.family_id} AND revoked_at IS NULL`;
    return c.body(null, 200, { "Cache-Control": "no-store" });
  });

  return app;
}

/** argon2id hash of a random secret, verified when the email is unknown so timing does not leak it. */
const DUMMY_HASH = await Bun.password.hash(randomBytes(16).toString("hex"), "argon2id");
export { ACCESS_TTL_S, AUDIENCE };
