import { serve } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { sql } from './db/client.js';
import { validatePolicy } from './domain/policy.js';
import { requireEnv } from './env.js';
import { AllocationError, apply, claim, previewEligibility } from './services/allocations.js';
import { runAssessment } from './services/assessments.js';
import { CITY_ZONES, ZONE_RIVER_AREAS } from './domain/city.js';
import { JMA_ARCHIVE_ROOT, loadFloodForecasts } from './services/jma.js';
import { addBudget, applyPledges, cancelPledge, createDisaster, createProgramme, joinProgramme, setPledge, SetupError } from './services/setup.js';
import { acceptSignature, declineSigningRequest, SigningError, signingRequests } from './services/signing.js';
import { audit } from './services/audit.js';
import { IdentityError, beneficiaryForToken, bindWallet, createSession, issueWalletChallenge } from './services/identity.js';
import { donorLedgerView, reconcileAllocation } from './services/ledger.js';
import { contributionSummaries, registerDonor } from './services/donors.js';
import { GIFT_MEMO_TYPE, GiftError, giftTargets, giftsOf, recordGift } from './services/gifts.js';
import { hasCredential, readHouseDamage } from '@openaid/xrpl';
import { isValidClassicAddress, xrpToDrops } from 'xrpl';
import { connectXrpl } from './xrpl.js';

const rt = await connectXrpl();
const app = new Hono();
app.use('/api/*', cors({ origin: requireEnv('WEB_ORIGIN'), allowHeaders: ['content-type', 'authorization', 'x-demo-org'] }));

app.onError((err, c) => {
  if (err instanceof IdentityError) return c.json({ error: err.message }, 401);
  if (err instanceof SigningError) return c.json({ error: err.message }, err.status);
  if (err instanceof AllocationError || err instanceof SetupError || err instanceof GiftError) return c.json({ error: err.message }, 409);
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: 'internal error' }, 500);
});

app.get('/api/config', (c) =>
  c.json({
    network: rt.state.network,
    wsUrl: rt.state.wsUrl,
    token: rt.state.token,
    operator: rt.state.accounts.operator?.address,
    credentialIssuer: rt.credentialIssuer,
    mockGovUrl: requireEnv('MOCKGOV_URL'),
    giftMemoType: GIFT_MEMO_TYPE,
  }),
);

// ---------- Beneficiary ----------

async function beneficiaryId(c: Context): Promise<string> {
  const token = c.req.header('authorization')?.replace(/^Bearer /, '');
  const id = token ? await beneficiaryForToken(sql, token) : null;
  if (!id) throw new HTTPException(401, { message: 'beneficiary session required' });
  return id;
}

app.post('/api/beneficiary/session', async (c) => {
  const { credential } = await c.req.json<{ credential: string }>();
  return c.json(await createSession(sql, credential));
});

app.get('/api/beneficiary/me', async (c) => {
  const id = await beneficiaryId(c);
  const [b] = await sql`SELECT id, zone_code, attributes, wallet_address, wallet_verified_at, wallet_activated_at, credential_expires
                        FROM beneficiaries WHERE id = ${id}`;
  let trustLine = false;
  let eligibilityCredential = false;
  if (b!.wallet_activated_at) {
    const lines = await rt.gw.client.request({ command: 'account_lines', account: b!.wallet_address, peer: rt.state.token.issuer, ledger_index: 'validated' });
    trustLine = lines.result.lines.some((l) => l.currency === rt.state.token.currency);
    eligibilityCredential = await hasEligibilityCredential(b!.wallet_address);
  }
  return c.json({ ...b, trustLine, eligibilityCredential, houseDamage: await houseDamageOf(id) });
});

app.post('/api/beneficiary/wallet/challenge', async (c) => c.json(await issueWalletChallenge(sql, await beneficiaryId(c))));

app.post('/api/beneficiary/wallet', async (c) => {
  const id = await beneficiaryId(c);
  return c.json(await bindWallet(sql, id, await c.req.json()));
});

app.get('/api/beneficiary/eligibility/:programmeId', async (c) => {
  const id = await beneficiaryId(c);
  return c.json(await previewEligibility(sql, id, c.req.param('programmeId'), await houseDamageOf(id)));
});

