import { useState } from 'react';
import { api, fmtAmount, usePoll } from '../api';
import { Card, Help, StateBadge, TxHash } from '../components';
import { breakdownLabel, checkLabel } from '../labels';

interface Allocation {
  id: string;
  donor: string;
  beneficiary: string;
  amount: string;
  state: string;
  policy_version: number;
  damage_assessment_id: number;
  decision: { checks: { name: string; passed: boolean; detail: string }[]; breakdown: { label: string; amount: string }[] };
  destination: string;
  escrow_owner: string;
  escrow_sequence: number | null;
  create_tx_hash: string | null;
  finish_tx_hash: string | null;
  cancel_tx_hash: string | null;
}

interface Verify {
  consistent: boolean | null;
  dbState: string;
  escrow: { exists: boolean; amount?: string; destination?: string };
  txs: Record<string, { result: string; validated: boolean } | null>;
  decision: { ledgerDigest: string | null; dbDigest: string | null; matches: boolean };
}

export function AuditorView() {
  const rows = usePoll(() => api<Allocation[]>('/api/audit/allocations'), 3000, []);
  const logs = usePoll(() => api<{ id: number; at: string; actor: string; action: string; subject: string | null; data: unknown }[]>('/api/audit/logs'), 3000, []);
  const [verified, setVerified] = useState<Record<string, Verify>>({});
  const [detail, setDetail] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const run = async (id: string) => {
    const r = await api<Verify>(`/api/audit/allocations/${id}/verify`);
    setVerified((v) => ({ ...v, [id]: r }));
  };
  const verifyAll = async () => {
    setChecking(true);
    try {
      for (const a of rows.data ?? []) await run(a.id);
    } finally {
      setChecking(false);
    }
  };
  const results = Object.values(verified);
  const okCount = results.filter((v) => v.consistent).length;
  const badCount = results.filter((v) => v.consistent === false).length;
  const total = rows.data?.length ?? 0;

  return (
    <>
      <Card
        title={`給付一覧（${total}件）`}
        actions={
          <button className="primary" disabled={checking || total === 0} onClick={verifyAll}>
            {checking ? '照合中…' : '全件を台帳と照合'}
          </button>
        }
      >
        {results.length > 0 && (
          <p className={`audit-summary ${badCount ? 'warn' : 'ok'}`}>
            照合結果：{results.length}件中 {okCount}件一致{badCount ? `、${badCount}件不一致` : ''}
            {results.length - okCount - badCount > 0 && <span className="muted">、{results.length - okCount - badCount}件は処理中で未確定</span>}
          </p>
        )}
        <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>ドナー</th>
              <th>
                受給者
                <Help>受給者ごとの仮名の ID です。氏名や住民番号は、監査画面にも出しません。</Help>
              </th>
              <th>金額</th>
              <th>
                状態
                <Help>アプリの DB に記録した状態です。右の「台帳との一致」で、XRPL 台帳の Escrow と取引結果に照らして確かめます。</Help>
              </th>
              <th>給付の根拠</th>
              <th>台帳の記録</th>
              <th>
                台帳との一致
                <Help>Escrow の有無と取引結果に加えて、給付の根拠（被害判定・条件・金額の内訳）を照らします。根拠のハッシュは資金を拘束した取引の Memo に入っているので、あとで DB の根拠を書き換えると「改変あり」になります。</Help>
              </th>
            </tr>
          </thead>
          <tbody>
            {(rows.data ?? []).map((a) => {
              const v = verified[a.id];
              return (
                <tr key={a.id}>
                  <td>
                    {a.donor}
                    <div className="muted small">
                      Escrow {a.escrow_owner.slice(0, 8)}…#{a.escrow_sequence}
                    </div>
                  </td>
                  <td>
                    <code>{a.beneficiary}</code>
                    <div className="muted small">{a.destination.slice(0, 10)}…</div>
                  </td>
                  <td className="num">{fmtAmount(a.amount)}</td>
                  <td>
                    <StateBadge state={a.state} />
                  </td>
                  <td className="small">
                    条件 第{a.policy_version}版・被害評価 #{a.damage_assessment_id}{' '}
                    <button className="link" aria-expanded={detail === a.id} onClick={() => setDetail(detail === a.id ? null : a.id)}>
                      {detail === a.id ? '閉じる' : '判定を見る'}
                    </button>
                    {detail === a.id && (
                      <div>
                        {a.decision.checks.map((c) => (
                          <div key={c.name}>
                            {c.passed ? '✓' : '✗'} {checkLabel(c.name)} <span className="muted">({c.detail})</span>
                          </div>
                        ))}
                        {a.decision.breakdown.map((b) => (
                          <div key={b.label}>
                            {breakdownLabel(b.label)}: {b.amount}
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="small">
                    <TxHash hash={a.create_tx_hash} label="拘束" />
                    <TxHash hash={a.finish_tx_hash} label="給付" />
                    <TxHash hash={a.cancel_tx_hash} label="返還" />
                  </td>
                  <td>
                    {v === undefined && <button onClick={() => run(a.id)}>照合</button>}
                    {v && (
                      <span className={v.consistent ? 'ok' : v.consistent === false ? 'error' : 'muted'} title={JSON.stringify(v, null, 2)}>
                        {v.consistent ? '一致' : v.consistent === false ? '不一致' : '確定待ち'}
                        <div className="muted small">台帳の Escrow {v.escrow.exists ? 'あり' : 'なし'}</div>
                        {v.txs.create && (
                          <div className={v.decision.matches ? 'muted small' : 'error small'}>
                            判定の記録 {v.decision.matches ? '一致' : v.decision.ledgerDigest ? '改変あり' : '台帳になし'}
                          </div>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </Card>
      <details className="panel">
        <summary>操作ログ　最新 {logs.data?.length ?? 0} 件</summary>
        <p className="muted small">追記だけの記録で、あとから書き換えません。個人情報は含みません。</p>
        <div className="scroll">
        <table className="small">
          <tbody>
            {(logs.data ?? []).map((l) => (
              <tr key={l.id}>
                <td className="muted">{new Date(l.at).toLocaleTimeString('ja-JP')}</td>
                <td>{l.actor.slice(0, 20)}</td>
                <td>{l.action}</td>
                <td>
                  <code>{JSON.stringify(l.data)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </details>
    </>
  );
}
