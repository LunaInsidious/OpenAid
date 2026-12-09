import { randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { deriveAddress, verify } from 'ripple-keypairs';
import type { Sql } from '../db/client.js';
import type { VerifiedClaims } from '../domain/policy.js';
import { requireEnv } from '../env.js';
import { audit } from './audit.js';

const AUDIENCE = 'openaid';
const SESSION_TTL_SECONDS = 4 * 60 * 60;
const CHALLENGE_TTL_SECONDS = 5 * 60;

// Trust registry of credential issuers (prototype: exactly one, the Mock Government).
const issuerUrl = requireEnv('MOCKGOV_URL');
const issuerKeys = createRemoteJWKSet(new URL('/.well-known/jwks.json', issuerUrl));

export class IdentityError extends Error {}

interface CredentialPayload {
  typ: string;
  claims: VerifiedClaims & { household_ref: string };
}

/** Verify issuer signature, issuer, audience, expiry and revocation status, then open a session. */
export async function createSession(sql: Sql, credential: string) {
  let payload;
  try {
    ({ payload } = await jwtVerify<CredentialPayload>(credential, issuerKeys, { issuer: issuerUrl, audience: AUDIENCE, algorithms: ['EdDSA'] }));
  } catch (err) {
    throw new IdentityError(`credential rejected: ${(err as Error).message}`);
  }
  if (payload.typ !== 'openaid-eligibility/v1' || !payload.sub || !payload.jti || !payload.exp) {
    throw new IdentityError('credential rejected: unexpected credential type');
  }
  const status = await fetch(new URL(`/credentials/${payload.jti}/status`, issuerUrl));
  if (!status.ok) throw new IdentityError(`credential status unavailable (${status.status})`);
  if (((await status.json()) as { revoked: boolean }).revoked) throw new IdentityError('credential rejected: revoked');

  const c = payload.claims;
  const attributes = { identity_verified: c.identity_verified, resident_zone: c.resident_zone, age_over_65: c.age_over_65, household_size: c.household_size };
  const [b] = await sql<{ id: string }[]>`
    INSERT INTO beneficiaries (subject, household_ref, zone_code, attributes, credential_jti, credential_expires)
    VALUES (${payload.sub}, ${c.household_ref}, ${c.resident_zone}, ${sql.json(attributes)}, ${payload.jti}, to_timestamp(${payload.exp}))
    ON CONFLICT (subject) DO UPDATE SET household_ref = EXCLUDED.household_ref, zone_code = EXCLUDED.zone_code,
      attributes = EXCLUDED.attributes, credential_jti = EXCLUDED.credential_jti, credential_expires = EXCLUDED.credential_expires
    RETURNING id`;
  const token = randomBytes(32).toString('base64url');
  await sql`INSERT INTO sessions (token, beneficiary_id, expires_at) VALUES (${token}, ${b!.id}, now() + make_interval(secs => ${SESSION_TTL_SECONDS}))`;
  await audit(sql, `beneficiary:${b!.id}`, 'session.created', b!.id, { credential_jti: payload.jti });
  return { token, beneficiaryId: b!.id };
}

export async function beneficiaryForToken(sql: Sql, token: string): Promise<string | null> {
  const [row] = await sql<{ beneficiary_id: string }[]>`
    SELECT s.beneficiary_id FROM sessions s JOIN beneficiaries b ON b.id = s.beneficiary_id
    WHERE s.token = ${token} AND s.expires_at > now() AND b.credential_expires > now()`;
  return row?.beneficiary_id ?? null;
}

export function challengeMessage(nonce: string, beneficiaryId: string): string {
  return `OpenAid wallet ownership proof\nbeneficiary:${beneficiaryId}\nnonce:${nonce}`;
}

export async function issueWalletChallenge(sql: Sql, beneficiaryId: string) {
  const nonce = randomBytes(16).toString('hex');
  await sql`INSERT INTO wallet_challenges (nonce, beneficiary_id, expires_at)
            VALUES (${nonce}, ${beneficiaryId}, now() + make_interval(secs => ${CHALLENGE_TTL_SECONDS}))`;
  return { nonce, message: challengeMessage(nonce, beneficiaryId) };
}

/**
 * Bind a dedicated aid wallet after verifying a signature over the challenge with the wallet key.
 * The private key never leaves the beneficiary's device.
 */
export async function bindWallet(sql: Sql, beneficiaryId: string, p: { address: string; publicKey: string; signature: string; nonce: string }) {
  if (deriveAddress(p.publicKey) !== p.address) throw new IdentityError('public key does not match address');
  const messageHex = Buffer.from(challengeMessage(p.nonce, beneficiaryId), 'utf8').toString('hex').toUpperCase();
  let valid = false;
  try {
    valid = verify(messageHex, p.signature, p.publicKey);
  } catch {
    valid = false; // malformed signature encoding is just an invalid signature
  }
  if (!valid) throw new IdentityError('wallet signature invalid');

  return sql.begin(async (tx) => {
    const used = await tx`UPDATE wallet_challenges SET used_at = now()
                          WHERE nonce = ${p.nonce} AND beneficiary_id = ${beneficiaryId} AND used_at IS NULL AND expires_at > now()
                          RETURNING nonce`;
    if (used.length !== 1) throw new IdentityError('challenge unknown, expired or already used');
    const [current] = await tx<{ wallet_address: string | null }[]>`SELECT wallet_address FROM beneficiaries WHERE id = ${beneficiaryId} FOR UPDATE`;
    if (current!.wallet_address && current!.wallet_address !== p.address) throw new IdentityError('a different wallet is already bound');
    const taken = await tx`SELECT 1 FROM beneficiaries WHERE wallet_address = ${p.address} AND id <> ${beneficiaryId}`;
    if (taken.length) throw new IdentityError('wallet already bound to another beneficiary');
    if (!current!.wallet_address) {
      await tx`UPDATE beneficiaries SET wallet_address = ${p.address}, wallet_verified_at = now() WHERE id = ${beneficiaryId}`;
      await tx`INSERT INTO xrpl_jobs (beneficiary_id, kind, status, signer) VALUES (${beneficiaryId}, 'activate_wallet', 'queued', 'operator')`;
      await audit(tx, `beneficiary:${beneficiaryId}`, 'wallet.bound', beneficiaryId, { address: p.address });
    }
    return { address: p.address };
  });
}
