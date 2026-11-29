/** OAuth 2.1 + PKCE issuer (integration; needs DATABASE_URL and JWT keys in .env). */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { createApp } from "../src/api/app";
import { closeDb, db } from "../src/lib/db";
import { newId } from "../src/lib/ids";
import { doc, expectContract } from "./contract";

// biome-ignore lint/suspicious/noExplicitAny: test responses are untyped JSON
type J = Record<string, any>;
const json = async (r: Response): Promise<J> => (await r.json()) as J;
const HAS = Boolean(process.env.DATABASE_URL && process.env.JWT_SIGNING_KEY);
const DESKTOP = "carpathum-desktop";
const LOOPBACK = "http://127.0.0.1:53682/callback";

describe.skipIf(!HAS)("OAuth 2.1 + PKCE", () => {
  const sql = HAS ? db() : (null as never);
  const fresh = () => createApp({ sql, mode: "offline", contractVersion: doc.info.version }); // own rate-limit buckets
  let app = fresh();
  const email = `oauth-test-${randomBytes(4).toString("hex")}@example.test`;
  const password = randomBytes(18).toString("base64url");
  const maskedEmail = `oauth-mask-${randomBytes(4).toString("hex")}@example.test`;
  const userIds: string[] = [];

  beforeAll(async () => {
    for (const [e, extra] of [
      [email, []],
      [maskedEmail, ["mask_unlisted"]],
    ] as const) {
      const id = newId("usr");
      userIds.push(id);
      await sql`INSERT INTO users (id, org_id, email, name, password_hash, roles, extra_scopes)
                VALUES (${id}, 'org_demo', ${e}, 'OAuth test', ${await Bun.password.hash(password, "argon2id")}, ${["analyst"]}::text[], ${[...extra]}::text[])`;
    }
  });
  // A fresh app per test: each gets its own rate-limit buckets (the login limit is per client IP).
  beforeEach(() => {
    app = fresh();
  });
  afterAll(async () => {
    await sql`UPDATE users SET disabled_at = now() WHERE id = ANY(${userIds}::text[])`;
    await closeDb();
  });

  const pkce = () => {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
  };
  const form = (o: Record<string, string>) => ({
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(o).toString(),
  });

  /** Full browser part of the flow: authorize page → login → redirect with code. */
  async function login(
    opts: { client?: string; redirect?: string; user?: string; pw?: string; scope?: string } = {},
  ) {
    const { verifier, challenge } = pkce();
    const state = randomBytes(8).toString("hex");
    const q = new URLSearchParams({
      response_type: "code",
      client_id: opts.client ?? DESKTOP,
      redirect_uri: opts.redirect ?? LOOPBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      scope: opts.scope ?? "read assess watch",
    });
    const page = await app.request(`/oauth/authorize?${q}`);
    const html = await page.text();
    const requestId = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const res = await app.request(
      "/oauth/authorize",
      form({ request: requestId, email: opts.user ?? email, password: opts.pw ?? password }),
    );
    const loc = res.headers.get("location");
    const u = loc ? new URL(loc) : null;
    return {
      page,
      res,
      verifier,
      state,
      code: u?.searchParams.get("code") ?? "",
      returnedState: u?.searchParams.get("state"),
      loc,
    };
  }
  const token = (o: Record<string, string>) => app.request("/oauth/token", form(o));

  test("metadata advertises S256-only code flow", async () => {
    const r = await app.request("/.well-known/oauth-authorization-server");
    const b = await json(r);
    expectContract("/.well-known/oauth-authorization-server", "GET", r, b);
    expect(b.code_challenge_methods_supported).toEqual(["S256"]);
  });

  test("desktop: code + PKCE → tokens → API access as the user", async () => {
    const l = await login();
    expect(l.page.headers.get("x-frame-options")).toBe("DENY");
    expect(l.res.status).toBe(302);
    expect(l.loc?.startsWith(`${LOOPBACK}?`)).toBe(true);
    expect(l.returnedState).toBe(l.state);
    const t = await token({
      grant_type: "authorization_code",
      code: l.code,
      redirect_uri: LOOPBACK,
      client_id: DESKTOP,
      code_verifier: l.verifier,
    });
    const tb = await json(t);
    expect(t.status).toBe(200);
    expectContract("/oauth/token", "POST", t, tb);
    expect(t.headers.get("cache-control")).toBe("no-store");
    const me = await app.request("/v1/me", {
      headers: { authorization: `Bearer ${tb.access_token}` },
    });
    const mb = await json(me);
    expectContract("/v1/me", "GET", me, mb);
    expect(mb.kind).toBe("user");
    expect(mb.user_id).toBe(userIds[0]);
    expect(mb.scopes.sort()).toEqual(["assess", "read", "watch"]);
    // the code is single-use
    const again = await token({
      grant_type: "authorization_code",
      code: l.code,
      redirect_uri: LOOPBACK,
      client_id: DESKTOP,
      code_verifier: l.verifier,
    });
    expect(again.status).toBe(400);
    expectContract("/oauth/token", "POST", again, await json(again));
  });

  test("wrong PKCE verifier or wrong redirect_uri → invalid_grant", async () => {
    const a = await login();
    const bad = await token({
      grant_type: "authorization_code",
      code: a.code,
      redirect_uri: LOOPBACK,
      client_id: DESKTOP,
      code_verifier: pkce().verifier,
    });
    expect((await json(bad)).error).toBe("invalid_grant");
    const b = await login();
    const wrongUri = await token({
      grant_type: "authorization_code",
      code: b.code,
      redirect_uri: "http://127.0.0.1:9999/callback",
      client_id: DESKTOP,
      code_verifier: b.verifier,
    });
    expect((await json(wrongUri)).error).toBe("invalid_grant");
  });

  test("refresh rotation; reusing a rotated token revokes the whole family", async () => {
    const l = await login();
    const t1 = await json(
      await token({
        grant_type: "authorization_code",
        code: l.code,
        redirect_uri: LOOPBACK,
        client_id: DESKTOP,
        code_verifier: l.verifier,
      }),
    );
    const t2r = await token({
      grant_type: "refresh_token",
      refresh_token: t1.refresh_token,
      client_id: DESKTOP,
    });
    const t2 = await json(t2r);
    expect(t2r.status).toBe(200);
    expect(t2.refresh_token).not.toBe(t1.refresh_token);
    const reuse = await token({
      grant_type: "refresh_token",
      refresh_token: t1.refresh_token,
      client_id: DESKTOP,
    });
    expect(reuse.status).toBe(400);
    // the legitimately rotated token is now revoked too (theft assumed)
    const t3 = await token({
      grant_type: "refresh_token",
      refresh_token: t2.refresh_token,
      client_id: DESKTOP,
    });
    expect(t3.status).toBe(400);
  });

  test("revocation (sign-out) invalidates the refresh token; always 200", async () => {
    const l = await login();
    const t = await json(
      await token({
        grant_type: "authorization_code",
        code: l.code,
        redirect_uri: LOOPBACK,
        client_id: DESKTOP,
        code_verifier: l.verifier,
      }),
    );
    const rv = await app.request("/oauth/revoke", form({ token: t.refresh_token }));
    expect(rv.status).toBe(200);
    expect((await app.request("/oauth/revoke", form({ token: "nope" }))).status).toBe(200);
    expect(
      (
        await token({
          grant_type: "refresh_token",
          refresh_token: t.refresh_token,
          client_id: DESKTOP,
        })
      ).status,
    ).toBe(400);
  });

  test("unknown client or unregistered redirect → error page, never a redirect", async () => {
    for (const [client, redirect] of [
      ["evil-app", LOOPBACK],
      [DESKTOP, "https://evil.example/callback"],
      [DESKTOP, "http://127.0.0.1:80/callback"], // privileged port
      [DESKTOP, "http://localhost:53682/callback"], // name, not loopback literal
      ["carpathum-android", "eu.carpathum.evil:/oauth/callback"],
    ] as const) {
      const q = new URLSearchParams({
        response_type: "code",
        client_id: client,
        redirect_uri: redirect,
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
        state: "s",
      });
      const r = await app.request(`/oauth/authorize?${q}`);
      expect(r.status).toBe(400);
      expect(r.headers.get("location")).toBeNull();
      expectContract("/oauth/authorize", "GET", r, await r.text());
    }
  });

  test("android redirect accepted; plain or missing PKCE refused", async () => {
    const l = await login({
      client: "carpathum-android",
      redirect: "eu.carpathum.android:/oauth/callback",
    });
    expect(l.loc?.startsWith("eu.carpathum.android:/oauth/callback?")).toBe(true);
    const q = new URLSearchParams({
      response_type: "code",
      client_id: DESKTOP,
      redirect_uri: LOOPBACK,
      code_challenge: "x".repeat(43),
      code_challenge_method: "plain",
      state: "s",
    });
    const r = await app.request(`/oauth/authorize?${q}`);
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get("location") ?? "x:").searchParams.get("error")).toBe(
      "invalid_request",
    );
  });

  test("wrong password → form again (401), same message for unknown account", async () => {
    const a = await login({ pw: "wrong-password" });
    expect(a.res.status).toBe(401);
    expect(a.res.headers.get("location")).toBeNull();
    const msgA = /class="err">([^<]+)</.exec(await a.res.text())?.[1];
    const b = await login({ user: "nobody@example.test" });
    const msgB = /class="err">([^<]+)</.exec(await b.res.text())?.[1];
    expect(msgA).toBe(msgB as string);
  });

  test("tampered, foreign-alg and expired-style tokens are rejected", async () => {
    const l = await login();
    const t = await json(
      await token({
        grant_type: "authorization_code",
        code: l.code,
        redirect_uri: LOOPBACK,
        client_id: DESKTOP,
        code_verifier: l.verifier,
      }),
    );
    const [h, p, s] = String(t.access_token).split(".");
    const claims = JSON.parse(Buffer.from(p as string, "base64url").toString());
    const forged = `${h}.${Buffer.from(JSON.stringify({ ...claims, scope: "read assess watch admin" })).toString("base64url")}.${s}`;
    const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${p}.`;
    for (const bad of [forged, `${none}x`]) {
      const r = await app.request("/v1/me", { headers: { authorization: `Bearer ${bad}` } });
      expect(r.status).toBe(401);
    }
  });

  test("masked demo account receives mask_unlisted and cannot look up unlisted vessels", async () => {
    const l = await login({ user: maskedEmail });
    const t = await json(
      await token({
        grant_type: "authorization_code",
        code: l.code,
        redirect_uri: LOOPBACK,
        client_id: DESKTOP,
        code_verifier: l.verifier,
      }),
    );
    expect(t.scope.split(" ")).toContain("mask_unlisted");
    const r = await app.request("/v1/vessels?mmsi=636024998", {
      headers: { authorization: `Bearer ${t.access_token}` },
    });
    expect((await json(r)).data).toHaveLength(0);
  });

  test("disabling a user cuts off a live access token immediately", async () => {
    const id = newId("usr");
    const e = `oauth-dis-${randomBytes(4).toString("hex")}@example.test`;
    await sql`INSERT INTO users (id, org_id, email, name, password_hash) VALUES (${id}, 'org_demo', ${e}, 'x', ${await Bun.password.hash(password, "argon2id")})`;
    userIds.push(id);
    const l = await login({ user: e });
    const t = await json(
      await token({
        grant_type: "authorization_code",
        code: l.code,
        redirect_uri: LOOPBACK,
        client_id: DESKTOP,
        code_verifier: l.verifier,
      }),
    );
    expect(
      (await app.request("/v1/me", { headers: { authorization: `Bearer ${t.access_token}` } }))
        .status,
    ).toBe(200);
    await sql`UPDATE users SET disabled_at = now() WHERE id = ${id}`;
    expect(
      (await app.request("/v1/me", { headers: { authorization: `Bearer ${t.access_token}` } }))
        .status,
    ).toBe(401);
  });

  test("login attempts are rate-limited per client IP", async () => {
    app = fresh();
    let limited: Response | null = null;
    for (let i = 0; i < 40 && !limited; i++) {
      const r = await app.request(
        "/oauth/authorize",
        form({ request: "x", email, password: "guess" }),
      );
      if (r.status === 429) limited = r;
    }
    expect(limited).not.toBeNull();
    expect(limited?.headers.get("retry-after")).not.toBeNull();
    // A spoofed X-Forwarded-For does not open a fresh bucket unless TRUST_PROXY=true.
    const spoof = await app.request("/oauth/authorize", {
      ...form({ request: "x", email, password: "guess" }),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-forwarded-for": "203.0.113.7",
      },
    });
    expect(spoof.status).toBe(429);
  }, 60_000);
});
