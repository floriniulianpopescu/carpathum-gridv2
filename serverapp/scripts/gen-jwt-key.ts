/** Generate the access-token signing key (Ed25519) into .env (JWT_SIGNING_KEY, JWT_KEY_ID). Never printed. */
import { createHash, generateKeyPairSync } from "node:crypto";
import { join } from "node:path";

const envPath = join(import.meta.dir, "..", ".env");
const env = await Bun.file(envPath).text();
if (/^JWT_SIGNING_KEY=.+$/m.test(env)) {
  console.error("JWT_SIGNING_KEY is already set in .env; not overwriting.");
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const x = (publicKey.export({ format: "jwk" }) as { x: string }).x;
const kid = `at-${createHash("sha256").update(Buffer.from(x, "base64url")).digest("hex").slice(0, 16)}`;
const lines = env.split("\n").filter((l) => !/^JWT_(SIGNING_KEY|KEY_ID)=/.test(l));
lines.push(`JWT_SIGNING_KEY=${pkcs8}`, `JWT_KEY_ID=${kid}`);
await Bun.write(envPath, lines.join("\n"));
console.log(`created access-token key ${kid} (private key written to .env, not printed)`);
