import { useState } from 'react';
import { api, fmtAmount, usePoll } from '../api';
import { Card, ErrorLine } from '../components';

const DISASTER = 'flood-2026';
const PROGRAMME = 'prog-flood-2026';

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
  explanation: { intercept: number; contributions: { source: string; feature: number; weight: number; contribution: number; describe: string }[]; missing: string[] } | null;
}
interface Observation {
  id: number;
  zone_code: string;
  source: string;
  payload: Record<string, number>;
  provenance: string;
}

const SOURCE_LABEL: Record<string, string> = {
  jma_flood_forecast: '気象庁 洪水予報（実データ）',
  river_gauge: '河川水位',
  rainfall: '降水量',
  sar_satellite: '衛星SAR',
  inundation_model: '浸水モデル',
  field_reports: '被害報告',
};

export function CoordinatorView() {
  const zones = usePoll(() => api<{ zones: Zone[]; observations: Observation[] }>(`/api/disasters/${DISASTER}/zones`), 5000, []);
  const donors = usePoll(() => api<{ id: string; name: string }[]>('/api/donors'), 60_000, []);
  const households = usePoll(() => api<{ household: string; committed: string; household_cap: string; disbursed: string }[]>(`/api/programmes/${PROGRAMME}/households`), 3000, []);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const reassess = async (code: string) => {
    setError(null);
    try {
      await api(`/api/disasters/${DISASTER}/zones/${code}/assess`, { method: 'POST' });
      void zones.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      <Card title="災害: 2026年 南川 河川洪水 — Zone別 被害評価（Damage Oracle）">
        <p className="muted small">
          複数の独立したデータソースを正規化し、固定重みのロジスティックモデルで統合（{zones.data?.zones[0]?.model_version}）。入力データは合成データです。
        </p>
        <table>
          <thead>
            <tr>
              <th>Zone</th>
              <th>スコア</th>
              <th>深刻度</th>
              <th>信頼度</th>
              <th>ソース別寄与</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {(zones.data?.zones ?? []).map((z) => (
              <tr key={z.code}>
                <td>
                  <strong>{z.code}</strong> {z.name}
                  <div className="muted small">評価 {z.assessment_count} 回 / #{z.assessment_id}</div>
                </td>
                <td className="num">{z.score ?? '—'}</td>
                <td>
                  <span className={`sev sev-${z.severity}`}>{z.severity}</span>
                </td>
                <td className="num">{z.confidence}</td>
                <td className="small">
                  {z.explanation?.contributions.map((c) => (
                    <div key={c.source} className="bar-row" title={c.describe}>
                      <span className="bar-label">{SOURCE_LABEL[c.source] ?? c.source}</span>
                      <span className="bar" style={{ width: `${c.contribution * 30}px` }} />
                      <span className="muted">{c.contribution}</span>
                    </div>
                  ))}
                  {z.explanation?.missing.length ? <div className="muted">欠損: {z.explanation.missing.map((m) => SOURCE_LABEL[m] ?? m).join(', ')}</div> : null}
                </td>
                <td>
                  <button onClick={() => setOpen(open === z.code ? null : z.code)}>入力データ</button>
                  <button onClick={() => reassess(z.code)}>再評価</button>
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
                <th>ソース</th>
                <th>観測値</th>
                <th>来歴</th>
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
      <Card title="支援プログラム: 南川洪水 生活再建支援 — ドナー別資金状態">
        <DonorTotals donorIds={(donors.data ?? []).map((d) => d.id)} />
      </Card>
      <Card title="世帯別の給付状況（世帯IDは仮名の先頭8文字）">
        <table>
          <thead>
            <tr>
              <th>世帯</th>
              <th>割当済み（上限に計上）</th>
              <th>給付済み</th>
              <th>世帯上限</th>
            </tr>
          </thead>
          <tbody>
            {(households.data ?? []).map((h) => (
              <tr key={h.household}>
                <td>
                  <code>{h.household}</code>
                </td>
                <td className="num">{fmtAmount(h.committed)}</td>
                <td className="num">{fmtAmount(h.disbursed)}</td>
                <td className="num">{fmtAmount(h.household_cap)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}

function DonorTotals({ donorIds }: { donorIds: string[] }) {
  const data = usePoll(
    () => Promise.all(donorIds.map((id) => api<{ org: { name: string }; contributions: Record<string, string>[]; ledger: { balance: string; escrowedTotal: string } }>(`/api/donors/${id}`))),
    3000,
    [donorIds.join(',')],
  );
  return (
    <table>
      <thead>
        <tr>
          <th>ドナー</th>
          <th>予算</th>
          <th>未割当</th>
          <th>拘束中</th>
          <th>給付済み</th>
          <th>返還済み</th>
          <th>台帳: 残高 / Escrow</th>
        </tr>
      </thead>
      <tbody>
        {(data.data ?? []).map((d) =>
          d.contributions.map((c) => (
            <tr key={c.id}>
              <td>{d.org.name}</td>
              <td className="num">{fmtAmount(c.budget!)}</td>
              <td className="num">{fmtAmount(c.available!)}</td>
              <td className="num">{fmtAmount(Number(c.locked) + Number(c.unclaimed_expired))}</td>
              <td className="num">{fmtAmount(c.disbursed!)}</td>
              <td className="num">{fmtAmount(c.reverted!)}</td>
              <td className="num">
                {fmtAmount(d.ledger.balance)} / {fmtAmount(d.ledger.escrowedTotal)}
              </td>
            </tr>
          )),
        )}
      </tbody>
    </table>
  );
}
