import https from 'node:https';
import { Client, type ClientOptions, type SubmittableTransaction, type TransactionMetadata, type Wallet } from 'xrpl';
import { assertServerNetworkId, assertUrlMatchesNetwork, type NetworkName } from './network.js';

/**
 * Client options for Node. The websocket library ignores HTTPS_PROXY, so behind a proxy (corporate networks,
 * sandboxes) hand it Node's own proxy-aware agent. Without a proxy this is the default client.
 */
export function nodeClientOptions(wsUrl: string): ClientOptions {
  // Only TLS endpoints go through the proxy; a plain ws:// URL is the local sandbox.
  if (!wsUrl.startsWith('wss:') || (!process.env.HTTPS_PROXY && !process.env.https_proxy)) return {};
  return { agent: new https.Agent({ proxyEnv: process.env } as https.AgentOptions) } as ClientOptions;
}

/**
 * xrpl.js reconnects once when a connection drops unexpectedly, but gives up if that attempt fails (node down,
 * proxy refusing, network blip), and the client then stays disconnected for good. This watchdog reconnects
 * every `intervalMs` while the client is down. Returns a function that stops it.
 */
export function keepConnected(client: Client, opts: { intervalMs?: number; log?: (msg: string) => void } = {}): () => void {
  const log = opts.log ?? ((m: string) => console.error(m));
  let attempting = false;
  let wasDown = false;
  const timer = setInterval(() => {
    if (client.isConnected()) {
      if (wasDown) log('xrpl: reconnected');
      wasDown = false;
      return;
    }
    if (attempting) return;
    if (!wasDown) log('xrpl: connection lost; reconnecting');
    wasDown = true;
    attempting = true;
    client
      .connect()
      .catch((err: Error) => log(`xrpl: reconnect failed: ${err.message}`))
      .finally(() => (attempting = false));
  }, opts.intervalMs ?? 3000);
  timer.unref();
  return () => clearInterval(timer);
}

export interface SignedTx {
  hash: string;
  txBlob: string;
  sequence: number;
  lastLedgerSequence: number;
}

export type FinalResult =
  | { status: 'success'; hash: string; ledgerIndex: number; meta: TransactionMetadata; tx: Record<string, unknown> }
  | { status: 'failed'; hash: string; ledgerIndex: number; code: string }
  // Not in any validated ledger up to LastLedgerSequence: it can never apply. Safe to re-sign.
  | { status: 'expired'; hash: string };

export type LookupResult = FinalResult | { status: 'pending'; hash: string };

/** How many ledgers a signed transaction stays valid for. */
const LEDGER_WINDOW = 20;

export class XrplGateway {
  private constructor(
    readonly client: Client,
    readonly network: NetworkName,
  ) {}

  static async connect(network: NetworkName, wsUrl: string): Promise<XrplGateway> {
    assertUrlMatchesNetwork(network, wsUrl);
    const client = new Client(wsUrl, nodeClientOptions(wsUrl));
    await client.connect();
    const info = await client.request({ command: 'server_info' });
    assertServerNetworkId(network, info.result.info.network_id);
    const gw = new XrplGateway(client, network);
    gw.stopWatchdog = keepConnected(client);
    // A reconnected server must still be on the expected network.
    client.on('connected', () => {
      client
        .request({ command: 'server_info' })
        .then((r) => assertServerNetworkId(network, r.result.info.network_id))
        .catch((err: Error) => {
          console.error(`xrpl: ${err.message}; disconnecting`);
          gw.stopWatchdog();
          void client.disconnect();
        });
    });
    return gw;
  }

  private stopWatchdog: () => void = () => {};

  async disconnect(): Promise<void> {
    this.stopWatchdog();
    await this.client.disconnect();
  }

  async validatedLedgerIndex(): Promise<number> {
    const r = await this.client.request({ command: 'ledger', ledger_index: 'validated' });
    return r.result.ledger_index;
  }

  /** Ledger close time of the latest validated ledger, as unix seconds. */
  async validatedCloseTimeUnix(): Promise<number> {
    const r = await this.client.request({ command: 'ledger', ledger_index: 'validated' });
    return r.result.ledger.close_time + RIPPLE_EPOCH_OFFSET;
  }

