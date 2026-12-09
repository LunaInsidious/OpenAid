import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { Wallet } from 'xrpl';
import type { NetworkName } from './network.js';
import type { TokenRef } from './escrow.js';

/**
 * Local-only record of bootstrapped XRPL resources (contains TEST seeds; gitignored).
 * Written by the bootstrap script, read by the API and worker.
 */
export interface XrplState {
  network: NetworkName;
  wsUrl: string;
  token: TokenRef & { displayName: string };
  accounts: Record<string, StateAccount>;
}

export interface StateAccount {
  /** government: the (mock) government's account, issuer of eligibility credentials. */
  role: 'issuer' | 'operator' | 'donor' | 'government';
  address: string;
  seed: string;
  /** Signed initial token issuance, kept so a re-run can settle it by hash instead of paying twice. */
  initialIssue?: { hash: string; txBlob: string; sequence: number; lastLedgerSequence: number; done: boolean };
}

export function readState(path: string): XrplState {
  if (!existsSync(path)) throw new Error(`XRPL state file ${path} not found. Run 'make bootstrap' first.`);
  return JSON.parse(readFileSync(path, 'utf8')) as XrplState;
}

export function writeState(path: string, state: XrplState): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
}

export function walletOf(state: XrplState, alias: string): Wallet {
  const acct = state.accounts[alias];
  if (!acct) throw new Error(`XRPL account '${alias}' missing from state file`);
  return Wallet.fromSeed(acct.seed);
}
