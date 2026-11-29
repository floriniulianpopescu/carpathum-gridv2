/** Minimal migration runner: applies db/migrations/NNNN_*.sql in order, each in a transaction. */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { closeDb, db } from "../src/lib/db";
import { log } from "../src/lib/log";

const dir = join(import.meta.dir, "migrations");

async function main(): Promise<void> {
  const sql = db();
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const applied = new Set(
    (await sql`SELECT version FROM schema_migrations`).map((r: { version: string }) => r.version),
  );
  const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  for (const file of files) {
    const version = file.slice(0, 4);
    if (applied.has(version)) continue;
    const text = await Bun.file(join(dir, file)).text();
    await sql.begin(async (tx) => {
      await tx.unsafe(text);
      await tx`INSERT INTO schema_migrations (version) VALUES (${version})`;
    });
    log.info("migration applied", { file });
  }
  log.info("migrations up to date", { count: files.length });
}

main()
  .catch((err) => {
    log.error("migration failed", { err });
    process.exitCode = 1;
  })
  .finally(closeDb);