app.post('/api/beneficiary/apply/:programmeId', async (c) => {
  const id = await beneficiaryId(c);
  const [me] = await sql<{ wallet_address: string | null; wallet_activated_at: Date | null }[]>`
    SELECT wallet_address, wallet_activated_at FROM beneficiaries WHERE id = ${id}`;
  if (!me?.wallet_address || !me.wallet_activated_at) throw new AllocationError('verified and activated aid wallet required');
  const lines = await rt.gw.client.request({ command: 'account_lines', account: me.wallet_address, peer: rt.state.token.issuer, ledger_index: 'validated' });
  if (!lines.result.lines.some((l) => l.currency === rt.state.token.currency)) {
    throw new AllocationError(`aid wallet needs a ${rt.state.token.displayName} trust line before allocations can be made`);
  }
  if (!(await hasEligibilityCredential(me.wallet_address))) {
    throw new AllocationError('the government eligibility credential for this aid wallet is not on the ledger (not yet issued, or revoked)');
  }
  return c.json(await apply(sql, id, c.req.param('programmeId'), await readHouseDamage(rt.gw.client, { issuer: rt.credentialIssuer, subject: me.wallet_address })));
});

app.get('/api/beneficiary/allocations', async (c) => {
  const id = await beneficiaryId(c);
  return c.json(await allocationRows(sql`a.beneficiary_id = ${id}`));
});

app.post('/api/beneficiary/claim', async (c) => {
  const id = await beneficiaryId(c);
  const body = await c.req.json<{ allocationIds?: string[] }>();
  const claimed = await claim(sql, id, body.allocationIds, await rt.gw.validatedCloseTimeUnix());
  return c.json({ claimed });
});

// ---------- Coordinator ----------

app.get('/api/programmes', async (c) =>
  c.json(
    await sql`SELECT p.*, d.name AS disaster_name, (now() BETWEEN p.opens_at AND p.closes_at) AS open FROM programmes p JOIN disasters d ON d.id = p.disaster_id ORDER BY p.opens_at DESC`,
  ),
);

app.get('/api/disasters', async (c) => c.json(await sql`SELECT * FROM disasters ORDER BY occurred_at DESC`));

app.get('/api/disasters/:id/zones', async (c) => {
  const disasterId = c.req.param('id');
  const zones = await sql`
    SELECT z.code, z.name, a.id AS assessment_id, a.score, a.severity, a.confidence, a.model_version, a.inputs, a.explanation, a.assessed_at,
      (SELECT count(*)::int FROM damage_assessments h WHERE h.disaster_id = z.disaster_id AND h.zone_code = z.code) AS assessment_count
    FROM zones z
    LEFT JOIN LATERAL (SELECT * FROM damage_assessments a WHERE a.disaster_id = z.disaster_id AND a.zone_code = z.code ORDER BY id DESC LIMIT 1) a ON true
    WHERE z.disaster_id = ${disasterId} ORDER BY z.code`;
  const observations =
    await sql`SELECT id, zone_code, source, payload, provenance, observed_at FROM zone_observations WHERE disaster_id = ${disasterId} ORDER BY id`;
  return c.json({ zones, observations });
});

app.post('/api/disasters/:id/zones/:code/assess', async (c) => c.json(await runAssessment(sql, c.req.param('id'), c.req.param('code'), 'coordinator')));

app.get('/api/programmes/:id/households', async (c) =>
  c.json(
    await sql`
    SELECT left(h.household_ref, 8) AS household, h.committed, p.household_cap,
      (SELECT coalesce(sum(amount),0) FROM allocations a WHERE a.programme_id = h.programme_id AND a.household_ref = h.household_ref AND a.state = 'disbursed') AS disbursed
    FROM household_grants h JOIN programmes p ON p.id = h.programme_id WHERE h.programme_id = ${c.req.param('id')} ORDER BY h.committed DESC`,
  ),
);

/** The household's damage certificate (罹災証明) on the beneficiary's aid wallet, read from the validated ledger (D-19). */
async function houseDamageOf(beneficiary: string) {
  const [b] = await sql<{ wallet_address: string | null; wallet_activated_at: Date | null }[]>`
    SELECT wallet_address, wallet_activated_at FROM beneficiaries WHERE id = ${beneficiary}`;
  if (!b?.wallet_address || !b.wallet_activated_at) return null;
  return readHouseDamage(rt.gw.client, { issuer: rt.credentialIssuer, subject: b.wallet_address });
}

/** The Mock Government's eligibility credential for this wallet, read from the validated ledger (D-16). */
function hasEligibilityCredential(address: string) {
  return hasCredential(rt.gw.client, { issuer: rt.credentialIssuer, subject: address });
}

