import { useCallback, useEffect, useRef, useState } from 'react';

const API = import.meta.env.VITE_API_URL as string | undefined;
if (!API) throw new Error('VITE_API_URL is not set (see .env.example)');
export const API_URL = API;

export interface AppConfig {
  network: string;
  wsUrl: string;
  token: { currency: string; issuer: string; displayName: string };
  operator: string;
  mockGovUrl: string;
  giftMemoType: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; token?: string; org?: string } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.org ? { 'x-demo-org': opts.org } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const data = (await res.json()) as T & { error?: string; errors?: string[] };
  if (!res.ok) throw new ApiError(res.status, [data.error, ...(data.errors ?? [])].filter(Boolean).join(': '));
  return data;
}

/** Fetch now and every `ms` while mounted. */
export function usePoll<T>(fn: () => Promise<T>, ms: number, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const refresh = useCallback(async () => {
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, ms);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, refresh };
}

export function fmtAmount(v: string | number): string {
  return Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 6 });
}
