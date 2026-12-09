/**
 * Mock Government identity provider. Owns the (synthetic) resident DB and issues signed
 * eligibility credentials. Only derived, minimal attributes leave this service.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { SignJWT, exportJWK, generateKeyPair, importJWK, jwtVerify, type JWK } from 'jose';
import { credentialRequestMessage } from '@openaid/xrpl/signing';
import { verify } from 'ripple-keypairs';
import { deriveAddress } from 'xrpl';
import postgres from 'postgres';
import { requireEnv, requirePathEnv } from './env.js';
import { verifyPin } from './pin.js';
import { HOUSE_DAMAGE_LEVELS, houseDamageCredentialType, type HouseDamageLevel } from '@openaid/xrpl';
import { deleteCredential, issueCredential, issuer as xrplIssuer } from './xrpl.js';

const ISSUER = requireEnv('MOCKGOV_URL');
const ALLOWED_AUDIENCES = new Set(['openaid']);
const CREDENTIAL_TTL_SECONDS = 60 * 60;

const sql = postgres(requireEnv('RESIDENT_DATABASE_URL'));
const { privateKey, publicJwk } = await loadOrCreateSigningKey(requirePathEnv('MOCKGOV_KEY_FILE'));
const publicKey = await importJWK(publicJwk, 'EdDSA');
const pseudonymSecret = loadOrCreateSecret(requirePathEnv('MOCKGOV_PSEUDONYM_SECRET_FILE'));

const app = new Hono();
app.use('*', cors({ origin: requireEnv('WEB_ORIGIN') }));

app.get('/.well-known/jwks.json', (c) => c.json({ keys: [publicJwk] }));

app.post('/credentials', async (c) => {
  const body = await c.req.json<{ residentNumber?: string; pin?: string; audience?: string }>();
  if (!body.residentNumber || !body.pin || !body.audience) return c.json({ error: 'residentNumber, pin, audience required' }, 400);
  if (!ALLOWED_AUDIENCES.has(body.audience)) return c.json({ error: 'unknown relying party' }, 400);

  const [r] = await sql<{ id: string; pin_hash: string; birth_date: Date; household_id: string; zone_code: string; household_size: number }[]>`
    SELECT r.id, r.pin_hash, r.birth_date, r.household_id, h.zone_code,
           (SELECT count(*)::int FROM residents m WHERE m.household_id = r.household_id) AS household_size
    FROM residents r JOIN households h ON h.id = r.household_id
    WHERE r.resident_number = ${body.residentNumber}`;
  if (!r || !verifyPin(body.pin, r.pin_hash)) return c.json({ error: 'authentication failed' }, 401);

  const now = Math.floor(Date.now() / 1000);
  const jti = randomUUID();
  await sql`INSERT INTO credential_issuances (jti, resident_id, audience, expires_at)
            VALUES (${jti}, ${r.id}, ${body.audience}, to_timestamp(${now + CREDENTIAL_TTL_SECONDS}))`;

  // Pairwise pseudonyms: stable per relying party, unlinkable across relying parties.
  const credential = await new SignJWT({
    typ: 'openaid-eligibility/v1',
    claims: {
      identity_verified: true,
      resident_zone: r.zone_code,
      age_over_65: ageOn(r.birth_date, new Date()) >= 65,
      household_ref: pseudonym('household', r.household_id, body.audience),
      household_size: r.household_size,
    },
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: publicJwk.kid! })
    .setIssuer(ISSUER)
    .setAudience(body.audience)
    .setSubject(pseudonym('resident', r.id, body.audience))
    .setJti(jti)
    .setIssuedAt(now)
    .setExpirationTime(now + CREDENTIAL_TTL_SECONDS)
    .sign(privateKey);
  return c.json({ credential });
});

/** Relying parties learn which XRPL account issues eligibility credentials here, as they learn the JWKS. */
app.get('/.well-known/xrpl-credential-issuer', (c) => c.json(xrplIssuer));

