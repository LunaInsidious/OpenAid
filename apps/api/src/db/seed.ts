/**
 * Demo scenario seed (idempotent): a fictional river flood in 南川市 with 3 donors.
 * Donor XRPL addresses come from the bootstrap state file.
 */
import { readState } from '@openaid/xrpl';
import { ZONE_RIVER_AREAS } from '../domain/city.js';
import { validatePolicy, type Policy } from '../domain/policy.js';
import { requirePathEnv } from '../env.js';
import { runAssessment } from '../services/assessments.js';
import { ingestFloodForecasts } from '../services/jma.js';
import { sql } from './client.js';
import { scaled } from './demo-scale.js';

const xrpl = readState(requirePathEnv('XRPL_STATE_FILE'));
const addr = (alias: string) => {
  const a = xrpl.accounts[alias];
  if (!a) throw new Error(`XRPL account ${alias} missing; run make bootstrap`);
  return a.address;
};

const orgs = [
  { id: 'org-city', name: '南川市', roles: ['donor', 'coordinator', 'verifier'], alias: 'donor_city' },
  { id: 'org-prefecture', name: '川守県', roles: ['donor'], alias: 'donor_prefecture' },
  { id: 'org-nation', name: '国（復興庁 模擬）', roles: ['donor'], alias: 'donor_nation' },
  { id: 'org-auditor', name: '独立監査人', roles: ['auditor'], alias: null },
];
for (const o of orgs) {
  await sql`
    INSERT INTO organizations (id, name, roles, xrpl_alias, xrpl_address, xrpl_ready_at)
    VALUES (${o.id}, ${o.name}, ${o.roles}, ${o.alias}, ${o.alias ? addr(o.alias) : null}, ${o.alias ? new Date() : null})
    ON CONFLICT (id) DO UPDATE SET xrpl_address = EXCLUDED.xrpl_address, xrpl_ready_at = EXCLUDED.xrpl_ready_at`; // bootstrap funded it; address changes after an XRPL reset
}

const zones = [
  { code: 'MK-01', name: '川辺町（河川沿い）' },
  { code: 'MK-02', name: '低地町' },
  { code: 'MK-03', name: '丘町' },
];
const disasters = [
  { id: 'flood-2024', name: '2024年 南川豪雨', occurred_at: '2024-07-10T03:00:00Z' },
  // onset just before the first real JMA flood forecast replayed below (2026-12-06 17:55 JST)
  { id: 'flood-2026', name: '2026年 南川 河川洪水', occurred_at: '2026-12-06T08:00:00Z' },
];
for (const d of disasters) {
  await sql`INSERT INTO disasters (id, name, kind, region, occurred_at)
            VALUES (${d.id}, ${d.name}, 'river_flood', '南川市', ${d.occurred_at}) ON CONFLICT DO NOTHING`;
  for (const z of zones) {
    await sql`INSERT INTO zones (disaster_id, code, name) VALUES (${d.id}, ${z.code}, ${z.name}) ON CONFLICT DO NOTHING`;
  }
}