/** Prototype authorisation: the acting organisation comes from the portal login (x-demo-org), checked against its roles. */
async function actingOrg(c: Context, role: 'coordinator' | 'donor') {
  const id = c.req.header('x-demo-org');
  const [org] = id
    ? await sql<{ id: string; xrpl_address: string | null }[]>`SELECT id, xrpl_address FROM organizations WHERE id = ${id} AND ${role} = ANY(roles)`
    : [];
  if (!org) throw new HTTPException(403, { message: `${role} organisation required` });
  return org;
}

async function ledgerBalance(address: string) {
  const { token } = rt.state;
  const lines = await rt.gw.client
    .request({ command: 'account_lines', account: address, peer: token.issuer, ledger_index: 'validated' })
    .catch((err: { data?: { error?: string } }) => {
      if (err.data?.error === 'actNotFound') throw new SetupError('donor account is still being set up on the ledger');
      throw err;
    });
  const line = lines.result.lines.find((l) => l.currency === token.currency);
  if (!line) throw new SetupError(`donor account has no ${token.displayName} trust line`);
  return line.balance;
}

app.get('/api/city/zones', (c) => c.json(CITY_ZONES.map((z) => ({ ...z, jmaAreaCode: ZONE_RIVER_AREAS[z.code] ?? null }))));

/** River flood forecasts that jma-watch picked up for the city's rivers (D-20), not yet acted on. */
app.get('/api/flood-alerts', async (c) =>
  c.json(await sql`SELECT * FROM flood_alerts WHERE disaster_id IS NULL AND dismissed_at IS NULL ORDER BY reported_at DESC, id DESC`),
);

app.post('/api/flood-alerts/:id/dismiss', async (c) => {
  const org = await actingOrg(c, 'coordinator');
  const rows = await sql`UPDATE flood_alerts SET dismissed_at = now() WHERE id = ${c.req.param('id')} AND dismissed_at IS NULL RETURNING id`;
  if (rows.length) await audit(sql, `org:${org.id}`, 'flood_alert.dismissed', c.req.param('id'));
  return c.json({ dismissed: rows.length === 1 });
});

/** Forecast areas present in the JMA archive with the highest level each reached, for linking zones to real rivers. */
app.get('/api/jma/areas', async (c) => {
  const { reports } = await loadFloodForecasts(JMA_ARCHIVE_ROOT);
  const areas = new Map<string, { code: string; name: string; peakLevel: number; lastReportedAt: Date }>();
  for (const r of reports) {
    const a = areas.get(r.areaCode) ?? { code: r.areaCode, name: r.areaName, peakLevel: 0, lastReportedAt: r.reportedAt };
    areas.set(r.areaCode, {
      ...a,
      peakLevel: Math.max(a.peakLevel, r.level),
      lastReportedAt: r.reportedAt > a.lastReportedAt ? r.reportedAt : a.lastReportedAt,
    });
  }
  return c.json([...areas.values()].sort((a, b) => a.code.localeCompare(b.code)));
});

app.post('/api/disasters', async (c) => {
  const org = await actingOrg(c, 'coordinator');
  return c.json(await createDisaster(sql, `org:${org.id}`, await c.req.json()));
});

app.post('/api/programmes', async (c) => {
  const org = await actingOrg(c, 'coordinator');
  const { id } = await createProgramme(sql, `org:${org.id}`, await c.req.json());
  // Donors that pledged in advance join at once: no one has to act between the programme opening and payment.
  return c.json({ id, pledges: await applyPledges(sql, id, ledgerBalance) });
});

app.post('/api/contributions', async (c) => {
  const org = await actingOrg(c, 'donor');
  return c.json(await joinProgramme(sql, org.id, await ledgerBalance(org.xrpl_address!), await c.req.json()));
});

app.post('/api/contributions/:id/budget', async (c) => {
  const org = await actingOrg(c, 'donor');
  const { amount } = await c.req.json<{ amount: string }>();
  return c.json(await addBudget(sql, org.id, await ledgerBalance(org.xrpl_address!), c.req.param('id'), amount));
});

// ---------- Donor ----------

app.get('/api/donors', async (c) =>
  c.json(await sql`SELECT id, name, roles, xrpl_address, xrpl_ready_at FROM organizations WHERE 'donor' = ANY(roles) ORDER BY xrpl_ready_at NULLS LAST, id`),
);

// Demo sign-up: anyone may register a donor organisation (no organisation auth yet, see README).
app.post('/api/donors', async (c) => c.json(await registerDonor(sql, await c.req.json())));

