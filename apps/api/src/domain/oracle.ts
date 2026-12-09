/**
 * Damage Oracle v0: fuses several independent observation sources per zone into a damage score.
 *
 * Model: each source is normalised to a 0..1 feature, then combined with a logistic model whose
 * weights are FIXED and hand-set on synthetic data (no training on real events yet). Confidence
 * reflects source coverage and agreement between sources. Everything needed to reproduce a score
 * (inputs, weights, contributions) is returned and stored with the assessment.
 */

export const MODEL_VERSION = 'fusion-logistic-v0 (synthetic calibration)';

export type SourceKind = 'jma_flood_forecast' | 'river_gauge' | 'rainfall' | 'sar_satellite' | 'inundation_model' | 'field_reports';

export interface Observation {
  id: number;
  source: SourceKind;
  payload: Record<string, number>;
}

interface FeatureSpec {
  source: SourceKind;
  weight: number;
  normalise: (p: Record<string, number>) => number;
  describe: string;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const need = (p: Record<string, number>, key: string) => {
  const v = p[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`observation payload missing numeric '${key}'`);
  return v;
};

const FEATURES: FeatureSpec[] = [
  { source: 'jma_flood_forecast', weight: 2.0, normalise: (p) => clamp01(need(p, 'peak_level') / 5), describe: 'JMA 指定河川洪水予報 peak 警戒レベル / 5' },
  { source: 'inundation_model', weight: 2.5, normalise: (p) => clamp01(need(p, 'depth_m') / 2), describe: 'modelled inundation depth / 2m' },
  { source: 'sar_satellite', weight: 2.0, normalise: (p) => clamp01(need(p, 'water_fraction_change') / 0.6), describe: 'SAR water-extent change / 0.6' },
  { source: 'river_gauge', weight: 1.5, normalise: (p) => clamp01((need(p, 'peak_level_m') - need(p, 'flood_stage_m') + 1) / 3), describe: 'peak level vs flood stage (-1m..+2m)' },
  { source: 'field_reports', weight: 1.5, normalise: (p) => clamp01(need(p, 'damaged_per_100_households') / 40), describe: 'damage reports per 100 households / 40' },
  { source: 'rainfall', weight: 1.0, normalise: (p) => clamp01((need(p, 'mm_24h') - 50) / 250), describe: '24h rainfall (50..300mm)' },
];
const INTERCEPT = -4;

export interface Assessment {
  score: number; // 0..1, 3 decimals
  severity: 'minor' | 'moderate' | 'major' | 'severe';
  confidence: number;
  modelVersion: string;
  inputs: { observationIds: number[]; features: Record<string, number> };
  explanation: { intercept: number; contributions: { source: SourceKind; feature: number; weight: number; contribution: number; describe: string }[]; missing: SourceKind[] };
}

export function assessZone(observations: Observation[]): Assessment {
  const latest = new Map<SourceKind, Observation>();
  for (const o of observations) {
    const prev = latest.get(o.source);
    if (!prev || o.id > prev.id) latest.set(o.source, o);
  }
  if (latest.size < 2) throw new Error('damage assessment needs at least 2 independent sources');

  const contributions: Assessment['explanation']['contributions'] = [];
  const missing: SourceKind[] = [];
  const features: Record<string, number> = {};
  let z = INTERCEPT;
  let presentWeight = 0;
  for (const f of FEATURES) {
    const o = latest.get(f.source);
    if (!o) {
      missing.push(f.source);
      continue;
    }
    const value = f.normalise(o.payload);
    features[f.source] = round3(value);
    contributions.push({ source: f.source, feature: round3(value), weight: f.weight, contribution: round3(f.weight * value), describe: f.describe });
    z += f.weight * value;
    presentWeight += f.weight;
  }
  // Missing sources: rescale so the model's range is preserved instead of silently treating them as 0.
  const totalWeight = FEATURES.reduce((s, f) => s + f.weight, 0);
  const zScaled = INTERCEPT + (z - INTERCEPT) * (totalWeight / presentWeight);
  const score = round3(1 / (1 + Math.exp(-zScaled)));

  const values = Object.values(features);
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const spread = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
  const coverage = presentWeight / totalWeight;
  const confidence = round3(coverage * (1 - Math.min(0.5, spread)));

  return {
    score,
    severity: score >= 0.8 ? 'severe' : score >= 0.5 ? 'major' : score >= 0.3 ? 'moderate' : 'minor',
    confidence,
    modelVersion: MODEL_VERSION,
    inputs: { observationIds: [...latest.values()].map((o) => o.id).sort((a, b) => a - b), features },
    explanation: { intercept: INTERCEPT, contributions, missing },
  };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
