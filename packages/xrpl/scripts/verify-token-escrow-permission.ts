/**
 * Does an issuer allow its trust-line token to be escrowed? Answers by submitting a real EscrowCreate
 * from a fresh holder with ZERO balance and reading the ledger's result code.
 *
 *   tsx scripts/verify-token-escrow-permission.ts local   control          # experiment on the local sandbox
 *   tsx scripts/verify-token-escrow-permission.ts testnet <issuer-address>  # check a real issuer (e.g. Testnet RLUSD)
 *
 * The control mode creates two local issuers (locking flag OFF / ON) so the meaning of each result
 * code is established empirically before it is used to judge a real issuer.
 */
import { AccountSetAsfFlags, Wallet, xrpToDrops } from 'xrpl';
import { XrplGateway, buildEscrowCreate, createPreimageCondition, parseNetworkName } from '../src/index.js';

const CURRENCY = '524C555344000000000000000000000000000000'; // "RLUSD"
const WS: Record<string, string> = { local: 'ws://localhost:6006', testnet: 'wss://s.altnet.rippletest.net:51233' };
const LOCAL_GENESIS_SEED = 'snoPBrXtMeMyMHUVTgbuqAfg1SUTb';

const [networkArg, target] = process.argv.slice(2);
const network = parseNetworkName(networkArg);
if (!target) throw new Error('second argument: an issuer address, or "control" (local only)');
const gw = await XrplGateway.connect(network, WS[network]!);

async function fundedWallet(): Promise<Wallet> {
  if (network === 'local') {
    const w = Wallet.generate();
    const genesis = Wallet.fromSeed(LOCAL_GENESIS_SEED);
    const r = await gw.submitAndWait(genesis, { TransactionType: 'Payment', Account: genesis.address, Destination: w.address, Amount: xrpToDrops('100') });
    if (r.status !== 'success') throw new Error(`funding failed: ${JSON.stringify(r)}`);
    return w;
  }
  // Public testnet faucet: free test XRP, no value.
  const { wallet } = await gw.client.fundWallet();
  return wallet;
}

async function issuerFlags(issuer: string) {
  const r = await gw.client.request({ command: 'account_info', account: issuer, ledger_index: 'validated' });
  const f = r.result.account_flags as unknown as Record<string, boolean>;
  return { allowTrustLineLocking: f.allowTrustLineLocking, defaultRipple: f.defaultRipple };
}

/** Fresh holder, trust line to issuer, zero balance, then EscrowCreate of 1 token. Returns the ledger result code. */
async function tryEscrow(issuer: string): Promise<string> {
  const holder = await fundedWallet();
  const destination = await fundedWallet();
  const trust = await gw.submitAndWait(holder, { TransactionType: 'TrustSet', Account: holder.address, LimitAmount: { currency: CURRENCY, issuer, value: '1000' } });
  if (trust.status !== 'success') throw new Error(`TrustSet failed: ${JSON.stringify(trust)}`);
  const now = await gw.validatedCloseTimeUnix();
  const r = await gw.submitAndWait(
    holder,
    buildEscrowCreate({ owner: holder.address, destination: destination.address, token: { currency: CURRENCY, issuer }, value: '1', condition: createPreimageCondition().condition, cancelAfterUnix: now + 3600 }),
  );
  return r.status === 'success' ? 'tesSUCCESS' : r.status === 'failed' ? r.code : `not validated (${r.status})`;
}

try {
  if (target === 'control') {
    if (network !== 'local') throw new Error('control mode runs on the local sandbox only');
    for (const allow of [false, true]) {
      const issuer = await fundedWallet();
      if (allow) {
        const r = await gw.submitAndWait(issuer, { TransactionType: 'AccountSet', Account: issuer.address, SetFlag: AccountSetAsfFlags.asfAllowTrustLineLocking });
        if (r.status !== 'success') throw new Error(`AccountSet failed: ${JSON.stringify(r)}`);
      }
      console.log(`control issuer (allowTrustLineLocking=${allow}) flags=${JSON.stringify(await issuerFlags(issuer.address))} -> EscrowCreate with zero balance: ${await tryEscrow(issuer.address)}`);
    }
  } else {
    console.log(`issuer ${target} on ${network}: flags=${JSON.stringify(await issuerFlags(target))}`);
    console.log(`EscrowCreate with zero balance: ${await tryEscrow(target)}`);
  }
} finally {
  await gw.disconnect();
}
