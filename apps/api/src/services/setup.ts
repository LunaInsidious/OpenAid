/**
 * Standing up a response: the coordinator registers a disaster (zones + first observations) and opens
 * a programme; donors join it with their own budget and policy. Each step is one transaction.
 */
import { randomUUID } from 'node:crypto';
import { Decimal } from 'decimal.js';
import { CITY_ZONES } from '../domain/city.js';
import { validatePolicy } from '../domain/policy.js';
import type { Sql, Tx } from '../db/client.js';
import { runAssessment } from './assessments.js';
import { audit } from './audit.js';
import { ingestFloodForecasts, JMA_ARCHIVE_ROOT } from './jma.js';

export class SetupError extends Error {}

export interface ZoneInput {
  code: string;
  jmaAreaCode?: string;
  fieldReportsPer100?: number;
  rainfallMm24h?: number;
}

const newId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

function amount(v: unknown, what: string, { allowZero = false } = {}): Decimal {
  if (typeof v !== 'string' || !/^\d+(\.\d{1,6})?$/.test(v) || (allowZero ? new Decimal(v).lt(0) : new Decimal(v).lte(0)))
    throw new SetupError(`${what} must be a ${allowZero ? 'non-negative' : 'positive'} amount with at most 6 decimals`);
  return new Decimal(v);
}

function nonNegative(v: number | undefined, what: string) {
  if (v !== undefined && !(Number.isFinite(v) && v >= 0)) throw new SetupError(`${what} must be a non-negative number`);
}

export async function createDisaster(sql: Sql, actor: string, input: { name: string; occurredAt: string; zones: ZoneInput[] }) {
  const name = input.name?.trim();
  if (!name) throw new SetupError('name is required');
  const occurredAt = new Date(input.occurredAt);
  if (Number.isNaN(occurredAt.getTime()) || occurredAt > new Date()) throw new SetupError('occurredAt must be a past date');
  if (!input.zones?.length) throw new SetupError('at least one affected zone is required');
  for (const z of input.zones) {
    if (!CITY_ZONES.some((c) => c.code === z.code)) throw new SetupError(`unknown zone ${z.code}`);
    nonNegative(z.fieldReportsPer100, `${z.code} field reports`);
    nonNegative(z.rainfallMm24h, `${z.code} rainfall`);
  }

  const id = newId('dis');
  const zoneAreas = Object.fromEntries(input.zones.filter((z) => z.jmaAreaCode).map((z) => [z.code, z.jmaAreaCode!]));
  const sourceCount = (z: ZoneInput) => [z.jmaAreaCode ? 1 : undefined, z.fieldReportsPer100, z.rainfallMm24h].filter((v) => v !== undefined).length;

  const assessed = await sql.begin(async (tx) => {
    await tx`INSERT INTO disasters (id, name, kind, region, occurred_at) VALUES (${id}, ${name}, 'river_flood', '南川市', ${occurredAt})`;
    for (const z of input.zones) {
      await tx`INSERT INTO zones (disaster_id, code, name) VALUES (${id}, ${z.code}, ${CITY_ZONES.find((c) => c.code === z.code)!.name})`;
      if (z.fieldReportsPer100 !== undefined) {
        await tx`INSERT INTO zone_observations (disaster_id, zone_code, source, observed_at, payload, provenance)
                 VALUES (${id}, ${z.code}, 'field_reports', now(), ${tx.json({ damaged_per_100_households: z.fieldReportsPer100 })}, '南川市 災害対策本部 被害受付（職員入力）')`;
      }
      if (z.rainfallMm24h !== undefined) {
        await tx`INSERT INTO zone_observations (disaster_id, zone_code, source, observed_at, payload, provenance)
                 VALUES (${id}, ${z.code}, 'rainfall', now(), ${tx.json({ mm_24h: z.rainfallMm24h })}, '南川市 雨量計（職員入力）')`;
      }
    }
    if (Object.keys(zoneAreas).length) await ingestFloodForecasts(tx, { disasterId: id, archiveDir: JMA_ARCHIVE_ROOT, zoneAreas, until: new Date() });
    // The oracle needs two independent sources; a zone with fewer stays unassessed until more data arrives.
    const ready = input.zones.filter((z) => sourceCount(z) >= 2);
    for (const z of ready) await runAssessment(tx, id, z.code, actor);
    await audit(tx, actor, 'disaster.created', id, { name, zones: input.zones.map((z) => z.code) });
    return ready.map((z) => z.code);
  });
  return { id, assessed, unassessed: input.zones.map((z) => z.code).filter((c) => !assessed.includes(c)) };
}

