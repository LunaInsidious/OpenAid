/** Read-side views computed directly from the validated XRPL ledger (the source of truth for funds). */
import { hashes } from 'xrpl';
import type { Sql } from '../db/client.js';
import type { XrplRuntime } from '../xrpl.js';
import { DECISION_MEMO_TYPE, decisionDigest } from './decisionDigest.js';

/**
 * Donor funds as the ledger sees them. Each on-ledger escrow is matched to an allocation via its
 * keylet (owner + sequence); escrows with no matching allocation are flagged as untracked.
 */
export async function donorLedgerView(rt: XrplRuntime, sql: Sql, address: string) {
  const { token } = rt.state;
  const lines = await rt.gw.client.request({ command: 'account_lines', account: address, peer: token.issuer, ledger_index: 'validated' });
  const balance = lines.result.lines.find((l) => l.currency === token.currency)?.balance ?? '0';
  const known = await sql<{ id: string; escrow_sequence: number }[]>`
    SELECT id, escrow_sequence FROM allocations WHERE escrow_owner = ${address} AND escrow_sequence IS NOT NULL`;
  const byIndex = new Map(known.map((a) => [hashes.hashEscrow(address, a.escrow_sequence), a.id]));
  const escrows = (await accountEscrows(rt, address)).map((e) => ({ ...e, allocationId: byIndex.get(e.index) ?? null }));
  const total = (list: typeof escrows) => list.reduce((s, e) => s + Number(e.amount), 0).toFixed(6).replace(/\.?0+$/, '');
  const untracked = escrows.filter((e) => e.allocationId === null);
  return { address, balance, escrowCount: escrows.length, escrowedTotal: total(escrows), untrackedCount: untracked.length, untrackedTotal: total(untracked), escrows };
}

async function accountEscrows(rt: XrplRuntime, owner: string) {
  const out: { index: string; destination: string; amount: string; cancelAfter: number }[] = [];
  let marker: unknown;
  do {
    const r = await rt.gw.client.request({ command: 'account_objects', account: owner, type: 'escrow', ledger_index: 'validated', limit: 200, ...(marker ? { marker } : {}) });
    for (const o of r.result.account_objects as unknown as { index: string; Destination: string; Amount: { value: string; currency: string }; CancelAfter: number; Account: string }[]) {
      if (o.Account !== owner || typeof o.Amount !== 'object' || o.Amount.currency !== rt.state.token.currency) continue;
      out.push({ index: o.index, destination: o.Destination, amount: o.Amount.value, cancelAfter: o.CancelAfter });
    }
    marker = r.result.marker;
  } while (marker);
  return out;
}

/**
 * Compare one allocation's DB state with the ledger: escrow object presence and the validated
 * results of the recorded transactions. `consistent=false` means the projection must be repaired.
 */
export async function reconcileAllocation(rt: XrplRuntime, sql: Sql, id: string) {
  const [a] = await sql<{ state: string; amount: string; destination: string; escrow_owner: string; escrow_sequence: number | null; create_tx_hash: string | null; finish_tx_hash: string | null; cancel_tx_hash: string | null }[]>`
    SELECT state, amount, destination, escrow_owner, escrow_sequence, create_tx_hash, finish_tx_hash, cancel_tx_hash FROM allocations WHERE id = ${id}`;
  if (!a) return { id, error: 'unknown allocation' };

  let escrow: { exists: boolean; amount?: string; destination?: string } = { exists: false };
  if (a.escrow_sequence !== null) {
    try {
      const r = await rt.gw.client.request({ command: 'ledger_entry', escrow: { owner: a.escrow_owner, seq: a.escrow_sequence }, ledger_index: 'validated' });
      const node = r.result.node as unknown as { Amount: { value: string }; Destination: string };
      escrow = { exists: true, amount: node.Amount.value, destination: node.Destination };
    } catch (err) {
      if ((err as { data?: { error?: string } }).data?.error !== 'entryNotFound') throw err;
    }
  }
  const txs: Record<string, { hash: string; result: string; validated: boolean } | null> = {};
  let ledgerDigest: string | null = null;
  for (const [k, hash] of [['create', a.create_tx_hash], ['finish', a.finish_tx_hash], ['cancel', a.cancel_tx_hash]] as const) {
    if (!hash) {
      txs[k] = null;
      continue;
    }
    const r = await rt.gw.client.request({ command: 'tx', transaction: hash });
    txs[k] = { hash, result: (r.result.meta as { TransactionResult: string }).TransactionResult, validated: Boolean(r.result.validated) };
    if (k === 'create') ledgerDigest = memoData(r.result, DECISION_MEMO_TYPE);
  }
  // The decision as recorded in the DB must still hash to the digest locked into the escrow's memo.
  const dbDigest = await decisionDigest(sql, id);
  const decision = { ledgerDigest, dbDigest, matches: ledgerDigest !== null && ledgerDigest === dbDigest };
  const ok = (t: (typeof txs)[string]) => t?.validated === true && t.result === 'tesSUCCESS';
  const expected: Record<string, boolean> = {
    locked: escrow.exists && ok(txs.create!) && escrow.amount === trim(a.amount) && escrow.destination === a.destination,
    expired: escrow.exists && ok(txs.create!),
    disbursing: escrow.exists && ok(txs.create!),
    disbursed: !escrow.exists && ok(txs.create!) && ok(txs.finish!),
    reverted: !escrow.exists && ok(txs.create!) && ok(txs.cancel!),
  };
  const stateMatches = expected[a.state];
  const consistent = stateMatches === undefined ? null : stateMatches && decision.matches;
  return { id, dbState: a.state, escrow, txs, decision, consistent };
}

function memoData(tx: unknown, type: string): string | null {
  const t = tx as { tx_json?: { Memos?: { Memo: { MemoType?: string; MemoData?: string } }[] }; Memos?: { Memo: { MemoType?: string; MemoData?: string } }[] };
  const memo = (t.tx_json?.Memos ?? t.Memos ?? []).find((m) => m.Memo.MemoType && Buffer.from(m.Memo.MemoType, 'hex').toString('utf8') === type);
  return memo?.Memo.MemoData ? Buffer.from(memo.Memo.MemoData, 'hex').toString('utf8') : null;
}

function trim(amount: string): string {
  return amount.includes('.') ? amount.replace(/\.?0+$/, '') : amount;
}
