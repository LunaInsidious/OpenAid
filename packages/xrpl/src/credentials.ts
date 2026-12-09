import type { Client, CredentialCreate, CredentialDelete } from 'xrpl';
import { toHex } from './escrow.js';

/**
 * On-ledger attestation, issued by the (mock) government, that the subject wallet belongs to a verified resident.
 * No personal data: the type is fixed.
 */
export const ELIGIBILITY_CREDENTIAL_TYPE = 'OpenAid/VerifiedResident';

export function buildCredentialCreate(p: { issuer: string; subject: string; type?: string }): CredentialCreate {
  return {
    TransactionType: 'CredentialCreate',
    Account: p.issuer,
    Subject: p.subject,
    CredentialType: toHex(p.type ?? ELIGIBILITY_CREDENTIAL_TYPE),
  };
}

export function buildCredentialDelete(p: { issuer: string; subject: string; type?: string }): CredentialDelete {
  return {
    TransactionType: 'CredentialDelete',
    Account: p.issuer,
    Subject: p.subject,
    CredentialType: toHex(p.type ?? ELIGIBILITY_CREDENTIAL_TYPE),
  };
}

/** True when the validated ledger holds the credential (issued; acceptance by the subject is not required). */
export async function hasCredential(client: Client, p: { issuer: string; subject: string; type?: string }): Promise<boolean> {
  try {
    await client.request({
      command: 'ledger_entry',
      credential: { subject: p.subject, issuer: p.issuer, credential_type: toHex(p.type ?? ELIGIBILITY_CREDENTIAL_TYPE) },
      ledger_index: 'validated',
    } as never);
    return true;
  } catch (err) {
    if ((err as { data?: { error?: string } }).data?.error === 'entryNotFound') return false;
    throw err;
  }
}

/**
 * Household damage certificate (罹災証明): the municipality's survey result for the household's dwelling,
 * issued as one credential per level. Most severe first. The level is the only data on the ledger.
 */
export const HOUSE_DAMAGE_LEVELS = ['total', 'large_half', 'medium_half', 'half', 'quasi_half'] as const;
export type HouseDamageLevel = (typeof HOUSE_DAMAGE_LEVELS)[number];

export function houseDamageCredentialType(level: HouseDamageLevel): string {
  return `OpenAid/HouseDamage/${level}`;
}

/** The most severe damage-certificate level the issuer holds on the ledger for the subject, or null. */
export async function readHouseDamage(client: Client, p: { issuer: string; subject: string }): Promise<HouseDamageLevel | null> {
  for (const level of HOUSE_DAMAGE_LEVELS) {
    if (await hasCredential(client, { ...p, type: houseDamageCredentialType(level) })) return level;
  }
  return null;
}

/** True when `level` is at least as severe as `min`. */
export function houseDamageAtLeast(level: HouseDamageLevel | null, min: HouseDamageLevel): boolean {
  return level !== null && HOUSE_DAMAGE_LEVELS.indexOf(level) <= HOUSE_DAMAGE_LEVELS.indexOf(min);
}
