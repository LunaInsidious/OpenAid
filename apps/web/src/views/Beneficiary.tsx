import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Client, Wallet } from 'xrpl';
import { sign } from 'ripple-keypairs';
import { credentialRequestMessage } from '@openaid/xrpl/signing';
import { api, fmtAmount, usePoll, type AppConfig } from '../api';
import { Deadline, ErrorLine, Help, TxHash } from '../components';
import { applyLabel, breakdownLabel, checkLabel, houseDamageLabel, RECIPIENT_STATE } from '../labels';

const SESSION_KEY = 'openaid.session';
// The government's identity credential, kept for this browser session to ask the government for the on-ledger
// eligibility credential once the aid wallet exists (D-16).
const GOV_CREDENTIAL_KEY = 'openaid.govCredential';

interface Me {
  id: string;
  zone_code: string;
  attributes: { identity_verified: boolean; resident_zone: string; age_over_65: boolean; household_size: number };
  wallet_address: string | null;
  wallet_activated_at: string | null;
  /** The government's eligibility credential for the aid wallet is on the ledger. */
  eligibilityCredential: boolean;
  /** The household's damage certificate (罹災証明) on the aid wallet, most severe level, or null. */
  houseDamage: string | null;
  credential_expires: string;
  trustLine: boolean;
}

interface Programme {
  id: string;
  name: string;
  disaster_name: string;
  household_cap: string;
  opens_at: string;
  closes_at: string;
}

interface Allocation {
  id: string;
  programme_id: string;
  contribution_id: string;
  donor: string;
  amount: string;
  state: string;
  claim_deadline: string;
  created_at: string;
  updated_at: string;
  create_tx_hash: string | null;
  finish_tx_hash: string | null;
  cancel_tx_hash: string | null;
  decision: { checks: { name: string; passed: boolean }[]; breakdown: { label: string; amount: string }[] };
}

interface Preview {
  damage: { assessmentId: number; score: number } | null;
  repeatHit: boolean;
  houseDamage: string | null;
  householdCap: string;
  contributions: {
    contributionId: string;
    donor: string;
    policyName: string;
    policyVersion: number;
    decision: {
      eligible: boolean;
      amount: string;
      checks: { name: string; passed: boolean; detail: string }[];
      breakdown: { label: string; amount: string }[];
    };
  }[];
}

const DEMO_RESIDENTS = [
  ['1001-0001', '河川沿い・65歳以上'],
  ['1001-0002', '河川沿い・1001-0001 と同じ世帯'],
  ['1002-0001', '河川沿い・65歳未満'],
  ['1003-0001', '河川沿い・別の世帯'],
  ['2001-0001', '低地'],
  ['3001-0001', '丘'],
  ['9001-0001', '被災地域の外'],
];

const walletKey = (beneficiaryId: string) => `openaid.wallet.${beneficiaryId}`;
const date = (s: string) => new Date(s).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' });
const dateTime = (s: string) => new Date(s).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Screens live in the URL hash so the browser's back button works. */
function useRoute(): string[] {
  const read = () => (window.location.hash.slice(1) || '/home').split('/').filter(Boolean);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
const go = (path: string) => (window.location.hash = path);

export function BeneficiaryView({ config }: { config: AppConfig }) {
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem(SESSION_KEY));
  const logout = () => {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(GOV_CREDENTIAL_KEY);
    window.location.hash = '';
    setToken(null);
  };
  if (!token) return <Login config={config} onToken={(t) => (sessionStorage.setItem(SESSION_KEY, t), setToken(t))} />;
  return <Signed config={config} token={token} onLogout={logout} />;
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
      if (!body.credential) throw new Error(`住民番号または PIN が違います（${body.error}）`);
      // 2) Present it to OpenAid, which verifies issuer signature, expiry and revocation.
      const s = await api<{ token: string }>('/api/beneficiary/session', { method: 'POST', body: { credential: body.credential } });
      sessionStorage.setItem(GOV_CREDENTIAL_KEY, body.credential);
      onToken(s.token);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen title="南川市 災害支援金">
      <div className="sheet">
        <label>
          住民番号
          <select id="resident" value={residentNumber} onChange={(e) => setResidentNumber(e.target.value)}>
            {DEMO_RESIDENTS.map(([n, d]) => (
              <option key={n} value={n}>
                {n}　{d}
              </option>
            ))}
          </select>
        </label>
        <label>
          PIN
          <input
            id="pin"
            type="password"
            inputMode="numeric"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
          />
        </label>
        <button className="primary block" disabled={busy} onClick={submit}>
          {busy ? '確認中…' : 'ログイン'}
        </button>
        <ErrorLine error={error} />
      </div>
      <p className="fine">
        南川市の模擬の住民 ID で本人確認します。このアプリに渡るのは、住んでいる地区・年齢区分・世帯人数だけです。デモ用の住民の PIN はすべて 1234 です。
      </p>
    </Screen>
  );
}

