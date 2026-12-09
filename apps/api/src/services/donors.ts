/**
 * Donor organisations registered at runtime. The API only records the organisation and queues the
 * on-ledger setup; the worker funds the account (operator) and then sets its trust line (the donor).
 */
import { randomUUID } from 'node:crypto';
import { Wallet } from 'xrpl';
import type { Sql } from '../db/client.js';
import { audit } from './audit.js';
import { SetupError } from './setup.js';

export async function registerDonor(sql: Sql, input: { name?: unknown }) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 60) throw new SetupError('name is required (at most 60 characters)');
  const id = `org-${randomUUID().slice(0, 8)}`;
  // Test key held by the platform, as for the bootstrapped donors (D-03). The worker signs with it.
  const wallet = Wallet.generate();
  await sql.begin(async (tx) => {
    const [dup] = await tx`SELECT id FROM organizations WHERE name = ${name}`;
    if (dup) throw new SetupError('an organisation with this name already exists');
    await tx`INSERT INTO organizations (id, name, roles, xrpl_alias, xrpl_address, xrpl_seed)
             VALUES (${id}, ${name}, ${['donor']}, ${id}, ${wallet.address}, ${wallet.seed!})`;
    await tx`INSERT INTO xrpl_jobs (org_id, kind, status, signer) VALUES (${id}, 'activate_donor', 'queued', 'operator')`;
    await audit(tx, `org:${id}`, 'donor.registered', id, { name, address: wallet.address });
  });
  return { id, name, xrpl_address: wallet.address };
}

/**
 * Per-contribution money summary, shared by the donor portal and the individual giver's view.
 * `where` selects contributions (alias c).
 */
export function contributionSummaries(sql: Sql, where: ReturnType<Sql>) {
  return sql`
    SELECT c.id, c.programme_id, p.name AS programme_name, o.id AS donor_org_id, o.name AS donor_name, o.xrpl_address AS donor_address,
      c.budget, c.policy_version, pv.policy,
      coalesce(sum(a.amount) FILTER (WHERE a.state IN ('reserved','locking')), 0) AS reserved,
      coalesce(sum(a.amount) FILTER (WHERE a.state IN ('locked','disbursing','expired','reverting')), 0) AS locked,
      coalesce(sum(a.amount) FILTER (WHERE a.state = 'disbursed'), 0) AS disbursed,
      coalesce(sum(a.amount) FILTER (WHERE a.state = 'reverted'), 0) AS reverted,
      coalesce(sum(a.amount) FILTER (WHERE a.state = 'expired'), 0) AS unclaimed_expired,
      c.budget - coalesce(sum(a.amount) FILTER (WHERE a.state NOT IN ('failed','reverted')), 0) AS available,
      (SELECT count(*)::int FROM gifts g WHERE g.contribution_id = c.id) AS gift_count,
      (SELECT coalesce(sum(g.amount), 0) FROM gifts g WHERE g.contribution_id = c.id) AS gift_total
    FROM contributions c
    JOIN policy_versions pv ON pv.contribution_id = c.id AND pv.version = c.policy_version
    JOIN programmes p ON p.id = c.programme_id
    JOIN organizations o ON o.id = c.donor_org_id
    LEFT JOIN allocations a ON a.contribution_id = c.id
    WHERE ${where}
    GROUP BY c.id, p.name, p.opens_at, o.id, pv.policy
    ORDER BY p.opens_at DESC, c.priority`;
}
