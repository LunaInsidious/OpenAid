import { XrplGateway, readState, walletOf, type XrplState } from '@openaid/xrpl';
import type { Wallet } from 'xrpl';
import { requireEnv, requirePathEnv } from './env.js';

export interface XrplRuntime {
  gw: XrplGateway;
  state: XrplState;
  wallet(alias: string): Wallet;
  /** XRPL account of the (mock) government, which issues eligibility credentials (D-16). */
  credentialIssuer: string;
}

/** Published by the government next to its JWKS; it must be on the network we use. */
async function discoverCredentialIssuer(network: string): Promise<string> {
  const url = new URL('/.well-known/xrpl-credential-issuer', requireEnv('MOCKGOV_URL'));
  let res: Response | undefined;
  for (let i = 0; !res?.ok; i++) {
    // The government service may still be connecting to the ledger.
    res = await fetch(url).catch(() => undefined);
    if (!res?.ok && i >= 30) throw new Error(`${url}: ${res ? `HTTP ${res.status}` : 'unreachable'}`);
    if (!res?.ok) await new Promise((r) => setTimeout(r, 1000));
  }
  const issuer = (await res.json()) as { address: string; network: string };
  if (issuer.network !== network) throw new Error(`the government issues credentials on ${issuer.network}, not ${network}`);
  return issuer.address;
}

export async function connectXrpl(): Promise<XrplRuntime> {
  const state = readState(requirePathEnv('XRPL_STATE_FILE'));
  if (state.network !== process.env.XRPL_NETWORK) {
    throw new Error(`XRPL_NETWORK=${process.env.XRPL_NETWORK} but state file is for ${state.network}`);
  }
  // The bootstrap fixture also holds the test keys of the demo donors (for their signing agents, D-03) and of the
  // Mock Government (credential issuer, D-16). The API and worker drop them on load: they sign only as operator,
  // or as the issuer of the local test token.
  for (const acct of Object.values(state.accounts)) if (acct.role !== 'operator' && acct.role !== 'issuer') acct.seed = '';
  const gw = await XrplGateway.connect(state.network, state.wsUrl);
  const credentialIssuer = await discoverCredentialIssuer(state.network);
  return { gw, state, wallet: (alias) => walletOf(state, alias), credentialIssuer };
}
