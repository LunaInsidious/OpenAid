/**
 * End-to-end scenario against the running stack (mock-gov, api, worker) and the REAL local rippled.
 * Requires a freshly seeded aid DB (`make test-e2e` does the reset).
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { Client, Wallet } from 'xrpl';
import { credentialRequestMessage, hasCredential, nodeClientOptions, signPendingRequests, type PendingRequest } from '@openaid/xrpl';
import { sign } from 'ripple-keypairs';
import { scaled } from '../../src/db/demo-scale.js';

const API = `http://localhost:${process.env.API_PORT}`;
const GOV = process.env.MOCKGOV_URL!;
const PROGRAMME = 'prog-flood-2026';

interface Config { network: string; wsUrl: string; operator: string; credentialIssuer: string; token: { currency: string; issuer: string }; giftMemoType: string }
let config: Config;
let xrpl: Client;

async function api<T = any>(path: string, init: RequestInit & { token?: string; org?: string } = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      ...(init.org ? { 'x-demo-org': init.org } : {}),
    },
  });
  return { status: res.status, body: (await res.json()) as T };
}

async function credentialFor(residentNumber: string): Promise<string> {
  const res = await fetch(`${GOV}/credentials`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ residentNumber, pin: '1234', audience: 'openaid' }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { credential: string }).credential;
}

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > deadline) throw new Error(`timed out; last value ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Login + dedicated wallet (proved by signature, activated by operator, trust line signed locally). */
async function onboard(residentNumber: string) {
  const govCredential = await credentialFor(residentNumber);
  const { body: session } = await api<{ token: string }>('/api/beneficiary/session', { method: 'POST', body: JSON.stringify({ credential: govCredential }) });
  const token = session.token;
  const wallet = Wallet.generate();
  const { body: ch } = await api<{ nonce: string; message: string }>('/api/beneficiary/wallet/challenge', { method: 'POST', token });
  const signature = sign(Buffer.from(ch.message, 'utf8').toString('hex').toUpperCase(), wallet.privateKey);
  const bound = await api('/api/beneficiary/wallet', { method: 'POST', token, body: JSON.stringify({ address: wallet.address, publicKey: wallet.publicKey, signature, nonce: ch.nonce }) });
  expect(bound.status, JSON.stringify(bound.body)).toBe(200);
  await until(() => api('/api/beneficiary/me', { token }), (r) => Boolean(r.body.wallet_activated_at));
  const trust = await xrpl.submitAndWait(
    { TransactionType: 'TrustSet', Account: wallet.address, LimitAmount: { currency: config.token.currency, issuer: config.token.issuer, value: '100000' } },
    { wallet },
  );
  expect((trust.result.meta as { TransactionResult: string }).TransactionResult).toBe('tesSUCCESS');
  // The government, not OpenAid, puts the eligibility credential on the wallet; the wallet's key proves it is ours.
  const jti = JSON.parse(Buffer.from(govCredential.split('.')[1]!, 'base64url').toString()).jti as string;
  const issued = await govCredentialRequest(govCredential, jti, wallet);
  expect(issued.status, JSON.stringify(issued.body)).toBe(200);
  expect(await hasCredential(xrpl, { issuer: config.credentialIssuer, subject: wallet.address })).toBe(true);
  expect((await api('/api/beneficiary/me', { token })).body.eligibilityCredential).toBe(true);
  return { token, wallet, jti };
}

async function govGet(path: string) {
  const res = await fetch(`${GOV}${path}`);
  return { status: res.status, body: (await res.json()) as any };
}

/** Waits until every allocation of the beneficiary is locked, claims them all and waits until they are paid. */
async function claimEverything(token: string) {
  const { body } = await until(() => api<any[]>('/api/beneficiary/allocations', { token }), (r) => r.body.every((a) => ['locked', 'disbursed'].includes(a.state)), 120_000);
  if (body.length === 0) return; // e.g. the other member of the household was allocated everything
  await api('/api/beneficiary/claim', { method: 'POST', token, body: '{}' });
  await until(() => api<any[]>('/api/beneficiary/allocations', { token }), (r) => r.body.every((a) => a.state === 'disbursed'), 120_000);
}

