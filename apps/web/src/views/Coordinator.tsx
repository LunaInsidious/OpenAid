import { useState } from 'react';
import { draftFromAlerts, FloodAlerts, NewDisaster, Programmes, type Disaster, type DisasterDraft } from './CoordinatorSetup';
import { api, fmtAmount, usePoll } from '../api';
import { Card, ErrorLine, Help } from '../components';
import { SEVERITY } from '../labels';

interface Zone {
  code: string;
  name: string;
  assessment_id: number | null;
  score: string | null;
  severity: string | null;
  confidence: string | null;
  model_version: string | null;
  assessed_at: string | null;
  assessment_count: number;
  explanation: {
    intercept: number;
    contributions: { source: string; feature: number; weight: number; contribution: number; describe: string }[];
    missing: string[];
  } | null;
}
interface Observation {
  id: number;
  zone_code: string;
  source: string;
  payload: Record<string, number>;
  provenance: string;
}

const SOURCE_LABEL: Record<string, string> = {
  jma_flood_forecast: '気象庁 洪水予報',
  river_gauge: '河川水位',
  rainfall: '降水量',
  sar_satellite: '衛星SAR',
  inundation_model: '浸水モデル',
  field_reports: '被害報告',
};

export function CoordinatorView({ orgId }: { orgId: string }) {
  const disasters = usePoll(() => api<Disaster[]>('/api/disasters'), 30_000, []);
  const [picked, setPicked] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [draft, setDraft] = useState<DisasterDraft | undefined>(undefined);
  const donors = usePoll(() => api<{ id: string; name: string }[]>('/api/donors'), 60_000, []);
  const list = disasters.data ?? [];
  const disaster = list.find((d) => d.id === picked) ?? list[0];
  return (
    <>
      <div className="toolbar">
        <label>
          災害{' '}
          <select value={disaster?.id ?? ''} onChange={(e) => setPicked(e.target.value)}>
            {list.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}　{new Date(d.occurred_at).toLocaleDateString('ja-JP')}
              </option>
            ))}
          </select>
        </label>
        <button
          aria-expanded={registering}
          onClick={() => {
            setDraft(undefined);
            setRegistering(!registering);
          }}
        >
          {registering ? '閉じる' : '災害を登録'}
        </button>
      </div>
      {!registering && (
        <FloodAlerts
          orgId={orgId}
          onRegister={(alerts) => {
            setDraft(draftFromAlerts(alerts));
            setRegistering(true);
          }}
        />
      )}
      {registering && (
        <NewDisaster
          key={draft?.alertIds.join(',') ?? 'blank'}
          orgId={orgId}
          draft={draft}
          onCreated={(id) => {
            setRegistering(false);
            setPicked(id);
            void disasters.refresh();
          }}
        />
      )}
      {disaster && <ZoneAssessments key={disaster.id} disaster={disaster} />}
      {disaster && <Programmes key={`p-${disaster.id}`} orgId={orgId} disaster={disaster} />}
      <Card title="支援団体ごとの資金">
        <DonorTotals donorIds={(donors.data ?? []).map((d) => d.id)} />
      </Card>
    </>
  );
}