// Signing requests (D-03): the donor's agent or browser lists them, signs locally, and returns only the blob.
app.get('/api/donors/:orgId/signing-requests', async (c) => {
  const org = await actingOrg(c, 'donor');
  if (org.id !== c.req.param('orgId')) throw new HTTPException(403, { message: 'only the donor itself can list its signing requests' });
  return c.json(await signingRequests(sql, org.id));
});
app.post('/api/signing-requests/:id', async (c) => c.json(await acceptSignature(rt, sql, c.req.param('id'), (await c.req.json<{ tx_blob?: unknown }>()).tx_blob)));
app.post('/api/signing-requests/:id/decline', async (c) => {
  const org = await actingOrg(c, 'donor');
  return c.json(await declineSigningRequest(sql, org.id, c.req.param('id'), (await c.req.json<{ reason?: unknown }>()).reason));
});

app.get('/api/donors/:orgId', async (c) => {
  const orgId = c.req.param('orgId');
  const [org] = await sql<{ id: string; name: string; xrpl_address: string; xrpl_ready_at: Date | null }[]>`
    SELECT id, name, xrpl_address, xrpl_ready_at FROM organizations WHERE id = ${orgId}`;
  if (!org) throw new HTTPException(404, { message: 'unknown donor' });
  const contributions = await contributionSummaries(sql, sql`c.donor_org_id = ${orgId}`);
  // A newly registered donor's account does not exist on the ledger until the worker has funded it.
  const ledger = org.xrpl_ready_at ? await donorLedgerView(rt, sql, org.xrpl_address) : null;
  const [pledge] = await sql`SELECT id, budget, policy, created_at FROM pledges WHERE donor_org_id = ${orgId} AND cancelled_at IS NULL`;
  return c.json({ org, contributions, ledger, pledge: pledge ?? null });
});

app.put('/api/donors/:orgId/pledge', async (c) => {
  const org = await actingOrg(c, 'donor');
  if (org.id !== c.req.param('orgId')) throw new HTTPException(403, { message: 'only the donor itself can pledge' });
  return c.json(await setPledge(sql, org.id, await c.req.json()));
});
app.delete('/api/donors/:orgId/pledge', async (c) => {
  const org = await actingOrg(c, 'donor');
  if (org.id !== c.req.param('orgId')) throw new HTTPException(403, { message: 'only the donor itself can cancel its pledge' });
  return c.json(await cancelPledge(sql, org.id));
});

app.put('/api/contributions/:id/policy', async (c) => {
  const id = c.req.param('id');
  const [contrib] = await sql<{ donor_org_id: string; policy_version: number }[]>`SELECT donor_org_id, policy_version FROM contributions WHERE id = ${id}`;
  if (!contrib) throw new HTTPException(404, { message: 'unknown contribution' });
  // Prototype authorisation: the acting organisation is chosen in the UI role switcher.
  if (c.req.header('x-demo-org') !== contrib.donor_org_id) throw new HTTPException(403, { message: 'only the contributing donor can change its policy' });
  const policy = await c.req.json<Record<string, never>>();
  const errors = validatePolicy(policy);
  if (errors.length) return c.json({ error: 'invalid policy', errors }, 400);
  // New version; existing allocations keep the version they were decided under.
  const version = contrib.policy_version + 1;
  await sql.begin(async (tx) => {
    await tx`INSERT INTO policy_versions (contribution_id, version, policy) VALUES (${id}, ${version}, ${tx.json(policy)})`;
    await tx`UPDATE contributions SET policy_version = ${version} WHERE id = ${id}`;
    await audit(tx, `org:${contrib.donor_org_id}`, 'policy.updated', id, { version });
  });
  return c.json({ version });
});

app.get('/api/contributions/:id/policies', async (c) =>
  c.json(await sql`SELECT version, policy, created_at FROM policy_versions WHERE contribution_id = ${c.req.param('id')} ORDER BY version DESC`),
);

// ---------- Individual givers ----------

app.get('/api/gifts/targets', async (c) => c.json(await giftTargets(sql)));

/** Register a gift by the hash of the validated Payment that made it. Idempotent. */
app.post('/api/gifts', async (c) => {
  const { txHash } = await c.req.json<{ txHash?: unknown }>();
  return c.json(await recordGift(rt, sql, txHash));
});

app.get('/api/gifts', async (c) => {
  const giver = c.req.query('giver') ?? '';
  if (!isValidClassicAddress(giver)) throw new HTTPException(400, { message: 'giver must be an XRPL address' });
  return c.json(await giftsOf(sql, giver));
});

