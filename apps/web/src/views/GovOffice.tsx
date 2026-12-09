import { useState } from 'react';
import { usePoll, type AppConfig } from '../api';
import { Card, ErrorLine, Help } from '../components';
import { HOUSE_DAMAGE, houseDamageLabel } from '../labels';

interface Household {
  id: string;
  zone_code: string;
  level: string | null;
  issued_at: string | null;
  residents: { number: string; name: string }[];
  wallets: number;
}

/**
 * The municipality's back office for damage certificates (罹災証明), part of the Mock Government. Issuing one puts
 * the level on the residents' aid wallets as an XRPL credential; OpenAid only reads it from the ledger.
 */
export function GovOfficeView({ config }: { config: AppConfig }) {
  const gov = config.mockGovUrl;
  const list = usePoll(async () => {
    const res = await fetch(`${gov}/damage-certificates`);
    if (!res.ok) throw new Error(`模擬政府に接続できません（${res.status}）`);
    return (await res.json()) as { households: Household[] };
  }, 5000, [gov]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const set = async (householdId: string, level: string | null) => {
    setBusy(householdId);
    setError(null);
    try {
      const res = await fetch(`${gov}/damage-certificates/${householdId}`, {
        method: level ? 'PUT' : 'DELETE',
        headers: { 'content-type': 'application/json' },
        ...(level ? { body: JSON.stringify({ level }) } : {}),
      });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? `HTTP ${res.status}`);
      await list.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="罹災証明の発行">
      <p className="muted small">
        住宅の被害調査の結果を世帯ごとに登録します。登録すると、その世帯の住民の支援金口座あてに、区分だけを XRPL 台帳へ記録します。
        <Help>台帳に載るのは「全壊」などの区分だけで、氏名や住所は載りません。口座をまだ登録していない住民には、口座を登録したときに記録します。取り消すと台帳からも消します。</Help>
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>世帯</th>
              <th>地区</th>
              <th>住民</th>
              <th>罹災証明</th>
              <th>
                台帳に記録した口座
                <Help>この世帯の住民の支援金口座のうち、いまの区分を台帳に記録した数です。</Help>
              </th>
            </tr>
          </thead>
          <tbody>
            {(list.data?.households ?? []).map((h) => (
              <tr key={h.id}>
                <td>{h.id}</td>
                <td>{h.zone_code}</td>
                <td className="small">
                  {h.residents.map((r) => (
                    <div key={r.number}>
                      {r.name} <span className="muted">{r.number}</span>
                    </div>
                  ))}
                </td>
                <td>
                  <select
                    aria-label={`${h.id} の罹災証明`}
                    value={h.level ?? ''}
                    disabled={busy !== null}
                    onChange={(e) => void set(h.id, e.target.value || null)}
                  >
                    <option value="">未発行</option>
                    {Object.keys(HOUSE_DAMAGE).map((level) => (
                      <option key={level} value={level}>
                        {houseDamageLabel(level)}
                      </option>
                    ))}
                  </select>
                  {busy === h.id && <span className="muted small"> 台帳に記録中…</span>}
                </td>
                <td>{h.level ? h.wallets : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ErrorLine error={error ?? list.error} />
    </Card>
  );
}
