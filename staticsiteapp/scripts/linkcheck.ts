/** Serve dist/ under the real base path and check every internal link (dist/ alone would 404 on base-prefixed URLs). */

import { join } from "node:path";
import { $ } from "bun";

const dist = join(import.meta.dir, "..", "dist");
const base = (process.env.PUBLIC_BASE_PATH ?? "/carpathum-gridv2").replace(/\/$/, "");
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (!path.startsWith(`${base}/`)) return new Response("not found", { status: 404 });
    let rel = decodeURIComponent(path.slice(base.length));
    if (rel.endsWith("/")) rel += "index.html";
    const f = Bun.file(join(dist, rel));
    return (await f.exists()) ? new Response(f) : new Response("not found", { status: 404 });
  },
});
const root = `http://127.0.0.1:${server.port}${base}/`;
const r =
  await $`bunx linkinator ${root} --recurse --silent --skip ${"^(?!http://127\\.0\\.0\\.1)"}`.nothrow();
server.stop(true);
process.exit(r.exitCode);
