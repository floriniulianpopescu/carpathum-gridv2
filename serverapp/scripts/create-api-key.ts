/**
 * Create an API key and print it ONCE (only an argon2id hash is stored).
 *   bun run scripts/create-api-key.ts <name> [scopes=read,assess,watch] [--org=org_demo] [--env=test]
 */
import { randomBytes } from "node:crypto";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";

const [name, scopesArg = "read,assess,watch"] = process.argv
  .slice(2)
  .filter((a) => !a.startsWith("--"));
const org = process.argv.find((a) => a.startsWith("--org="))?.slice(6) ?? "org_demo";
const env = process.argv.find((a) => a.startsWith("--env="))?.slice(6) ?? "test";
if (!name || (env !== "test" && env !== "live")) {
  console.error("usage: create-api-key.ts <name> [scopes] [--org=org_demo] [--env=test|live]");
  process.exit(2);
}
const id = randomBytes(9)
  .toString("base64url")
  .toLowerCase()
  .replace(/[^0-9a-z]/g, "")
  .padEnd(12, "0")
  .slice(0, 12);
const secret = randomBytes(32).toString("base64url");
const sql = db();
try {
  await sql`INSERT INTO api_keys (id, org_id, env, name, secret_hash, scopes) VALUES (${id}, ${org}, ${env}, ${name}, ${await Bun.password.hash(secret, "argon2id")}, ${scopesArg.split(",")}::text[])`;
  await audit(sql, {
    actor: "create-api-key",
    action: "api_key.created",
    subject: id,
    details: { org, env, name, scopes: scopesArg.split(",") },
  });
  console.log(`cg_${env}_${id}_${secret}`);
} finally {
  await closeDb();
}