function ZoneAssessments({ disaster }: { disaster: Disaster }) {
  const zones = usePoll(() => api<{ zones: Zone[]; observations: Observation[] }>(`/api/disasters/${disaster.id}/zones`), 5000, [disaster.id]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const reassess = async (code: string) => {
    setError(null);
    try {
      await api(`/api/disasters/${disaster.id}/zones/${code}/assess`, { method: 'POST' });
      void zones.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      <Card title={`${disaster.name}：地区ごとの被害評価`}>
        <p className="muted small">モデル fusion-logistic-v0・河川の洪水予報は気象庁の実データ</p>
        <table>
          <thead>
            <tr>
              <th>地区</th>
              <th>被害スコア</th>
              <th>
                信頼度
                <Help>データの揃い具合と、データ同士の一致度から出しています。</Help>
              </th>
              <th>
                データ別の寄与
                <Help>それぞれのデータが、被害スコアをどれだけ押し上げたかです。</Help>
              </th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {(zones.data?.zones ?? []).map((z) => (
              <tr key={z.code}>
                <td>
                  <strong>{z.code}</strong> {z.name}
                  <div className="muted small">評価 {z.assessment_count} 回目</div>
                </td>
                <td>
                  <div className="score">
                    <span className="score-num">{z.score ?? '未評価'}</span>
                    {z.severity && <span className={`badge tone-${SEVERITY[z.severity]?.tone ?? 'wait'}`}>{SEVERITY[z.severity]?.label ?? z.severity}</span>}
                  </div>
                  <div className="meter" aria-hidden>
                    <span style={{ width: `${Number(z.score ?? 0) * 100}%` }} />
                  </div>
                </td>
                <td className="num">{z.confidence}</td>
                <td className="small">
                  {z.explanation?.contributions.map((c) => (
                    <div key={c.source} className="bar-row" title={c.describe}>
                      <span className="bar-label">{SOURCE_LABEL[c.source] ?? c.source}</span>
                      <span className="bar" style={{ width: `${(c.contribution / 2.5) * 100}%` }} />
                      <span className="muted">{c.contribution}</span>
                    </div>
                  ))}
                  {!z.explanation && <div className="muted">データが2種類以上そろうと評価します</div>}
                  {z.explanation?.missing.length ? (
                    <div className="muted">データなし: {z.explanation.missing.map((m) => SOURCE_LABEL[m] ?? m).join(', ')}</div>
                  ) : null}
                </td>
                <td>
                  <button aria-expanded={open === z.code} onClick={() => setOpen(open === z.code ? null : z.code)}>
                    {open === z.code ? '根拠を閉じる' : '根拠を見る'}
                  </button>
                  <button onClick={() => reassess(z.code)} title="最新のデータでもう一度評価します。前の評価も履歴に残ります。">
                    再評価
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {open && (
          <table className="small">
            <thead>
              <tr>
                <th>#</th>
                <th>データ</th>
                <th>値</th>
                <th>出典</th>
              </tr>
            </thead>
            <tbody>
              {(zones.data?.observations ?? [])
                .filter((o) => o.zone_code === open)
                .map((o) => (
                  <tr key={o.id}>
                    <td>{o.id}</td>
                    <td>{SOURCE_LABEL[o.source] ?? o.source}</td>
                    <td>
                      <code>{JSON.stringify(o.payload)}</code>
                    </td>
                    <td className="muted">{o.provenance}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        <ErrorLine error={error} />
      </Card>
    </>
  );
}

function DonorTotals({ donorIds }: { donorIds: string[] }) {
  const data = usePoll(
    () =>
      Promise.all(
        donorIds.map((id) =>
          api<{ org: { name: string }; contributions: Record<string, string>[]; ledger: { balance: string; escrowedTotal: string } | null }>(`/api/donors/${id}`),
        ),
      ),
    3000,
    [donorIds.join(',')],
  );
  return (
    <table>
      <thead>
        <tr>
          <th>団体</th>
          <th>支援</th>
          <th>予算</th>
          <th>未割当</th>
          <th>拘束中</th>
          <th>給付済み</th>
          <th>返還済み</th>
          <th>XRPL 台帳：残高 / 拘束中</th>
        </tr>
      </thead>
      <tbody>
        {(data.data ?? []).map((d) =>
          d.contributions.map((c) => (
            <tr key={c.id}>
              <td>{d.org.name}</td>
              <td>{c.programme_name}</td>
              <td className="num">{fmtAmount(c.budget!)}</td>
              <td className="num">{fmtAmount(c.available!)}</td>
              <td className="num">{fmtAmount(Number(c.locked) + Number(c.unclaimed_expired))}</td>
              <td className="num">{fmtAmount(c.disbursed!)}</td>
              <td className="num">{fmtAmount(c.reverted!)}</td>
              <td className="num">
                {d.ledger ? `${fmtAmount(d.ledger.balance)} / ${fmtAmount(d.ledger.escrowedTotal)}` : '口座を準備中'}
              </td>
            </tr>
          )),
        )}
      </tbody>
    </table>
  );
}
