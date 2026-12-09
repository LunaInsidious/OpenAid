import { XrplGateway, readState, walletOf, type XrplState } from '@openaid/xrpl';
import type { Wallet } from 'xrpl';
import { requirePathEnv } from './env.js';

export interface XrplRuntime {
  gw: XrplGateway;
  state: XrplState;
  wallet(alias: string): Wallet;
}

export async function connectXrpl(): Promise<XrplRuntime> {
  const state = readState(requirePathEnv('XRPL_STATE_FILE'));
  if (state.network !== process.env.XRPL_NETWORK) {
    throw new Error(`XRPL_NETWORK=${process.env.XRPL_NETWORK} but state file is for ${state.network}`);
  }
  // The bootstrap fixture also holds the demo donors' test keys (for their signing agents). The API and worker
  // drop them on load: the platform signs only as operator or issuer (D-03).
  for (const acct of Object.values(state.accounts)) if (acct.role === 'donor') acct.seed = '';
  const gw = await XrplGateway.connect(state.network, state.wsUrl);
  return { gw, state, wallet: (alias) => walletOf(state, alias) };
}
