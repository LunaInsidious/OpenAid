/**
 * A donor's signing agent (D-03). Runs on the DONOR's side with the donor's key; the platform never sees it.
 * It polls the platform for this donor's signing requests, signs those its own rules allow, and declines the rest.
 * Talks to the platform over HTTP only and imports nothing from the API's internals.
 *
 *   DONOR_ORG=org-city DONOR_SEED=s... pnpm --filter @openaid/api donor-agent
 * Demo fixture: DONOR_STATE_FILE + DONOR_ALIAS read the test key the bootstrap made for that donor instead.
 *   DONOR_MAX_ESCROW  largest single escrow signed without a person (default 10)
 *   OPENAID_API_URL   platform API (default http://localhost:$API_PORT)
 */
import { readFileSync } from 'node:fs';
import { keepConnected, nodeClientOptions, signPendingRequests } from '@openaid/xrpl';
import { Client, Wallet } from 'xrpl';

const need = (k: string) => process.env[k] || (() => { throw new Error(`${k} is required`); })();
const orgId = need('DONOR_ORG');
const apiUrl = process.env.OPENAID_API_URL ?? `http://localhost:${need('API_PORT')}`;
const seed = process.env.DONOR_SEED
  ?? JSON.parse(readFileSync(need('DONOR_STATE_FILE'), 'utf8')).accounts[need('DONOR_ALIAS')].seed;
const wallet = Wallet.fromSeed(seed);
const maxEscrowAmount = process.env.DONOR_MAX_ESCROW ?? '10';

type Config = { wsUrl: string; token: { currency: string; issuer: string } };
// The platform may still be starting.
let config: Config | undefined;
for (let i = 0; !config; i++) {
  try {
    config = (await (await fetch(`${apiUrl}/api/config`)).json()) as Config;
  } catch (err) {
    if (i >= 60) throw err;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const client = new Client(config.wsUrl, nodeClientOptions(config.wsUrl));
await client.connect();
keepConnected(client);
console.log(`donor agent for ${orgId} (${wallet.address}); escrows up to ${maxEscrowAmount}`);

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => (stopping = true));
while (!stopping) {
  try {
    await signPendingRequests({
      apiUrl, orgId, wallet, client,
      rules: { address: wallet.address, token: config.token, maxEscrowAmount },
      headers: { 'x-demo-org': orgId },
      log: (l) => console.log(l),
    });
  } catch (err) {
    console.error('signing pass failed:', (err as Error).message);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
await client.disconnect();
