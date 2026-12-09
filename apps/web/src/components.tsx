import { useState, type ReactNode } from 'react';
import { api } from './api';

const STATE_LABEL: Record<string, string> = {
  reserved: '予約済み',
  locking: 'Escrow作成中',
  locked: '拘束中（請求可）',
  disbursing: '給付処理中',
  disbursed: '給付済み',
  failed: '失敗',
  expired: '期限切れ（返還待ち）',
  reverting: '返還処理中',
  reverted: 'ドナーへ返還済み',
};

export function StateBadge({ state }: { state: string }) {
  return <span className={`badge badge-${state}`}>{STATE_LABEL[state] ?? state}</span>;
}

export function Card({ title, children, actions }: { title: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h2>{title}</h2>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat" title={hint}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="error">{error}</p> : null;
}

interface TxView {
  hash: string;
  validated: boolean;
  ledgerIndex: number;
  result: string;
  tx: Record<string, unknown>;
  decodedMemos: { type: string | null; data: string | null }[];
}

/** A transaction hash that opens the raw validated transaction as stored on the ledger. */
export function TxHash({ hash, label }: { hash: string | null | undefined; label?: string }) {
  const [view, setView] = useState<TxView | null>(null);
  if (!hash) return <span className="muted">—</span>;
  return (
    <>
      <button className="txhash" onClick={async () => setView(await api<TxView>(`/api/xrpl/tx/${hash}`))} title={hash}>
        {label ? `${label} ` : ''}
        {hash.slice(0, 10)}…
      </button>
      {view && (
        <div className="modal-backdrop" onClick={() => setView(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <header className="card-head">
              <h2>XRPL Transaction（検証済み台帳から取得）</h2>
              <button onClick={() => setView(null)}>閉じる</button>
            </header>
            <p>
              <code>{view.hash}</code>
            </p>
            <p>
              結果: <strong>{view.result}</strong> / validated: {String(view.validated)} / ledger #{view.ledgerIndex}
            </p>
            {view.decodedMemos.length > 0 && (
              <p>
                Memo（デコード）: {view.decodedMemos.map((m, i) => <code key={i}>{`${m.type}: ${m.data}`}</code>)}
                <br />
                <span className="muted">公開台帳には割当IDのみ。氏名・住所・世帯情報は含まれません。</span>
              </p>
            )}
            <pre>{JSON.stringify(view.tx, null, 2)}</pre>
          </div>
        </div>
      )}
    </>
  );
}

export function Deadline({ at }: { at: string }) {
  const ms = new Date(at).getTime() - Date.now();
  if (ms <= 0) return <span className="muted">期限切れ</span>;
  const s = Math.floor(ms / 1000);
  return <span>{s >= 60 ? `${Math.floor(s / 60)}分${s % 60}秒` : `${s}秒`}</span>;
}
