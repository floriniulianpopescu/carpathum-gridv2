/** Enqueue a job on the Postgres bus:  bun run scripts/enqueue.ts <kind> '<json payload>' */
import { closeDb, db } from "../src/lib/db";
import { newId } from "../src/lib/ids";

const [kind, payload = "{}"] = process.argv.slice(2);
if (!kind) {
  console.error("usage: enqueue.ts <kind> '<json payload>'");
  process.exit(2);
}
const id = newId("job");
await db()`INSERT INTO jobs (id, kind, payload) VALUES (${id}, ${kind}, ${JSON.parse(payload)}::jsonb)`;
console.log(id);
await closeDb();