/**
 * A resident asks for an XRPL eligibility credential on its aid wallet. Proof needed: the identity credential this
 * government issued (not expired, not revoked) and a signature by the wallet's key over its jti and address.
 * So nobody, the platform included, can have a credential issued to a wallet that is not the resident's.
 */
app.post('/xrpl-credentials', async (c) => {
  const b = await c.req.json<{ credential?: string; address?: string; publicKey?: string; signature?: string }>();
  if (!b.credential || !b.address || !b.publicKey || !b.signature) return c.json({ error: 'credential, address, publicKey, signature required' }, 400);
  let jti: string;
  try {
    const { payload } = await jwtVerify(b.credential, publicKey, { issuer: ISSUER });
    jti = payload.jti!;
  } catch {
    return c.json({ error: 'identity credential invalid or expired' }, 401);
  }
  const [row] = await sql<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM credential_issuances WHERE jti = ${jti}`;
  if (!row || row.revoked_at) return c.json({ error: 'identity credential revoked' }, 401);
  let proven = false;
  try {
    const messageHex = Buffer.from(credentialRequestMessage(jti, b.address), 'utf8').toString('hex').toUpperCase();
    proven = deriveAddress(b.publicKey) === b.address && verify(messageHex, b.signature, b.publicKey);
  } catch {
    proven = false;
  }
  if (!proven) return c.json({ error: 'wallet signature invalid' }, 401);
  const r = await issueCredential(b.address);
  // tecNO_TARGET: the wallet does not exist on the ledger yet (not activated).
  if (!r.ok) return c.json({ error: `credential not issued (${r.code})` }, 409);
  await sql`INSERT INTO xrpl_credentials (jti, address, create_hash) VALUES (${jti}, ${b.address}, ${r.hash}) ON CONFLICT DO NOTHING`;
  // A household already surveyed gets its damage certificate on the new wallet too.
  await syncDamageCredentials(await householdOfJti(jti));
  return c.json({ issuer: xrplIssuer.address, address: b.address, hash: r.hash });
});

app.get('/credentials/:jti/status', async (c) => {
  const [row] = await sql<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM credential_issuances WHERE jti = ${c.req.param('jti')}`;
  if (!row) return c.json({ error: 'unknown credential' }, 404);
  return c.json({ revoked: row.revoked_at !== null });
});

// Demo/test helper: in a real deployment this would be an authenticated government back-office action.
// Revocation also deletes the XRPL eligibility credentials issued on this identity credential, so the platform's
// on-ledger check stops new escrows to those wallets.
app.post('/credentials/:jti/revoke', async (c) => {
  const jti = c.req.param('jti');
  const rows = await sql`UPDATE credential_issuances SET revoked_at = now() WHERE jti = ${jti} AND revoked_at IS NULL RETURNING jti`;
  const issued = await sql<{ address: string }[]>`SELECT address FROM xrpl_credentials WHERE jti = ${jti} AND deleted_at IS NULL`;
  const deleted: string[] = [];
  for (const { address } of issued) {
    const r = await deleteCredential(address);
    if (!r.ok) continue; // left for a retry: revoking again deletes what remains
    await sql`UPDATE xrpl_credentials SET deleted_at = now(), delete_hash = ${r.hash} WHERE jti = ${jti} AND address = ${address}`;
    deleted.push(address);
  }
  const damage = await syncDamageCredentials(await householdOfJti(jti));
  return c.json({ revoked: rows.length === 1, xrplCredentialsDeleted: deleted, damageCredentialsDeleted: damage.deleted });
});

/**
 * Damage certificates (罹災証明, D-19). The municipality surveys a household's dwelling and certifies a level; the
 * level goes on the ledger as a credential on every live aid wallet of the household's residents, and donors'
 * policies can pay a larger, later tranche on it. Demo/test helpers like revoke: a real deployment would put these
 * behind the municipality's back office.
 */
