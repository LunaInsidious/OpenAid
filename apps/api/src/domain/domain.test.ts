import { describe, expect, it } from 'vitest';
import { assessZone, type Observation } from './oracle.js';
import { evaluatePolicy, validatePolicy, type Policy } from './policy.js';

const prefecture: Policy = {
  name: 'prefecture flood relief',
  purpose: 'living expenses',
  eligibility: { min_damage_score: 0.5 },
  grant: {
    base_amount: '100',
    severity_tiers: [
      { min_score: 0.7, amount: '200' },
      { min_score: 0.9, amount: '300' },
    ],
    elderly_bonus: '50',
    repeat_hit_bonus: '80',
  },
  claim_ttl_seconds: 600,
};
const claims = { identity_verified: true, resident_zone: 'MK-01', age_over_65: false, household_size: 2 };

describe('evaluatePolicy', () => {
  it('pays the base amount when no tier matches', () => {
    const d = evaluatePolicy(prefecture, { claims, damage: { assessmentId: 1, score: 0.6 }, repeatHit: false, houseDamage: null });
    expect(d).toMatchObject({ eligible: true, amount: '100' });
  });

  it('uses the highest matching severity tier and adds bonuses', () => {
    const d = evaluatePolicy(prefecture, { claims: { ...claims, age_over_65: true }, damage: { assessmentId: 1, score: 0.95 }, repeatHit: true, houseDamage: null });
    expect(d.amount).toBe('430');
    expect(d.breakdown.map((b) => b.label)).toEqual(['severity tier (score >= 0.9)', 'elderly bonus', 'repeat-hit bonus']);
  });

  it('rejects when the damage score is below the threshold', () => {
    const d = evaluatePolicy(prefecture, { claims, damage: { assessmentId: 1, score: 0.4 }, repeatHit: false, houseDamage: null });
    expect(d.eligible).toBe(false);
    expect(d.amount).toBe('0');
    expect(d.checks.find((c) => !c.passed)?.name).toBe('min_damage_score');
  });

  it('rejects residents outside the target zones and unassessed zones', () => {
    const zoned = { ...prefecture, eligibility: { zones: ['MK-02'] } };
    expect(evaluatePolicy(zoned, { claims, damage: { assessmentId: 1, score: 0.9 }, repeatHit: false, houseDamage: null }).eligible).toBe(false);
    expect(evaluatePolicy(prefecture, { claims, damage: null, repeatHit: false, houseDamage: null }).eligible).toBe(false);
  });

  it('pays the large tranche only on a damage certificate of the required level, by level', () => {
    const recovery: Policy = {
      ...prefecture,
      eligibility: { min_house_damage: 'medium_half' },
      grant: { base_amount: '100', house_damage_amounts: { total: '300', large_half: '200', medium_half: '100' } },
    };
    const at = (houseDamage: Parameters<typeof evaluatePolicy>[1]['houseDamage']) =>
      evaluatePolicy(recovery, { claims, damage: { assessmentId: 1, score: 0.6 }, repeatHit: false, houseDamage });
    expect(at(null).eligible).toBe(false);
    expect(at('half').eligible).toBe(false);
    expect(at('large_half')).toMatchObject({ eligible: true, amount: '200', house_damage: 'large_half' });
    expect(at('total').amount).toBe('300');
    expect(validatePolicy({ ...recovery, eligibility: { min_house_damage: 'flooded' } })).toHaveLength(1);
  });

  it('rejects unverified identity', () => {
    const d = evaluatePolicy(prefecture, { claims: { ...claims, identity_verified: false }, damage: { assessmentId: 1, score: 0.9 }, repeatHit: false, houseDamage: null });
    expect(d.eligible).toBe(false);
  });
});

describe('validatePolicy', () => {
  it('accepts a valid policy', () => expect(validatePolicy(prefecture)).toEqual([]));
  it('reports bad amounts and thresholds', () => {
    const errors = validatePolicy({ ...prefecture, grant: { base_amount: '-1', severity_tiers: [{ min_score: 2, amount: '1.1234567' }] } });
    expect(errors).toHaveLength(3);
  });
});

describe('assessZone', () => {
  const obs = (id: number, source: Observation['source'], payload: Record<string, number>): Observation => ({ id, source, payload });
  const severe = [
    obs(1, 'inundation_model', { depth_m: 1.8 }),
    obs(2, 'sar_satellite', { water_fraction_change: 0.55 }),
    obs(3, 'river_gauge', { peak_level_m: 7.2, flood_stage_m: 5.5 }),
    obs(4, 'field_reports', { damaged_per_100_households: 35 }),
    obs(5, 'rainfall', { mm_24h: 260 }),
    obs(6, 'jma_flood_forecast', { peak_level: 4 }),
  ];

  it('scores a multi-source severe flood as severe with high confidence', () => {
    const a = assessZone(severe);
    expect(a.severity).toBe('severe');
    expect(a.confidence).toBeGreaterThan(0.8);
    expect(a.inputs.observationIds).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('is deterministic and uses the latest observation per source', () => {
    const updated = [...severe, obs(7, 'inundation_model', { depth_m: 0 })];
    expect(assessZone(updated).score).toBeLessThan(assessZone(severe).score);
    expect(assessZone(updated)).toEqual(assessZone(updated));
  });

  it('refuses single-source assessments', () => {
    expect(() => assessZone([obs(1, 'rainfall', { mm_24h: 300 })])).toThrow(/2 independent sources/);
  });
});
