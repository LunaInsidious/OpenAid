import { useState } from 'react';
import { api, fmtAmount, usePoll } from '../api';
import { Card, ErrorLine, Help } from '../components';

export interface Disaster {
  id: string;
  name: string;
  occurred_at: string;
}

interface Programme {
  id: string;
  disaster_id: string;
  name: string;
  household_cap: string;
  opens_at: string;
  closes_at: string;
  open: boolean;
}

interface JmaArea {
  code: string;
  name: string;
  peakLevel: number;
}

interface ZoneRow {
  code: string;
  name: string;
  affected: boolean;
  jmaAreaCode: string;
  fieldReports: string;
  rainfall: string;
}

export interface FloodAlert {
  id: number;
  area_code: string;
  area_name: string;
  zone_codes: string[];
  level: number;
  kind_name: string;
  reported_at: string;
}

/** What the disaster form starts from when registered from JMA flood alerts (D-20). */
export interface DisasterDraft {
  name: string;
  occurredAt: string;
  zones: Record<string, string>; // zone code → JMA forecast area code
  alertIds: number[];
}

export function draftFromAlerts(alerts: FloodAlert[]): DisasterDraft {
  const first = alerts.reduce((a, b) => (a.reported_at < b.reported_at ? a : b));
  const zones: Record<string, string> = {};
  for (const a of alerts) for (const z of a.zone_codes) zones[z] = a.area_code;
  const d = new Date(first.reported_at);
  return {
    name: `${d.getFullYear()}年${d.getMonth() + 1}月 ${[...new Set(alerts.map((a) => a.area_name))].join('・')} 洪水`,
    occurredAt: LOCAL_ISO(d),
    zones,
    alertIds: alerts.map((a) => a.id),
  };
}

