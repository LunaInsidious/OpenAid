import { useEffect, useState } from 'react';
import { api, fmtAmount, usePoll, type AppConfig } from '../api';
import { Card, ErrorLine, Stat, StateBadge, TxHash } from '../components';

interface DonorSummary {
  org: { id: string; name: string; xrpl_address: string };
  contributions: {
    id: string;
    programme_id: string;
    budget: string;
    available: string;
    reserved: string;
    locked: string;
    disbursed: string;
    reverted: string;
    unclaimed_expired: string;
    policy_version: number;
    policy: unknown;
  }[];
  ledger: { address: string; balance: string; escrowCount: number; escrowedTotal: string; untrackedCount: number; untrackedTotal: string };
}

interface Allocation {
  id: string;
  donor_org_id: string;
  beneficiary: string;
  amount: string;
  state: string;
  policy_version: number;
  destination: string;
  create_tx_hash: string | null;
  finish_tx_hash: string | null;
  cancel_tx_hash: string | null;
}

export function DonorView({ config }: { config: AppConfig }) {
  const donors = usePoll(() => api<{ id: string; name: string }[]>('/api/donors'), 60_000, []);
  const [orgId, setOrgId] = useState('org-city');
  const summary = usePoll(() => api<DonorSummary>(`/api/donors/${orgId}`), 2000, [orgId]);
  const allocations = usePoll(() => api<Allocation[]>('/api/audit/allocations'), 2000, []);
  const s = summary.data;
  const mine = (allocations.data ?? []).filter((a) => a.donor_org_id === orgId);

  return (
    <>
      <div className="subnav">
        ドナーとして操作:{' '}
        {(donors.data ?? []).map((d) => (
          <button key={d.id} className={d.id === orgId ? 'active' : ''} onClick={() => setOrgId(d.id)}>
            {d.name}
          </button>
        ))}
      </div>
      {s && (
        <>
          {s.contributions.map((c) => (
            <Card key={c.id} title={`${s.org.name} — 拠出枠 ${c.id}`}>
              <div className="stats">
                <Stat label="予算" value={fmtAmount(c.budget)} />
                <Stat label="未割当（再利用可）" value={fmtAmount(c.available)} hint="予算 − 有効な割当（返還済みは戻る）" />
                <Stat label="Escrow作成中" value={fmtAmount(c.reserved)} />
                <Stat label="拘束中" value={fmtAmount(c.locked)} />
                <Stat label="給付済み" value={fmtAmount(c.disbursed)} />
                <Stat label="期限切れ・返還待ち" value={fmtAmount(c.unclaimed_expired)} />
                <Stat label="返還済み" value={fmtAmount(c.reverted)} />
              </div>
            </Card>
          ))}
          <Card title="XRPL台帳上の実際の資金（検証済み台帳から直接取得）">
            <div className="stats">
              <Stat label={`ウォレット残高 (${config.token.displayName})`} value={fmtAmount(s.ledger.balance)} />
              <Stat label="Escrowで拘束中" value={`${fmtAmount(s.ledger.escrowedTotal)}（${s.ledger.escrowCount}件）`} />
              <Stat
                label="DB未対応のEscrow"
                value={s.ledger.untrackedCount ? `⚠ ${fmtAmount(s.ledger.untrackedTotal)}（${s.ledger.untrackedCount}件）` : '0'}
                hint="台帳上に存在するが、どの割当とも対応しないEscrow"
              />
            </div>
            <p className="muted small">
              ドナーアカウント <code>{s.ledger.address}</code>。拘束中の金額は台帳上のEscrowオブジェクトの合計であり、DBの集計（
              {fmtAmount(s.contributions.reduce((t, c) => t + Number(c.locked) + Number(c.unclaimed_expired) + Number(c.reserved), 0))}
              ）と一致すべき値です。
            </p>
          </Card>
          {s.contributions.map((c) => (
            <PolicyEditor key={`${c.id}-${c.policy_version}`} orgId={orgId} contributionId={c.id} version={c.policy_version} policy={c.policy} onSaved={summary.refresh} />
          ))}
        </>
      )}
      <Card title="このドナーの資金の行き先">
        <table>
          <thead>
            <tr>
              <th>受給者（仮名）</th>
              <th>受給アドレス</th>
              <th>金額</th>
              <th>状態</th>
              <th>Policy</th>
              <th>XRPL</th>
            </tr>
          </thead>
          <tbody>
            {mine.map((a) => (
              <tr key={a.id}>
                <td>
                  <code>{a.beneficiary}</code>
                </td>
                <td className="small">
                  <code>{a.destination}</code>
                </td>
                <td className="num">{fmtAmount(a.amount)}</td>
                <td>
                  <StateBadge state={a.state} />
                </td>
                <td>v{a.policy_version}</td>
                <td className="small">
                  <TxHash hash={a.create_tx_hash} label="拘束" />
                  <TxHash hash={a.finish_tx_hash} label="給付" />
                  <TxHash hash={a.cancel_tx_hash} label="返還" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <ErrorLine error={summary.error} />
    </>
  );
}

function PolicyEditor({ orgId, contributionId, version, policy, onSaved }: { orgId: string; contributionId: string; version: number; policy: unknown; onSaved: () => void }) {
  const [text, setText] = useState(() => JSON.stringify(policy, null, 2));
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => setText(JSON.stringify(policy, null, 2)), [policy]);
  const save = async () => {
    setError(null);
    setMsg(null);
    try {
      const parsed = JSON.parse(text) as unknown;
      const r = await api<{ version: number }>(`/api/contributions/${contributionId}/policy`, { method: 'PUT', org: orgId, body: parsed });
      setMsg(`v${r.version} を保存しました。既存の割当は決定時のバージョンを維持します。`);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Card title={`給付条件（Policy v${version}）`} actions={<button className="primary" onClick={save}>新バージョンとして保存</button>}>
      <textarea className="code" rows={14} value={text} onChange={(e) => setText(e.target.value)} />
      {msg && <p className="ok">{msg}</p>}
      <ErrorLine error={error} />
    </Card>
  );
}
