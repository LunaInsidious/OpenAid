import { useEffect, useState } from 'react';
import { Client, Wallet } from 'xrpl';
import { sign } from 'ripple-keypairs';
import { api, fmtAmount, usePoll, type AppConfig } from '../api';
import { Card, Deadline, ErrorLine, StateBadge, TxHash } from '../components';

const PROGRAMME = 'prog-flood-2026';
const SESSION_KEY = 'openaid.session';

interface Me {
  id: string;
  zone_code: string;
  attributes: { identity_verified: boolean; resident_zone: string; age_over_65: boolean; household_size: number };
  wallet_address: string | null;
  wallet_activated_at: string | null;
  credential_expires: string;
  trustLine: boolean;
}

const DEMO_RESIDENTS = [
  ['1001-0001', 'MK-01 河川沿い / 65歳以上 / 世帯H-1001'],
  ['1001-0002', 'MK-01 / 上と同一世帯'],
  ['1002-0001', 'MK-01 / 65歳未満'],
  ['1003-0001', 'MK-01 / 別世帯'],
  ['2001-0001', 'MK-02 低地'],
  ['3001-0001', 'MK-03 丘（軽微）'],
  ['9001-0001', '被災地域外'],
];

/** Dedicated aid wallet: generated and kept in this browser only. Prototype storage (localStorage). */
function walletKey(beneficiaryId: string) {
  return `openaid.wallet.${beneficiaryId}`;
}

export function BeneficiaryView({ config }: { config: AppConfig }) {
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem(SESSION_KEY));
  const logout = () => {
    sessionStorage.removeItem(SESSION_KEY);
    setToken(null);
  };
  if (!token) return <Login config={config} onToken={(t) => (sessionStorage.setItem(SESSION_KEY, t), setToken(t))} />;
  return <Dashboard config={config} token={token} onLogout={logout} />;
}

function Login({ config, onToken }: { config: AppConfig; onToken: (t: string) => void }) {
  const [residentNumber, setResidentNumber] = useState('1001-0001');
  const [pin, setPin] = useState('1234');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      // 1) Authenticate at the (mock) government and receive a signed credential.
      const res = await fetch(`${config.mockGovUrl}/credentials`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ residentNumber, pin, audience: 'openaid' }),
      });
      const body = (await res.json()) as { credential?: string; error?: string };
      if (!body.credential) throw new Error(`模擬政府: ${body.error}`);
      // 2) Present it to OpenAid, which verifies issuer signature, expiry and revocation.
      const s = await api<{ token: string }>('/api/beneficiary/session', { method: 'POST', body: { credential: body.credential } });
      onToken(s.token);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="① 本人確認（模擬政府ID）">
      <p className="muted">合成住民データです。実在の個人情報ではありません。PINは全員 1234。</p>
      <div className="form-row">
        <label>
          住民番号
          <select value={residentNumber} onChange={(e) => setResidentNumber(e.target.value)}>
            {DEMO_RESIDENTS.map(([n, d]) => (
              <option key={n} value={n}>
                {n} — {d}
              </option>
            ))}
          </select>
        </label>
        <label>
          PIN
          <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} />
        </label>
        <button className="primary" disabled={busy} onClick={submit}>
          模擬政府で認証して資格証明を提示
        </button>
      </div>
      <ErrorLine error={error} />
    </Card>
  );
}

function Dashboard({ config, token, onLogout }: { config: AppConfig; token: string; onLogout: () => void }) {
  const me = usePoll(() => api<Me>('/api/beneficiary/me', { token }), 2000, [token]);
  const sessionLost = me.error?.includes('session required') ?? false;
  useEffect(() => {
    if (sessionLost) onLogout();
  }, [sessionLost, onLogout]);
  if (!me.data) return <ErrorLine error={me.error} />;
  const m = me.data;
  return (
    <>
      <Card title="① 検証済み属性（資格証明から取得した最小限の情報）" actions={<button onClick={onLogout}>ログアウト</button>}>
        <div className="kv">
          <span>本人確認</span>
          <strong>{m.attributes.identity_verified ? '✓ 確認済み' : '未確認'}</strong>
          <span>居住Zone</span>
          <strong>{m.attributes.resident_zone}</strong>
          <span>65歳以上</span>
          <strong>{m.attributes.age_over_65 ? 'はい' : 'いいえ'}</strong>
          <span>世帯人数</span>
          <strong>{m.attributes.household_size}</strong>
          <span>受給者ID（仮名）</span>
          <code>{m.id.slice(0, 8)}</code>
        </div>
        <p className="muted">氏名・住所・生年月日はOpenAidに渡されていません。世帯はRPごとの仮名IDで識別されます。</p>
      </Card>
      <WalletCard config={config} token={token} me={m} onChange={me.refresh} />
      {m.trustLine && <Eligibility token={token} />}
      {m.trustLine && <Allocations config={config} token={token} />}
    </>
  );
}

