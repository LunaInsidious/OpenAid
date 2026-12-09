/**
 * Closes a ledger every <intervalMs> on a STANDALONE xrpld (which never closes ledgers by itself).
 *   tsx scripts/ledger-clock.ts <ws-url> <intervalMs>
 * Used by the containerised demo; the xrpl-up sandbox has its own equivalent.
 */
import { Client } from 'xrpl';
import { assertServerNetworkId, assertUrlMatchesNetwork } from '../src/index.js';

const [wsUrl, intervalArg] = process.argv.slice(2);
if (!wsUrl || !intervalArg) throw new Error('usage: ledger-clock.ts <ws-url> <intervalMs>');
assertUrlMatchesNetwork('local', wsUrl);
const intervalMs = Number(intervalArg);

const client = new Client(wsUrl);
await client.connect();
const info = await client.request({ command: 'server_info' });
assertServerNetworkId('local', info.result.info.network_id);
console.log(`[ledger-clock] closing a ledger every ${intervalMs}ms on ${wsUrl}`);
for (;;) {
  await client.request({ command: 'ledger_accept' } as never);
  await new Promise((r) => setTimeout(r, intervalMs));
}
