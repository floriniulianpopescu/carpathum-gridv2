import type { SQL } from "bun";

/** Append to the hash-chained audit log (Q27). The chain hash is computed in the database. */
export async function audit(
  sql: SQL,
  e: { actor: string; action: string; subject?: string | null; details?: Record<string, unknown> },
): Promise<void> {
  await sql`
    INSERT INTO audit_events (actor, action, subject, details, prev_hash, hash)
    VALUES (${e.actor}, ${e.action}, ${e.subject ?? null}, ${e.details ?? {}}::jsonb, '\\x00', '\\x00')`;
}
