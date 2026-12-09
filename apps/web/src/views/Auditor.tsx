import { useState } from 'react';
import { api, fmtAmount, usePoll } from '../api';
import { Card, StateBadge, TxHash } from '../components';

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
}

export function AuditorView() {
  const rows = usePoll(() => api<Allocation[]>('/api/audit/allocations'), 3000, []);
  const logs = usePoll(() => api<{ id: number; at: string; actor: string; action: string; subject: string | null; data: unknown }[]>('/api/audit/logs'), 3000, []);
  const [verified, setVerified] = useState<Record<string, Verify>>({});
  const [detail, setDetail] = useState<string | null>(null);

  const run = async (id: string) => {
    const r = await api<Verify>(`/api/audit/allocations/${id}/verify`);
    setVerified((v) => ({ ...v, [id]: r }));
  };
  const verifyAll = async () => {
    for (const a of rows.data ?? []) await run(a.id);
  };

  return (
    <>
      <Card title="全給付の追跡（ドナー → Escrow → 受給アドレス）" actions={<button className="primary" onClick={verifyAll}>全件をXRPL台帳と突合</button>}>
        <table>
          <thead>
            <tr>
              <th>ドナー</th>
              <th>受給者（仮名）</th>
              <th>金額</th>
              <th>状態（DB）</th>
              <th>根拠</th>
              <th>XRPL</th>
              <th>台帳との一致</th>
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
                    Policy v{a.policy_version} / 評価#{a.damage_assessment_id}{' '}
                    <button onClick={() => setDetail(detail === a.id ? null : a.id)}>詳細</button>
                    {detail === a.id && (
                      <div>
                        {a.decision.checks.map((c) => (
                          <div key={c.name}>
                            {c.passed ? '✓' : '✗'} {c.name} <span className="muted">({c.detail})</span>
                          </div>
                        ))}
                        {a.decision.breakdown.map((b) => (
                          <div key={b.label}>
                            {b.label}: {b.amount}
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
                    {v === undefined && <button onClick={() => run(a.id)}>突合</button>}
                    {v && (
                      <span className={v.consistent ? 'ok' : v.consistent === false ? 'error' : 'muted'} title={JSON.stringify(v, null, 2)}>
                        {v.consistent ? '✓ 一致' : v.consistent === false ? '✗ 不一致' : '確定待ち'}
                        <div className="muted small">Escrow {v.escrow.exists ? '存在' : 'なし'}</div>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <Card title="監査ログ（追記のみ・個人情報なし）">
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
      </Card>
    </>
  );
}
