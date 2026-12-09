/**
 * Digest of everything an allocation decision rests on. The worker writes it into the EscrowCreate
 * memo, so the decision is fixed on the ledger when the funds are locked; the audit recomputes it
 * from the database and a later edit of the decision, policy or damage assessment no longer matches.
 */
import { createHash } from 'node:crypto';
import type { Sql } from '../db/client.js';

export const DECISION_MEMO_TYPE = 'openaid/decision-sha256';

export async function decisionDigest(sql: Sql, allocationId: string): Promise<string | null> {
  const [row] = await sql<{ record: unknown }[]>`
    SELECT jsonb_build_object(
      'allocation', a.id, 'programme', a.programme_id, 'contribution', a.contribution_id,
      'amount', a.amount::text, 'destination', a.destination, 'escrowOwner', a.escrow_owner, 'condition', a.condition,
      'policyVersion', a.policy_version, 'policy', pv.policy, 'decision', a.decision,
      'assessment', CASE WHEN d.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id', d.id, 'zone', d.zone_code, 'score', d.score::text, 'severity', d.severity, 'confidence', d.confidence::text,
        'model', d.model_version, 'inputs', d.inputs, 'explanation', d.explanation) END
    ) AS record
    FROM allocations a
    JOIN policy_versions pv ON pv.contribution_id = a.contribution_id AND pv.version = a.policy_version
    LEFT JOIN damage_assessments d ON d.id = a.damage_assessment_id
    WHERE a.id = ${allocationId}`;
  return row ? createHash('sha256').update(canonical(row.record)).digest('hex').toUpperCase() : null;
}

/** JSON with object keys sorted, so the digest does not depend on jsonb key order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
