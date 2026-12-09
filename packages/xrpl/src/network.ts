export type NetworkName = 'local' | 'testnet' | 'devnet';

const NETWORK_ID: Record<Exclude<NetworkName, 'local'>, number> = { testnet: 1, devnet: 2 };
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function parseNetworkName(value: string | undefined): NetworkName {
  if (value === 'local' || value === 'testnet' || value === 'devnet') return value;
  throw new Error(`XRPL_NETWORK must be one of local|testnet|devnet (got ${JSON.stringify(value)}). Mainnet is not allowed.`);
}

/** Static guard: the URL must belong to the declared non-mainnet network. */
export function assertUrlMatchesNetwork(network: NetworkName, wsUrl: string): void {
  const host = new URL(wsUrl).hostname;
  const ok =
    network === 'local'
      ? LOCAL_HOSTS.has(host)
      : network === 'testnet'
        ? host.endsWith('.altnet.rippletest.net') || host === 'testnet.xrpl-labs.com'
        : host.endsWith('.devnet.rippletest.net');
  if (!ok) throw new Error(`XRPL_WS_URL ${wsUrl} does not belong to network '${network}'`);
}

/** Runtime guard: the connected server must report the expected network id. */
export function assertServerNetworkId(network: NetworkName, networkId: number | undefined): void {
  if (network === 'local') {
    if (networkId !== undefined && (networkId === 0 || networkId === 1 || networkId === 2)) {
      // Standalone servers omit network_id; a local server claiming a public id is misconfigured.
      throw new Error(`local XRPL server reports public network_id ${networkId}`);
    }
    return;
  }
  if (networkId !== NETWORK_ID[network]) {
    throw new Error(`expected ${network} (network_id ${NETWORK_ID[network]}), server reports ${networkId}`);
  }
}
