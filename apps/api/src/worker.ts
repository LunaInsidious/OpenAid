/**
 * The only process that writes to XRPL. Loop:
 *   1. expire: locked allocations past CancelAfter (by LEDGER close time) -> queue EscrowCancel
 *   2. settle: submitted jobs -> look up by hash -> apply success/failure, or re-sign if expired
 *   3. send:   queued jobs -> platform accounts: sign, persist blob+hash, then submit (one open tx per signer).
 *              Donor accounts: park the unsigned tx as a signing request; the donor signs with its own key
 *              and the API stores the blob as 'signed' (D-03). The platform holds no donor key.
 * Restart-safe: a job whose blob was persisted is always settled by hash, never re-sent blindly.
 */
import { PermanentSubmitError, RIPPLE_EPOCH_OFFSET, buildCredentialCreate, buildEscrowCancel, buildEscrowCreate, buildEscrowFinish, hasCredential, type FinalResult, type SignedTx } from '@openaid/xrpl';
import type { Amount, SubmittableTransaction } from 'xrpl';
import { decode, type Wallet, xrpToDrops } from 'xrpl';
import { sql, type Tx } from './db/client.js';
import { audit } from './services/audit.js';
import { connectXrpl } from './xrpl.js';

const WORKER_LOCK_ID = 4_242_001;
const TICK_MS = 1000;
// XRP a registered donor gets: account reserve plus owner reserves for its trust line and this many open escrows.
const DONOR_ESCROW_HEADROOM = 25;
const TRUST_LIMIT = '1000000000';
// A donor's escrow request that is not signed within this time is dropped and its reservation released.
const SIGNING_TIMEOUT_SECONDS = 600;

interface Job {
  id: string;
  allocation_id: string | null;
  beneficiary_id: string | null;
  org_id: string | null;
  kind: 'escrow_create' | 'escrow_finish' | 'escrow_cancel' | 'activate_wallet' | 'activate_donor' | 'donor_trust_set' | 'test_funds' | 'issue_credential';
  destination: string | null;
  amount: Amount | null;
  status: 'queued' | 'awaiting_signature' | 'signed' | 'declined' | 'submitted';
  signer: string;
  tx_hash: string | null;
  tx_blob: string | null;
  sequence: number | null;
  last_ledger_sequence: number | null;
}