function Signed({ config, token, onLogout }: { config: AppConfig; token: string; onLogout: () => void }) {
  const me = usePoll(() => api<Me>('/api/beneficiary/me', { token }), 3000, [token]);
  const allocations = usePoll(() => api<Allocation[]>('/api/beneficiary/allocations', { token }), 2000, [token]);
  const programmes = usePoll(() => api<Programme[]>('/api/programmes'), 60_000, []);
  const route = useRoute();
  const sessionLost = me.error?.includes('session required') ?? false;
  useEffect(() => {
    if (sessionLost) onLogout();
  }, [sessionLost, onLogout]);
  if (!me.data) return <ErrorLine error={me.error} />;
  const m = me.data;
  if (!m.trustLine || !m.eligibilityCredential) return <WalletSetup config={config} token={token} me={m} onChange={me.refresh} onLogout={onLogout} />;

  const rows = allocations.data ?? [];
  const progs = programmes.data ?? [];
  const refresh = () => void allocations.refresh();
  const [tab, id] = route;
  let body: ReactNode;
  if (tab === 'apply' && id)
    body = <ProgrammeDetail config={config} token={token} programme={progs.find((p) => p.id === id)} rows={rows} onApplied={refresh} />;
  else if (tab === 'apply') body = <ProgrammeList token={token} programmes={progs} rows={rows} />;
  else if (tab === 'history' && id)
    body = <PaymentDetail config={config} token={token} a={rows.find((a) => a.id === id)} programmes={progs} onClaimed={refresh} />;
  else if (tab === 'history') body = <History config={config} rows={rows} programmes={progs} />;
  else if (tab === 'wallet') body = <WalletScreen config={config} me={m} rows={rows} />;
  else if (tab === 'me') body = <MyPage me={m} onLogout={onLogout} />;
  else body = <Home config={config} token={token} rows={rows} programmes={progs} onClaimed={refresh} />;
  return (
    <>
      {body}
      <TabBar current={tab ?? 'home'} badge={rows.filter((a) => a.state === 'locked').length} />
    </>
  );
}

function Screen({ title, back, children }: { title: string; back?: string; children: ReactNode }) {
  return (
    <section className="screen">
      <header className="appbar">
        {back && (
          <button className="back" onClick={() => go(back)} aria-label="戻る">
            ‹
          </button>
        )}
        <h1>{title}</h1>
      </header>
      {children}
    </section>
  );
}

function TabBar({ current, badge }: { current: string; badge: number }) {
  const tabs = [
    ['home', 'ホーム'],
    ['apply', '申請'],
    ['history', '受け取り'],
    ['wallet', '口座'],
    ['me', 'マイページ'],
  ];
  return (
    <nav className="tabbar">
      {tabs.map(([t, label]) => (
        <a key={t} href={`#/${t}`} className={current === t ? 'on' : ''}>
          {label}
          {t === 'history' && badge > 0 && <span className="dot">{badge}</span>}
        </a>
      ))}
    </nav>
  );
}

