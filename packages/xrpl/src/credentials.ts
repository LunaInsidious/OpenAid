import type { Client, CredentialCreate } from 'xrpl';
import { toHex } from './escrow.js';

/** On-ledger attestation that the subject passed identity verification. No personal data: the type is fixed. */
export const ELIGIBILITY_CREDENTIAL_TYPE = 'OpenAid/VerifiedResident';

export function buildCredentialCreate(p: { issuer: string; subject: string; type?: string }): CredentialCreate {
  return {
    TransactionType: 'CredentialCreate',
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