app.get('/damage-certificates', async (c) => {
  const rows = await sql<{ id: string; zone_code: string; level: string | null; method: string | null; issued_at: Date | null; residents: { number: string; name: string }[]; wallets: number }[]>`
    SELECT h.id, h.zone_code, d.level, d.method, d.issued_at,
           (SELECT json_agg(json_build_object('number', r.resident_number, 'name', r.full_name) ORDER BY r.resident_number)
              FROM residents r WHERE r.household_id = h.id) AS residents,
           (SELECT count(*)::int FROM xrpl_damage_credentials x WHERE x.household_id = h.id AND x.deleted_at IS NULL) AS wallets
    FROM households h LEFT JOIN damage_certificates d ON d.household_id = h.id ORDER BY h.id`;
  return c.json({ levels: HOUSE_DAMAGE_LEVELS, households: rows });
});

app.put('/damage-certificates/:householdId', async (c) => {
  const { level } = await c.req.json<{ level?: string }>();
  if (!HOUSE_DAMAGE_LEVELS.includes(level as HouseDamageLevel)) return c.json({ error: `level must be one of ${HOUSE_DAMAGE_LEVELS.join(', ')}` }, 400);
  const householdId = c.req.param('householdId');
  const rows = await sql`INSERT INTO damage_certificates (household_id, level, method) SELECT id, ${level!}, 'survey' FROM households WHERE id = ${householdId}
                         ON CONFLICT (household_id) DO UPDATE SET level = EXCLUDED.level, method = 'survey', issued_at = now() RETURNING household_id`;
  if (!rows.length) return c.json({ error: 'unknown household' }, 404);
  return c.json({ householdId, level, ...(await syncDamageCredentials(householdId)) });
});

app.delete('/damage-certificates/:householdId', async (c) => {
  const householdId = c.req.param('householdId');
  await sql`DELETE FROM damage_certificates WHERE household_id = ${householdId}`;
  return c.json({ householdId, level: null, ...(await syncDamageCredentials(householdId)) });
});

/**
 * Zone judgement (一括判定): where the damage across a zone is evident, one decision certifies every household in it,
 * so the survey is left for the households that need one. A household's own survey result always takes precedence.
 */
app.put('/damage-certificates/zones/:zone', async (c) => {
  const { level } = await c.req.json<{ level?: string }>();
  if (!HOUSE_DAMAGE_LEVELS.includes(level as HouseDamageLevel)) return c.json({ error: `level must be one of ${HOUSE_DAMAGE_LEVELS.join(', ')}` }, 400);
  const zone = c.req.param('zone');
  const households = await sql<{ id: string }[]>`SELECT id FROM households WHERE zone_code = ${zone} ORDER BY id`;
  if (!households.length) return c.json({ error: 'unknown zone' }, 404);
  await sql`INSERT INTO damage_certificates (household_id, level, method) SELECT id, ${level!}, 'zone' FROM households WHERE zone_code = ${zone}
            ON CONFLICT (household_id) DO UPDATE SET level = EXCLUDED.level, issued_at = now() WHERE damage_certificates.method = 'zone'`;
  return c.json({ zone, level, households: await syncHouseholds(households.map((h) => h.id)) });
});

/** Withdraws the zone judgement; households surveyed individually keep their result. */
app.delete('/damage-certificates/zones/:zone', async (c) => {
  const zone = c.req.param('zone');
  const households = await sql<{ id: string }[]>`SELECT id FROM households WHERE zone_code = ${zone} ORDER BY id`;
  await sql`DELETE FROM damage_certificates d USING households h WHERE h.id = d.household_id AND h.zone_code = ${zone} AND d.method = 'zone'`;
  return c.json({ zone, level: null, households: await syncHouseholds(households.map((h) => h.id)) });
});

async function syncHouseholds(ids: string[]) {
  const out: Record<string, Awaited<ReturnType<typeof syncDamageCredentials>>> = {};
  for (const id of ids) out[id] = await syncDamageCredentials(id);
  return out;
}

/** The household of the resident an identity credential was issued to. */
async function householdOfJti(jti: string): Promise<string | null> {
  const [r] = await sql<{ household_id: string }[]>`
    SELECT r.household_id FROM credential_issuances ci JOIN residents r ON r.id = ci.resident_id WHERE ci.jti = ${jti}`;
  return r?.household_id ?? null;
}