/** The municipality's judgement for a whole zone (一括判定); null withdraws it. Individual surveys are kept. */
async function certifyZone(zone: string, level: string | null) {
  const res = await fetch(`${GOV}/damage-certificates/zones/${zone}`, {
    method: level ? 'PUT' : 'DELETE',
    headers: { 'content-type': 'application/json' },
    ...(level ? { body: JSON.stringify({ level }) } : {}),
  });
  expect(res.status).toBe(200);
}

/** The municipality's survey result for a household (罹災証明); null withdraws it. Returns once the ledger shows it. */
async function certify(householdId: string, level: string | null) {
  const res = await fetch(`${GOV}/damage-certificates/${householdId}`, {
    method: level ? 'PUT' : 'DELETE',
    headers: { 'content-type': 'application/json' },
    ...(level ? { body: JSON.stringify({ level }) } : {}),
  });
  expect(res.status).toBe(200);
}

async function govCredentialRequest(govCredential: string, jti: string, wallet: Wallet, signer: Wallet = wallet) {
  const signature = sign(Buffer.from(credentialRequestMessage(jti, wallet.address), 'utf8').toString('hex').toUpperCase(), signer.privateKey);
  const res = await fetch(`${GOV}/xrpl-credentials`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: govCredential, address: wallet.address, publicKey: signer.publicKey, signature }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function tokenBalance(address: string): Promise<number> {
  const r = await xrpl.request({ command: 'account_lines', account: address, peer: config.token.issuer, ledger_index: 'validated' });
  return Number(r.result.lines.find((l) => l.currency === config.token.currency)?.balance ?? 0);
}

const byDonor = (outcomes: any[]) => Object.fromEntries(outcomes.map((o) => [o.contributionId, o]));
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex').toUpperCase();
let mk02Token: string; // 2001-0001's session, reused by the gift scenario

/**
 * A private individual's wallet holding `value` of the token. Local: the test faucet endpoint. Testnet: XRP from
 * the public faucet, and test RLUSD (which we cannot issue) moved from the city donor, as the PoC test does.
 */
async function fundedGiver(value: string): Promise<Wallet> {
  if (config.network === 'local') {
    const giver = Wallet.generate();
    expect((await api('/api/give/test-funds', { method: 'POST', body: JSON.stringify({ address: giver.address, asset: 'xrp' }) })).status).toBe(200);
    await until(() => xrpl.request({ command: 'account_info', account: giver.address, ledger_index: 'validated' }).then(() => true, () => false), Boolean);
    await trustLine(giver);
    expect((await api('/api/give/test-funds', { method: 'POST', body: JSON.stringify({ address: giver.address, asset: 'token' }) })).status).toBe(200);
    await until(() => tokenBalance(giver.address), (b) => b >= Number(value));
    return giver;
  }
  const { wallet: giver } = await xrpl.fundWallet();
  await trustLine(giver);
  const state = JSON.parse(readFileSync(process.env.XRPL_STATE_FILE!, 'utf8'));
  const city = Wallet.fromSeed(state.accounts.donor_city.seed);
  const r = await xrpl.submitAndWait({ TransactionType: 'Payment', Account: city.address, Destination: giver.address, Amount: { currency: config.token.currency, issuer: config.token.issuer, value } }, { wallet: city });
  expect((r.result.meta as { TransactionResult: string }).TransactionResult).toBe('tesSUCCESS');
  return giver;
}

/** The donor's side (D-03): signs its own signing requests with its own key, as its agent or browser would. */
function startDonorSigner(orgId: string, wallet: Wallet): () => Promise<void> {
  let on = true;
  const loop = (async () => {
    while (on) {
      await signPendingRequests({
        apiUrl: API, orgId, wallet, client: xrpl, headers: { 'x-demo-org': orgId },
        rules: { address: wallet.address, token: config.token, maxEscrowAmount: '10' },
      });
      await new Promise((r) => setTimeout(r, 500));
    }
  })();
  return async () => {
    on = false;
    await loop;
  };
}

async function trustLine(w: Wallet) {
  const r = await xrpl.submitAndWait({ TransactionType: 'TrustSet', Account: w.address, LimitAmount: { currency: config.token.currency, issuer: config.token.issuer, value: '100000' } }, { wallet: w });
  expect((r.result.meta as { TransactionResult: string }).TransactionResult).toBe('tesSUCCESS');
}

beforeAll(async () => {
  config = (await api<Config>('/api/config')).body;
  xrpl = new Client(config.wsUrl, nodeClientOptions(config.wsUrl));
  await xrpl.connect();
}, 30_000);

// The resident DB is shared with the demo stack: leave no damage certificates behind.
afterAll(async () => {
  await certifyZone('MK-02', null);
  for (const household of ['H-1001', 'H-1002', 'H-1003']) await certify(household, null);
}, 120_000);

describe('identity', () => {
  it('rejects a tampered credential', async () => {
    const cred = await credentialFor('1002-0001');
    const [h, p, s] = cred.split('.');
    const payload = JSON.parse(Buffer.from(p!, 'base64url').toString());
    payload.claims.resident_zone = 'MK-01';
    payload.claims.age_over_65 = true;
    const forged = `${h}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${s}`;
    const r = await api('/api/beneficiary/session', { method: 'POST', body: JSON.stringify({ credential: forged }) });
    expect(r.status).toBe(401);
  });

  it('rejects a revoked credential', async () => {
    const cred = await credentialFor('1002-0001');
    const jti = JSON.parse(Buffer.from(cred.split('.')[1]!, 'base64url').toString()).jti;
    await fetch(`${GOV}/credentials/${jti}/revoke`, { method: 'POST' });
    const r = await api('/api/beneficiary/session', { method: 'POST', body: JSON.stringify({ credential: cred }) });
    expect(r.status).toBe(401);
    expect(r.body.error).toMatch(/revoked/);
  });

  it('rejects a wallet proof signed by a different key', async () => {
    const { body: session } = await api('/api/beneficiary/session', { method: 'POST', body: JSON.stringify({ credential: await credentialFor('3001-0001') }) });
    const claimed = Wallet.generate();
    const attacker = Wallet.generate();
    const { body: ch } = await api('/api/beneficiary/wallet/challenge', { method: 'POST', token: session.token });
    const signature = sign(Buffer.from(ch.message, 'utf8').toString('hex').toUpperCase(), attacker.privateKey);
    const r = await api('/api/beneficiary/wallet', { method: 'POST', token: session.token, body: JSON.stringify({ address: claimed.address, publicKey: claimed.publicKey, signature, nonce: ch.nonce }) });
    expect(r.status).toBe(401);
  });

  it('revocation deletes the eligibility credential from the ledger, which stops new allocations', async () => {
    const { token, wallet, jti } = await onboard('9001-0001'); // used by no other test
    // Another key cannot have the government issue a credential to this wallet.
    const fresh = await credentialFor('9001-0001');
    const freshJti = JSON.parse(Buffer.from(fresh.split('.')[1]!, 'base64url').toString()).jti as string;
    const forged = await govCredentialRequest(fresh, freshJti, wallet, Wallet.generate());
    expect(forged.status).toBe(401);
    const revoked = await fetch(`${GOV}/credentials/${jti}/revoke`, { method: 'POST' }).then((r) => r.json() as Promise<any>);
    expect(revoked.xrplCredentialsDeleted).toEqual([wallet.address]);
    expect(await hasCredential(xrpl, { issuer: config.credentialIssuer, subject: wallet.address })).toBe(false);
    const r = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/eligibility credential/);
  }, 120_000);
});

