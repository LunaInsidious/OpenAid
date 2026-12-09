/**
 * Donor-held keys (D-03). The platform builds a donor's transaction unsigned and parks it as a signing
 * request; the donor signs it with its own key (signing agent or browser) and returns only the blob.
 * Browser-safe: no Node imports, so the web app uses the same rules.
 */
import { Decimal } from 'decimal.js';
import { decode, deriveAddress, encode, verifySignature, type Client, type SubmittableTransaction, type Transaction, type Wallet } from 'xrpl';

/** Fields the signer adds. Everything else in the signed blob must equal the request exactly. */
const SIGNER_FIELDS = ['Sequence', 'Fee', 'LastLedgerSequence', 'SigningPubKey', 'TxnSignature', 'Flags', 'NetworkID'] as const;
/** The most a donor is asked to pay in fees for one request, in drops. */
export const MAX_SIGNING_FEE_DROPS = 1000;

export type SigningRequestTx = Record<string, unknown> & { TransactionType: string; Account: string };

/**
 * The platform's check of a returned blob: signed by the account named in the request, and identical to the
 * request apart from the fields a signer fills in. Returns the decoded transaction, or the reason it is refused.
 */
export function verifySignedRequest(request: SigningRequestTx, txBlob: string): { ok: true; tx: Record<string, unknown> } | { ok: false; reason: string } {
  let signed: Record<string, unknown>;
  try {
    signed = decode(txBlob) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'not a transaction blob' };
  }
  if (signed.Signers) return { ok: false, reason: 'multi-signed blobs are not accepted' };
  if (!verifySignature(txBlob)) return { ok: false, reason: 'signature invalid' };
  // verifySignature only checks the blob against its own SigningPubKey: that key must be the account's master key.
  if (typeof signed.SigningPubKey !== 'string' || deriveAddress(signed.SigningPubKey) !== request.Account) {
    return { ok: false, reason: `not signed by ${request.Account}'s key` };
  }
  const expected: Record<string, unknown> = { ...request };
  for (const f of SIGNER_FIELDS) if (signed[f] !== undefined) expected[f] = signed[f];
  if (encode(expected as Transaction) !== encode(signed as Transaction)) return { ok: false, reason: 'signed transaction differs from the request' };
  if (signed.Flags !== undefined && signed.Flags !== 0 && signed.Flags !== request.Flags) return { ok: false, reason: 'unexpected flags' };
  if (Number(signed.Fee) > MAX_SIGNING_FEE_DROPS) return { ok: false, reason: 'fee too high' };
  if (typeof signed.Sequence !== 'number' || typeof signed.LastLedgerSequence !== 'number') {
    return { ok: false, reason: 'Sequence and LastLedgerSequence are required' };
  }
  return { ok: true, tx: signed };
}

/** What a donor is willing to sign, checked on the donor's side before signing. Kept by the donor, not the platform. */
export interface DonorSigningRules {
  address: string;
  token: { currency: string; issuer: string };
  /** Largest single escrow the donor signs without a person looking at it. */
  maxEscrowAmount: string;
}

/** The donor's own check of a request. Returns the reason to refuse, or null to sign. */
export function refuseReason(tx: SigningRequestTx, rules: DonorSigningRules): string | null {
  if (tx.Account !== rules.address) return 'not for this account';
  const sameToken = (a: unknown) =>
    typeof a === 'object' && a !== null && (a as { currency?: string }).currency === rules.token.currency && (a as { issuer?: string }).issuer === rules.token.issuer;
  switch (tx.TransactionType) {
    case 'TrustSet':
      return sameToken(tx.LimitAmount) ? null : 'trust line for another token';
    case 'EscrowCreate': {
      if (!sameToken(tx.Amount)) return 'escrow of another asset';
      if (typeof tx.CancelAfter !== 'number') return 'escrow without an expiry (CancelAfter): funds could not return';
      if (typeof tx.Condition !== 'string') return 'escrow without a condition';
      if (tx.Destination === rules.address) return 'escrow to itself';
      const value = new Decimal((tx.Amount as { value: string }).value);
      if (value.lte(0) || value.gt(rules.maxEscrowAmount)) return `amount ${value} is above the limit ${rules.maxEscrowAmount}`;
      return null;
    }
    default:
      return `${tx.TransactionType} is never signed automatically`;
  }
}

export interface PendingRequest {
  id: string;
  kind: string;
  tx: SigningRequestTx;
}

/**
 * One pass of a donor's signer: fetch the open requests, sign those the donor's rules allow with the donor's own
 * key, decline the rest. Used by the signing agent, the donor's browser, and the E2E test alike.
 */
export async function signPendingRequests(o: {
  apiUrl: string;
  orgId: string;
  wallet: Wallet;
  client: Client;
  rules: DonorSigningRules;
  /** Organisation login header for listing and declining (the signed blob needs none). */
  headers: Record<string, string>;
  log?: (line: string) => void;
}): Promise<{ signed: number; declined: number }> {
  const call = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${o.apiUrl}${path}`, { ...init, headers: { 'content-type': 'application/json', ...o.headers } });
    const body = await res.json();
    if (!res.ok) throw new Error(`${path}: ${(body as { error?: string }).error ?? res.status}`);
    return body;
  };
  const requests = (await call(`/api/donors/${o.orgId}/signing-requests`)) as PendingRequest[];
  let signed = 0;
  let declined = 0;
  for (const r of requests) {
    const reason = refuseReason(r.tx, o.rules);
    if (reason) {
      await call(`/api/signing-requests/${r.id}/decline`, { method: 'POST', body: JSON.stringify({ reason }) });
      o.log?.(`declined ${r.id} ${r.kind}: ${reason}`);
      declined++;
      continue;
    }
    const filled = await o.client.autofill(r.tx as unknown as SubmittableTransaction);
    const { tx_blob, hash } = o.wallet.sign(filled);
    await call(`/api/signing-requests/${r.id}`, { method: 'POST', body: JSON.stringify({ tx_blob }) });
    o.log?.(`signed ${r.id} ${r.kind} ${hash}`);
    signed++;
  }
  return { signed, declined };
}

/**
 * What a resident's aid wallet signs to ask the government for its eligibility credential: binds the wallet to
 * the government-issued identity credential (jti), so no one else can have a credential issued to that wallet.
 */
export function credentialRequestMessage(jti: string, address: string): string {
  return `OpenAid eligibility credential request\njti:${jti}\naddress:${address}`;
}
