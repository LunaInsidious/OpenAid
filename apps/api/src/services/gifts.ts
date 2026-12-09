/**
 * Individual gifts. The giver signs a Payment in their own wallet to a donor organisation's account, with a
 * memo naming the contribution it is for. The API records a gift only after reading that Payment from the
 * validated ledger, and adds what was actually delivered to the contribution's budget. The tx hash is the
 * gift's identity, so registering the same payment twice changes nothing.
 */
import { Decimal } from 'decimal.js';
import type { Sql } from '../db/client.js';
import type { XrplRuntime } from '../xrpl.js';
import { audit } from './audit.js';
import { contributionSummaries } from './donors.js';

export const GIFT_MEMO_TYPE = 'openaid/gift';

export class GiftError extends Error {}

interface PaymentView {
  TransactionType: string;
  Account: string;
  Destination?: string;
  Memos?: { Memo: { MemoType?: string; MemoData?: string } }[];
}

const fromHex = (h: string | undefined) => (h ? Buffer.from(h, 'hex').toString('utf8') : null);

export async function recordGift(rt: XrplRuntime, sql: Sql, txHash: unknown) {
  if (typeof txHash !== 'string' || !/^[0-9A-Fa-f]{64}$/.test(txHash)) throw new GiftError('txHash must be a transaction hash');
  const hash = txHash.toUpperCase();

  let r;
  try {
    r = await rt.gw.client.request({ command: 'tx', transaction: hash });
  } catch (err) {
    if ((err as { data?: { error?: string } }).data?.error === 'txnNotFound') throw new GiftError('transaction not found on the ledger');
    throw err;
  }
  if (!r.result.validated) throw new GiftError('transaction is not validated yet');
  const meta = r.result.meta as { TransactionResult: string; delivered_amount?: unknown };
  const tx = r.result.tx_json as unknown as PaymentView;
  if (tx.TransactionType !== 'Payment' || meta.TransactionResult !== 'tesSUCCESS') throw new GiftError('not a successful Payment');

  const memo = (tx.Memos ?? []).map((m) => m.Memo).find((m) => fromHex(m.MemoType) === GIFT_MEMO_TYPE);
  const contributionId = fromHex(memo?.MemoData);
  if (!contributionId) throw new GiftError(`payment has no ${GIFT_MEMO_TYPE} memo`);

  // delivered_amount, not Amount: a partial payment delivers less than it names.
  const delivered = meta.delivered_amount as { currency?: string; issuer?: string; value?: string } | string | undefined;
  const { token } = rt.state;
  if (typeof delivered !== 'object' || delivered.currency !== token.currency || delivered.issuer !== token.issuer || !delivered.value) {
    throw new GiftError(`payment did not deliver ${token.displayName}`);
  }
  const amount = new Decimal(delivered.value);

  return sql.begin(async (q) => {
    const [c] = await q<{ id: string; donor_org_id: string; xrpl_address: string }[]>`
      SELECT c.id, c.donor_org_id, o.xrpl_address FROM contributions c JOIN organizations o ON o.id = c.donor_org_id
      WHERE c.id = ${contributionId} FOR UPDATE OF c`;
    if (!c) throw new GiftError(`unknown contribution ${contributionId}`);
    if (tx.Destination !== c.xrpl_address) throw new GiftError("payment was not sent to the contribution's donor account");
    const inserted = await q`
      INSERT INTO gifts (tx_hash, contribution_id, giver_address, amount, ledger_index)
      VALUES (${hash}, ${c.id}, ${tx.Account}, ${amount.toFixed()}, ${r.result.ledger_index!})
      ON CONFLICT (tx_hash) DO NOTHING RETURNING tx_hash`;
    if (inserted.length) {
      // The payment itself put the money in the donor's account, so the budget it covers grows by the same amount.
      await q`UPDATE contributions SET budget = budget + ${amount.toFixed()} WHERE id = ${c.id}`;
      await audit(q, `giver:${tx.Account}`, 'gift.received', c.id, { hash, amount: amount.toFixed(), donor: c.donor_org_id });
    }
    return { txHash: hash, contributionId: c.id, giver: tx.Account, amount: amount.toFixed(), duplicate: inserted.length === 0 };
  });
}

/** Contributions an individual can give to: open programmes, donors whose account is set up. */
export function giftTargets(sql: Sql) {
  return contributionSummaries(sql, sql`o.xrpl_ready_at IS NOT NULL AND now() BETWEEN p.opens_at AND p.closes_at`);
}

/** A giver's gifts, each with the current state of the contribution it went into. */
export async function giftsOf(sql: Sql, giver: string) {
  const gifts = await sql<{ tx_hash: string; contribution_id: string; amount: string; received_at: Date }[]>`
    SELECT tx_hash, contribution_id, amount, received_at FROM gifts WHERE giver_address = ${giver} ORDER BY received_at DESC`;
  const ids = [...new Set(gifts.map((g) => g.contribution_id))];
  const contributions = ids.length ? await contributionSummaries(sql, sql`c.id IN ${sql(ids)}`) : [];
  return { gifts, contributions };
}
