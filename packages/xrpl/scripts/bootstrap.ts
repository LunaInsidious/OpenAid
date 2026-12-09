/**
 * Idempotent XRPL bootstrap: converge the ledger to infra/xrpl/<network>.yaml.
 *   tsx scripts/bootstrap.ts <spec.yaml> <state.json>
 * Re-running never creates duplicate accounts, never re-issues initial funding, and only sends
 * AccountSet/TrustSet when the ledger differs from the spec.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { AccountSetAsfFlags, Wallet, isValidClassicAddress, xrpToDrops } from 'xrpl';
import {
  XrplGateway,
  parseNetworkName,
  readState,
  writeState,
  type StateAccount,
  type XrplState,
} from '../src/index.js';

interface Spec {
  version: 1;
  network: string;
  ws_url: string;
  /** issuer: an account alias we issue from, or the classic address of an external issuer (e.g. Testnet RLUSD). */
  token: { currency: string; display_name: string; issuer: string };
  /** token: amount we issue once (own issuer only). trust: holds the external token (trust line only). */
  accounts: Record<string, { role: StateAccount['role']; xrp: string; token?: string; trust?: boolean }>;
}

// Well-known genesis account of every standalone rippled. Only used on network=local.
const LOCAL_GENESIS_SEED = 'snoPBrXtMeMyMHUVTgbuqAfg1SUTb';
const TRUST_LIMIT = '1000000000';

const [specPath, statePath] = process.argv.slice(2);
if (!specPath || !statePath) throw new Error('usage: bootstrap.ts <spec.yaml> <state.json>');

const spec = parse(readFileSync(specPath, 'utf8')) as Spec;
const network = parseNetworkName(spec.network);
const externalIssuer = isValidClassicAddress(spec.token.issuer) ? spec.token.issuer : undefined;
const issuerAlias = spec.token.issuer;
if (externalIssuer) {
  for (const [alias, def] of Object.entries(spec.accounts)) {
    if (def.role === 'issuer' || def.token) throw new Error(`external issuer: '${alias}' cannot issue; use trust: true`);
  }
} else if (spec.accounts[issuerAlias]?.role !== 'issuer') {
  throw new Error(`token.issuer '${issuerAlias}' must be an account with role issuer, or an issuer address`);
}

const gw = await XrplGateway.connect(network, spec.ws_url);
const previous = existsSync(statePath) ? readState(statePath) : undefined;
if (previous && previous.network !== network) throw new Error(`state file belongs to ${previous.network}, spec is ${network}`);

const state: XrplState = {
  network,
  wsUrl: spec.ws_url,
  token: { currency: spec.token.currency, issuer: '', displayName: spec.token.display_name },
  accounts: {},
};
const save = () => writeState(statePath, state);

try {
  // 1. Accounts exist and hold XRP.
  for (const [alias, def] of Object.entries(spec.accounts)) {
    const prev = previous?.accounts[alias];
    const wallet = prev ? Wallet.fromSeed(prev.seed) : Wallet.generate();
    const exists = await accountExists(wallet.address);
    state.accounts[alias] = {
      role: def.role,
      address: wallet.address,
      seed: wallet.seed!,
      // A missing account means the ledger was reset: earlier issuance records are void.
      ...(exists && prev?.initialIssue ? { initialIssue: prev.initialIssue } : {}),
    };
    save();
    if (exists) {
      log(alias, `exists ${wallet.address}`);
      if (network !== 'local') await topUpXrp(alias, wallet, def.xrp);
      continue;
    }
    await fundXrp(wallet, def.xrp);
    log(alias, `funded ${def.xrp} XRP -> ${wallet.address}`);
  }

  if (externalIssuer) {
    await useExternalIssuer(externalIssuer);
  } else {
    await useOwnIssuer();
  }
  console.log(`\nbootstrap complete: ${network} issuer=${state.token.issuer} state=${statePath}`);
} finally {
  await gw.disconnect();
}

async function useExternalIssuer(issuerAddress: string): Promise<void> {
  const flags = await accountFlags(issuerAddress);
  if (!flags.allowTrustLineLocking) throw new Error(`issuer ${issuerAddress} has AllowTrustLineLocking OFF: its token cannot be escrowed`);
  state.token.issuer = issuerAddress;
  save();
  for (const [alias, def] of Object.entries(spec.accounts)) {
    if (!def.trust) continue;
    const wallet = Wallet.fromSeed(state.accounts[alias]!.seed);
    await ensureTrustLine(alias, wallet, issuerAddress);
    log(alias, `balance ${await tokenBalance(wallet.address, issuerAddress)} ${spec.token.display_name}`);
  }
}

async function useOwnIssuer(): Promise<void> {
  const issuer = Wallet.fromSeed(state.accounts[issuerAlias]!.seed);
  state.token.issuer = issuer.address;
  save();

  // 2. Issuer settings required for token escrow.
  const flags = await accountFlags(issuer.address);
  for (const [name, flag] of [
    ['defaultRipple', AccountSetAsfFlags.asfDefaultRipple],
    ['allowTrustLineLocking', AccountSetAsfFlags.asfAllowTrustLineLocking],
  ] as const) {
    if (flags[name]) {
      log(issuerAlias, `${name} already set`);
      continue;
    }
    await expectSuccess(gw.submitAndWait(issuer, { TransactionType: 'AccountSet', Account: issuer.address, SetFlag: flag }));
    log(issuerAlias, `set ${name}`);
  }

  // 3. Trust lines + one-time initial issuance.
  for (const [alias, def] of Object.entries(spec.accounts)) {
    if (!def.token) continue;
    const acct = state.accounts[alias]!;
    await ensureTrustLine(alias, Wallet.fromSeed(acct.seed), issuer.address);
    await issueInitialOnce(alias, acct, def.token, issuer);
  }
}