const rt = await connectXrpl();
const reserved = await sql.reserve();
const [lock] = await reserved<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${WORKER_LOCK_ID}) AS locked`;
if (!lock!.locked) throw new Error('another worker instance holds the XRPL writer lock');
console.log(`worker started on ${rt.state.network}`);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => (stopping = true));

while (!stopping) {
  try {
    await expireLocked();
    await closeUnsignedRequests();
    await settleSubmitted();
    await submitSigned();
    await sendQueued();
  } catch (err) {
    console.error('worker tick failed:', err);
  }
  await new Promise((r) => setTimeout(r, TICK_MS));
}
reserved.release();
await rt.gw.disconnect();
await sql.end();

async function expireLocked() {
  const ledgerNow = await rt.gw.validatedCloseTimeUnix();
  // State change and cancel job commit together: a crash can never leave 'expired' without a cancel.
  const rows = await sql.begin(async (tx) => {
    const expired = await tx<{ id: string }[]>`
      UPDATE allocations SET state = 'expired', updated_at = now()
      WHERE state = 'locked' AND claim_deadline < to_timestamp(${ledgerNow}) RETURNING id`;
    for (const r of expired) {
      await tx`INSERT INTO xrpl_jobs (allocation_id, kind, status, signer) VALUES (${r.id}, 'escrow_cancel', 'queued', 'operator')`;
      await audit(tx, 'worker', 'allocation.expired', r.id, { ledger_close_time: ledgerNow });
    }
    return expired;
  });
  for (const r of rows) console.log(`allocation ${r.id} expired -> cancel queued`);
}

async function settleSubmitted() {
  const jobs = await sql<Job[]>`SELECT * FROM xrpl_jobs WHERE status = 'submitted' ORDER BY id`;
  for (const job of jobs) {
    const r = await rt.gw.lookup(job.tx_hash!, job.last_ledger_sequence!);
    if (r.status === 'pending') continue;
    if (r.status === 'expired') {
      // Never applied and never can be: re-sign with a fresh sequence on the next send pass.
      await sql`UPDATE xrpl_jobs SET status = 'queued', updated_at = now() WHERE id = ${job.id}`;
      console.log(`job ${job.id} ${job.kind} expired unvalidated -> requeued`);
      continue;
    }
    await sql.begin((tx) => applyResult(tx, job, r));
  }
}

async function sendQueued() {
  // One open transaction per signer (awaiting the donor, signed, or in flight) keeps Sequence numbers in order.
  const busySigners = new Set(
    (await sql<{ signer: string }[]>`SELECT DISTINCT signer FROM xrpl_jobs WHERE status IN ('awaiting_signature','signed','submitted')`).map((r) => r.signer),
  );
  const jobs = await sql<Job[]>`SELECT * FROM xrpl_jobs WHERE status = 'queued' ORDER BY id`;
  for (const job of jobs) {
    if (busySigners.has(job.signer)) continue;
    busySigners.add(job.signer);
    let tx: SubmittableTransaction;
    try {
      tx = await buildTx(job);
    } catch (err) {
      if (!(err instanceof CredentialMissingError)) throw err;
      // Nothing was signed: fail the job so the reservation is released instead of retrying forever.
      console.warn(`job ${job.id} ${job.kind} refused: ${err.message}`);
      await sql.begin((t) => applyResult(t, job, { status: 'failed', hash: '', ledgerIndex: 0, code: 'credentialMissing' }));
      continue;
    }
    const wallet = platformWallet(job.signer);
    if (!wallet) {
      // A donor's own transaction: the platform has no key for it. Park it until the donor signs (D-03).
      await sql`UPDATE xrpl_jobs SET status = 'awaiting_signature', unsigned_tx = ${sql.json(tx as never)}, awaiting_since = now(),
                  updated_at = now() WHERE id = ${job.id}`;
      console.log(`job ${job.id} ${job.kind} awaiting signature by ${job.signer}`);
      continue;
    }
    await submit(job, await rt.gw.prepare(wallet, tx));
  }
}

/** Blobs the donors signed (accepted by the API): submit them like the platform's own. */
async function submitSigned() {
  const jobs = await sql<Job[]>`SELECT * FROM xrpl_jobs WHERE status = 'signed' ORDER BY id`;
  for (const job of jobs) {
    await submit(job, { hash: job.tx_hash!, txBlob: job.tx_blob!, sequence: job.sequence!, lastLedgerSequence: job.last_ledger_sequence! });
  }
}

/**
 * Requests the donor declined, and escrow requests left unsigned too long, fail without touching the ledger.
 * A donor that never answers must not hold a household's cap and its own budget forever.
 */
async function closeUnsignedRequests() {
  const jobs = await sql<Job[]>`
    SELECT * FROM xrpl_jobs WHERE status = 'declined'
      OR (status = 'awaiting_signature' AND allocation_id IS NOT NULL AND awaiting_since < now() - make_interval(secs => ${SIGNING_TIMEOUT_SECONDS}))`;
  for (const job of jobs) {
    const code = job.status === 'declined' ? 'declinedByDonor' : 'signatureTimeout';
    console.warn(`job ${job.id} ${job.kind} ${code} -> failed`);
    await sql.begin((t) => applyResult(t, job, { status: 'failed', hash: '', ledgerIndex: 0, code }));
  }
}

/** Persist the signed blob BEFORE submitting, so a crash is always settled by hash. */
async function submit(job: Job, signed: SignedTx) {
  await sql.begin(async (t) => {
    await t`UPDATE xrpl_jobs SET status = 'submitted', tx_hash = ${signed.hash}, tx_blob = ${signed.txBlob}, sequence = ${signed.sequence},
              last_ledger_sequence = ${signed.lastLedgerSequence}, attempts = attempts + 1, updated_at = now() WHERE id = ${job.id}`;
    if (job.kind === 'escrow_create') {
      // The escrow is identified on-ledger by (owner, sequence); the deadline is exactly CancelAfter.
      const { CancelAfter } = decode(signed.txBlob) as { CancelAfter: number };
      await t`UPDATE allocations SET state = 'locking', escrow_sequence = ${signed.sequence}, create_tx_hash = ${signed.hash},
                claim_deadline = to_timestamp(${CancelAfter + RIPPLE_EPOCH_OFFSET}), updated_at = now() WHERE id = ${job.allocation_id}`;
    }
  });
  try {
    await rt.gw.submit(signed);
    console.log(`job ${job.id} ${job.kind} submitted ${signed.hash}`);
  } catch (err) {
    if (!(err instanceof PermanentSubmitError)) throw err; // transient: the hash lookup settles it later
    await sql.begin((t) => applyResult(t, { ...job, tx_hash: signed.hash }, { status: 'failed', hash: signed.hash, ledgerIndex: 0, code: err.code }));
  }
}

class CredentialMissingError extends Error {
  constructor(subject: string) {
    super(`no eligibility credential on the ledger for ${subject}`);
  }
}

/** The platform signs only with its own accounts (operator, and the issuer of the local test token). */
function platformWallet(alias: string): Wallet | null {
  const role = rt.state.accounts[alias]?.role;
  return role === 'operator' || role === 'issuer' ? rt.wallet(alias) : null;
}

async function buildTx(job: Job): Promise<SubmittableTransaction> {
  // Platform accounts only; a donor's account is read from the organisation.
  const signerAddress = rt.state.accounts[job.signer]?.address as string;
  if (job.kind === 'activate_donor') {
    const [o] = await sql<{ xrpl_address: string }[]>`SELECT xrpl_address FROM organizations WHERE id = ${job.org_id}`;
    const xrp = await rt.gw.activationXrp(1 + DONOR_ESCROW_HEADROOM);
    return { TransactionType: 'Payment', Account: signerAddress, Destination: o!.xrpl_address, Amount: xrpToDrops(xrp) };
  }
  if (job.kind === 'donor_trust_set') {
    const { currency, issuer } = rt.state.token;
    const [o] = await sql<{ xrpl_address: string }[]>`SELECT xrpl_address FROM organizations WHERE id = ${job.org_id}`;
    return { TransactionType: 'TrustSet', Account: o!.xrpl_address, LimitAmount: { currency, issuer, value: TRUST_LIMIT } };
  }
  if (job.kind === 'test_funds') {
    return { TransactionType: 'Payment', Account: signerAddress, Destination: job.destination!, Amount: job.amount! };
  }
  if (job.kind === 'activate_wallet') {
    const [b] = await sql<{ wallet_address: string }[]>`SELECT wallet_address FROM beneficiaries WHERE id = ${job.beneficiary_id}`;
    // Reserve for the account + 1 trust line, plus fee headroom for the beneficiary's own TrustSet.
    const xrp = await rt.gw.activationXrp(1);
    return { TransactionType: 'Payment', Account: signerAddress, Destination: b!.wallet_address, Amount: xrpToDrops(xrp) };
  }
  if (job.kind === 'issue_credential') {
    const [b] = await sql<{ wallet_address: string }[]>`SELECT wallet_address FROM beneficiaries WHERE id = ${job.beneficiary_id}`;
    return buildCredentialCreate({ issuer: signerAddress, subject: b!.wallet_address });
  }
  const [a] = await sql<{ id: string; amount: string; destination: string; escrow_owner: string; escrow_sequence: number | null; condition: string; fulfillment: string; decision: { claim_ttl_seconds: number } }[]>`
    SELECT id, amount, destination, escrow_owner, escrow_sequence, condition, fulfillment, decision FROM allocations WHERE id = ${job.allocation_id}`;
  if (!a) throw new Error(`job ${job.id}: allocation missing`);
  if (job.kind === 'escrow_create') {
    // Eligibility evidence must be on the ledger, not only in our DB.
    if (!(await hasCredential(rt.gw.client, { issuer: rt.state.accounts.operator!.address, subject: a.destination }))) {
      throw new CredentialMissingError(a.destination);
    }
    return buildEscrowCreate({
      owner: a.escrow_owner,
      destination: a.destination,
      token: rt.state.token,
      value: a.amount,
      condition: a.condition,
      cancelAfterUnix: (await rt.gw.validatedCloseTimeUnix()) + a.decision.claim_ttl_seconds,
      // Opaque allocation id only: no personal data on the public ledger.
      memo: { type: 'openaid/allocation', data: a.id },
    });
  }
  if (a.escrow_sequence === null) throw new Error(`job ${job.id}: escrow sequence unknown`);
  if (job.kind === 'escrow_finish') {
    return buildEscrowFinish({ submitter: signerAddress, owner: a.escrow_owner, offerSequence: a.escrow_sequence, condition: a.condition, fulfillment: a.fulfillment });
  }
  return buildEscrowCancel({ submitter: signerAddress, owner: a.escrow_owner, offerSequence: a.escrow_sequence });
}

async function applyResult(tx: Tx, job: Job, r: Exclude<FinalResult, { status: 'expired' }>) {
  const ok = r.status === 'success';
  await tx`UPDATE xrpl_jobs SET status = ${ok ? 'succeeded' : 'failed'}, result_code = ${ok ? 'tesSUCCESS' : r.code},
             ledger_index = ${r.ledgerIndex}, updated_at = now() WHERE id = ${job.id}`;
  console.log(`job ${job.id} ${job.kind} ${ok ? 'tesSUCCESS' : r.code} ${r.hash}`);
  await audit(tx, 'worker', `xrpl.${job.kind}.${ok ? 'succeeded' : 'failed'}`, job.allocation_id ?? job.beneficiary_id ?? job.org_id ?? job.destination, { hash: r.hash, code: ok ? 'tesSUCCESS' : r.code });

  switch (job.kind) {
    case 'activate_wallet':
      // The credential's subject must exist on the ledger, so it is issued only once the wallet is funded.
      if (ok) {
        await tx`UPDATE beneficiaries SET wallet_activated_at = now() WHERE id = ${job.beneficiary_id}`;
        await tx`INSERT INTO xrpl_jobs (beneficiary_id, kind, status, signer) VALUES (${job.beneficiary_id}, 'issue_credential', 'queued', 'operator')`;
      }
      return;
    case 'issue_credential':
      // tecDUPLICATE: the ledger already holds it (e.g. the DB was re-seeded on a test network). Same end state.
      if (ok || r.code === 'tecDUPLICATE') {
        await tx`UPDATE beneficiaries SET xrpl_credential_issued_at = now(), xrpl_credential_tx_hash = ${r.hash} WHERE id = ${job.beneficiary_id}`;
      }
      return;
    case 'activate_donor':
      // The trust line needs the funded account, so it is queued only now, signed by the donor itself.
      if (ok) {
        const [o] = await tx<{ xrpl_alias: string }[]>`SELECT xrpl_alias FROM organizations WHERE id = ${job.org_id}`;
        await tx`INSERT INTO xrpl_jobs (org_id, kind, status, signer) VALUES (${job.org_id}, 'donor_trust_set', 'queued', ${o!.xrpl_alias})`;
      }
      return;
    case 'donor_trust_set':
      if (ok) await tx`UPDATE organizations SET xrpl_ready_at = now() WHERE id = ${job.org_id}`;
      return;
    case 'test_funds':
      return;
    case 'escrow_create':
      if (ok) await tx`UPDATE allocations SET state = 'locked', updated_at = now() WHERE id = ${job.allocation_id}`;
      else await releaseReservation(tx, job.allocation_id!, 'failed');
      return;
    case 'escrow_finish':
      if (ok) await tx`UPDATE allocations SET state = 'disbursed', finish_tx_hash = ${r.hash}, updated_at = now() WHERE id = ${job.allocation_id}`;
      // A failed finish leaves the escrow on-ledger: back to locked; expiry handles it if the deadline passes.
      else await tx`UPDATE allocations SET state = 'locked', updated_at = now() WHERE id = ${job.allocation_id}`;
      return;
    case 'escrow_cancel':
      if (ok) {
        await tx`UPDATE allocations SET cancel_tx_hash = ${r.hash} WHERE id = ${job.allocation_id}`;
        await releaseReservation(tx, job.allocation_id!, 'reverted');
      }
      // A failed cancel stays 'expired' with the failed job visible for reconciliation. Not auto-retried:
      // permanent failures (e.g. tecNO_TARGET) would loop. Known gap, see docs/progress.md.
      return;
  }
}

/** Return the amount to the donor's budget and the household's cap (funds are reusable). */
async function releaseReservation(tx: Tx, allocationId: string, state: 'failed' | 'reverted') {
  const [a] = await tx<{ programme_id: string; household_ref: string; amount: string }[]>`
    UPDATE allocations SET state = ${state}, updated_at = now() WHERE id = ${allocationId} RETURNING programme_id, household_ref, amount`;
  await tx`UPDATE household_grants SET committed = committed - ${a!.amount}
           WHERE programme_id = ${a!.programme_id} AND household_ref = ${a!.household_ref}`;
}