/**
 * Local ledger only: give a giver's new wallet some XRP (operator) and, once its trust line exists, some
 * Mock RLUSD (issuer), so the gift flow can be tried without a faucet. Queued for the worker, once per address.
 */
app.post('/api/give/test-funds', async (c) => {
  if (rt.state.network !== 'local' || !rt.state.accounts.issuer) throw new HTTPException(404, { message: 'test funds exist on the local ledger only' });
  const { address, asset } = await c.req.json<{ address?: string; asset?: 'xrp' | 'token' }>();
  if (!address || !isValidClassicAddress(address)) throw new HTTPException(400, { message: 'address must be an XRPL address' });
  let signer: string;
  let amount: unknown;
  if (asset === 'xrp') {
    signer = 'operator';
    amount = xrpToDrops(Number(await rt.gw.activationXrp(1)) + 10); // reserve + trust line, plus fees
  } else if (asset === 'token') {
    const lines = await rt.gw.client.request({ command: 'account_lines', account: address, peer: rt.state.token.issuer, ledger_index: 'validated' });
    if (!lines.result.lines.some((l) => l.currency === rt.state.token.currency)) throw new GiftError('set the trust line first');
    signer = 'issuer';
    amount = { currency: rt.state.token.currency, issuer: rt.state.token.issuer, value: '100' };
  } else {
    throw new HTTPException(400, { message: "asset must be 'xrp' or 'token'" });
  }
  const queued = await sql`INSERT INTO xrpl_jobs (kind, status, signer, destination, amount)
                           VALUES ('test_funds', 'queued', ${signer}, ${address}, ${sql.json(amount as never)})
                           ON CONFLICT DO NOTHING RETURNING id`;
  return c.json({ queued: queued.length > 0 });
});

// ---------- Auditor / public ----------

app.get('/api/audit/allocations', async (c) => c.json(await allocationRows(sql`true`)));

app.get('/api/audit/allocations/:id/verify', async (c) => c.json(await reconcileAllocation(rt, sql, c.req.param('id'))));

// Exactly what the public ledger holds for a transaction (used to show no personal data is on-chain).
app.get('/api/xrpl/tx/:hash', async (c) => {
  const r = await rt.gw.client.request({ command: 'tx', transaction: c.req.param('hash') });
  const tx = r.result.tx_json as { Memos?: { Memo: { MemoType?: string; MemoData?: string } }[] };
  const memos = (tx.Memos ?? []).map((m) => ({
    type: m.Memo.MemoType ? Buffer.from(m.Memo.MemoType, 'hex').toString('utf8') : null,
    data: m.Memo.MemoData ? Buffer.from(m.Memo.MemoData, 'hex').toString('utf8') : null,
  }));
  return c.json({
    hash: r.result.hash,
    validated: r.result.validated,
    ledgerIndex: r.result.ledger_index,
    result: (r.result.meta as { TransactionResult: string }).TransactionResult,
    tx,
    decodedMemos: memos,
  });
});

app.get('/api/audit/logs', async (c) => c.json(await sql`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200`));

app.get('/health', (c) => c.json({ ok: true }));

// Never selects fulfillment or household_ref; beneficiary shown as a short pseudonymous id.
function allocationRows(where: ReturnType<typeof sql>) {
  return sql`
    SELECT a.id, a.programme_id, a.contribution_id, o.name AS donor, o.id AS donor_org_id, left(a.beneficiary_id::text, 8) AS beneficiary,
      a.amount, a.state, a.policy_version, a.damage_assessment_id, a.decision, a.destination, a.escrow_owner, a.escrow_sequence,
      a.claim_deadline, a.create_tx_hash, a.finish_tx_hash, a.cancel_tx_hash, a.created_at, a.updated_at
    FROM allocations a JOIN contributions c ON c.id = a.contribution_id JOIN organizations o ON o.id = c.donor_org_id
    WHERE ${where} ORDER BY a.created_at DESC, c.priority`;
}

const port = Number(requireEnv('API_PORT'));
// Reachable from loopback only (BIND_HOST=127.0.0.1, or 0.0.0.0 inside the container whose port compose
// publishes on host loopback): donor/coordinator/auditor routes trust the UI role switcher (x-demo-org header), which
// anyone who can reach the API could spoof. Real organisation auth is required before exposing it.
serve({ fetch: app.fetch, port, hostname: requireEnv('BIND_HOST') });
console.log(`aid api listening on :${port} (${rt.state.network})`);
