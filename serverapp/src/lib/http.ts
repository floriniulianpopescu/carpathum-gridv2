/**
 * The ONLY outbound HTTP client (SPEC §11, Q29).
 *
 *   DEMO_MODE=live     plain fetch, nothing stored
 *   DEMO_MODE=record   fetch, then store the response under data/cache/<host>/<key>
 *   DEMO_MODE=offline  replay from the cache; a miss throws OfflineCacheMiss (loud on purpose)
 *
 * The cache key covers method, URL and body, never auth headers, so cached data
 * contains no credentials. Large downloads go through fetchToFile(), which treats
 * the destination file itself as the cache.
 */
import { createHash } from "node:crypto";
import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type DemoMode, demoMode, optional } from "./env";
import { log } from "./log";

export class OfflineCacheMiss extends Error {
  constructor(public readonly url: string) {
    super(`DEMO_MODE=offline and no cached response for ${url}`);
    this.name = "OfflineCacheMiss";
  }
}

export class HttpError extends Error {
  constructor(
    public readonly url: string,
    public readonly status: number,
    public readonly bodySnippet: string,
  ) {
    super(`HTTP ${status} for ${url}: ${bodySnippet.slice(0, 200)}`);
    this.name = "HttpError";
  }
}

export interface HttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  fromCache: boolean;
}

export function dataDir(): string {
  return optional("DATA_DIR", join(import.meta.dir, "..", "..", "data"));
}

export function cacheKey(req: HttpRequest): string {
  return createHash("sha256")
    .update(`${(req.method ?? "GET").toUpperCase()}\n${req.url}\n${req.body ?? ""}`)
    .digest("hex");
}

function cachePaths(req: HttpRequest): { meta: string; body: string } {
  const host = new URL(req.url).host.replace(/[^a-zA-Z0-9.-]/g, "_");
  const base = join(dataDir(), "cache", host, cacheKey(req));
  return { meta: `${base}.json`, body: `${base}.bin` };
}

export async function http(req: HttpRequest, mode: DemoMode = demoMode()): Promise<HttpResponse> {
  const paths = cachePaths(req);
  if (mode === "offline") {
    const meta = Bun.file(paths.meta);
    if (!(await meta.exists())) throw new OfflineCacheMiss(req.url);
    const m = (await meta.json()) as { status: number; headers: Record<string, string> };
    return {
      ...m,
      body: new Uint8Array(await Bun.file(paths.body).arrayBuffer()),
      fromCache: true,
    };
  }

  const res = await fetch(req.url, {
    method: req.method ?? "GET",
    headers: req.headers,
    body: req.body,
  });
  const body = new Uint8Array(await res.arrayBuffer());
  const headers = Object.fromEntries(res.headers.entries());
  if (!res.ok)
    throw new HttpError(req.url, res.status, new TextDecoder().decode(body.slice(0, 500)));

  if (mode === "record") {
    await mkdir(dirname(paths.meta), { recursive: true });
    await Bun.write(paths.body, body);
    await Bun.write(
      paths.meta,
      JSON.stringify({
        url: req.url,
        method: req.method ?? "GET",
        status: res.status,
        headers,
        recorded_at: new Date().toISOString(),
      }),
    );
  }
  return { status: res.status, headers, body, fromCache: false };
}

export async function httpJson<T>(req: HttpRequest, mode?: DemoMode): Promise<T> {
  const res = await http(req, mode);
  return JSON.parse(new TextDecoder().decode(res.body)) as T;
}

/**
 * Download a large file to `dest`. If `dest` exists it is reused in every mode
 * (archives are immutable). In offline mode a missing file is a loud error.
 */
export async function fetchToFile(
  url: string,
  dest: string,
  mode: DemoMode = demoMode(),
): Promise<string> {
  if (await Bun.file(dest).exists()) return dest;
  if (mode === "offline") throw new OfflineCacheMiss(url);
  await mkdir(dirname(dest), { recursive: true });
  log.info("downloading", { url, dest });
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new HttpError(url, res.status, await res.text().catch(() => ""));
  const part = `${dest}.part`;
  await Bun.write(part, res);
  await rename(part, dest);
  return dest;
}
