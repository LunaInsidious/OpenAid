import { Decimal } from 'decimal.js';

/**
 * Every seeded money amount (budgets, grants, household cap) is written in "demo units" and multiplied
 * by this factor. 0.01 while developing on Testnet, to save faucet-limited test RLUSD
 * (100 RLUSD / wallet / 24h). Set to 1 for the recorded demo; the E2E expectations follow automatically.
 */
export const AMOUNT_SCALE = new Decimal('0.01');

export function scaled(demoUnits: string): string {
  return AMOUNT_SCALE.mul(demoUnits).toString();
}
