import { describe, expect, it } from 'vitest';
import { Wallet } from 'xrpl';
import { refuseReason, verifySignedRequest, type SigningRequestTx } from '../src/signing.js';

const token = { currency: '524C555344000000000000000000000000000000', issuer: 'rpcFL7MzZvGYFCihoUx9nrhhgAp4nSDdvG' };
const donor = Wallet.generate();
const beneficiary = Wallet.generate();
const rules = { address: donor.address, token, maxEscrowAmount: '10' };
const escrow: SigningRequestTx = {
  TransactionType: 'EscrowCreate',
  Account: donor.address,
  Destination: beneficiary.address,
  Amount: { ...token, value: '3' },
  Condition: 'A0258020' + 'AB'.repeat(32) + '810120',
  CancelAfter: 800_000_000,
};
const filled = { ...escrow, Sequence: 7, Fee: '12', LastLedgerSequence: 1000 };

describe('verifySignedRequest (the platform)', () => {
  it('accepts the donor signing exactly the request', () => {
    expect(verifySignedRequest(escrow, donor.sign(filled as never).tx_blob)).toMatchObject({ ok: true });
  });
  it('refuses another key, even with the donor as Account', () => {
    expect(verifySignedRequest(escrow, Wallet.generate().sign(filled as never).tx_blob)).toMatchObject({ ok: false });
  });
  it('refuses a changed destination or amount', () => {
    const other = { ...filled, Destination: Wallet.generate().address };
    expect(verifySignedRequest(escrow, donor.sign(other as never).tx_blob)).toMatchObject({ ok: false, reason: 'signed transaction differs from the request' });
    const more = { ...filled, Amount: { ...token, value: '30' } };
    expect(verifySignedRequest(escrow, donor.sign(more as never).tx_blob)).toMatchObject({ ok: false });
  });
  it('refuses a changed expiry', () => {
    expect(verifySignedRequest(escrow, donor.sign({ ...filled, CancelAfter: 900_000_000 } as never).tx_blob)).toMatchObject({ ok: false });
  });
  it('refuses an excessive fee', () => {
    expect(verifySignedRequest(escrow, donor.sign({ ...filled, Fee: '5000' } as never).tx_blob)).toMatchObject({ ok: false, reason: 'fee too high' });
  });
});

describe('refuseReason (the donor)', () => {
  it('signs an escrow of its token within its limit', () => {
    expect(refuseReason(escrow, rules)).toBeNull();
  });
  it('refuses amounts over its limit, escrows without expiry, and plain payments', () => {
    expect(refuseReason({ ...escrow, Amount: { ...token, value: '11' } }, rules)).toMatch(/above the limit/);
    const { CancelAfter: _, ...noExpiry } = escrow;
    expect(refuseReason(noExpiry as SigningRequestTx, rules)).toMatch(/expiry/);
    expect(refuseReason({ TransactionType: 'Payment', Account: donor.address, Destination: beneficiary.address, Amount: '1000000' }, rules)).toMatch(/never signed/);
  });
});
