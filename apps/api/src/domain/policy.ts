/**
 * Declarative donor policy and its deterministic evaluation. No I/O: callers pass in verified
 * claims and the current damage assessment, and get back a decision with a full breakdown.
 */
import { Decimal } from 'decimal.js';
import { HOUSE_DAMAGE_LEVELS, houseDamageAtLeast, type HouseDamageLevel } from '@openaid/xrpl';

export interface Policy {
  name: string;
  purpose: string;
  eligibility: {
    zones?: string[]; // omitted = any zone of the disaster
    min_damage_score?: number;
    require_age_over_65?: boolean;
    min_house_damage?: HouseDamageLevel; // the household's damage certificate (罹災証明), read from the ledger
  };
  grant: {
    base_amount: string;
    severity_tiers?: { min_score: number; amount: string }[]; // highest matching tier replaces base_amount
    elderly_bonus?: string;
    repeat_hit_bonus?: string;
    house_damage_amounts?: Partial<Record<HouseDamageLevel, string>>; // the certificate's level replaces base_amount and tiers
  };
  claim_ttl_seconds: number;
}

export interface VerifiedClaims {
  identity_verified: boolean;
  resident_zone: string;
  age_over_65: boolean;
  household_size: number;
}

export interface EvalInput {
  claims: VerifiedClaims;
  damage: { assessmentId: number; score: number } | null; // latest assessment of the resident's zone
  repeatHit: boolean; // the zone was also damaged by an earlier disaster
  houseDamage: HouseDamageLevel | null; // the household's damage certificate on the ledger
}

export interface Check {
  name: string;
  passed: boolean;
  detail: string;
}

export interface Decision {
  eligible: boolean;
  checks: Check[];
  amount: string; // "0" when not eligible
  breakdown: { label: string; amount: string }[];
  house_damage?: HouseDamageLevel; // the certificate the decision relied on; the worker re-checks it before locking funds
}

export function evaluatePolicy(policy: Policy, input: EvalInput): Decision {
  const { claims, damage } = input;
  const e = policy.eligibility;
  const checks: Check[] = [
    { name: 'identity_verified', passed: claims.identity_verified, detail: 'issuer-signed identity verification' },
  ];
  if (e.zones) {
    checks.push({
      name: 'resident_in_target_zone',
      passed: e.zones.includes(claims.resident_zone),
      detail: `zone ${claims.resident_zone} in [${e.zones.join(', ')}]`,
    });
  }
  checks.push({
    name: 'zone_assessed',
    passed: damage !== null,
    detail: damage ? `assessment #${damage.assessmentId}` : `no damage assessment for zone ${claims.resident_zone}`,
  });
  if (e.min_damage_score !== undefined) {
    checks.push({
      name: 'min_damage_score',
      passed: damage !== null && damage.score >= e.min_damage_score,
      detail: `score ${damage?.score ?? 'n/a'} >= ${e.min_damage_score}`,
    });
  }
  if (e.require_age_over_65) {
    checks.push({ name: 'age_over_65', passed: claims.age_over_65, detail: 'issuer-attested age over 65' });
  }
  if (e.min_house_damage) {
    checks.push({
      name: 'house_damage_certified',
      passed: houseDamageAtLeast(input.houseDamage, e.min_house_damage),
      detail: `certificate ${input.houseDamage ?? 'none'} >= ${e.min_house_damage}`,
    });
  }

  const eligible = checks.every((c) => c.passed);
  if (!eligible || !damage) return { eligible: false, checks, amount: '0', breakdown: [] };

  const g = policy.grant;
  const tier = [...(g.severity_tiers ?? [])].sort((a, b) => b.min_score - a.min_score).find((t) => damage.score >= t.min_score);
  const certified = input.houseDamage ? g.house_damage_amounts?.[input.houseDamage] : undefined;
  const breakdown = [
    certified
      ? { label: `house damage certificate (${input.houseDamage})`, amount: certified }
      : tier
        ? { label: `severity tier (score >= ${tier.min_score})`, amount: tier.amount }
        : { label: 'base amount', amount: g.base_amount },
  ];
  if (g.elderly_bonus && claims.age_over_65) breakdown.push({ label: 'elderly bonus', amount: g.elderly_bonus });
  if (g.repeat_hit_bonus && input.repeatHit) breakdown.push({ label: 'repeat-hit bonus', amount: g.repeat_hit_bonus });

  const amount = breakdown.reduce((sum, b) => sum.plus(b.amount), new Decimal(0));
  const reliesOnCertificate = Boolean(e.min_house_damage || certified);
  return { eligible: true, checks, amount: amount.toFixed(), breakdown, ...(reliesOnCertificate ? { house_damage: input.houseDamage! } : {}) };
}

/** Static validation, run before a policy version is stored. Returns a list of problems. */
export function validatePolicy(p: unknown): string[] {
  const errors: string[] = [];
  const policy = p as Partial<Policy>;
  if (!policy || typeof policy !== 'object') return ['policy must be an object'];
  if (!policy.name) errors.push('name is required');
  if (!policy.purpose) errors.push('purpose is required');
  if (!Number.isInteger(policy.claim_ttl_seconds) || (policy.claim_ttl_seconds ?? 0) < 30) {
    errors.push('claim_ttl_seconds must be an integer >= 30');
  }
  const e = policy.eligibility;
  if (!e || typeof e !== 'object') errors.push('eligibility is required');
  else {
    if (e.min_damage_score !== undefined && !(e.min_damage_score >= 0 && e.min_damage_score <= 1)) {
      errors.push('eligibility.min_damage_score must be within 0..1');
    }
    if (e.zones !== undefined && (!Array.isArray(e.zones) || e.zones.length === 0)) errors.push('eligibility.zones must be a non-empty array');
    if (e.min_house_damage !== undefined && !HOUSE_DAMAGE_LEVELS.includes(e.min_house_damage)) {
      errors.push(`eligibility.min_house_damage must be one of ${HOUSE_DAMAGE_LEVELS.join(', ')}`);
    }
  }
  const g = policy.grant;
  if (!g || typeof g !== 'object') errors.push('grant is required');
  else {
    checkAmount(errors, 'grant.base_amount', g.base_amount);
    if (g.elderly_bonus !== undefined) checkAmount(errors, 'grant.elderly_bonus', g.elderly_bonus);
    if (g.repeat_hit_bonus !== undefined) checkAmount(errors, 'grant.repeat_hit_bonus', g.repeat_hit_bonus);
    for (const [level, amount] of Object.entries(g.house_damage_amounts ?? {})) {
      if (!HOUSE_DAMAGE_LEVELS.includes(level as HouseDamageLevel)) errors.push(`grant.house_damage_amounts: unknown level ${level}`);
      checkAmount(errors, `grant.house_damage_amounts.${level}`, amount);
    }
    for (const [i, t] of (g.severity_tiers ?? []).entries()) {
      checkAmount(errors, `grant.severity_tiers[${i}].amount`, t.amount);
      if (!(t.min_score >= 0 && t.min_score <= 1)) errors.push(`grant.severity_tiers[${i}].min_score must be within 0..1`);
    }
  }
  return errors;
}

function checkAmount(errors: string[], field: string, value: unknown): void {
  if (typeof value !== 'string' || !/^\d+(\.\d{1,6})?$/.test(value) || new Decimal(value).lte(0)) {
    errors.push(`${field} must be a positive decimal string with at most 6 decimals`);
  }
}