const LOCAL_ISO = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function NewDisaster({ orgId, draft, onCreated }: { orgId: string; draft?: DisasterDraft; onCreated: (id: string) => void }) {
  const cityZones = usePoll(() => api<{ code: string; name: string }[]>('/api/city/zones'), 600_000, []);
  const areas = usePoll(() => api<JmaArea[]>('/api/jma/areas'), 600_000, []);
  const [name, setName] = useState(draft?.name ?? '');
  const [occurredAt, setOccurredAt] = useState(() => draft?.occurredAt ?? LOCAL_ISO(new Date()));
  const [rows, setRows] = useState<Record<string, ZoneRow>>({});
  const fromDraft = (z: { code: string; name: string }): ZoneRow | undefined =>
    draft?.zones[z.code] ? { ...z, affected: true, jmaAreaCode: draft.zones[z.code]!, fieldReports: '', rainfall: '' } : undefined;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const row = (z: { code: string; name: string }): ZoneRow =>
    rows[z.code] ?? fromDraft(z) ?? { ...z, affected: false, jmaAreaCode: '', fieldReports: '', rainfall: '' };
  const update = (z: { code: string; name: string }, patch: Partial<ZoneRow>) => setRows({ ...rows, [z.code]: { ...row(z), ...patch } });
  const sources = (r: ZoneRow) => [r.jmaAreaCode, r.fieldReports, r.rainfall].filter(Boolean).length;
  const affected = (cityZones.data ?? []).map(row).filter((r) => r.affected);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const num = (v: string) => (v === '' ? undefined : Number(v));
      const r = await api<{ id: string }>('/api/disasters', {
        method: 'POST',
        org: orgId,
        body: {
          name,
          occurredAt: new Date(occurredAt).toISOString(),
          zones: affected.map((z) => ({
            code: z.code,
            jmaAreaCode: z.jmaAreaCode || undefined,
            fieldReportsPer100: num(z.fieldReports),
            rainfallMm24h: num(z.rainfall),
          })),
          alertIds: draft?.alertIds,
        },
      });
      onCreated(r.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="災害を登録">
      <div className="form-grid">
        <label>
          名前
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="2026年12月 南川 河川洪水" />
        </label>
        <label>
          発生日時
          <input type="datetime-local" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} />
          <small className="muted">気象庁の洪水予報はこの日時以降のものを取り込みます</small>
        </label>
      </div>
      <table className="zone-grid">
        <thead>
          <tr>
            <th>被災した地区</th>
            <th>
              連携する河川
              <Help>気象庁の指定河川洪水予報を取り込み、災害の発生から今までの最大警戒レベルを地区の被害評価に使います。</Help>
            </th>
            <th>被害の受付件数（件/100世帯）</th>
            <th>24時間雨量（mm）</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {(cityZones.data ?? []).map((z) => {
            const r = row(z);
            return (
              <tr key={z.code}>
                <td>
                  <label>
                    <input type="checkbox" checked={r.affected} onChange={(e) => update(z, { affected: e.target.checked })} /> {z.code} {z.name}
                  </label>
                </td>
                <td>
                  <select disabled={!r.affected} value={r.jmaAreaCode} onChange={(e) => update(z, { jmaAreaCode: e.target.value })}>
                    <option value="">なし</option>
                    {(areas.data ?? []).map((a) => (
                      <option key={a.code} value={a.code}>
                        {a.name}　最大レベル{a.peakLevel}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input disabled={!r.affected} inputMode="decimal" value={r.fieldReports} onChange={(e) => update(z, { fieldReports: e.target.value })} />
                </td>
                <td>
                  <input disabled={!r.affected} inputMode="decimal" value={r.rainfall} onChange={(e) => update(z, { rainfall: e.target.value })} />
                </td>
                <td className="small muted">
                  {r.affected && (sources(r) >= 2 ? '登録時に評価' : 'データ不足')}
                  {r.affected && sources(r) < 2 && <Help>被害スコアは 2 種類以上のデータで評価します。足りない地区は、データが揃うまで評価しません。</Help>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="toolbar">
        <button className="primary" disabled={busy || !name || affected.length === 0} onClick={submit}>
          {busy ? '登録中…' : '登録して被害を評価'}
        </button>
      </div>
      <ErrorLine error={error} />
    </Card>
  );
}

export function Programmes({ orgId, disaster }: { orgId: string; disaster: Disaster }) {
  const programmes = usePoll(() => api<Programme[]>('/api/programmes'), 10_000, []);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [pledged, setPledged] = useState<PledgeOutcome[] | null>(null);
  const donors = usePoll(() => api<{ id: string; name: string }[]>('/api/donors'), 30_000, []);
  const nameOf = (id: string) => donors.data?.find((d) => d.id === id)?.name ?? id;
  const mine = (programmes.data ?? []).filter((p) => p.disaster_id === disaster.id);
  return (
    <Card
      title={`支援プロジェクト（${mine.length}件）`}
      actions={
        <button aria-expanded={creating} onClick={() => setCreating(!creating)}>
          {creating ? '閉じる' : '支援プロジェクトを作成'}
        </button>
      }
    >
      {creating && (
        <NewProgramme
          orgId={orgId}
          disaster={disaster}
          onCreated={(pledges) => {
            setCreating(false);
            setPledged(pledges);
            void programmes.refresh();
          }}
        />
      )}
      {pledged && (
        <p className="small">
          {pledged.some((o) => o.joined)
            ? `自動参加した団体: ${pledged.filter((o) => o.joined).map((o) => nameOf(o.orgId)).join('、')}`
            : '自動参加を設定している団体はありませんでした。'}
          {pledged.some((o) => !o.joined) && (
            <span className="muted">
              {' '}
              参加できなかった団体: {pledged.filter((o) => !o.joined).map((o) => nameOf(o.orgId)).join('、')}
              <Help>設定した額が口座残高で足りないなどの理由で、自動では参加しませんでした。その団体は画面から手で参加できます。</Help>
            </span>
          )}
        </p>
      )}
      {mine.length === 0 ? (
        <p className="muted">まだありません</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>名前</th>
              <th>受付期間</th>
              <th className="num">1世帯の上限</th>
              <th>状態</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {mine.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>
                  {new Date(p.opens_at).toLocaleDateString('ja-JP')}〜{new Date(p.closes_at).toLocaleDateString('ja-JP')}
                </td>
                <td className="num">{fmtAmount(p.household_cap)}</td>
                <td>{p.open ? '受付中' : '受付終了'}</td>
                <td>
                  <button aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
                    {open === p.id ? '閉じる' : '世帯ごとの給付'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <Households programmeId={open} />}
    </Card>
  );
}

type PledgeOutcome = { orgId: string; joined: boolean; reason?: string };

function NewProgramme({ orgId, disaster, onCreated }: { orgId: string; disaster: Disaster; onCreated: (pledges: PledgeOutcome[]) => void }) {
  const [name, setName] = useState('');
  const [cap, setCap] = useState('');
  const [closesAt, setClosesAt] = useState(() => LOCAL_ISO(new Date(Date.now() + 90 * 86_400_000)).slice(0, 10));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ pledges: PledgeOutcome[] }>('/api/programmes', {
        method: 'POST',
        org: orgId,
        body: { disasterId: disaster.id, name, householdCap: cap, closesAt: new Date(`${closesAt}T23:59:59`).toISOString() },
      });
      onCreated(r.pledges);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="form">
      <div className="form-grid">
        <label>
          名前
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="生活再建支援" />
        </label>
        <label>
          1世帯の上限
          <input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="0.06" />
          <small className="muted">すべての支援団体の合計で、1世帯がこの額まで</small>
        </label>
        <label>
          受付の締め切り
          <input type="date" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} />
        </label>
      </div>
      <button className="primary" disabled={busy || !name || !cap} onClick={submit}>
        {busy ? '作成中…' : '作成して受付を開始'}
      </button>
      <p className="muted small">作成すると、支援団体のポータルに参加募集として表示されます。被災者が申請できるのは、支援団体が参加してからです。</p>
      <ErrorLine error={error} />
    </div>
  );
}

function Households({ programmeId }: { programmeId: string }) {
  const households = usePoll(
    () => api<{ household: string; committed: string; household_cap: string; disbursed: string }[]>(`/api/programmes/${programmeId}/households`),
    3000,
    [programmeId],
  );
  const rows = households.data ?? [];
  if (rows.length === 0) return <p className="muted">まだ申請はありません</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>
            世帯
            <Help>世帯ごとの仮名の ID です。運営にも世帯の住所や構成は渡りません。</Help>
          </th>
          <th className="num">割り当て済み</th>
          <th className="num">給付済み</th>
          <th className="num">上限</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((h) => (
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
  );
}

const LEVEL_NAME: Record<number, string> = { 3: '氾濫警戒情報', 4: '氾濫危険情報', 5: '氾濫発生情報' };

/** JMA 指定河川洪水予報 for the city's rivers, picked up automatically (D-20). */
export function FloodAlerts({ orgId, onRegister }: { orgId: string; onRegister: (alerts: FloodAlert[]) => void }) {
  const alerts = usePoll(() => api<FloodAlert[]>('/api/flood-alerts'), 10_000, []);
  const [error, setError] = useState<string | null>(null);
  const list = alerts.data ?? [];
  if (list.length === 0) return null;
  const dismiss = async (id: number) => {
    setError(null);
    try {
      await api(`/api/flood-alerts/${id}/dismiss`, { method: 'POST', org: orgId });
      await alerts.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <section className="panel alert-panel">
      <h2>
        気象庁の洪水予報
        <Help>気象庁の防災情報 XML を自動で取り込み、南川市の地区に関わる河川で警戒レベル3以上の洪水予報が出たときに表示します。災害を登録すると、地区と河川を入れた状態で登録画面が開きます。</Help>
      </h2>
      <ul className="rows static">
        {list.map((a) => (
          <li key={a.id}>
            <strong>
              {a.area_name} レベル{a.level}
              {LEVEL_NAME[a.level] ? `（${LEVEL_NAME[a.level]}）` : ''}
            </strong>{' '}
            <span className="muted small">
              {new Date(a.reported_at).toLocaleString('ja-JP')} 発表・関係する地区 {a.zone_codes.join('・')}
            </span>{' '}
            <button className="link" onClick={() => void dismiss(a.id)}>
              見送る
            </button>
          </li>
        ))}
      </ul>
      <button className="primary" onClick={() => onRegister(list)}>
        この情報で災害を登録
      </button>
      <ErrorLine error={error ?? alerts.error} />
    </section>
  );
}
