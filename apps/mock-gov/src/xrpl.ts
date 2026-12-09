/**
 * The government's XRPL account (D-16, D-19): issues eligibility and damage-certificate credentials to residents'
 * aid wallets, and deletes them on revocation or withdrawal. The platform never holds this key.
 * The key is the bootstrap's test key for the 'government' account (XRPL_STATE_FILE).
 */
import { XrplGateway, buildCredentialCreate, buildCredentialDelete, readState } from '@openaid/xrpl';
import { Wallet, type SubmittableTransaction } from 'xrpl';
import { requirePathEnv } from './env.js';

const state = readState(requirePathEnv('XRPL_STATE_FILE'));
const account = state.accounts.government;
if (!account) throw new Error("XRPL state has no 'government' account; re-run the bootstrap");
const wallet = Wallet.fromSeed(account.seed);
const gw = await XrplGateway.connect(state.network, state.wsUrl);

export const issuer = { address: wallet.address, network: state.network };

// One transaction at a time from this account keeps its Sequence numbers in order.
let queue: Promise<unknown> = Promise.resolve();
function submit(tx: SubmittableTransaction): Promise<{ ok: boolean; hash: string; code: string }> {
  const run = queue.then(async () => {
    const r = await gw.submitAndWait(wallet, tx);
    if (r.status === 'success') return { ok: true, hash: r.hash, code: 'tesSUCCESS' };
    if (r.status === 'failed') return { ok: false, hash: r.hash, code: r.code };
    return { ok: false, hash: r.hash, code: 'expired' };
  });
  queue = run.catch(() => undefined);
  return run;
}

/** tecDUPLICATE (already on the ledger) is the same end state as issuing it now. Default type: eligibility. */
export async function issueCredential(subject: string, type?: string) {
  const r = await submit(buildCredentialCreate({ issuer: wallet.address, subject, type }));
  return { ...r, ok: r.ok || r.code === 'tecDUPLICATE' };
}

/** tecNO_ENTRY (already gone) is the same end state as deleting it now. */
export async function deleteCredential(subject: string, type?: string) {
  const r = await submit(buildCredentialDelete({ issuer: wallet.address, subject, type }));
  return { ...r, ok: r.ok || r.code === 'tecNO_ENTRY' };
}
