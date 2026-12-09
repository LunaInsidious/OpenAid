import { useState } from "react";
import { usePoll, type AppConfig } from "../api";
import { Card, ErrorLine, Help } from "../components";
import { HOUSE_DAMAGE, houseDamageLabel } from "../labels";

interface Household {
  id: string;
  zone_code: string;
  level: string | null;
  method: "zone" | "survey" | null;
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
  const list = usePoll(
    async () => {
      const res = await fetch(`${gov}/damage-certificates`);
      if (!res.ok) throw new Error(`模擬政府に接続できません（${res.status}）`);
      return (await res.json()) as { households: Household[] };
    },
    5000,
    [gov],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const set = async (target: string, level: string | null) => {
    setBusy(target);
    setError(null);
    try {
      const res = await fetch(`${gov}/damage-certificates/${target}`, {
        method: level ? "PUT" : "DELETE",
        headers: { "content-type": "application/json" },
        ...(level ? { body: JSON.stringify({ level }) } : {}),
      });
      if (!res.ok)
        throw new Error(
          ((await res.json()) as { error?: string }).error ??
            `HTTP ${res.status}`,
        );
      await list.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const households = list.data?.households ?? [];
  const zones = [...new Set(households.map((h) => h.zone_code))];
  return (
    <>
      <Card title="地区の一括判定">
        <p className="muted small">
          被害が地区全体で明らかなときは、地区の全世帯に同じ区分をまとめて出します。個別に調査した世帯は、その結果のままです。
          <Help>
            一軒ずつ調べる手間を、判断が難しい世帯だけに絞るためのものです。一括判定の根拠は、運営の画面の地区ごとの被害評価（気象庁の電文、衛星、浸水モデルなど）で確認できます。
          </Help>
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>地区</th>
                <th>世帯数</th>
                <th>一括判定</th>
              </tr>
            </thead>
            <tbody>
              {zones.map((z) => {
                const inZone = households.filter((h) => h.zone_code === z);
                const zoneLevel =
                  inZone.find((h) => h.method === "zone")?.level ?? "";
                return (
                  <tr key={z}>
                    <td>{z}</td>
                    <td>{inZone.length}</td>
                    <td>
                      <select
                        aria-label={`${z} の一括判定`}
                        value={zoneLevel}
                        disabled={busy !== null}
                        onChange={(e) =>
                          void set(`zones/${z}`, e.target.value || null)
                        }
                      >
                        <option value="">なし</option>
                        {Object.keys(HOUSE_DAMAGE).map((level) => (
                          <option key={level} value={level}>
                            {houseDamageLabel(level)}
                          </option>
                        ))}
                      </select>
                      {busy === `zones/${z}` && (
                        <span className="muted small"> 台帳に記録中…</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="世帯ごとの罹災証明">
        <p className="muted small">
          住宅を調査した結果を世帯ごとに登録します。登録すると、その世帯の住民の支援金口座あてに、区分だけを
          XRPL 台帳へ記録します。
          <Help>
            台帳に載るのは「全壊」などの区分だけで、氏名や住所は載りません。口座をまだ登録していない住民には、口座を登録したときに記録します。取り消すと台帳からも消します。
          </Help>
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>世帯</th>
                <th>地区</th>
                <th>住民</th>
                <th>罹災証明</th>
                <th>出し方</th>
                <th>
                  台帳に記録した口座
                  <Help>
                    この世帯の住民の支援金口座のうち、いまの区分を台帳に記録した数です。
                  </Help>
                </th>
              </tr>
            </thead>
            <tbody>
              {households.map((h) => (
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
                      value={h.level ?? ""}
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
                    {busy === h.id && (
                      <span className="muted small"> 台帳に記録中…</span>
                    )}
                  </td>
                  <td>
                    {h.method === "zone"
                      ? "地区の一括判定"
                      : h.method === "survey"
                        ? "個別の調査"
                        : "—"}
                  </td>
                  <td>{h.level ? h.wallets : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorLine error={error ?? list.error} />
      </Card>
    </>
  );
}
