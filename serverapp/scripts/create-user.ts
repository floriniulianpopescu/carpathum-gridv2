/**
 * Create a user for the apps' OAuth sign-in. A random password is generated and printed ONCE;
 * only an argon2id hash is stored.
 *   bun run scripts/create-user.ts <email> "<name>" [roles=analyst] [--org=org_demo] [--mask-unlisted]
 */
import { randomBytes } from "node:crypto";
import { audit } from "../src/lib/audit";
import { closeDb, db } from "../src/lib/db";
import { newId } from "../src/lib/ids";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const [emailArg, name, rolesArg = "analyst"] = args;
const org = process.argv.find((a) => a.startsWith("--org="))?.slice(6) ?? "org_demo";
const extra = process.argv.includes("--mask-unlisted") ? ["mask_unlisted"] : [];
const email = (emailArg ?? "").trim().toLowerCase();
const roles = rolesArg.split(",");
if (
  !/^[^@\s]+@[^@\s]+$/.test(email) ||
  !name ||
  roles.some((r) => !["analyst", "underwriter", "owner", "admin"].includes(r))
) {
  console.error(
    'usage: create-user.ts <email> "<name>" [analyst|underwriter|owner|admin,...] [--org=org_demo] [--mask-unlisted]',
  );
  process.exit(2);
}
const password = randomBytes(18).toString("base64url");
const sql = db();
try {
  const id = newId("usr");
  await sql`INSERT INTO users (id, org_id, email, name, password_hash, roles, extra_scopes)
            VALUES (${id}, ${org}, ${email}, ${name}, ${await Bun.password.hash(password, "argon2id")}, ${roles}::text[], ${extra}::text[])`;
  await audit(sql, {
    actor: "create-user",
    action: "user.created",
    subject: id,
    details: { org, roles, extra_scopes: extra },
  });
  console.log(`user ${id} <${email}> created. Password (shown once): ${password}`);
} finally {
  await closeDb();
}
