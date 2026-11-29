/**
 * Fetch and store official sanctions lists as new versions (idempotent per file hash).
 *   bun run scripts/ingest-sanctions.ts
 * Files are kept under data/sanctions/<list>/<sha256[:12]>.csv; in DEMO_MODE=offline the
 * newest stored file of each list is used and nothing is fetched.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { parseOfac, parseUk, type SanctionedVessel } from "../src/ingest/sanctions";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { demoMode } from "../src/lib/env";
import { dataDir, http } from "../src/lib/http";
import { log } from "../src/lib/log";

const LISTS = [
  {
    list_id: "uk",
    source_id: "src_uk_sanctions",
    url: "https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv",
  },
  {
    list_id: "ofac_sdn",
    source_id: "src_ofac_sdn",
    url: "https://www.treasury.gov/ofac/downloads/sdn.csv",
  },
] as const;

const sql = db();

async function fetchList(listId: string, url: string): Promise<{ path: string; sha: string }> {
  const dir = join(dataDir(), "sanctions", listId);
  await mkdir(dir, { recursive: true });
  if (demoMode() === "offline") {
    const files = (await readdir(dir)).filter((f) => f.endsWith(".csv")).sort();
    const newest = files.at(-1);
    if (!newest) throw new Error(`offline and no stored ${listId} list`);
    const bytes = new Uint8Array(await Bun.file(join(dir, newest)).arrayBuffer());
    return { path: join(dir, newest), sha: createHash("sha256").update(bytes).digest("hex") };
  }
  const res = await http({ url }, "live");
  const sha = createHash("sha256").update(res.body).digest("hex");
  const path = join(dir, `${new Date().toISOString().slice(0, 10)}-${sha.slice(0, 12)}.csv`);
  if (!(await Bun.file(path).exists())) {
    await Bun.write(`${path}.part`, res.body);
    await rename(`${path}.part`, path);
  }
  return { path, sha };
}

try {
  for (const l of LISTS) {
    const { path, sha } = await fetchList(l.list_id, l.url);
    const [have] =
      await sql`SELECT id, version FROM sanctions_list_versions WHERE list_id = ${l.list_id} AND file_sha256 = ${sha}`;
    if (have) {
      log.info("list version already stored", { list: l.list_id, version: have.version });
      continue;
    }
    const text = await Bun.file(path).text();
    let vessels: SanctionedVessel[];
    let publisherDate: string | null = null;
    if (l.list_id === "uk") ({ publisherDate, vessels } = parseUk(text));
    else vessels = parseOfac(text);
    const version = `${publisherDate ?? new Date().toISOString().slice(0, 10)}:${sha.slice(0, 12)}`;
    await sql.begin(async (tx) => {
      const [v] = await tx`
        INSERT INTO sanctions_list_versions (list_id, source_id, version, publisher_date, fetched_at, file_sha256, vessel_count, notes)
        VALUES (${l.list_id}, ${l.source_id}, ${version}, ${publisherDate}, now(), ${sha}, ${vessels.length},
                ${l.list_id === "ofac_sdn" ? "CSV has no designation dates; listed_on is NULL" : null})
        RETURNING id`;
      const rows = vessels.map((x) => ({ ...x, list_version: v.id, aliases: x.aliases }));
      for (let i = 0; i < rows.length; i += 500)
        await tx`INSERT INTO sanctions_vessels ${tx(rows.slice(i, i + 500))}`;
    });
    await audit(sql, {
      actor: "ingest-sanctions",
      action: "sanctions.version",
      subject: l.list_id,
      details: { version, sha256: sha, vessels: vessels.length },
    });
    log.info("sanctions list stored", {
      list: l.list_id,
      version,
      vessels: vessels.length,
      with_imo: vessels.filter((v) => v.imo).length,
    });
  }
  log.warn("EU vessel listings not ingested", {
    reason:
      "EU FSF covers persons/entities; vessel bans are in the Reg. 833/2014 annex (separate source, roadmap)",
  });
} finally {
  await closeDb();
}
