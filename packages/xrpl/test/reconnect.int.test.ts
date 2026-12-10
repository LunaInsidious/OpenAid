/**
 * Fault injection: the XRPL connection drops and the node stays unreachable for a while (local network only).
 * A TCP relay sits between the gateway and rippled; closing it cuts the connection and makes xrpl.js's own
 * single reconnect attempt fail. Once the relay is back, the gateway must be usable again without a restart.
 */
import { createServer, connect, type Server, type Socket } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { XrplGateway, readState } from '../src/index.js';

const state = readState(process.env.XRPL_STATE_FILE ?? (() => { throw new Error('XRPL_STATE_FILE must be set'); })());
const upstream = new URL(state.wsUrl);

function relay(port: number): Promise<{ server: Server; sockets: Set<Socket> }> {
  const sockets = new Set<Socket>();
  const server = createServer((down) => {
    const up = connect(Number(upstream.port), upstream.hostname);
    for (const s of [down, up]) {
      sockets.add(s);
      s.on('error', () => {});
      s.on('close', () => sockets.delete(s));
    }
    down.pipe(up).pipe(down);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, sockets })));
}

async function cut(r: { server: Server; sockets: Set<Socket> }) {
  for (const s of r.sockets) s.destroy();
  await new Promise((resolve) => r.server.close(resolve));
}

async function until(ok: () => Promise<boolean> | boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!(await ok())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe.runIf(state.network === 'local')('XRPL connection loss', () => {
  let gw: XrplGateway | undefined;
  afterAll(() => gw?.disconnect());

  it('reconnects by itself after the node was unreachable', async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    let r = await relay(port);
    gw = await XrplGateway.connect('local', `ws://127.0.0.1:${port}`);
    const before = await gw.validatedLedgerIndex();

    await cut(r);
    await until(() => !gw!.client.isConnected(), 5_000);
    // Unreachable long enough for xrpl.js's own reconnect attempt to fail.
    await new Promise((res) => setTimeout(res, 4_000));
    await expect(gw.validatedLedgerIndex()).rejects.toThrow();

    r = await relay(port);
    await until(() => gw!.client.isConnected(), 15_000);
    expect(await gw.validatedLedgerIndex()).toBeGreaterThanOrEqual(before);
    await cut(r);
  }, 40_000);
});