/**
 * Converge the ledger to the household's certificate: its level on each resident's current aid wallet, nothing else. Idempotent; a failed transaction is retried by the next call.
 */
async function syncDamageCredentials(householdId: string | null) {
  const issued: string[] = [];
  const deleted: string[] = [];
  if (!householdId) return { issued, deleted };
  const [cert] = await sql<{ level: HouseDamageLevel }[]>`SELECT level FROM damage_certificates WHERE household_id = ${householdId}`;
  // Each resident's current aid wallet: the one registered last, if its eligibility still stands.
  const wallets = await sql<{ address: string }[]>`
    SELECT address FROM (
      SELECT DISTINCT ON (ci.resident_id) x.address, x.deleted_at, ci.revoked_at FROM xrpl_credentials x
      JOIN credential_issuances ci ON ci.jti = x.jti JOIN residents r ON r.id = ci.resident_id
      WHERE r.household_id = ${householdId} ORDER BY ci.resident_id, x.created_at DESC
    ) latest WHERE deleted_at IS NULL AND revoked_at IS NULL`;
  const live = new Set(wallets.map((w) => w.address));
  const current = await sql<{ address: string; level: HouseDamageLevel }[]>`
    SELECT address, level FROM xrpl_damage_credentials WHERE household_id = ${householdId} AND deleted_at IS NULL`;
  for (const x of current) {
    if (cert && x.level === cert.level && live.has(x.address)) continue;
    const r = await deleteCredential(x.address, houseDamageCredentialType(x.level));
    if (!r.ok) continue;
    await sql`UPDATE xrpl_damage_credentials SET deleted_at = now(), delete_hash = ${r.hash} WHERE address = ${x.address} AND level = ${x.level}`;
    deleted.push(x.address);
  }
  if (!cert) return { issued, deleted };
  const have = new Set(current.filter((x) => x.level === cert.level).map((x) => x.address));
  for (const address of live) {
    if (have.has(address)) continue;
    const r = await issueCredential(address, houseDamageCredentialType(cert.level));
    if (!r.ok) continue;
    await sql`INSERT INTO xrpl_damage_credentials (address, level, household_id, create_hash) VALUES (${address}, ${cert.level}, ${householdId}, ${r.hash})
              ON CONFLICT (address, level) DO UPDATE SET household_id = EXCLUDED.household_id, create_hash = EXCLUDED.create_hash, created_at = now(), deleted_at = NULL, delete_hash = NULL`;
    issued.push(address);
  }
  return { issued, deleted };
}

app.get('/health', (c) => c.json({ ok: true }));

const port = Number(requireEnv('MOCKGOV_PORT'));
// Reachable from loopback only (BIND_HOST=127.0.0.1, or 0.0.0.0 inside the container whose port compose
// publishes on host loopback): the revoke endpoint is an unauthenticated demo helper.
serve({ fetch: app.fetch, port, hostname: requireEnv('BIND_HOST') });
console.log(`mock-gov listening on :${port}`);

function pseudonym(kind: string, id: string, audience: string): string {
  return createHmac('sha256', pseudonymSecret).update(`${kind}:${audience}:${id}`).digest('base64url').slice(0, 32);
}

function ageOn(birth: Date, at: Date): number {
  let age = at.getFullYear() - birth.getFullYear();
  if (at.getMonth() < birth.getMonth() || (at.getMonth() === birth.getMonth() && at.getDate() < birth.getDate())) age--;
  return age;
}

async function loadOrCreateSigningKey(path: string) {
  if (!existsSync(path)) {
    const { privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), kid: `mockgov-${Date.now()}`, alg: 'EdDSA' };
    writeFileSync(path, JSON.stringify(jwk), { mode: 0o600 });
  }
  const jwk = JSON.parse(readFileSync(path, 'utf8')) as JWK;
  const { d: _d, ...publicJwk } = jwk;
  return { privateKey: await importJWK(jwk, 'EdDSA'), publicJwk };
}

function loadOrCreateSecret(path: string): Buffer {
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600 });
  return Buffer.from(readFileSync(path, 'utf8').trim(), 'hex');
}