describe('multi-donor flood relief on XRPL', () => {
  it('pays the small grants at once and the large tranche on the damage certificate, from 3 donors via separate escrows', async () => {
    await certify('H-1002', null); // a household not surveyed yet (earlier runs may have certified it)
    const { token, wallet } = await onboard('1002-0001'); // MK-01 (severe, repeat-hit), under 65
    const { body: first } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    const f = byDonor(first);
    // Fast: the zone score is enough for the city and the prefecture.
    expect(f['contrib-city']).toMatchObject({ status: 'allocated', amount: scaled('1') });
    expect(f['contrib-prefecture']).toMatchObject({ status: 'allocated', amount: scaled('2') });
    // Slow: the national tranche waits for the household's damage certificate.
    expect(f['contrib-nation'].status).toBe('not_eligible');
    expect(f['contrib-nation'].decision.checks.find((c: any) => c.name === 'house_damage_certified').passed).toBe(false);

    // The municipality surveys the house: total loss. The certificate lands on the aid wallet as a credential.
    await certify('H-1002', 'total');
    expect(await hasCredential(xrpl, { issuer: config.credentialIssuer, subject: wallet.address, type: 'OpenAid/HouseDamage/total' })).toBe(true);
    expect((await api('/api/beneficiary/me', { token })).body.houseDamage).toBe('total');
    const { body: second } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    const o = byDonor(second);
    expect(o['contrib-city'].status).toBe('already_allocated');
    // total = 3, + 2 repeat-hit = 5, clipped to the remaining household cap (6 - 3). Amounts in demo units.
    expect(o['contrib-nation']).toMatchObject({ status: 'allocated', amount: scaled('3') });
    expect(o['contrib-nation'].decision.house_damage).toBe('total');

    const locked = await until(() => api<any[]>('/api/beneficiary/allocations', { token }), (r) => r.body.length === 3 && r.body.every((a) => a.state === 'locked'));
    // Each donor funds its own escrow from its own account.
    expect(new Set(locked.body.map((a) => a.escrow_owner)).size).toBe(3);

    const { body: claim } = await api('/api/beneficiary/claim', { method: 'POST', token, body: '{}' });
    expect(claim.claimed).toHaveLength(3);
    const done = await until(() => api<any[]>('/api/beneficiary/allocations', { token }), (r) => r.body.every((a) => a.state === 'disbursed'));
    expect(await tokenBalance(wallet.address)).toBeCloseTo(Number(scaled('6')), 9);

    for (const a of done.body) {
      const { body: v } = await api(`/api/audit/allocations/${a.id}/verify`);
      expect(v.consistent, JSON.stringify(v)).toBe(true);
    }

    // The decision is fixed on the ledger by the digest in the EscrowCreate memo: editing it in the DB afterwards shows.
    const db = postgres(process.env.AID_DATABASE_URL!, { onnotice: () => {} });
    try {
      const target = done.body[0].id;
      const [orig] = await db<{ decision: unknown }[]>`SELECT decision FROM allocations WHERE id = ${target}`;
      await db`UPDATE allocations SET decision = jsonb_set(decision, '{amount}', '"999"') WHERE id = ${target}`;
      const { body: tampered } = await api(`/api/audit/allocations/${target}/verify`);
      expect(tampered.consistent).toBe(false);
      expect(tampered.decision.ledgerDigest).toMatch(/^[0-9A-F]{64}$/);
      expect(tampered.decision.matches).toBe(false);
      await db`UPDATE allocations SET decision = ${db.json(orig!.decision as never)} WHERE id = ${target}`;
      expect((await api(`/api/audit/allocations/${target}/verify`)).body.consistent).toBe(true);
    } finally {
      await db.end();
    }

    // A second claim is a no-op: nothing locked remains, and the ledger would reject a re-finish anyway.
    const again = await api('/api/beneficiary/claim', { method: 'POST', token, body: '{}' });
    expect(again.body.claimed).toHaveLength(0);
  }, 120_000);

  it('serialises concurrent applications from the same household', async () => {
    await certify('H-1001', 'large_half'); // surveyed before the residents registered their wallets
    const [a, b] = await Promise.all([onboard('1001-0001'), onboard('1001-0002')]); // same household H-1001
    const [ra, rb] = await Promise.all([
      api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token: a.token }),
      api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token: b.token }),
    ]);
    const all = [...ra.body, ...rb.body].filter((o: any) => o.status === 'allocated');
    // Exactly one allocation per donor for the household, total within the cap.
    expect(all.map((o: any) => o.contributionId).sort()).toEqual(['contrib-city', 'contrib-nation', 'contrib-prefecture']);
    expect(all.reduce((s: number, o: any) => s + Number(o.amount), 0)).toBeCloseTo(Number(scaled('6')), 9);
    // Claim, so no escrow of this test reverts while the expiry test watches the national donor's balance.
    for (const t of [a.token, b.token]) await claimEverything(t);
  }, 240_000);

  it('rejects residents whose zone does not meet any donor condition', async () => {
    const { token } = await onboard('3001-0001'); // MK-03, minor damage
    const { body } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    expect(body.every((o: any) => o.status === 'not_eligible')).toBe(true);
  }, 60_000);

  it('applies each donor condition (MK-02: city + prefecture; nation waits for a damage certificate)', async () => {
    const { token } = await onboard('2001-0001');
    mk02Token = token;
    const { body } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    const o = byDonor(body);
    expect(o['contrib-city']).toMatchObject({ status: 'allocated', amount: scaled('1') });
    expect(o['contrib-prefecture']).toMatchObject({ status: 'allocated', amount: scaled('1.5') });
    expect(o['contrib-nation'].status).toBe('not_eligible');

    // Zone judgement (一括判定): one decision certifies every household of MK-02, so nobody waits for a survey.
    await certifyZone('MK-02', 'medium_half');
    const { body: certs } = await govGet('/damage-certificates');
    expect(certs.households.find((h: any) => h.id === 'H-2001')).toMatchObject({ level: 'medium_half', method: 'zone' });
    const { body: again } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    // medium-half = 1, within the remaining household cap (6 - 2.5).
    expect(byDonor(again)['contrib-nation']).toMatchObject({ status: 'allocated', amount: scaled('1') });
    await claimEverything(token);
  }, 180_000);

  it('keeps an individual survey result when the zone is judged as a whole', async () => {
    await certify('H-1003', 'half');
    await certify('H-1002', null); // H-1002 is left to the zone judgement
    await certifyZone('MK-01', 'total');
    const { body: certs } = await govGet('/damage-certificates');
    const byId = Object.fromEntries(certs.households.map((h: any) => [h.id, h]));
    expect(byId['H-1003']).toMatchObject({ level: 'half', method: 'survey' });
    expect(byId['H-1001']).toMatchObject({ level: 'large_half', method: 'survey' }); // surveyed in an earlier test
    expect(byId['H-1002']).toMatchObject({ level: 'total', method: 'zone' });
    await certifyZone('MK-01', null);
    const after = Object.fromEntries((await govGet('/damage-certificates')).body.households.map((h: any) => [h.id, h]));
    expect(after['H-1003']).toMatchObject({ level: 'half', method: 'survey' });
    expect(after['H-1002'].level).toBeNull();
    await certify('H-1003', null);
  }, 120_000);

  it('expires an unclaimed escrow and returns the funds to the original donor', async () => {
    // The national donor shortens its claim window: a new policy version (old allocations keep theirs).
    const { body: versions } = await api<any[]>('/api/contributions/contrib-nation/policies');
    const policy = { ...versions[0].policy, claim_ttl_seconds: 30 };
    const forbidden = await api('/api/contributions/contrib-nation/policy', { method: 'PUT', org: 'org-city', body: JSON.stringify(policy) });
    expect(forbidden.status).toBe(403);
    const updated = await api('/api/contributions/contrib-nation/policy', { method: 'PUT', org: 'org-nation', body: JSON.stringify(policy) });
    expect(updated.status).toBe(200);

    const { body: donorBefore } = await api('/api/donors/org-nation');
    await certify('H-1003', 'medium_half');
    const { token } = await onboard('1003-0001'); // MK-01 household not used by other tests
    const { body: outcomes } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    const nation = byDonor(outcomes)['contrib-nation'];
    expect(nation).toMatchObject({ status: 'allocated', policyVersion: updated.body.version });

    await until(() => api<any[]>('/api/beneficiary/allocations', { token }), (r) => r.body.some((a) => a.id === nation.allocationId && a.state === 'locked'));
    const donorAddress = donorBefore.org.xrpl_address;
    const balanceWhileLocked = await tokenBalance(donorAddress);

    // Do not claim. The worker cancels after CancelAfter (ledger time) and the escrow returns to the donor.
    const reverted = await until(
      () => api<any[]>('/api/beneficiary/allocations', { token }),
      (r) => r.body.find((a) => a.id === nation.allocationId)?.state === 'reverted',
      120_000,
    );
    const alloc = reverted.body.find((a) => a.id === nation.allocationId);
    expect(alloc.cancel_tx_hash).toMatch(/^[0-9A-F]{64}$/);
    expect(await tokenBalance(donorAddress)).toBeCloseTo(balanceWhileLocked + Number(nation.amount), 9);
    const { body: v } = await api(`/api/audit/allocations/${nation.allocationId}/verify`);
    expect(v.consistent, JSON.stringify(v)).toBe(true);

    // A claim after expiry does nothing.
    const late = await api('/api/beneficiary/claim', { method: 'POST', token, body: JSON.stringify({ allocationIds: [nation.allocationId] }) });
    expect(late.body.claimed).toHaveLength(0);

    // Reverted funds are reusable: the donor's available budget is back to where it was.
    const { body: donorAfter } = await api('/api/donors/org-nation');
    expect(Number(donorAfter.contributions[0].available)).toBe(Number(donorBefore.contributions[0].available));
  }, 240_000);

  it('registers a new donor, funds it from an individual gift, and pays a beneficiary from it', async () => {
    // The donor keeps its key: the platform only learns the address.
    const donorKey = Wallet.generate();
    const reg = await api('/api/donors', { method: 'POST', body: JSON.stringify({ name: `e2e 基金 ${Date.now()}`, address: donorKey.address }) });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    const org = reg.body as { id: string; xrpl_address: string };
    expect(org.xrpl_address).toBe(donorKey.address);

    // The operator funds the account; the trust line then waits as a request only the donor's key can complete.
    const pending = await until(() => api<PendingRequest[]>(`/api/donors/${org.id}/signing-requests`, { org: org.id }), (r) => r.body.length === 1);
    const request = pending.body[0]!;
    expect(request.tx).toMatchObject({ TransactionType: 'TrustSet', Account: donorKey.address });
    expect((await api(`/api/donors/${org.id}/signing-requests`, { org: 'org-city' })).status).toBe(403);
    const filled = (await xrpl.autofill(request.tx as never)) as unknown as Record<string, any>;
    const post = (tx_blob: string) => api(`/api/signing-requests/${request.id}`, { method: 'POST', body: JSON.stringify({ tx_blob }) });
    // Signed by another key, or the donor's key over different content: both refused.
    expect((await post(Wallet.generate().sign(filled as never).tx_blob)).status).toBe(400);
    const tampered = { ...filled, LimitAmount: { ...filled.LimitAmount, value: '1' } };
    expect((await post(donorKey.sign(tampered as never).tx_blob)).status).toBe(400);

    const stopSigner = startDonorSigner(org.id, donorKey);
    try {
      await until(() => api<any[]>('/api/donors'), (r) => Boolean(r.body.find((d) => d.id === org.id)?.xrpl_ready_at));

      // Joins with nothing of its own: the budget will come from gifts.
      const policy = { name: 'e2e 見舞金', purpose: '食料・水', eligibility: { min_damage_score: 0.3 }, grant: { base_amount: scaled('1') }, claim_ttl_seconds: 600 };
      const joined = await api('/api/contributions', { method: 'POST', org: org.id, body: JSON.stringify({ programmeId: PROGRAMME, budget: '0', policy }) });
      expect(joined.status, JSON.stringify(joined.body)).toBe(200);
      const contributionId = joined.body.id as string;

      // No budget yet: the MK-02 household (cap not reached) gets nothing from this donor.
      const before = byDonor((await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token: mk02Token })).body);
      expect(before[contributionId].status).toBe('budget_exhausted');

      const giver = await fundedGiver(scaled('2'));
      const pay = await xrpl.submitAndWait(
        {
          TransactionType: 'Payment',
          Account: giver.address,
          Destination: org.xrpl_address,
          Amount: { currency: config.token.currency, issuer: config.token.issuer, value: scaled('2') },
          Memos: [{ Memo: { MemoType: hex(config.giftMemoType), MemoData: hex(contributionId) } }],
        },
        { wallet: giver },
      );
      expect((pay.result.meta as { TransactionResult: string }).TransactionResult).toBe('tesSUCCESS');
      const gift = await api('/api/gifts', { method: 'POST', body: JSON.stringify({ txHash: pay.result.hash }) });
      expect(gift.body).toMatchObject({ contributionId, amount: scaled('2'), duplicate: false });
      // Registering the same payment again changes nothing.
      expect((await api('/api/gifts', { method: 'POST', body: JSON.stringify({ txHash: pay.result.hash }) })).body.duplicate).toBe(true);
      const { body: donor } = await api(`/api/donors/${org.id}`);
      expect(Number(donor.contributions[0].budget)).toBeCloseTo(Number(scaled('2')), 9);
      expect(Number(donor.ledger.balance)).toBeCloseTo(Number(scaled('2')), 9);

      // The gift now funds an escrow from the new donor's own account, claimed like any other.
      const after = byDonor((await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token: mk02Token })).body);
      expect(after[contributionId]).toMatchObject({ status: 'allocated', amount: scaled('1') });
      const mine = (r: { body: any[] }) => r.body.find((a) => a.contribution_id === contributionId);
      const locked = await until(() => api<any[]>('/api/beneficiary/allocations', { token: mk02Token }), (r) => mine(r)?.state === 'locked');
      expect(mine(locked).escrow_owner).toBe(org.xrpl_address);
      await api('/api/beneficiary/claim', { method: 'POST', token: mk02Token, body: JSON.stringify({ allocationIds: [mine(locked).id] }) });
      const done = await until(() => api<any[]>('/api/beneficiary/allocations', { token: mk02Token }), (r) => mine(r)?.state === 'disbursed');
      expect((await api(`/api/audit/allocations/${mine(done).id}/verify`)).body.consistent).toBe(true);

      // The giver sees the gift and where the pot it joined stands.
      const { body: view } = await api(`/api/gifts?giver=${giver.address}`);
      expect(view.gifts).toHaveLength(1);
      expect(Number(view.contributions[0].disbursed)).toBeCloseTo(Number(scaled('1')), 9);
    } finally {
      await stopSigner();
    }
  }, 180_000);

  it('refuses a payment that does not name a contribution', async () => {
    const giver = await fundedGiver(scaled('1'));
    const { body: targets } = await api<any[]>('/api/gifts/targets');
    const pay = await xrpl.submitAndWait(
      { TransactionType: 'Payment', Account: giver.address, Destination: targets[0].donor_address, Amount: { currency: config.token.currency, issuer: config.token.issuer, value: scaled('1') } },
      { wallet: giver },
    );
    const r = await api('/api/gifts', { method: 'POST', body: JSON.stringify({ txHash: pay.result.hash }) });
    expect(r.status).toBe(409);
  }, 120_000);

  it('opens a new programme that pledged donors join at once, so a resident can apply right away', async () => {
    const coordinator = 'org-city';
    const disaster = await api('/api/disasters', {
      method: 'POST', org: coordinator,
      body: JSON.stringify({ name: `e2e 再増水 ${Date.now()}`, occurredAt: new Date(Date.now() - 3_600_000).toISOString(), zones: [{ code: 'MK-02', fieldReportsPer100: 60, rainfallMm24h: 350 }] }),
    });
    expect(disaster.status, JSON.stringify(disaster.body)).toBe(200);
    expect(disaster.body.assessed).toEqual(['MK-02']);
    const closesAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const prog = await api('/api/programmes', { method: 'POST', org: coordinator, body: JSON.stringify({ disasterId: disaster.body.id, name: 'e2e 再増水 支援', householdCap: scaled('6'), closesAt }) });
    expect(prog.status, JSON.stringify(prog.body)).toBe(200);

    // No donor acted: the pledges made before the disaster joined the programme when it opened.
    const outcomes = Object.fromEntries((prog.body.pledges as any[]).map((o) => [o.orgId, o]));
    expect(outcomes['org-city'].joined).toBe(true);
    for (const org of ['org-prefecture', 'org-nation']) {
      // On Testnet the faucet-limited balance may not cover every pledge twice; that pledge is skipped, not forced.
      if (config.network === 'local') expect(outcomes[org].joined, JSON.stringify(outcomes[org])).toBe(true);
      else if (!outcomes[org].joined) expect(outcomes[org].reason).toMatch(/ledger balance/);
    }

    const { body: outcomesForResident } = await api('/api/beneficiary/apply/' + prog.body.id, { method: 'POST', token: mk02Token });
    const city = outcomesForResident.find((o: any) => o.contributionId === outcomes['org-city'].contributionId);
    expect(city).toMatchObject({ status: 'allocated', amount: scaled('1') });
    // The city's agent signs the escrow; nobody at the platform or the donor clicked anything.
    await until(() => api<any[]>('/api/beneficiary/allocations', { token: mk02Token }), (r) => r.body.some((a) => a.contribution_id === city.contributionId && a.state === 'locked'));
  }, 120_000);
});