function Home({
  config,
  token,
  rows,
  programmes,
  onClaimed,
}: {
  config: AppConfig;
  token: string;
  rows: Allocation[];
  programmes: Programme[];
  onClaimed: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const waiting = rows.filter((a) => a.state === 'locked').sort((a, b) => a.claim_deadline.localeCompare(b.claim_deadline));
  const received = rows.filter((a) => a.state === 'disbursed').reduce((s, a) => s + Number(a.amount), 0);
  const appliedProgrammes = new Set(rows.map((a) => a.programme_id));
  const open = programmes.filter((p) => !appliedProgrammes.has(p.id) && new Date(p.closes_at) > new Date());
  const unit = config.token.displayName;
  const claimAll = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/beneficiary/claim', { method: 'POST', token, body: {} });
      onClaimed();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen title="ホーム">
      {waiting.length > 0 ? (
        <div className="hero">
          <div className="hero-label">受け取り待ち</div>
          <div className="hero-amount">
            {fmtAmount(waiting.reduce((s, a) => s + Number(a.amount), 0))} <small>{unit}</small>
          </div>
          <div className="hero-sub">
            {waiting.length}件・いちばん早い期限 <Deadline at={waiting[0]!.claim_deadline} />
          </div>
          <button className="primary block" disabled={busy} onClick={claimAll}>
            {busy ? '手続き中…' : 'まとめて受け取る'}
          </button>
          <ErrorLine error={error} />
        </div>
      ) : (
        <div className="hero quiet">
          <div className="hero-label">これまでに受け取った額</div>
          <div className="hero-amount">
            {fmtAmount(received)} <small>{unit}</small>
          </div>
        </div>
      )}
      {open.length > 0 && (
        <>
          <h2 className="section">申請を受け付けている支援</h2>
          <ul className="rows">
            {open.map((p) => (
              <li key={p.id}>
                <a href={`#/apply/${p.id}`}>
                  <span>
                    <strong>{p.name}</strong>
                    <small>{date(p.closes_at)}まで</small>
                  </span>
                  <span className="chev">›</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2 className="section">最近の動き</h2>
      {rows.length === 0 ? (
        <p className="empty">まだありません</p>
      ) : (
        <ul className="rows">
          {[...rows]
            .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
            .slice(0, 4)
            .map((a) => (
              <PaymentRow key={a.id} a={a} programmes={programmes} />
            ))}
        </ul>
      )}
    </Screen>
  );
}

function PaymentRow({ a, programmes }: { a: Allocation; programmes: Programme[] }) {
  const s = RECIPIENT_STATE[a.state] ?? { label: a.state, tone: 'wait' };
  return (
    <li>
      <a href={`#/history/${a.id}`}>
        <span>
          <strong>{a.donor}</strong>
          <small>{programmes.find((p) => p.id === a.programme_id)?.name}</small>
          <small className={`st-${s.tone}`}>
            {s.label}・{dateTime(a.updated_at)}
          </small>
        </span>
        <span className="amt">{fmtAmount(a.amount)}</span>
        <span className="chev">›</span>
      </a>
    </li>
  );
}

function ProgrammeList({ token, programmes, rows }: { token: string; programmes: Programme[]; rows: Allocation[] }) {
  return (
    <Screen title="申請">
      <ul className="rows">
        {programmes.map((p) => (
          <ProgrammeRow key={p.id} token={token} p={p} mine={rows.filter((a) => a.programme_id === p.id)} />
        ))}
      </ul>
      {programmes.length === 0 && <p className="empty">受け付けている支援はありません</p>}
    </Screen>
  );
}

function ProgrammeRow({ token, p, mine }: { token: string; p: Programme; mine: Allocation[] }) {
  const preview = usePoll(() => api<Preview>(`/api/beneficiary/eligibility/${p.id}`, { token }), 30_000, [token, p.id]);
  const eligible = preview.data?.contributions.filter((c) => c.decision.eligible).length ?? 0;
  const more = preview.data ? notYetApplied(preview.data, mine).length : 0;
  const status = mine.length > 0
    ? more > 0
      ? '追加で申請できます'
      : '申請済み'
    : !preview.data
      ? '確認中'
      : preview.data.contributions.length === 0
        ? '準備中'
        : eligible > 0
          ? '申請できます'
          : '対象外';
  return (
    <li>
      <a href={`#/apply/${p.id}`}>
        <span>
          <strong>{p.name}</strong>
          <small>
            {p.disaster_name}・{date(p.closes_at)}まで
          </small>
        </span>
        <span className={`pill-text ${status.endsWith('申請できます') ? 'st-go' : ''}`}>{status}</span>
        <span className="chev">›</span>
      </a>
    </li>
  );
}

function ProgrammeDetail({
  config,
  token,
  programme: p,
  rows,
  onApplied,
}: {
  config: AppConfig;
  token: string;
  programme: Programme | undefined;
  rows: Allocation[];
  onApplied: () => void;
}) {
  const preview = usePoll(() => api<Preview>(`/api/beneficiary/eligibility/${p?.id}`, { token }), 30_000, [token, p?.id]);
  const [outcomes, setOutcomes] = useState<{ contributionId: string; donor: string; status: string; amount: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!p)
    return (
      <Screen title="支援" back="/apply">
        <p className="empty">見つかりません</p>
      </Screen>
    );
  const mine = rows.filter((a) => a.programme_id === p.id);
  const pv = preview.data;
  const unit = config.token.displayName;
  const eligible = pv ? notYetApplied(pv, mine) : [];
  const total = eligible.reduce((s, c) => s + Number(c.decision.amount), 0);
  const cap = Number(p.household_cap);
  const capLeft = Math.max(0, cap - mine.filter((a) => !['failed', 'reverted'].includes(a.state)).reduce((s, a) => s + Number(a.amount), 0));
  const waitsForCertificate = (pv?.contributions ?? []).some(
    (c) => !c.decision.eligible && c.decision.checks.every((ch) => ch.passed || ch.name === 'house_damage_certified'),
  );
  const applyNow = async () => {
    setBusy(true);
    setError(null);
    try {
      setOutcomes(await api(`/api/beneficiary/apply/${p.id}`, { method: 'POST', token }));
      onApplied();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen title={p.name} back="/apply">
      <dl className="facts">
        <dt>対象の災害</dt>
        <dd>{p.disaster_name}</dd>
        <dt>受付期間</dt>
        <dd>
          {date(p.opens_at)}〜{date(p.closes_at)}
        </dd>
        <dt>1世帯の上限</dt>
        <dd>
          {fmtAmount(cap)} {unit}
        </dd>
        {pv?.damage && (
          <>
            <dt>お住まいの地区の被害</dt>
            <dd>
              スコア {pv.damage.score}
              {pv.repeatHit && '・過去にも被災'}
            </dd>
          </>
        )}
        {pv && (
          <>
            <dt>
              罹災証明
              <Help>市が住宅の被害を調べて出す証明です。出ると、市があなたの口座あてに台帳へ記録し、それを条件にした支援を申請できるようになります。</Help>
            </dt>
            <dd>{pv.houseDamage ? houseDamageLabel(pv.houseDamage) : 'まだ出ていません'}</dd>
          </>
        )}
      </dl>
      <h2 className="section">支援する団体ごとの判定</h2>
      <ul className="rows static">
        {(pv?.contributions ?? []).map((c) => (
          <li key={c.contributionId}>
            <div className="judge">
              <div className="judge-head">
                <strong>{c.donor}</strong>
                <span className={c.decision.eligible ? 'amt' : 'muted'}>{c.decision.eligible ? fmtAmount(c.decision.amount) : '対象外'}</span>
              </div>
              <small className="muted">{c.policyName}</small>
              <div className="judge-lines">
                {c.decision.eligible
                  ? c.decision.breakdown.map((b) => (
                      <span key={b.label}>
                        {breakdownLabel(b.label)} {fmtAmount(b.amount)}
                      </span>
                    ))
                  : c.decision.checks.filter((ch) => !ch.passed).map((ch) => <span key={ch.name}>満たしていない条件：{checkLabel(ch.name)}</span>)}
              </div>
            </div>
          </li>
        ))}
      </ul>
      {eligible.length > 0 && capLeft > 0 ? (
        <div className="sheet">
          {mine.length > 0 && <p>申請済みの {mine.length} 件に加えて、受け取れる支援があります。</p>}
          <div className="sum-line">
            <span>{mine.length > 0 ? '追加で受け取れる見込み' : '受け取れる見込み'}</span>
            <strong>
              {fmtAmount(Math.min(total, capLeft))} {unit}
            </strong>
          </div>
          {total > capLeft && (
            <p className="fine">
              合計 {fmtAmount(total)} のうち、1世帯の上限の残り {fmtAmount(capLeft)} までになります。
            </p>
          )}
          <button className="primary block" disabled={busy} onClick={applyNow}>
            {busy ? '申請中…' : mine.length > 0 ? '追加で申請する' : '申請する'}
          </button>
        </div>
      ) : mine.length > 0 ? (
        <div className="sheet">
          <p>申請済みです（{mine.length}件）。</p>
          <a className="button block" href="#/history">
            受け取り状況を見る
          </a>
        </div>
      ) : (
        pv && !waitsForCertificate && <p className="empty">今回は対象になりません。判定に心当たりがない場合は、南川市 災害対策本部の窓口にお問い合わせください。</p>
      )}
      {waitsForCertificate && <p className="fine">罹災証明が出ると、受け取れる支援が増えます。証明が出たら、この画面から追加で申請できます。</p>}
      {outcomes && (
        <ul className="fine">
          {outcomes.map((o) => (
            <li key={o.contributionId}>
              {o.donor}：{applyLabel(o.status)}
            </li>
          ))}
        </ul>
      )}
      <ErrorLine error={error ?? preview.error} />
    </Screen>
  );
}

/** Contributions the resident qualifies for now and has not received an allocation from (e.g. after a damage certificate). */
function notYetApplied(pv: Preview, mine: Allocation[]) {
  const live = new Set(mine.filter((a) => a.state !== 'failed').map((a) => a.contribution_id));
  return pv.contributions.filter((c) => c.decision.eligible && !live.has(c.contributionId));
}

function History({ config, rows, programmes }: { config: AppConfig; rows: Allocation[]; programmes: Programme[] }) {
  const groups: [string, Allocation[]][] = [
    ['受け取り待ち', rows.filter((a) => ['reserved', 'locking', 'locked', 'disbursing'].includes(a.state))],
    ['受け取り済み', rows.filter((a) => a.state === 'disbursed')],
    ['期限切れ', rows.filter((a) => ['expired', 'reverting', 'reverted', 'failed'].includes(a.state))],
  ];
  const received = groups[1]![1].reduce((s, a) => s + Number(a.amount), 0);
  return (
    <Screen title="受け取り">
      <div className="hero quiet">
        <div className="hero-label">受け取った合計</div>
        <div className="hero-amount">
          {fmtAmount(received)} <small>{config.token.displayName}</small>
        </div>
      </div>
      {rows.length === 0 && <p className="empty">まだありません。「申請」から申請できます。</p>}
      {groups.map(([title, list]) =>
        list.length ? (
          <div key={title}>
            <h2 className="section">{title}</h2>
            <ul className="rows">
              {list.map((a) => (
                <PaymentRow key={a.id} a={a} programmes={programmes} />
              ))}
            </ul>
          </div>
        ) : null,
      )}
    </Screen>
  );
}

function PaymentDetail({
  config,
  token,
  a,
  programmes,
  onClaimed,
}: {
  config: AppConfig;
  token: string;
  a: Allocation | undefined;
  programmes: Programme[];
  onClaimed: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!a)
    return (
      <Screen title="明細" back="/history">
        <p className="empty">見つかりません</p>
      </Screen>
    );
  const s = RECIPIENT_STATE[a.state] ?? { label: a.state, tone: 'wait' };
  const claim = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/beneficiary/claim', { method: 'POST', token, body: { allocationIds: [a.id] } });
      onClaimed();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const steps: [string, string | null, string | null][] = [
    ['支援金が確保されました', a.created_at, a.create_tx_hash],
    ...(a.finish_tx_hash ? [['口座に入金されました', a.updated_at, a.finish_tx_hash] as [string, string, string]] : []),
    ...(a.cancel_tx_hash ? [['期限切れのため、支援団体に返されました', a.updated_at, a.cancel_tx_hash] as [string, string, string]] : []),
  ];
  return (
    <Screen title="明細" back="/history">
      <div className="hero quiet">
        <div className="hero-label">{a.donor}</div>
        <div className="hero-amount">
          {fmtAmount(a.amount)} <small>{config.token.displayName}</small>
        </div>
        <div className={`hero-sub st-${s.tone}`}>{s.label}</div>
        {a.state === 'locked' && (
          <>
            <div className="hero-sub">
              受け取り期限 {dateTime(a.claim_deadline)}・<Deadline at={a.claim_deadline} />
            </div>
            <button className="primary block" disabled={busy} onClick={claim}>
              {busy ? '手続き中…' : '受け取る'}
            </button>
          </>
        )}
        <ErrorLine error={error} />
      </div>
      <dl className="facts">
        <dt>支援</dt>
        <dd>{programmes.find((p) => p.id === a.programme_id)?.name ?? a.programme_id}</dd>
        <dt>内訳</dt>
        <dd>
          {a.decision.breakdown.map((b) => (
            <div key={b.label}>
              {breakdownLabel(b.label)} {fmtAmount(b.amount)}
            </div>
          ))}
        </dd>
      </dl>
      <h2 className="section">経過</h2>
      <ol className="timeline">
        {steps.map(([label, at, hash]) => (
          <li key={label}>
            <strong>{label}</strong>
            <small>{at && dateTime(at)}</small>
            <TxHash hash={hash} label="台帳の記録を見る" />
          </li>
        ))}
      </ol>
    </Screen>
  );
}

function WalletScreen({ config, me, rows }: { config: AppConfig; me: Me; rows: Allocation[] }) {
  const [balance, setBalance] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const received = rows.filter((a) => a.state === 'disbursed').length;
  useEffect(() => {
    const client = new Client(config.wsUrl);
    void (async () => {
      try {
        await client.connect();
        const r = await client.request({ command: 'account_lines', account: me.wallet_address!, peer: config.token.issuer, ledger_index: 'validated' });
        const line = r.result.lines.find((l) => l.currency === config.token.currency);
        if (!line) throw new Error('口座にトークンの受け取り設定がありません');
        setBalance(line.balance);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        await client.disconnect();
      }
    })();
  }, [config, me.wallet_address, received]);
  return (
    <Screen title="口座">
      <div className="hero quiet">
        <div className="hero-label">
          残高
          <Help>このアプリが XRPL 台帳から直接読んだ値です。</Help>
        </div>
        <div className="hero-amount">
          {balance === null ? '…' : fmtAmount(balance)} <small>{config.token.displayName}</small>
        </div>
      </div>
      <dl className="facts">
        <dt>口座番号</dt>
        <dd>
          <code>{me.wallet_address}</code>
        </dd>
        <dt>開設日</dt>
        <dd>{me.wallet_activated_at && date(me.wallet_activated_at)}</dd>
        <dt>
          受給資格
          <Help>本人確認が済んだことを示す証明（XRPL Credential）です。市（模擬政府）がこの口座あてに台帳へ記録しました。氏名や住所などの個人情報は含みません。給付のたびに、この証明が台帳にあるかを確かめます。資格が取り消されると、市が台帳から消します。</Help>
        </dt>
        <dd>{me.eligibilityCredential ? '登録済み' : '未登録'}</dd>
        <dt>
          罹災証明
          <Help>市が住宅の被害を調べて出す証明です。市（模擬政府）がこの口座あてに、全壊・半壊などの区分だけを台帳へ記録します。</Help>
        </dt>
        <dd>{me.houseDamage ? houseDamageLabel(me.houseDamage) : 'まだ出ていません'}</dd>
        <dt>鍵の保管場所</dt>
        <dd>この端末のブラウザ</dd>
      </dl>
      <p className="fine">支援金専用の口座です。鍵はこの端末にだけあり、運営も持っていません。端末を変えると、この口座は使えなくなります。</p>
      <ErrorLine error={error} />
    </Screen>
  );
}

function MyPage({ me, onLogout }: { me: Me; onLogout: () => void }) {
  return (
    <Screen title="マイページ">
      <h2 className="section">本人確認で受け取った情報</h2>
      <dl className="facts">
        <dt>本人確認</dt>
        <dd>{me.attributes.identity_verified ? '済み' : '未確認'}</dd>
        <dt>有効期限</dt>
        <dd>{dateTime(me.credential_expires)}</dd>
        <dt>お住まいの地区</dt>
        <dd>{me.attributes.resident_zone}</dd>
        <dt>年齢区分</dt>
        <dd>{me.attributes.age_over_65 ? '65歳以上' : '65歳未満'}</dd>
        <dt>世帯人数</dt>
        <dd>{me.attributes.household_size}人</dd>
        <dt>受給者番号</dt>
        <dd>
          <code>{me.id.slice(0, 8)}</code>
        </dd>
      </dl>
      <p className="fine">氏名・住所・生年月日はこのアプリに渡していません。転居などで内容が変わったときは、もう一度ログインすると最新の情報に更新されます。</p>
      <h2 className="section">お問い合わせ</h2>
      <p className="fine">南川市 災害対策本部 支援金窓口　平日 9時〜17時</p>
      <button className="block" onClick={onLogout}>
        ログアウト
      </button>
    </Screen>
  );
}

class Relogin extends Error {
  constructor() {
    super('受給資格の登録には、もう一度ログインが必要です');
  }
}

function WalletSetup({ config, token, me, onChange, onLogout }: { config: AppConfig; token: string; me: Me; onChange: () => void; onLogout: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trustTried = useRef(false);
  const stored = localStorage.getItem(walletKey(me.id));

  const createAndBind = async () => {
    setBusy(true);
    setError(null);
    try {
      const wallet = stored ? Wallet.fromSeed(stored) : Wallet.generate();
      localStorage.setItem(walletKey(me.id), wallet.seed!);
      const ch = await api<{ nonce: string; message: string }>('/api/beneficiary/wallet/challenge', { method: 'POST', token });
      const messageHex = Array.from(new TextEncoder().encode(ch.message), (b) => b.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
      // Ownership proof: only the signature and public key leave the browser, never the key.
      const signature = sign(messageHex, wallet.privateKey);
      await api('/api/beneficiary/wallet', {
        method: 'POST',
        token,
        body: { address: wallet.address, publicKey: wallet.publicKey, signature, nonce: ch.nonce },
      });
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Once the operator has activated the wallet, the trust line is the last step: sign it here, once.
  const activated = Boolean(me.wallet_activated_at);
  useEffect(() => {
    if (!activated || me.trustLine || !stored || trustTried.current) return;
    trustTried.current = true;
    const client = new Client(config.wsUrl);
    setBusy(true);
    void (async () => {
      try {
        await client.connect();
        const wallet = Wallet.fromSeed(stored);
        const r = await client.submitAndWait(
          {
            TransactionType: 'TrustSet',
            Account: wallet.address,
            LimitAmount: { currency: config.token.currency, issuer: config.token.issuer, value: '100000' },
          },
          { wallet },
        );
        const code = (r.result.meta as { TransactionResult: string }).TransactionResult;
        if (code !== 'tesSUCCESS') throw new Error(`口座の設定に失敗しました（${code}）`);
        onChange();
      } catch (err) {
        trustTried.current = false;
        setError((err as Error).message);
      } finally {
        await client.disconnect();
        setBusy(false);
      }
    })();
  }, [activated, me.trustLine, stored, config, onChange]);

  // Then ask the government (not OpenAid) to put the eligibility credential on this wallet, proving with the
  // wallet's key that the wallet is ours. Needs the identity credential from this session's login.
  const credentialTried = useRef(false);
  useEffect(() => {
    if (!activated || me.eligibilityCredential || !stored || credentialTried.current) return;
    credentialTried.current = true;
    void (async () => {
      try {
        const gov = sessionStorage.getItem(GOV_CREDENTIAL_KEY);
        if (!gov) throw new Relogin();
        const { jti } = JSON.parse(atob(gov.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { jti: string };
        const wallet = Wallet.fromSeed(stored);
        const messageHex = Array.from(new TextEncoder().encode(credentialRequestMessage(jti, wallet.address)), (b) => b.toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase();
        const res = await fetch(`${config.mockGovUrl}/xrpl-credentials`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ credential: gov, address: wallet.address, publicKey: wallet.publicKey, signature: sign(messageHex, wallet.privateKey) }),
        });
        const body = (await res.json()) as { error?: string };
        if (res.status === 401) throw new Relogin();
        if (!res.ok) throw new Error(`受給資格の登録に失敗しました（${body.error}）`);
        onChange();
      } catch (err) {
        // Retrying cannot help when the identity credential is gone or expired: only a new login can.
        if (!(err instanceof Relogin)) credentialTried.current = false;
        setError((err as Error).message);
      }
    })();
  }, [activated, me.eligibilityCredential, stored, config, onChange]);

  if (me.wallet_address && !stored) {
    return (
      <Screen title="口座">
        <div className="sheet">
          <p>この住民の口座は別の端末で作られているため、この端末では使えません。</p>
          <button className="block" onClick={onLogout}>
            ログアウト
          </button>
        </div>
      </Screen>
    );
  }

  const started = Boolean(me.wallet_address);
  const tasks = [
    ['口座を作成', started],
    ['有効化', activated],
    ['受け取りの設定', me.trustLine],
    ['受給資格の登録', me.eligibilityCredential],
  ] as const;
  return (
    <Screen title="受け取り口座の開設">
      <div className="sheet">
        <p>支援金を受け取る専用の口座を、この端末に開設します。初回だけの手続きです。</p>
        {started ? (
          <ol className="progress">
            {tasks.map(([label, done], i) => (
              <li key={label} className={done ? 'done' : !done && (i === 0 || tasks[i - 1]![1]) ? 'running' : ''}>
                {label}
              </li>
            ))}
          </ol>
        ) : (
          <button className="primary block" disabled={busy} onClick={createAndBind}>
            {busy ? '開設中…' : '口座を開設する'}
          </button>
        )}
        <ErrorLine error={error} />
      </div>
      <button className="link" onClick={onLogout}>
        ログアウト
      </button>
    </Screen>
  );
}
