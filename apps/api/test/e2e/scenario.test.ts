/**
 * End-to-end scenario against the running stack (mock-gov, api, worker) and the REAL local rippled.
 * Requires a freshly seeded aid DB (`make test-e2e` does the reset).
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { Client, Wallet } from 'xrpl';
import { sign } from 'ripple-keypairs';
import { scaled } from '../../src/db/demo-scale.js';

const API = `http://localhost:${process.env.API_PORT}`;
const GOV = process.env.MOCKGOV_URL!;
const PROGRAMME = 'prog-flood-2026';

interface Config { wsUrl: string; token: { currency: string; issuer: string } }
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
  const { body: session } = await api<{ token: string }>('/api/beneficiary/session', { method: 'POST', body: JSON.stringify({ credential: await credentialFor(residentNumber) }) });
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
  return { token, wallet };
}

async function tokenBalance(address: string): Promise<number> {
  const r = await xrpl.request({ command: 'account_lines', account: address, peer: config.token.issuer, ledger_index: 'validated' });
  return Number(r.result.lines.find((l) => l.currency === config.token.currency)?.balance ?? 0);
}

const byDonor = (outcomes: any[]) => Object.fromEntries(outcomes.map((o) => [o.contributionId, o]));

beforeAll(async () => {
  config = (await api<Config>('/api/config')).body;
  xrpl = new Client(config.wsUrl);
  await xrpl.connect();
}, 30_000);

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
});

describe('multi-donor flood relief on XRPL', () => {
  it('pays one household from 3 donors via separate escrows, capped per household', async () => {
    const { token, wallet } = await onboard('1002-0001'); // MK-01 (severe, repeat-hit), under 65
    const { body: outcomes } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    const o = byDonor(outcomes);
    expect(o['contrib-city']).toMatchObject({ status: 'allocated', amount: scaled('1') });
    expect(o['contrib-prefecture']).toMatchObject({ status: 'allocated', amount: scaled('2') });
    // 3 base + 2 repeat-hit = 5, clipped to the remaining household cap (6 - 3). Amounts in demo units.
    expect(o['contrib-nation']).toMatchObject({ status: 'allocated', amount: scaled('3') });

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

    // A second claim is a no-op: nothing locked remains, and the ledger would reject a re-finish anyway.
    const again = await api('/api/beneficiary/claim', { method: 'POST', token, body: '{}' });
    expect(again.body.claimed).toHaveLength(0);
  }, 120_000);

  it('serialises concurrent applications from the same household', async () => {
    const [a, b] = await Promise.all([onboard('1001-0001'), onboard('1001-0002')]); // same household H-1001
    const [ra, rb] = await Promise.all([
      api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token: a.token }),
      api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token: b.token }),
    ]);
    const all = [...ra.body, ...rb.body].filter((o: any) => o.status === 'allocated');
    // Exactly one allocation per donor for the household, total within the cap.
    expect(all.map((o: any) => o.contributionId).sort()).toEqual(['contrib-city', 'contrib-nation', 'contrib-prefecture']);
    expect(all.reduce((s: number, o: any) => s + Number(o.amount), 0)).toBeCloseTo(Number(scaled('6')), 9);
  }, 120_000);

  it('rejects residents whose zone does not meet any donor condition', async () => {
    const { token } = await onboard('3001-0001'); // MK-03, minor damage
    const { body } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    expect(body.every((o: any) => o.status === 'not_eligible')).toBe(true);
  }, 60_000);

  it('applies zone-specific donor conditions (MK-02: city + prefecture, not nation)', async () => {
    const { token } = await onboard('2001-0001');
    const { body } = await api('/api/beneficiary/apply/' + PROGRAMME, { method: 'POST', token });
    const o = byDonor(body);
    expect(o['contrib-city']).toMatchObject({ status: 'allocated', amount: scaled('1') });
    expect(o['contrib-prefecture']).toMatchObject({ status: 'allocated', amount: scaled('1.5') });
    expect(o['contrib-nation'].status).toBe('not_eligible');
  }, 60_000);

  it('expires an unclaimed escrow and returns the funds to the original donor', async () => {
    // The national donor shortens its claim window: a new policy version (old allocations keep theirs).
    const { body: versions } = await api<any[]>('/api/contributions/contrib-nation/policies');
    const policy = { ...versions[0].policy, claim_ttl_seconds: 30 };
    const forbidden = await api('/api/contributions/contrib-nation/policy', { method: 'PUT', org: 'org-city', body: JSON.stringify(policy) });
    expect(forbidden.status).toBe(403);
    const updated = await api('/api/contributions/contrib-nation/policy', { method: 'PUT', org: 'org-nation', body: JSON.stringify(policy) });
    expect(updated.status).toBe(200);

    const { body: donorBefore } = await api('/api/donors/org-nation');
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
});
