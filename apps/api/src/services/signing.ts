/**
 * Signing requests (D-03): a donor's transaction, built by the worker and left unsigned, waits here until the
 * donor signs it with its own key. The API never holds a donor key; it only checks the returned blob.
 */
import { verifySignedRequest, type SigningRequestTx } from '@openaid/xrpl';
import { hashes } from 'xrpl';
import type { Sql } from '../db/client.js';
import type { XrplRuntime } from '../xrpl.js';
import { audit } from './audit.js';

/** How far ahead a donor may set LastLedgerSequence. Keeps a lost blob from blocking the donor's queue for long. */
const MAX_LEDGERS_AHEAD = 200;

export class SigningError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message);
  }
}

export interface SigningRequest {
  id: string;
  kind: string;
  tx: SigningRequestTx;
  awaiting_since: Date;
  allocation_id: string | null;
}

export async function signingRequests(sql: Sql, orgId: string): Promise<SigningRequest[]> {
  return sql<SigningRequest[]>`
    SELECT j.id, j.kind, j.unsigned_tx AS tx, j.awaiting_since, j.allocation_id
    FROM xrpl_jobs j JOIN organizations o ON o.xrpl_alias = j.signer
    WHERE o.id = ${orgId} AND j.status = 'awaiting_signature' ORDER BY j.id`;
}

/**
 * Accept the donor's signed blob for a request. No login is needed: only the key of the account named in
 * the request can produce a blob that passes, and the content must equal the request.
 */
export async function acceptSignature(rt: XrplRuntime, sql: Sql, jobId: string, txBlob: unknown) {
  if (typeof txBlob !== 'string' || !/^[0-9A-Fa-f]+$/.test(txBlob)) throw new SigningError('tx_blob (hex) is required');
  const validated = await rt.gw.validatedLedgerIndex();
  return sql.begin(async (tx) => {
    const [job] = await tx<{ status: string; unsigned_tx: SigningRequestTx; signer: string }[]>`
      SELECT status, unsigned_tx, signer FROM xrpl_jobs WHERE id = ${jobId} FOR UPDATE`;
    if (!job) throw new SigningError('signing request not found', 404);
    if (job.status !== 'awaiting_signature') throw new SigningError(`signing request is ${job.status}`, 409);
    const v = verifySignedRequest(job.unsigned_tx, txBlob);
    if (!v.ok) throw new SigningError(v.reason);
    const lls = v.tx.LastLedgerSequence as number;
    if (lls <= validated || lls > validated + MAX_LEDGERS_AHEAD) {
      throw new SigningError(`LastLedgerSequence must be within ${MAX_LEDGERS_AHEAD} ledgers after ${validated}`);
    }
    const hash = hashes.hashSignedTx(txBlob);
    await tx`UPDATE xrpl_jobs SET status = 'signed', tx_blob = ${txBlob.toUpperCase()}, tx_hash = ${hash}, sequence = ${v.tx.Sequence as number},
               last_ledger_sequence = ${lls}, updated_at = now() WHERE id = ${jobId}`;
    await audit(tx, `xrpl:${job.unsigned_tx.Account}`, 'signing_request.signed', jobId, { hash });
    return { id: jobId, hash };
  });
}

/** The donor declines a request (its own rules said no). The worker fails the job, which releases the reservation. */
export async function declineSigningRequest(sql: Sql, orgId: string, jobId: string, reason: unknown) {
  const text = typeof reason === 'string' ? reason.slice(0, 200) : '';
  return sql.begin(async (tx) => {
    const [job] = await tx<{ id: string }[]>`
      UPDATE xrpl_jobs j SET status = 'declined', result_code = 'declinedByDonor', updated_at = now()
      FROM organizations o
      WHERE j.id = ${jobId} AND o.id = ${orgId} AND o.xrpl_alias = j.signer AND j.status = 'awaiting_signature'
      RETURNING j.id`;
    if (!job) throw new SigningError('no open signing request with this id for this donor', 404);
    await audit(tx, `org:${orgId}`, 'signing_request.declined', jobId, { reason: text });
    return { id: jobId };
  });
}
