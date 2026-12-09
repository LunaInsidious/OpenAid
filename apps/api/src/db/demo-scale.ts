import { Decimal } from 'decimal.js';

/**
 * Every seeded money amount (budgets, grants, household cap) is written in "demo units" and multiplied
 * by this factor. Set DEMO_AMOUNT_SCALE to override. Defaults: 1 on the local ledger (Mock RLUSD is free),
 * 0.01 on test networks, where test RLUSD is faucet-limited (100 RLUSD / wallet / 24h).
 * The seed and the E2E expectations both read it, so they must run with the same value.
 */
const DEFAULT_SCALE: Record<string, string> = { local: '1', testnet: '0.01', devnet: '0.01' };

function amountScale(): Decimal {
  const network = process.env.XRPL_NETWORK ?? 'local';
  const raw = process.env.DEMO_AMOUNT_SCALE || DEFAULT_SCALE[network];
  if (raw === undefined) throw new Error(`no default DEMO_AMOUNT_SCALE for XRPL_NETWORK=${network}`);
  const scale = new Decimal(raw);
  if (!scale.isFinite() || scale.lte(0)) throw new Error(`DEMO_AMOUNT_SCALE must be a positive number, got ${raw}`);
  return scale;
}

export const AMOUNT_SCALE = amountScale();

export function scaled(demoUnits: string): string {
  return AMOUNT_SCALE.mul(demoUnits).toString();
}