export async function createProgramme(sql: Sql, actor: string, input: { disasterId: string; name: string; householdCap: string; closesAt: string }) {
  const name = input.name?.trim();
  if (!name) throw new SetupError('name is required');
  const cap = amount(input.householdCap, 'householdCap');
  const closesAt = new Date(input.closesAt);
  if (Number.isNaN(closesAt.getTime()) || closesAt <= new Date()) throw new SetupError('closesAt must be in the future');
  const id = newId('prog');
  await sql.begin(async (tx) => {
    const [d] = await tx`SELECT id FROM disasters WHERE id = ${input.disasterId}`;
    if (!d) throw new SetupError(`unknown disaster ${input.disasterId}`);
    await tx`INSERT INTO programmes (id, disaster_id, name, household_cap, opens_at, closes_at)
             VALUES (${id}, ${input.disasterId}, ${name}, ${cap.toString()}, now(), ${closesAt})`;
    await audit(tx, actor, 'programme.created', id, { disasterId: input.disasterId, householdCap: cap.toString() });
  });
  return { id };
}

/**
 * Budget the donor still owes from its ledger balance: everything not yet moved into an escrow or paid out.
 * reserved/locking/failed amounts and reverted ones are still (or again) in the donor's account.
 */
async function outstandingBudget(tx: Tx, orgId: string): Promise<Decimal> {
  const [r] = await tx<{ outstanding: string }[]>`
    SELECT coalesce(sum(c.budget - coalesce((SELECT sum(a.amount) FROM allocations a WHERE a.contribution_id = c.id
             AND a.state IN ('locked','disbursing','disbursed','expired','reverting')), 0)), 0) AS outstanding
    FROM contributions c WHERE c.donor_org_id = ${orgId}`;
  return new Decimal(r!.outstanding);
}

function requireCovered(balance: string, outstanding: Decimal, add: Decimal) {
  const free = new Decimal(balance).minus(outstanding);
  if (free.lt(add)) throw new SetupError(`ledger balance does not cover this budget: ${free.toString()} free of ${balance}, ${add.toString()} requested`);
}

export async function joinProgramme(sql: Sql, orgId: string, ledgerBalance: string, input: { programmeId: string; budget: string; policy: unknown }) {
  // Zero is allowed: an organisation funded by individual gifts joins first, and gifts then grow its budget.
  const budget = amount(input.budget, 'budget', { allowZero: true });
  const errors = validatePolicy(input.policy);
  if (errors.length) throw new SetupError(`invalid policy: ${errors.join('; ')}`);
  const id = newId('contrib');
  await sql.begin(async (tx) => {
    await tx`SELECT id FROM organizations WHERE id = ${orgId} FOR UPDATE`; // serialise this donor's budget changes
    const [p] = await tx<{ open: boolean }[]>`SELECT (now() BETWEEN opens_at AND closes_at) AS open FROM programmes WHERE id = ${input.programmeId}`;
    if (!p) throw new SetupError(`unknown programme ${input.programmeId}`);
    if (!p.open) throw new SetupError('programme is not accepting contributions');
    const [dup] = await tx`SELECT id FROM contributions WHERE programme_id = ${input.programmeId} AND donor_org_id = ${orgId}`;
    if (dup) throw new SetupError('already contributing to this programme; add to the existing budget instead');
    requireCovered(ledgerBalance, await outstandingBudget(tx, orgId), budget);
    const [row] = await tx<{ next: number }[]>`SELECT coalesce(max(priority), 0) + 1 AS next FROM contributions WHERE programme_id = ${input.programmeId}`;
    await tx`INSERT INTO contributions (id, programme_id, donor_org_id, budget, policy_version, priority)
             VALUES (${id}, ${input.programmeId}, ${orgId}, ${budget.toString()}, 1, ${row!.next})`;
    await tx`INSERT INTO policy_versions (contribution_id, version, policy) VALUES (${id}, 1, ${tx.json(input.policy as never)})`;
    await audit(tx, `org:${orgId}`, 'contribution.created', id, { programmeId: input.programmeId, budget: budget.toString() });
  });
  return { id };
}

export async function addBudget(sql: Sql, orgId: string, ledgerBalance: string, contributionId: string, add: string) {
  const extra = amount(add, 'amount');
  return sql.begin(async (tx) => {
    await tx`SELECT id FROM organizations WHERE id = ${orgId} FOR UPDATE`;
    const [c] = await tx<{ donor_org_id: string }[]>`SELECT donor_org_id FROM contributions WHERE id = ${contributionId}`;
    if (!c) throw new SetupError(`unknown contribution ${contributionId}`);
    if (c.donor_org_id !== orgId) throw new SetupError('only the contributing donor can add to its budget');
    requireCovered(ledgerBalance, await outstandingBudget(tx, orgId), extra);
    const [r] = await tx<{ budget: string }[]>`UPDATE contributions SET budget = budget + ${extra.toString()} WHERE id = ${contributionId} RETURNING budget`;
    await audit(tx, `org:${orgId}`, 'contribution.budget_added', contributionId, { amount: extra.toString(), budget: r!.budget });
    return { budget: r!.budget };
  });
}
