import type { Sql, Tx } from '../db/client.js';

/** Append-only audit trail. Never put personal data (names, addresses, birth dates) in `data`. */
export async function audit(sql: Sql | Tx, actor: string, action: string, subject: string | null, data: Record<string, unknown> = {}) {
  await sql`INSERT INTO audit_logs (actor, action, subject, data) VALUES (${actor}, ${action}, ${subject}, ${sql.json(data as never)})`;
}
