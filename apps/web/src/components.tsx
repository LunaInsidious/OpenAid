import { useState, type ReactNode } from 'react';
import { api, fmtAmount } from './api';

import { FUNDER_STATE, RECIPIENT_STATE } from './labels';

export function StateBadge({ state, for: who = 'funder' }: { state: string; for?: 'recipient' | 'funder' }) {
  const s = (who === 'recipient' ? RECIPIENT_STATE : FUNDER_STATE)[state] ?? { label: state, tone: 'wait' };
  return <span className={`badge tone-${s.tone}`}>{s.label}</span>;
}

/** One bar split into parts that add up to a whole, with the legend under it. */
export function SplitBar({ parts, total }: { parts: { label: string; value: number; tone: string; help?: ReactNode }[]; total: number }) {
  return (
    <div className="split">
      <div className="split-bar" role="img" aria-label={parts.map((p) => `${p.label} ${fmtAmount(p.value)}`).join('、')}>
        {parts.map((p) => (p.value > 0 ? <span key={p.label} className={`fill-${p.tone}`} style={{ width: `${(p.value / total) * 100}%` }} /> : null))}
      </div>
      <div className="split-legend">
        {parts.map((p) => (
          <span key={p.label}>
            <i className={`fill-${p.tone}`} />
            {p.label}
            {p.help && <Help label={`${p.label}とは`}>{p.help}</Help>} <strong>{fmtAmount(p.value)}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Explanations of the money states shown in every split bar. */
export const MONEY_HELP = {
  locked: '被災者ごとの Escrow に入っていて、本人の受け取りを待っている額です。受け取り期限を過ぎると、団体の口座に戻ります。',
  returning: '受け取り期限を過ぎ、Escrow を取り消して団体の口座に戻している途中の額です。',
  available: 'まだ誰にも割り当てていない額です。返還された分もここに戻り、次の給付に使われます。',
};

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
              <h2>XRPL 台帳の記録</h2>
              <button onClick={() => setView(null)}>閉じる</button>
            </header>
            <p>
              <code>{view.hash}</code>
            </p>
            <p>
              結果: <strong>{view.result}</strong> / validated: {String(view.validated)} / ledger #{view.ledgerIndex}
              <Help>validated が true なら、ネットワークの合意で確定した記録です。あとから変わることはありません。</Help>
            </p>
            {view.decodedMemos.length > 0 && (
              <p>
                Memo: {view.decodedMemos.map((m, i) => <code key={i}>{`${m.type}: ${m.data}`}</code>)}
                <br />
                <span className="muted">Memo は読める形に変換して表示しています。公開台帳には割当 ID などの識別子だけで、氏名・住所・世帯情報は含まれません。</span>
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
  return <span className={s < 60 ? 'urgent' : undefined}>あと {remaining(s)}</span>;
}

function remaining(s: number): string {
  if (s >= 86_400) return `${Math.floor(s / 86_400)}日${Math.floor((s % 86_400) / 3600)}時間`;
  if (s >= 3600) return `${Math.floor(s / 3600)}時間${Math.floor((s % 3600) / 60)}分`;
  if (s >= 60) return `${Math.floor(s / 60)}分${s % 60}秒`;
  return `${s}秒`;
}

/** A duration in seconds in the largest unit that divides it: "7日", "2時間", "15分", "30秒". */
export function duration(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400}日`;
  if (seconds % 3600 === 0) return `${seconds / 3600}時間`;
  if (seconds % 60 === 0) return `${seconds / 60}分`;
  return `${seconds}秒`;
}

/**
 * Explanation behind a "?" next to a label, heading or number. Labels stay short names; anything that
 * explains them goes here (or, for an input, in a hint line under the field).
 */
export function Help({ children, label = '説明' }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="help">
      <button type="button" className="help-btn" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        ?
      </button>
      {open && (
        <span role="note" className="help-pop" onClick={() => setOpen(false)}>
          {children}
        </span>
      )}
    </span>
  );
}
