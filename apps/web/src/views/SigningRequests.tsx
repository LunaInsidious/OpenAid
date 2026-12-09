/**
 * The donor's signing requests (D-03). The platform cannot sign for the donor: each EscrowCreate and the
 * donor's trust line wait here until the donor signs with its own key, kept in this browser or in its agent.
 */
import { signPendingRequests, type PendingRequest } from '@openaid/xrpl/signing';
import { useEffect, useRef, useState } from 'react';
import { Client } from 'xrpl';
import { API_URL, api, fmtAmount, usePoll, type AppConfig } from '../api';
import { ErrorLine, Help } from '../components';
import { donorWallet, saveDonorKey } from '../donorKey';

const KIND_LABEL: Record<string, string> = { escrow_create: '給付の Escrow', donor_trust_set: '受け取りの設定' };
const DEFAULT_LIMIT = '10';

export function SigningRequests({ config, orgId, address }: { config: AppConfig; orgId: string; address: string }) {
  const headers = { 'x-demo-org': orgId };
  const requests = usePoll(() => api<PendingRequest[]>(`/api/donors/${orgId}/signing-requests`, { org: orgId }), 2000, [orgId]);
  const [wallet, setWallet] = useState(() => donorWallet(address));
  const [auto, setAuto] = useState(false);
  const [limit, setLimit] = useState(DEFAULT_LIMIT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seedInput, setSeedInput] = useState('');
  const running = useRef(false);
  const unit = config.token.displayName;
  const list = requests.data ?? [];

  const signAll = async () => {
    if (!wallet || running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    const client = new Client(config.wsUrl);
    try {
      await client.connect();
      await signPendingRequests({
        apiUrl: API_URL, orgId, wallet, client, headers,
        rules: { address: wallet.address, token: config.token, maxEscrowAmount: limit },
      });
      requests.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      await client.disconnect();
      running.current = false;
      setBusy(false);
    }
  };

  // Automatic signing while this page is open, under the donor's own limit: the same rules as the agent.
  useEffect(() => {
    if (auto && list.length > 0) void signAll();
  });

  const importKey = () => {
    try {
      const w = saveDonorKey(seedInput);
      if (w.address !== address) throw new Error('この鍵は団体の口座のものではありません');
      setWallet(w);
      setSeedInput('');
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="panel">
      <h3>
        署名待ち {list.length > 0 && <span className="badge tone-wait">{list.length} 件</span>}
        <Help>
          団体の口座から出るお金は、団体自身の鍵で署名しないと動きません。運営はこの団体の鍵を持っていません。給付が決まると、ここに署名の依頼が届きます。署名エージェントを動かしていれば自動で署名されます。
        </Help>
      </h3>
      {list.length === 0 ? (
        <p className="muted small">いまは署名待ちの取引はありません。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>種類</th>
              <th>宛先</th>
              <th className="num">金額</th>
              <th>受け取り期限</th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => {
              const amount = r.tx.Amount as { value: string } | undefined;
              return (
                <tr key={r.id}>
                  <td>{KIND_LABEL[r.kind] ?? r.kind}</td>
                  <td>{typeof r.tx.Destination === 'string' ? <code>{r.tx.Destination.slice(0, 10)}…</code> : '—'}</td>
                  <td className="num">{amount ? `${fmtAmount(amount.value)} ${unit}` : '—'}</td>
                  <td>{typeof r.tx.CancelAfter === 'number' ? new Date((r.tx.CancelAfter + 946684800) * 1000).toLocaleString('ja-JP') : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {wallet ? (
        <div className="sign-controls">
          <button className="primary" disabled={busy || list.length === 0} onClick={() => void signAll()}>
            {busy ? '署名中…' : 'このブラウザの鍵で署名する'}
          </button>
          <label className="inline-form">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> 自動で署名する
          </label>
          <label className="inline-form">
            1 件の上限
            <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" /> {unit}
            <Help>この額を超える Escrow、返還期限のない Escrow、{unit} 以外の取引には署名せず、辞退します。辞退した給付は取り消され、予算は戻ります。</Help>
          </label>
        </div>
      ) : (
        <div className="form-row">
          <p className="muted small">
            このブラウザには団体の鍵がありません。署名エージェントで署名するか、鍵（シード）をこのブラウザに読み込んでください。
            <Help>署名エージェントは、団体が自分のマシンで動かす小さなプログラムです。鍵はそのマシンから出ません。使い方は README の「支援団体の署名」を見てください。</Help>
          </p>
          <label>
            鍵
            <input type="password" value={seedInput} onChange={(e) => setSeedInput(e.target.value)} placeholder="s…" />
          </label>
          <button disabled={!seedInput.trim()} onClick={importKey}>
            読み込む
          </button>
        </div>
      )}
      <ErrorLine error={error ?? requests.error} />
    </section>
  );
}
