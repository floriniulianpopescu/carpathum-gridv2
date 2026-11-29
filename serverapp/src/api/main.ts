/** API server entry point. */
import { db } from "../lib/db";
import { demoMode, optional } from "../lib/env";
import { log } from "../lib/log";
import { createApp } from "./app";

const contract = Bun.YAML.parse(
  await Bun.file(new URL("../../openapi.yaml", import.meta.url)).text(),
) as { info: { version: string } };
const app = createApp({ sql: db(), mode: demoMode(), contractVersion: contract.info.version });
const port = Number(optional("PORT", "8080"));
const hostname = optional("HOST", "127.0.0.1");
Bun.serve({ port, hostname, fetch: app.fetch });
log.info("api listening", {
  url: `http://${hostname}:${port}`,
  mode: demoMode(),
  contract: contract.info.version,
});
