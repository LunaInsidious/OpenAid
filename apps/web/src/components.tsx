import { useState, type ReactNode } from 'react';
import { api, fmtAmount } from './api';

import { FUNDER_STATE, RECIPIENT_STATE } from './labels';

export function StateBadge({ state, for: who = 'funder' }: { state: string; for?: 'recipient' | 'funder' }) {
  const s = (who === 'recipient' ? RECIPIENT_STATE : FUNDER_STATE)[state] ?? { label: state, tone: 'wait' };
  return <span className={`badge tone-${s.tone}`}>{s.label}</span>;
}

/** One bar split into parts that add up to a whole, with the legend under it. */
export function SplitBar({ parts, total }: { parts: { label: string; value: number; tone: string }[]; total: number }) {
  return (
    <div className="split">
      <div className="split-bar" role="img" aria-label={parts.map((p) => `${p.label} ${fmtAmount(p.value)}`).join('、')}>
        {parts.map((p) => (p.value > 0 ? <span key={p.label} className={`fill-${p.tone}`} style={{ width: `${(p.value / total) * 100}%` }} /> : null))}
      </div>
      <div className="split-legend">
        {parts.map((p) => (
          <span key={p.label}>
            <i className={`fill-${p.tone}`} />
            {p.label} <strong>{fmtAmount(p.value)}</strong>
          </span>
        ))}
      </div>
    </div>
  );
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
        {label ?? hash.slice(0, 10) + '…'}
      </button>
      {view && (
        <div className="modal-backdrop" onClick={() => setView(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <header className="card-head">
              <h2>XRPL 台帳の記録（検証済み）</h2>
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
  return <span className={s < 60 ? 'urgent' : undefined}>あと {s >= 60 ? `${Math.floor(s / 60)}分${s % 60}秒` : `${s}秒`}</span>;
}
