import { Decimal } from 'decimal.js';
import { createPreimageCondition, type HouseDamageLevel } from '@openaid/xrpl';
import type { Sql, Tx } from '../db/client.js';
import { evaluatePolicy, type Decision, type Policy, type VerifiedClaims } from '../domain/policy.js';
import { isRepeatHit, latestAssessment } from './assessments.js';
import { audit } from './audit.js';

export class AllocationError extends Error {}

interface BeneficiaryRow {
  id: string;
  household_ref: string;
  zone_code: string;
  attributes: VerifiedClaims;
  wallet_address: string | null;
  wallet_activated_at: Date | null;
}

interface ContributionRow {
  id: string;
  donor_org_id: string;
  donor_name: string;
  escrow_owner: string;
  budget: string;
  policy_version: number;
  policy: Policy;
}

export interface ContributionOutcome {
  contributionId: string;
  donor: string;
  policyVersion: number;
  decision: Decision;
  status: 'allocated' | 'not_eligible' | 'already_allocated' | 'household_cap_reached' | 'budget_exhausted';
  amount: string;
  allocationId?: string;
}

async function loadContext(sql: Sql | Tx, beneficiaryId: string, programmeId: string) {
  const [b] = await sql<BeneficiaryRow[]>`SELECT id, household_ref, zone_code, attributes, wallet_address, wallet_activated_at FROM beneficiaries WHERE id = ${beneficiaryId}`;
  if (!b) throw new AllocationError('unknown beneficiary');
  const [p] = await sql<{ id: string; disaster_id: string; household_cap: string; open: boolean }[]>`
    SELECT id, disaster_id, household_cap, (now() BETWEEN opens_at AND closes_at) AS open FROM programmes WHERE id = ${programmeId}`;
  if (!p) throw new AllocationError('unknown programme');
  const contributions = await sql<ContributionRow[]>`
    SELECT c.id, c.donor_org_id, o.name AS donor_name, o.xrpl_address AS escrow_owner, c.budget, c.policy_version, pv.policy
    FROM contributions c
    JOIN organizations o ON o.id = c.donor_org_id
    JOIN policy_versions pv ON pv.contribution_id = c.id AND pv.version = c.policy_version
    WHERE c.programme_id = ${programmeId} ORDER BY c.priority`;
  const damage = await latestAssessment(sql as Sql, p.disaster_id, b.zone_code);
  const repeatHit = await isRepeatHit(sql as Sql, p.disaster_id, b.zone_code);
  return { b, p, contributions, damage, repeatHit };
}

/** Read-only eligibility preview: same evaluation as apply(), no reservation. */
export async function previewEligibility(sql: Sql, beneficiaryId: string, programmeId: string, houseDamage: HouseDamageLevel | null) {
  const { b, p, contributions, damage, repeatHit } = await loadContext(sql, beneficiaryId, programmeId);
  return {
    programmeId: p.id,
    householdCap: p.household_cap,
    damage,
    repeatHit,
    houseDamage,
    contributions: contributions.map((c) => ({
      contributionId: c.id,
      donor: c.donor_name,
      policyName: c.policy.name,
      policyVersion: c.policy_version,
      decision: evaluatePolicy(c.policy, { claims: b.attributes, damage, repeatHit, houseDamage }),
    })),
  };
}

/**
 * Evaluate every donor's policy and atomically reserve budget + household cap, then queue one
 * EscrowCreate per allocation. Funds per donor stay separate: one escrow per (donor, household).
 * Concurrency: the household row and each contribution row are locked FOR UPDATE.
 * `houseDamage` is the household's damage certificate as the caller read it from the ledger.
 */
