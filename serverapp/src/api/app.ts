/**
 * The public HTTP API (SPEC §9, openapi.yaml). Contract-first: routes follow the contract,
 * responses are validated against it in tests (test/api.test.ts).
 */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { newId } from "../lib/ids";
import { log } from "../lib/log";
import { auth } from "./auth";
import type { AppEnv, Deps } from "./env";
import { ApiProblem, notImplemented, problemBody } from "./problem";
import { rateLimit } from "./ratelimit";
import { assessmentRoutes } from "./routes/assessments";
import { coreRoutes } from "./routes/core";
import { demoRoutes } from "./routes/demo";
import { imageryRoutes } from "./routes/imagery";
import { oauthRoutes } from "./routes/oauth";
import { reportRoutes } from "./routes/reports";
import { vesselRoutes } from "./routes/vessels";

/** Operations that need no credentials (contract: security: []). */
const PUBLIC = [
  /^\/healthz$/,
  /^\/readyz$/,
  /^\/v1\/status$/,
  /^\/v1\/sources$/,
  /^\/v1\/signing-keys$/,
  /^\/v1\/reports\/[^/]+\/verify$/,
  /^\/v1\/reports\/verify$/,
  /^\/v1\/tiles\/basemap\.pmtiles$/,
  /^\/v1\/demo\//,
  /^\/oauth\//,
  /^\/\.well-known\/oauth-authorization-server$/,
];

/** In the contract, not built yet → 501 with a problem document (never a silent 404). */
const PENDING: [string, RegExp, string][] = [
  ["GET", /^\/v1\/anomalies$/, "Anomaly feed"],
  ["GET", /^\/v1\/tiles\//, "Tiles"],
  ["GET", /^\/v1\/webhook-endpoints$/, "Webhooks"],
  ["POST", /^\/v1\/webhook-endpoints$/, "Webhooks"],
  ["DELETE", /^\/v1\/webhook-endpoints\//, "Webhooks"],
  ["POST", /^\/v1\/push-devices$/, "Push devices"],
  ["POST", /^\/v1\/uploads$/, "Owner uploads"],
  ["POST", /^\/v1\/backfills$/, "Back-fill requests"],
  ["GET", /^\/v1\/jobs\//, "Job status"],
];

export function createApp(d: Deps) {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    const id = c.req.header("x-request-id")?.slice(0, 64) || newId("job").slice(4);
    c.set("requestId", id);
    c.header("X-Request-Id", id);
    const t0 = performance.now();
    await next();
    log.info("request", {
      request_id: id,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Math.round(performance.now() - t0),
      key: c.get("principal")?.keyId ?? null,
    });
  });

  // CORS for our own clients only (desktop webview, local dev, the static site): explicit allowlist.
  const origins = (
    process.env.CORS_ORIGINS ?? "tauri://localhost,http://tauri.localhost,http://localhost:1420"
  )
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  app.use(
    "*",
    cors({
      origin: (o) => (origins.includes(o) ? o : null),
      allowHeaders: ["Authorization", "Content-Type", "Idempotency-Key", "If-None-Match"],
      exposeHeaders: [
        "ETag",
        "Location",
        "RateLimit-Limit",
        "RateLimit-Remaining",
        "RateLimit-Reset",
        "Retry-After",
        "X-Request-Id",
      ],
      maxAge: 600,
    }),
  );

  app.use("*", auth(d.sql, { public: (path) => PUBLIC.some((r) => r.test(path)) }));
  app.use("/v1/*", rateLimit({ perMinute: 600, demoPerMinute: 60 }));
  // Sign-in and token endpoints: per-IP limit against password guessing.
  app.use("/oauth/*", rateLimit({ perMinute: 30, demoPerMinute: 30 }));

  app.use("*", async (c, next) => {
    const hit = PENDING.find(([m, r]) => m === c.req.method && r.test(c.req.path));
    if (hit) throw notImplemented(hit[2]);
    return next();
  });

  app.route("/", coreRoutes(d));
  app.route("/", vesselRoutes(d));
  app.route("/", imageryRoutes(d));
  app.route("/", assessmentRoutes(d));
  app.route("/", demoRoutes(d));
  app.route("/", reportRoutes(d));
  app.route("/", oauthRoutes(d));

  app.notFound((c) =>
    c.json(
      problemBody(c, {
        status: 404,
        slug: "not-found",
        title: "Not found",
        detail: `No operation ${c.req.method} ${c.req.path}`,
      }),
      404,
      { "Content-Type": "application/problem+json" },
    ),
  );

  app.onError((err, c) => {
    if (err instanceof ApiProblem) {
      return c.json(
        problemBody(c, {
          status: err.status,
          slug: err.slug,
          title: err.title,
          detail: err.detail,
          errors: err.errors,
        }),
        err.status,
        { "Content-Type": "application/problem+json" },
      );
    }
    if (err instanceof HTTPException) {
      return c.json(
        problemBody(c, { status: err.status, slug: "http-error", title: err.message || "Error" }),
        err.status,
        { "Content-Type": "application/problem+json" },
      );
    }
    log.error("unhandled error", { request_id: c.get("requestId"), err });
    return c.json(
      problemBody(c, {
        status: 500,
        slug: "internal",
        title: "Internal error",
        detail: "The error was logged with this request id.",
      }),
      500,
      { "Content-Type": "application/problem+json" },
    );
  });

  return app;
}
