/**
 * Fetch and store official sanctions lists as new versions (idempotent per file hash).
 *   bun run scripts/ingest-sanctions.ts
 * Files are kept under data/sanctions/<list>/<sha256[:12]>.csv; in DEMO_MODE=offline the
 * newest stored file of each list is used and nothing is fetched.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { parseEuVessels, parseOfac, parseUk, type SanctionedVessel } from "../src/ingest/sanctions";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { demoMode } from "../src/lib/env";
import { dataDir, http } from "../src/lib/http";
import { log } from "../src/lib/log";
import { readFirstSheet } from "../src/lib/xlsx";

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
  {
    // Found in the EU Sanctions Map app (sanctionsmap.eu, "EU designated vessels consolidated").
    list_id: "eu_vessels",
    source_id: "src_eu_vessels",
    url: "https://dk9q89lxhn3e0.cloudfront.net/EU+designated+vessels+consolidated.xlsx",
  },
] as const;

const sql = db();

async function fetchList(
  listId: string,
  url: string,
): Promise<{ path: string; sha: string; lastModified: string | null }> {
  const dir = join(dataDir(), "sanctions", listId);
  const ext = url.endsWith(".xlsx") ? ".xlsx" : ".csv";
  await mkdir(dir, { recursive: true });
  if (demoMode() === "offline") {
    const files = (await readdir(dir)).filter((f) => f.endsWith(ext) && /^\d{4}-/.test(f)).sort();
    const newest = files.at(-1);
    if (!newest) throw new Error(`offline and no stored ${listId} list`);
    const bytes = new Uint8Array(await Bun.file(join(dir, newest)).arrayBuffer());
    return {
      path: join(dir, newest),
      sha: createHash("sha256").update(bytes).digest("hex"),
      lastModified: null,
    };
  }
  const res = await http({ url }, "live");
  const sha = createHash("sha256").update(res.body).digest("hex");
  const path = join(dir, `${new Date().toISOString().slice(0, 10)}-${sha.slice(0, 12)}${ext}`);
  if (!(await Bun.file(path).exists())) {
    await Bun.write(`${path}.part`, res.body);
    await rename(`${path}.part`, path);
  }
  const lm = res.headers["last-modified"];
  return { path, sha, lastModified: lm ? new Date(lm).toISOString().slice(0, 10) : null };
}

try {
  for (const l of LISTS) {
    const { path, sha, lastModified } = await fetchList(l.list_id, l.url);
    const [have] =
      await sql`SELECT id, version FROM sanctions_list_versions WHERE list_id = ${l.list_id} AND file_sha256 = ${sha}`;
    if (have) {
      log.info("list version already stored", { list: l.list_id, version: have.version });
      continue;
    }
    let vessels: SanctionedVessel[];
    let publisherDate: string | null = null;
    if (l.list_id === "uk") ({ publisherDate, vessels } = parseUk(await Bun.file(path).text()));
    else if (l.list_id === "ofac_sdn") vessels = parseOfac(await Bun.file(path).text());
    else {
      vessels = parseEuVessels(await readFirstSheet(path));
      publisherDate = lastModified; // the file carries no report date; Last-Modified is the best freshness signal
    }
    const version = `${publisherDate ?? new Date().toISOString().slice(0, 10)}:${sha.slice(0, 12)}`;
    const listId: string = l.list_id;
    const entryNums = new Set(vessels.map((x) => Number(x.entry_ref.slice(5))));
    const maxEntry = listId === "eu_vessels" ? Math.max(...entryNums) : 0;
    const notes =
      listId === "ofac_sdn"
        ? "CSV has no designation dates; listed_on is NULL"
        : listId === "eu_vessels"
          ? `Consolidated convenience file (legal reference: Official Journal). publisher_date = HTTP Last-Modified. ${maxEntry - entryNums.size} entry numbers in 1..${maxEntry} are absent (presumably delisted); ${vessels.length - entryNums.size} entry number(s) appear more than once.`
          : null;
    await sql.begin(async (tx) => {
      const [v] = await tx`
        INSERT INTO sanctions_list_versions (list_id, source_id, version, publisher_date, fetched_at, file_sha256, vessel_count, notes)
        VALUES (${l.list_id}, ${l.source_id}, ${version}, ${publisherDate}, now(), ${sha}, ${vessels.length},
                ${notes})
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
} finally {
  await closeDb();
}
