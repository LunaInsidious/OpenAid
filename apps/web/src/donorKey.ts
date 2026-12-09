/** A donor's key kept in this browser only (D-03). The platform never receives it. */
import { Wallet } from 'xrpl';

const keyName = (address: string) => `openaid.donorKey.${address}`;

export function donorWallet(address: string): Wallet | null {
  const seed = localStorage.getItem(keyName(address));
  return seed ? Wallet.fromSeed(seed) : null;
}

export function saveDonorKey(seed: string): Wallet {
  const wallet = Wallet.fromSeed(seed.trim());
  localStorage.setItem(keyName(wallet.address), wallet.seed!);
  return wallet;
}