  /** Current account reserves of the validated ledger, in XRP. */
  async reservesXrp(): Promise<{ base: number; owner: number }> {
    const r = await this.client.request({ command: 'server_info' });
    const v = r.result.info.validated_ledger;
    if (!v) throw new Error('server has no validated ledger');
    return { base: v.reserve_base_xrp, owner: v.reserve_inc_xrp };
  }

  /**
   * XRP needed to activate a beneficiary wallet that will hold `ownedObjects` (e.g. 1 trust line),
   * plus a small fee buffer so the beneficiary can sign its own TrustSet.
   */
  async activationXrp(ownedObjects: number): Promise<string> {
    const { base, owner } = await this.reservesXrp();
    return String(base + owner * ownedObjects + 1);
  }

  /** Autofill and sign. Callers persist the result BEFORE submitting so a crash can be recovered by hash. */
  async prepare(wallet: Wallet, tx: SubmittableTransaction): Promise<SignedTx> {
    const current = await this.client.getLedgerIndex();
    const filled = await this.client.autofill({ ...tx, LastLedgerSequence: current + LEDGER_WINDOW });
    const signed = wallet.sign(filled);
    return {
      hash: signed.hash,
      txBlob: signed.tx_blob,
      sequence: filled.Sequence ?? 0,
      lastLedgerSequence: filled.LastLedgerSequence ?? current + LEDGER_WINDOW,
    };
  }

  /**
   * Submit a signed blob. Re-submitting the same blob is harmless (same hash).
   * Throws only for tem* (malformed: can never apply). Every other preliminary result, including
   * tefPAST_SEQ ("maybe already applied"), is settled by lookup() against validated ledgers.
   */
  async submit(signed: SignedTx): Promise<void> {
    const r = await this.client.request({ command: 'submit', tx_blob: signed.txBlob });
    const code = r.result.engine_result;
    if (code.startsWith('tem')) throw new PermanentSubmitError(code, r.result.engine_result_message);
  }

  async lookup(hash: string, lastLedgerSequence: number): Promise<LookupResult> {
    try {
      const r = await this.client.request({ command: 'tx', transaction: hash });
      if (r.result.validated) {
        const meta = r.result.meta as TransactionMetadata;
        const ledgerIndex = r.result.ledger_index ?? 0;
        if (meta.TransactionResult === 'tesSUCCESS') {
          return { status: 'success', hash, ledgerIndex, meta, tx: r.result.tx_json as Record<string, unknown> };
        }
        return { status: 'failed', hash, ledgerIndex, code: meta.TransactionResult };
      }
    } catch (err) {
      if (!isTxnNotFound(err)) throw err;
    }
    const validated = await this.validatedLedgerIndex();
    if (validated > lastLedgerSequence) {
      // Confirm the server actually has the whole range before declaring it never applied.
      const complete = await this.hasCompleteRange(lastLedgerSequence - LEDGER_WINDOW, lastLedgerSequence);
      if (complete) return { status: 'expired', hash };
    }
    return { status: 'pending', hash };
  }

  async awaitFinal(signed: SignedTx, timeoutMs = 60_000): Promise<FinalResult> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const r = await this.lookup(signed.hash, signed.lastLedgerSequence);
      if (r.status !== 'pending') return r;
      await new Promise((res) => setTimeout(res, 500));
    }
    throw new Error(`tx ${signed.hash} still pending after ${timeoutMs}ms`);
  }

  /** prepare + submit + awaitFinal, for scripts where no persistence step is needed in between. */
  async submitAndWait(wallet: Wallet, tx: SubmittableTransaction): Promise<FinalResult> {
    const signed = await this.prepare(wallet, tx);
    await this.submit(signed);
    return this.awaitFinal(signed);
  }

  private async hasCompleteRange(min: number, max: number): Promise<boolean> {
    const r = await this.client.request({ command: 'server_info' });
    const ranges = r.result.info.complete_ledgers.split(',');
    return ranges.some((range) => {
      const [lo, hi] = range.split('-').map(Number);
      return lo !== undefined && hi !== undefined && lo <= min && max <= hi;
    });
  }
}

export class PermanentSubmitError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

export const RIPPLE_EPOCH_OFFSET = 946684800;

export function unixToRippleTime(unix: number): number {
  return unix - RIPPLE_EPOCH_OFFSET;
}

function isTxnNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'data' in err && (err as { data?: { error?: string } }).data?.error === 'txnNotFound';
}