function WalletCard({ config, token, me, onChange }: { config: AppConfig; token: string; me: Me; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stored = localStorage.getItem(walletKey(me.id));

  const createAndBind = async () => {
    setBusy(true);
    setError(null);
    try {
      const wallet = stored ? Wallet.fromSeed(stored) : Wallet.generate();
      localStorage.setItem(walletKey(me.id), wallet.seed!);
      const ch = await api<{ nonce: string; message: string }>('/api/beneficiary/wallet/challenge', { method: 'POST', token });
      const messageHex = Array.from(new TextEncoder().encode(ch.message), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      // Ownership proof: only the signature and public key leave the browser, never the key.
      const signature = sign(messageHex, wallet.privateKey);
      await api('/api/beneficiary/wallet', { method: 'POST', token, body: { address: wallet.address, publicKey: wallet.publicKey, signature, nonce: ch.nonce } });
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openTrustLine = async () => {
    if (!stored) return setError('このブラウザにウォレット鍵がありません');
    setBusy(true);
    setError(null);
    const client = new Client(config.wsUrl);
    try {
      await client.connect();
      const wallet = Wallet.fromSeed(stored);
      const r = await client.submitAndWait(
        { TransactionType: 'TrustSet', Account: wallet.address, LimitAmount: { currency: config.token.currency, issuer: config.token.issuer, value: '100000' } },
        { wallet },
      );
      const code = (r.result.meta as { TransactionResult: string }).TransactionResult;
      if (code !== 'tesSUCCESS') throw new Error(`TrustSet ${code}`);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      await client.disconnect();
      setBusy(false);
    }
  };

  return (
    <Card title="② 支援専用ウォレット">
      {!me.wallet_address && (
        <>
          <p>普段使いのウォレットとは別の、災害支援専用ウォレットをこのブラウザ内で生成し、署名で所有を証明します。</p>
          <button className="primary" disabled={busy} onClick={createAndBind}>
            専用ウォレットを生成して所有を証明
          </button>
        </>
      )}
      {me.wallet_address && (
        <div className="kv">
          <span>アドレス</span>
          <code>{me.wallet_address}</code>
          <span>所有証明</span>
          <strong>✓ 署名検証済み</strong>
          <span>有効化（準備金）</span>
          <strong>{me.wallet_activated_at ? '✓ 運営アカウントが準備金を送付' : '処理中…'}</strong>
          <span>{config.token.displayName} Trust Line</span>
          <strong>
            {me.trustLine ? (
              '✓ 設定済み'
            ) : me.wallet_activated_at ? (
              <button className="primary" disabled={busy} onClick={openTrustLine}>
                Trust Lineを設定（ブラウザで署名）
              </button>
            ) : (
              '—'
            )}
          </strong>
        </div>
      )}
      {me.wallet_address && !stored && <p className="error">このブラウザに鍵がありません（別ブラウザで作成された可能性）。</p>}
      <ErrorLine error={error} />
    </Card>
  );
}

interface Preview {
  damage: { assessmentId: number; score: number } | null;
  repeatHit: boolean;
  householdCap: string;
  contributions: {
    contributionId: string;
    donor: string;
    policyName: string;
    policyVersion: number;
    decision: { eligible: boolean; amount: string; checks: { name: string; passed: boolean; detail: string }[]; breakdown: { label: string; amount: string }[] };
  }[];
}

interface Outcome {
  contributionId: string;
  donor: string;
  status: string;
  amount: string;
}

function Eligibility({ token }: { token: string }) {
  const preview = usePoll(() => api<Preview>(`/api/beneficiary/eligibility/${PROGRAMME}`, { token }), 10_000, [token]);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const p = preview.data;
  const applyNow = async () => {
    setError(null);
    try {
      setOutcomes(await api<Outcome[]>(`/api/beneficiary/apply/${PROGRAMME}`, { method: 'POST', token }));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (!p) return <ErrorLine error={preview.error} />;
  return (
    <Card title="③ 受給資格（ドナーごとの給付条件）" actions={<button className="primary" onClick={applyNow}>申請する</button>}>
      <p>
        居住Zoneの被害スコア: <strong>{p.damage ? p.damage.score : '評価なし'}</strong>
        {p.repeatHit && <span className="tag">再被災</span>} ／ 世帯上限 {fmtAmount(p.householdCap)}
      </p>
      <table>
        <thead>
          <tr>
            <th>ドナー / 条件</th>
            <th>判定</th>
            <th>算定額</th>
            <th>根拠</th>
          </tr>
        </thead>
        <tbody>
          {p.contributions.map((c) => (
            <tr key={c.contributionId}>
              <td>
                {c.donor}
                <div className="muted">
                  {c.policyName} (v{c.policyVersion})
                </div>
              </td>
              <td>{c.decision.eligible ? '✓ 対象' : '対象外'}</td>
              <td className="num">{fmtAmount(c.decision.amount)}</td>
              <td className="small">
                {c.decision.checks.map((ch) => (
                  <div key={ch.name}>
                    {ch.passed ? '✓' : '✗'} {ch.name} <span className="muted">({ch.detail})</span>
                  </div>
                ))}
                {c.decision.breakdown.map((b) => (
                  <div key={b.label}>
                    + {b.label}: {b.amount}
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {outcomes && (
        <div className="outcomes">
          申請結果:{' '}
          {outcomes.map((o) => (
            <span key={o.contributionId} className="tag">
              {o.donor}: {o.status === 'allocated' ? `${fmtAmount(o.amount)} 割当` : o.status}
            </span>
          ))}
        </div>
      )}
      <ErrorLine error={error} />
    </Card>
  );
}

interface Allocation {
  id: string;
  donor: string;
  amount: string;
  state: string;
  claim_deadline: string;
  escrow_owner: string;
  create_tx_hash: string | null;
  finish_tx_hash: string | null;
  cancel_tx_hash: string | null;
  decision: { breakdown: { label: string; amount: string }[] };
}

function Allocations({ config, token }: { config: AppConfig; token: string }) {
  const list = usePoll(() => api<Allocation[]>('/api/beneficiary/allocations', { token }), 1500, [token]);
  const [error, setError] = useState<string | null>(null);
  const rows = list.data ?? [];
  const claimable = rows.filter((a) => a.state === 'locked');
  const received = rows.filter((a) => a.state === 'disbursed').reduce((s, a) => s + Number(a.amount), 0);
  const claimAll = async (allocationIds?: string[]) => {
    setError(null);
    try {
      await api('/api/beneficiary/claim', { method: 'POST', token, body: allocationIds ? { allocationIds } : {} });
      void list.refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Card
      title={`④ 支援金（受給済み ${fmtAmount(received)} ${config.token.displayName}）`}
      actions={
        <button className="primary" disabled={claimable.length === 0} onClick={() => claimAll()}>
          まとめて請求（{claimable.length}件）
        </button>
      }
    >
      <table>
        <thead>
          <tr>
            <th>ドナー（資金提供元）</th>
            <th>金額</th>
            <th>状態</th>
            <th>請求期限</th>
            <th>XRPL</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td>
                {a.donor}
                <div className="muted small">{a.escrow_owner}</div>
              </td>
              <td className="num">{fmtAmount(a.amount)}</td>
              <td>
                <StateBadge state={a.state} />
              </td>
              <td>
                {a.state === 'locked' ? (
                  <>
                    <Deadline at={a.claim_deadline} /> <button onClick={() => claimAll([a.id])}>請求</button>
                  </>
                ) : (
                  '—'
                )}
              </td>
              <td className="small">
                <TxHash hash={a.create_tx_hash} label="拘束" />
                <TxHash hash={a.finish_tx_hash} label="給付" />
                <TxHash hash={a.cancel_tx_hash} label="返還" />
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
                まだ割当はありません。③で申請してください。
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <ErrorLine error={error ?? list.error} />
    </Card>
  );
}
