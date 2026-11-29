/** RFC 9457 problem responses and request-parameter helpers. */
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

export class ApiProblem extends HTTPException {
  constructor(
    status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 501 | 503,
    readonly slug: string,
    readonly title: string,
    readonly detail?: string,
    readonly errors?: { pointer: string; detail: string }[],
  ) {
    super(status, { message: title });
  }
}

export function problemBody(
  c: Context,
  p: { status: number; slug: string; title: string; detail?: string; errors?: unknown[] },
) {
  return {
    type: `/problems/${p.slug}`,
    title: p.title,
    status: p.status,
    ...(p.detail ? { detail: p.detail } : {}),
    instance: c.req.path,
    request_id: c.get("requestId") as string,
    ...(p.errors ? { errors: p.errors } : {}),
  };
}

export const bad = (detail: string, pointer?: string) =>
  new ApiProblem(
    400,
    "invalid-request",
    "Invalid request",
    detail,
    pointer ? [{ pointer, detail }] : undefined,
  );
export const notFound = (what: string) =>
  new ApiProblem(404, "not-found", "Not found", `${what} was not found`);
export const notImplemented = (what: string) =>
  new ApiProblem(
    501,
    "not-implemented",
    "Not implemented yet",
    `${what} is on the roadmap (x-stage: roadmap)`,
  );

export function parseBbox(
  v: string | undefined,
  required = false,
): [number, number, number, number] | null {
  if (!v) {
    if (required) throw bad("bbox is required", "/bbox");
    return null;
  }
  const n = v.split(",").map(Number);
  const [a, b, c, d] = n;
  if (
    n.length !== 4 ||
    n.some((x) => !Number.isFinite(x)) ||
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  )
    throw bad("bbox must be minLon,minLat,maxLon,maxLat", "/bbox");
  if (a >= c || b >= d || a < -180 || c > 180 || b < -90 || d > 90)
    throw bad("bbox corners are out of range or inverted", "/bbox");
  return [a, b, c, d];
}

export function parseTime(v: string | undefined, name: string, required = false): Date | null {
  if (!v) {
    if (required) throw bad(`${name} is required`, `/${name}`);
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v))
    throw bad(`${name} must be an RFC 3339 timestamp`, `/${name}`);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw bad(`${name} is not a valid time`, `/${name}`);
  return d;
}

export function parseLimit(v: string | undefined, def = 50, max = 500): number {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw bad(`limit must be an integer 1..${max}`, "/limit");
  return n;
}

/** Opaque cursor = base64url of the last sort key. */
export const encodeCursor = (key: string) => Buffer.from(key, "utf8").toString("base64url");
export function decodeCursor(v: string | undefined): string | null {
  if (!v) return null;
  try {
    return Buffer.from(v, "base64url").toString("utf8");
  } catch {
    throw bad("invalid cursor", "/cursor");
  }
}