export async function apply(sql: Sql, beneficiaryId: string, programmeId: string, houseDamage: HouseDamageLevel | null): Promise<ContributionOutcome[]> {
  return sql.begin(async (tx) => {
    const { b, p, contributions, damage, repeatHit } = await loadContext(tx, beneficiaryId, programmeId);
    if (!p.open) throw new AllocationError('programme is not open');
    if (!b.wallet_address || !b.wallet_activated_at) throw new AllocationError('verified and activated aid wallet required');

    await tx`INSERT INTO household_grants (programme_id, household_ref) VALUES (${programmeId}, ${b.household_ref}) ON CONFLICT DO NOTHING`;
    const [hh] = await tx<{ committed: string }[]>`
      SELECT committed FROM household_grants WHERE programme_id = ${programmeId} AND household_ref = ${b.household_ref} FOR UPDATE`;
    let householdRemaining = new Decimal(p.household_cap).minus(hh!.committed);

    const outcomes: ContributionOutcome[] = [];
    for (const c of contributions) {
      const decision = evaluatePolicy(c.policy, { claims: b.attributes, damage, repeatHit, houseDamage });
      const base = { contributionId: c.id, donor: c.donor_name, policyVersion: c.policy_version, decision };
      if (!decision.eligible) {
        outcomes.push({ ...base, status: 'not_eligible', amount: '0' });
        continue;
      }
      // A returned (expired) grant counts too: applying again must not re-open what the deadline closed.
      const existing = await tx`SELECT 1 FROM allocations WHERE contribution_id = ${c.id} AND household_ref = ${b.household_ref}
                                AND state <> 'failed'`;
      if (existing.length) {
        outcomes.push({ ...base, status: 'already_allocated', amount: '0' });
        continue;
      }
      let amount = Decimal.min(decision.amount, householdRemaining);
      if (amount.lte(0)) {
        outcomes.push({ ...base, status: 'household_cap_reached', amount: '0' });
        continue;
      }
      const breakdown = [...decision.breakdown];
      if (amount.lt(decision.amount)) breakdown.push({ label: `household cap ${p.household_cap} applied`, amount: amount.minus(decision.amount).toFixed() });

      await tx`SELECT id FROM contributions WHERE id = ${c.id} FOR UPDATE`;
      const [budgetRow] = await tx<{ committed: string }[]>`
        SELECT COALESCE(sum(amount), 0) AS committed FROM allocations WHERE contribution_id = ${c.id} AND state NOT IN ('failed','reverted')`;
      if (new Decimal(c.budget).minus(budgetRow!.committed).lt(amount)) {
        outcomes.push({ ...base, status: 'budget_exhausted', amount: '0' });
        continue;
      }

      const cond = createPreimageCondition();
      const finalDecision = { ...decision, amount: amount.toFixed(), breakdown, claim_ttl_seconds: c.policy.claim_ttl_seconds };
      const [a] = await tx<{ id: string }[]>`
        INSERT INTO allocations (programme_id, contribution_id, beneficiary_id, household_ref, amount, state, policy_version,
                                 damage_assessment_id, decision, destination, escrow_owner, condition, fulfillment, claim_deadline)
        VALUES (${programmeId}, ${c.id}, ${b.id}, ${b.household_ref}, ${amount.toFixed()}, 'reserved', ${c.policy_version},
                ${damage!.assessmentId}, ${tx.json(finalDecision as never)}, ${b.wallet_address}, ${c.escrow_owner},
                ${cond.condition}, ${cond.fulfillment}, now() + make_interval(secs => ${c.policy.claim_ttl_seconds}))
        RETURNING id`;
      const signer = await donorAlias(tx, c.donor_org_id);
      await tx`INSERT INTO xrpl_jobs (allocation_id, kind, status, signer) VALUES (${a!.id}, 'escrow_create', 'queued', ${signer})`;
      householdRemaining = householdRemaining.minus(amount);
      await tx`UPDATE household_grants SET committed = committed + ${amount.toFixed()} WHERE programme_id = ${programmeId} AND household_ref = ${b.household_ref}`;
      await audit(tx, `beneficiary:${b.id}`, 'allocation.reserved', a!.id, { contribution: c.id, amount: amount.toFixed(), policy_version: c.policy_version });
      outcomes.push({ ...base, decision: finalDecision, status: 'allocated', amount: amount.toFixed(), allocationId: a!.id });
    }
    return outcomes;
  });
}

/**
 * Queue EscrowFinish for the beneficiary's locked allocations (all, or the given ids).
 * Each escrow settles independently; one failing does not affect the others.
 */
export async function claim(sql: Sql, beneficiaryId: string, allocationIds: string[] | undefined, ledgerNowUnix: number) {
  // Refuse claims too close to CancelAfter: the finish could not validate in time.
  const margin = 10;
  return sql.begin(async (tx) => {
    const rows = await tx<{ id: string }[]>`
      UPDATE allocations SET state = 'disbursing', updated_at = now()
      WHERE beneficiary_id = ${beneficiaryId} AND state = 'locked'
        AND claim_deadline > to_timestamp(${ledgerNowUnix + margin})
        ${allocationIds ? tx`AND id = ANY(${allocationIds}::uuid[])` : tx``}
      RETURNING id`;
    for (const r of rows) {
      await tx`INSERT INTO xrpl_jobs (allocation_id, kind, status, signer) VALUES (${r.id}, 'escrow_finish', 'queued', 'operator')`;
      await audit(tx, `beneficiary:${beneficiaryId}`, 'allocation.claimed', r.id);
    }
    return rows.map((r) => r.id);
  });
}

async function donorAlias(tx: Tx, orgId: string): Promise<string> {
  const [o] = await tx<{ xrpl_alias: string | null }[]>`SELECT xrpl_alias FROM organizations WHERE id = ${orgId}`;
  if (!o?.xrpl_alias) throw new Error(`donor ${orgId} has no XRPL account`);
  return o.xrpl_alias;
}