// SYNTHETIC observations. Sources and units mirror what real feeds provide (gauge, radar rainfall,
// SAR change detection, inundation model, field reports) but every number is invented.
// flood-2026's river signal is REAL instead: JMA 指定河川洪水予報 messages, replayed below.
type Obs = [zone: string, source: string, payload: Record<string, number>, provenance: string];
const observations: Record<string, Obs[]> = {
  'flood-2024': [
    ['MK-01', 'river_gauge', { peak_level_m: 6.1, flood_stage_m: 5.5 }, 'synthetic: gauge 南川橋'],
    ['MK-01', 'rainfall', { mm_24h: 180 }, 'synthetic: radar composite'],
    ['MK-01', 'field_reports', { damaged_per_100_households: 15 }, 'synthetic: 市役所 受付'],
  ],
  'flood-2026': [
    ['MK-01', 'rainfall', { mm_24h: 285 }, 'synthetic: radar composite'],
    ['MK-01', 'sar_satellite', { water_fraction_change: 0.52 }, 'synthetic: SAR pre/post change detection'],
    ['MK-01', 'inundation_model', { depth_m: 1.6 }, 'synthetic: 2D inundation model'],
    ['MK-01', 'field_reports', { damaged_per_100_households: 38 }, 'synthetic: 市役所 受付'],
    ['MK-02', 'rainfall', { mm_24h: 240 }, 'synthetic: radar composite'],
    ['MK-02', 'sar_satellite', { water_fraction_change: 0.3 }, 'synthetic: SAR pre/post change detection'],
    ['MK-02', 'inundation_model', { depth_m: 0.7 }, 'synthetic: 2D inundation model'],
    ['MK-02', 'field_reports', { damaged_per_100_households: 18 }, 'synthetic: 市役所 受付'],
    ['MK-03', 'rainfall', { mm_24h: 190 }, 'synthetic: radar composite'],
    ['MK-03', 'sar_satellite', { water_fraction_change: 0.04 }, 'synthetic: SAR pre/post change detection'],
    ['MK-03', 'inundation_model', { depth_m: 0.1 }, 'synthetic: 2D inundation model'],
    ['MK-03', 'field_reports', { damaged_per_100_households: 4 }, 'synthetic: 市役所 受付'],
  ],
};
for (const [disasterId, list] of Object.entries(observations)) {
  const [obs] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM zone_observations WHERE disaster_id = ${disasterId}`;
  if (obs!.count > 0) continue;
  for (const [zone, source, payload, provenance] of list) {
    await sql`INSERT INTO zone_observations (disaster_id, zone_code, source, observed_at, payload, provenance)
              VALUES (${disasterId}, ${zone}, ${source}, now(), ${sql.json(payload)}, ${provenance})`;
  }
  if (disasterId === 'flood-2026') {
    // Fictional zones linked to real forecast areas: the 2026-12-06 北部九州 event (六角川 レベル3, 牛津川 レベル2).
    // MK-03 (丘町, uphill) has no designated river, so it has no JMA signal.
    await ingestFloodForecasts(sql, {
      disasterId,
      archiveDir: new URL('../../fixtures/jma/2026-12-06-kyushu-north', import.meta.url).pathname,
      zoneAreas: ZONE_RIVER_AREAS,
      until: new Date('2026-12-07T00:00:00Z'),
    });
  }
  for (const zone of new Set(list.map(([z]) => z))) {
    const a = await runAssessment(sql, disasterId, zone, 'seed');
    console.log(`assessment ${disasterId}/${zone}: score=${a.score} ${a.severity} conf=${a.confidence}`);
  }
}

await sql`INSERT INTO programmes (id, disaster_id, name, household_cap, opens_at, closes_at)
          VALUES ('prog-flood-2026', 'flood-2026', '南川洪水 生活再建支援', ${scaled('6')}, now(), now() + interval '90 days')
          ON CONFLICT DO NOTHING`;

const contributions: { id: string; org: string; budget: string; priority: number; policy: Policy }[] = [
  {
    id: 'contrib-city',
    org: 'org-city',
    budget: scaled('20'),
    priority: 1,
    policy: {
      name: '南川市 見舞金',
      purpose: '当面の生活費',
      eligibility: { min_damage_score: 0.3 },
      grant: { base_amount: scaled('1') },
      claim_ttl_seconds: 7 * 86_400,
    },
  },
  {
    id: 'contrib-prefecture',
    org: 'org-prefecture',
    budget: scaled('40'),
    priority: 2,
    policy: {
      name: '川守県 被災者生活支援金',
      purpose: '生活必需品・住居清掃',
      eligibility: { min_damage_score: 0.5 },
      grant: { base_amount: scaled('1.5'), severity_tiers: [{ min_score: 0.8, amount: scaled('2') }], elderly_bonus: scaled('0.5') },
      claim_ttl_seconds: 7 * 86_400,
    },
  },
  {
    id: 'contrib-nation',
    org: 'org-nation',
    budget: scaled('100'),
    priority: 3,
    policy: {
      // The slow, larger tranche: paid on the household's damage certificate (罹災証明), by its level (D-19).
      name: '国 被災者生活再建支援',
      purpose: '住宅の再建',
      eligibility: { min_house_damage: 'medium_half' },
      grant: {
        base_amount: scaled('1'),
        house_damage_amounts: { total: scaled('3'), large_half: scaled('2'), medium_half: scaled('1') },
        repeat_hit_bonus: scaled('2'),
      },
      claim_ttl_seconds: 120, // deliberately short so the demo can show expiry + reversion
    },
  },
];
for (const c of contributions) {
  const errors = validatePolicy(c.policy);
  if (errors.length) throw new Error(`invalid seed policy ${c.id}: ${errors.join('; ')}`);
  await sql.begin(async (tx) => {
    const inserted = await tx`INSERT INTO contributions (id, programme_id, donor_org_id, budget, policy_version, priority)
                              VALUES (${c.id}, 'prog-flood-2026', ${c.org}, ${c.budget}, 1, ${c.priority}) ON CONFLICT DO NOTHING RETURNING id`;
    if (inserted.length) {
      await tx`INSERT INTO policy_versions (contribution_id, version, policy) VALUES (${c.id}, 1, ${tx.json(c.policy as never)})`;
    }
  });
}
// The demo donors have pledged in advance: any programme the coordinator opens is joined at once (same terms).
for (const c of contributions) {
  await sql`INSERT INTO pledges (id, donor_org_id, budget, policy)
            SELECT ${'pledge-' + c.org.slice(4)}, ${c.org}, ${c.budget}, ${sql.json(c.policy as never)}
            WHERE NOT EXISTS (SELECT 1 FROM pledges WHERE donor_org_id = ${c.org} AND cancelled_at IS NULL)
            ON CONFLICT (id) DO NOTHING`;
}
console.log('seed complete');
await sql.end();