async function ensureTrustLine(alias: string, wallet: Wallet, issuerAddress: string): Promise<void> {
  if (await hasTrustLine(wallet.address, issuerAddress)) return;
  await expectSuccess(
    gw.submitAndWait(wallet, {
      TransactionType: 'TrustSet',
      Account: wallet.address,
      LimitAmount: { currency: spec.token.currency, issuer: issuerAddress, value: TRUST_LIMIT },
    }),
  );
  log(alias, 'trust line created');
}

async function tokenBalance(address: string, issuerAddress: string): Promise<string> {
  const r = await gw.client.request({ command: 'account_lines', account: address, peer: issuerAddress, ledger_index: 'validated' });
  const line = r.result.lines.find((l) => l.currency === spec.token.currency);
  if (!line) throw new Error(`${address} has no trust line to ${issuerAddress}`);
  return line.balance;
}

async function issueInitialOnce(alias: string, acct: StateAccount, value: string, issuer: Wallet): Promise<void> {
  for (;;) {
    if (acct.initialIssue?.done) {
      log(alias, `initial ${value} already issued (${acct.initialIssue.hash})`);
      return;
    }
    if (!acct.initialIssue) {
      const signed = await gw.prepare(issuer, {
        TransactionType: 'Payment',
        Account: issuer.address,
        Destination: acct.address,
        Amount: { currency: spec.token.currency, issuer: issuer.address, value },
      });
      acct.initialIssue = { ...signed, done: false };
      save(); // persisted before submit: a crash after this point is settled by hash on re-run
      await gw.submit(signed);
    }
    const r = await gw.awaitFinal(acct.initialIssue);
    if (r.status === 'success') {
      acct.initialIssue.done = true;
      save();
      log(alias, `issued ${value} ${spec.token.display_name} (${r.hash})`);
      return;
    }
    if (r.status === 'failed') throw new Error(`initial issuance to ${alias} failed: ${r.code}`);
    delete acct.initialIssue; // expired: never applied, safe to re-sign
    save();
  }
}

async function fundXrp(wallet: Wallet, xrp: string): Promise<void> {
  const address = wallet.address;
  if (network !== 'local') {
    // Public test-network faucet (free test XRP). It decides the amount, so verify we got enough.
    await gw.client.fundWallet(wallet, { amount: xrp });
    const balance = Number(await gw.client.getXrpBalance(address));
    if (balance < Number(xrp)) throw new Error(`faucet funded ${balance} XRP to ${address}, spec needs ${xrp}; lower the spec amount`);
    return;
  }
  const genesis = Wallet.fromSeed(LOCAL_GENESIS_SEED);
  await expectSuccess(
    gw.submitAndWait(genesis, { TransactionType: 'Payment', Account: genesis.address, Destination: address, Amount: xrpToDrops(xrp) }),
  );
}

/**
 * Test networks only: tests and demos spend XRP (reserves for activated beneficiary wallets, fees), so an
 * account that has dropped below half its spec amount is refilled to the spec amount from the public faucet
 * (half, so fee dust alone never triggers a faucet call). Local accounts are
 * funded from genesis once and a reset restores them.
 */
async function topUpXrp(alias: string, wallet: Wallet, xrp: string): Promise<void> {
  const balance = Number(await gw.client.getXrpBalance(wallet.address));
  if (balance >= Number(xrp) / 2) return;
  await gw.client.fundWallet(wallet, { amount: String(Math.ceil(Number(xrp) - balance)) });
  const after = Number(await gw.client.getXrpBalance(wallet.address));
  if (after < Number(xrp)) throw new Error(`faucet topped ${alias} up to ${after} XRP, spec needs ${xrp}`);
  log(alias, `topped up ${balance} -> ${after} XRP`);
}

async function accountExists(address: string): Promise<boolean> {
  try {
    await gw.client.request({ command: 'account_info', account: address, ledger_index: 'validated' });
    return true;
  } catch (err) {
    if ((err as { data?: { error?: string } }).data?.error === 'actNotFound') return false;
    throw err;
  }
}

async function accountFlags(address: string): Promise<Record<string, boolean>> {
  const r = await gw.client.request({ command: 'account_info', account: address, ledger_index: 'validated' });
  return (r.result.account_flags ?? {}) as unknown as Record<string, boolean>;
}

async function hasTrustLine(address: string, issuer: string): Promise<boolean> {
  const r = await gw.client.request({ command: 'account_lines', account: address, peer: issuer, ledger_index: 'validated' });
  return r.result.lines.some((l) => l.currency === spec.token.currency);
}

async function expectSuccess(p: ReturnType<XrplGateway['submitAndWait']>): Promise<void> {
  const r = await p;
  if (r.status !== 'success') throw new Error(`tx ${r.hash} ${r.status}${r.status === 'failed' ? ` ${r.code}` : ''}`);
}

function log(alias: string, msg: string): void {
  console.log(`[${alias}] ${msg}`);
}
