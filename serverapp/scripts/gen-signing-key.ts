/**
 * Generate the report-signing Ed25519 key (Q14). The private key is written to serverapp/.env
 * (SIGNING_KEY_ED25519 = base64 PKCS#8, SIGNING_KEY_ID) and is NEVER printed; the public key is
 * stored in signing_keys and published via GET /v1/signing-keys.
 * Refuses to overwrite an existing key.
 */
import { createHash, generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";

const envPath = join(import.meta.dir, "..", ".env");
const env = await Bun.file(envPath).text();
if (/^SIGNING_KEY_ED25519=.+$/m.test(env)) {
  console.error("SIGNING_KEY_ED25519 is already set in .env; not overwriting.");
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const jwk = publicKey.export({ format: "jwk" }) as { x: string };
const kid = `cg-${createHash("sha256").update(Buffer.from(jwk.x, "base64url")).digest("hex").slice(0, 16)}`;
const sql = db();
try {
  await sql`INSERT INTO signing_keys (kid, alg, public_x) VALUES (${kid}, 'EdDSA', ${jwk.x})`;
  const lines = env.split("\n").filter((l) => !/^SIGNING_KEY_(ED25519|ID)=/.test(l));
  const i = lines.findIndex((l) => l.startsWith("# Report signing"));
  const add = [`SIGNING_KEY_ED25519=${pkcs8}`, `SIGNING_KEY_ID=${kid}`];
  if (i >= 0) lines.splice(i + 1, 0, ...add);
  else lines.push(...add);
  await Bun.write(envPath, lines.join("\n"));
  await audit(sql, {
    actor: "gen-signing-key",
    action: "signing_key.created",
    subject: kid,
    details: { public_x: jwk.x },
  });
  console.log(`created signing key ${kid} (private key written to .env, not printed)`);
} finally {
  await closeDb();
}
