/**
 * Iteration 0 PoC as an executable test against a real ledger (local rippled or Testnet).
 * Requires: `make bootstrap` done (XRPL_STATE_FILE) and donor_city holding at least 0.015 of the token.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Wallet, xrpToDrops } from 'xrpl';
import {
  XrplGateway,
  buildEscrowCancel,
  buildEscrowCreate,
  buildEscrowFinish,
  createPreimageCondition,
  readState,
  walletOf,
  type XrplState,
} from '../src/index.js';

const statePath = process.env.XRPL_STATE_FILE;
if (!statePath) throw new Error('XRPL_STATE_FILE must be set');

let state: XrplState;
let gw: XrplGateway;
let donor: Wallet;
let operator: Wallet;
let beneficiary: Wallet;

async function tokenBalance(address: string): Promise<string> {
  const r = await gw.client.request({ command: 'account_lines', account: address, peer: state.token.issuer, ledger_index: 'validated' });
  return r.result.lines.find((l) => l.currency === state.token.currency)?.balance ?? '0';
}

async function escrowObject(owner: string, offerSequence: number) {
  const r = await gw.client.request({ command: 'ledger_entry', escrow: { owner, seq: offerSequence }, ledger_index: 'validated' });
  return r.result.node as unknown as { Amount: { value: string }; Destination: string; CancelAfter: number };
}

async function createEscrow(value: string, ttlSeconds: number) {
  const cond = createPreimageCondition();
  const now = await gw.validatedCloseTimeUnix();
  const signed = await gw.prepare(
    donor,
    buildEscrowCreate({
      owner: donor.address,
      destination: beneficiary.address,
      token: state.token,
      value,
      condition: cond.condition,
      cancelAfterUnix: now + ttlSeconds,
      memos: [{ type: 'openaid/allocation', data: 'poc' }],
    }),
  );
  await gw.submit(signed);
  const r = await gw.awaitFinal(signed);
  expect(r.status, JSON.stringify(r)).toBe('success');
  return { ...cond, offerSequence: signed.sequence, cancelAfterUnix: now + ttlSeconds };
}

async function waitForCloseTimePast(unix: number) {
  while ((await gw.validatedCloseTimeUnix()) <= unix) await new Promise((r) => setTimeout(r, 500));
}

beforeAll(async () => {
  state = readState(statePath);
  gw = await XrplGateway.connect(state.network, state.wsUrl);
  operator = walletOf(state, 'operator');
  // Throwaway donor + beneficiary per run, so the app's bootstrapped donors are never touched.
  donor = Wallet.generate();
  beneficiary = Wallet.generate();
  for (const w of [donor, beneficiary]) {
    // Activate (operator pays the reserve) and open a trust line (the holder signs).
    const fund = await gw.submitAndWait(operator, {
      TransactionType: 'Payment',
      Account: operator.address,
      Destination: w.address,
      Amount: xrpToDrops(Number(await gw.activationXrp(2)) + 5),
    });
    expect(fund.status, JSON.stringify(fund)).toBe('success');
    const trust = await gw.submitAndWait(w, {
      TransactionType: 'TrustSet',
      Account: w.address,
      LimitAmount: { currency: state.token.currency, issuer: state.token.issuer, value: '100000' },
    });
    expect(trust.status, JSON.stringify(trust)).toBe('success');
  }
  // Seed the throwaway donor from an app donor. On Testnet the token is real test RLUSD that we cannot
  // issue (faucet-limited), so the PoC moves only 0.015 per run: 0.01 is delivered, 0.005 is cancelled back.
  const source = walletOf(state, 'donor_city');
  const seed = await gw.submitAndWait(source, {
    TransactionType: 'Payment',
    Account: source.address,
    Destination: donor.address,
    Amount: { currency: state.token.currency, issuer: state.token.issuer, value: '0.015' },
  });
  expect(seed.status, JSON.stringify(seed)).toBe('success');
}, 60_000);

afterAll(async () => {
  await gw?.disconnect();
});

describe('RLUSD-style token escrow', () => {
  it('EscrowCreate locks tokens, EscrowFinish (by a third party) delivers them; a second finish is rejected', async () => {
    const before = await tokenBalance(donor.address);
    const esc = await createEscrow('0.01', 300);
    // Trust-line tokens leave the donor's balance at create time and sit in the Escrow object.
    expect(Number(await tokenBalance(donor.address))).toBeCloseTo(Number(before) - 0.01, 9);
    const obj = await escrowObject(donor.address, esc.offerSequence);
    expect(obj.Amount.value).toBe('0.01');
    expect(obj.Destination).toBe(beneficiary.address);

    // Wrong fulfillment is rejected by the ledger.
    const wrong = createPreimageCondition();
    const bad = await gw.submitAndWait(
      operator,
      buildEscrowFinish({ submitter: operator.address, owner: donor.address, offerSequence: esc.offerSequence, condition: esc.condition, fulfillment: wrong.fulfillment }),
    );
    expect(bad.status).toBe('failed');
    expect(bad.status === 'failed' && bad.code).toBe('tecCRYPTOCONDITION_ERROR');

    const fin = await gw.submitAndWait(
      operator,
      buildEscrowFinish({ submitter: operator.address, owner: donor.address, offerSequence: esc.offerSequence, condition: esc.condition, fulfillment: esc.fulfillment }),
    );
    expect(fin.status, JSON.stringify(fin)).toBe('success');
    expect(await tokenBalance(beneficiary.address)).toBe('0.01');
    expect(Number(await tokenBalance(donor.address))).toBeCloseTo(Number(before) - 0.01, 9);

    const again = await gw.submitAndWait(
      operator,
      buildEscrowFinish({ submitter: operator.address, owner: donor.address, offerSequence: esc.offerSequence, condition: esc.condition, fulfillment: esc.fulfillment }),
    );
    expect(again.status === 'failed' && again.code).toBe('tecNO_TARGET');
  }, 60_000);

  it('after CancelAfter, EscrowFinish is rejected and EscrowCancel returns tokens to the donor', async () => {
    const before = await tokenBalance(donor.address);
    // Long enough that the early cancel below validates before CancelAfter even on Testnet (~4s ledgers).
    const esc = await createEscrow('0.005', 20);

    // Cancel before expiry is rejected.
    const early = await gw.submitAndWait(operator, buildEscrowCancel({ submitter: operator.address, owner: donor.address, offerSequence: esc.offerSequence }));
    expect(early.status === 'failed' && early.code).toBe('tecNO_PERMISSION');

    await waitForCloseTimePast(esc.cancelAfterUnix);

    const late = await gw.submitAndWait(
      operator,
      buildEscrowFinish({ submitter: operator.address, owner: donor.address, offerSequence: esc.offerSequence, condition: esc.condition, fulfillment: esc.fulfillment }),
    );
    expect(late.status === 'failed' && late.code).toBe('tecNO_PERMISSION');

    const cancel = await gw.submitAndWait(operator, buildEscrowCancel({ submitter: operator.address, owner: donor.address, offerSequence: esc.offerSequence }));
    expect(cancel.status, JSON.stringify(cancel)).toBe('success');
    expect(await tokenBalance(donor.address)).toBe(before);
  }, 60_000);
});
