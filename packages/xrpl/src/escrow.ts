import type { EscrowCancel, EscrowCreate, EscrowFinish, IssuedCurrencyAmount, TransactionMetadata } from 'xrpl';
import { unixToRippleTime } from './gateway.js';

export interface TokenRef {
  currency: string; // 3-char or 40-hex
  issuer: string;
}

export function tokenAmount(token: TokenRef, value: string): IssuedCurrencyAmount {
  return { currency: token.currency, issuer: token.issuer, value };
}

export function buildEscrowCreate(p: {
  owner: string;
  destination: string;
  token: TokenRef;
  value: string;
  condition: string;
  cancelAfterUnix: number;
  memos?: { type: string; data: string }[];
}): EscrowCreate {
  return {
    TransactionType: 'EscrowCreate',
    Account: p.owner,
    Destination: p.destination,
    Amount: tokenAmount(p.token, p.value),
    Condition: p.condition,
    CancelAfter: unixToRippleTime(p.cancelAfterUnix),
    ...(p.memos?.length ? { Memos: p.memos.map((m) => ({ Memo: { MemoType: toHex(m.type), MemoData: toHex(m.data) } })) } : {}),
  };
}

export function buildEscrowFinish(p: {
  submitter: string;
  owner: string;
  offerSequence: number;
  condition: string;
  fulfillment: string;
}): EscrowFinish {
  return {
    TransactionType: 'EscrowFinish',
    Account: p.submitter,
    Owner: p.owner,
    OfferSequence: p.offerSequence,
    Condition: p.condition,
    Fulfillment: p.fulfillment,
  };
}

export function buildEscrowCancel(p: { submitter: string; owner: string; offerSequence: number }): EscrowCancel {
  return { TransactionType: 'EscrowCancel', Account: p.submitter, Owner: p.owner, OfferSequence: p.offerSequence };
}

/** Index of the Escrow ledger object created by a validated EscrowCreate. */
export function createdEscrowIndex(meta: TransactionMetadata): string {
  for (const node of meta.AffectedNodes) {
    if ('CreatedNode' in node && node.CreatedNode.LedgerEntryType === 'Escrow') return node.CreatedNode.LedgerIndex;
  }
  throw new Error('EscrowCreate metadata has no created Escrow node');
}

export function toHex(s: string): string {
  return Buffer.from(s, 'utf8').toString('hex').toUpperCase();
}
