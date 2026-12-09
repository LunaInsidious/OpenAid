/**
 * Mock Government identity provider. Owns the (synthetic) resident DB and issues signed
 * eligibility credentials. Only derived, minimal attributes leave this service.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { SignJWT, exportJWK, generateKeyPair, importJWK, type JWK } from 'jose';
import postgres from 'postgres';
import { requireEnv, requirePathEnv } from './env.js';
import { verifyPin } from './pin.js';

const ISSUER = requireEnv('MOCKGOV_URL');
const ALLOWED_AUDIENCES = new Set(['openaid']);
const CREDENTIAL_TTL_SECONDS = 60 * 60;

const sql = postgres(requireEnv('RESIDENT_DATABASE_URL'));
const { privateKey, publicJwk } = await loadOrCreateSigningKey(requirePathEnv('MOCKGOV_KEY_FILE'));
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

app.get('/credentials/:jti/status', async (c) => {
  const [row] = await sql<{ revoked_at: Date | null }[]>`SELECT revoked_at FROM credential_issuances WHERE jti = ${c.req.param('jti')}`;
  if (!row) return c.json({ error: 'unknown credential' }, 404);
  return c.json({ revoked: row.revoked_at !== null });
});

// Demo/test helper: in a real deployment this would be an authenticated government back-office action.
app.post('/credentials/:jti/revoke', async (c) => {
  const rows = await sql`UPDATE credential_issuances SET revoked_at = now() WHERE jti = ${c.req.param('jti')} AND revoked_at IS NULL RETURNING jti`;
  return c.json({ revoked: rows.length === 1 });
});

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
