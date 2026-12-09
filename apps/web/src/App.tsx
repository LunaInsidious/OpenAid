import { useEffect, useState, type ReactNode } from 'react';
import { api, usePoll, type AppConfig } from './api';
import { ErrorLine, Help } from './components';
import { saveDonorKey } from './donorKey';
import { Wallet } from 'xrpl';
import { AuditorView } from './views/Auditor';
import { BeneficiaryView } from './views/Beneficiary';
import { CoordinatorView } from './views/Coordinator';
import { DonorView } from './views/Donor';
import { GiveView } from './views/Give';
import { GovOfficeView } from './views/GovOffice';

/**
 * Each actor uses their own application at its own URL, signed in as themselves. Nothing links one
 * portal to another; `/` is only a demo index for opening them side by side.
 */
export function App() {
  const config = usePoll(() => api<AppConfig>('/api/config'), 60_000, []);
  if (!config.data) return <ErrorLine error={config.error} />;
  const c = config.data;
  switch (window.location.pathname.replace(/\/+$/, '')) {
    case '/aid':
      return (
        <Shell portal="aid" product="南川市 災害支援金 受け取り" config={c}>
          <BeneficiaryView config={c} />
        </Shell>
      );
    case '/donor':
      return <DonorPortal config={c} />;
    case '/give':
      return (
        <Shell portal="give" product="OpenAid 寄付" config={c}>
          <GiveView config={c} />
        </Shell>
      );
    case '/coordinator':
      return (
        <OrgGate portal="coordinator" product="OpenAid 運営管理" config={c} orgs={[['org-city', '南川市 災害対策本部']]} note="自治体の職員アカウント">
          {(orgId) => <CoordinatorView orgId={orgId} />}
        </OrgGate>
      );
    case '/audit':
      return (
        <OrgGate portal="audit" product="OpenAid 監査" config={c} orgs={[['org-auditor', '独立監査人']]} note="監査人アカウント">
          {() => <AuditorView />}
        </OrgGate>
      );
    case '/gov':
      return (
        <OrgGate portal="gov" product="南川市 罹災証明（模擬政府）" config={c} orgs={[['mock-gov-city', '南川市 税務課 家屋調査係']]} note="市の職員アカウント">
          {() => <GovOfficeView config={c} />}
        </OrgGate>
      );
    default:
      return <DemoIndex config={c} />;
  }
}

function DonorPortal({ config }: { config: AppConfig }) {
  const donors = usePoll(() => api<{ id: string; name: string }[]>('/api/donors'), 60_000, []);
  if (!donors.data) return <ErrorLine error={donors.error} />;
  return (
    <OrgGate
      portal="donor"
      product="OpenAid 支援団体ポータル"
      config={config}
      orgs={donors.data.map((d) => [d.id, d.name])}
      note="支援団体の担当者アカウント"
      signUp={(signIn) => <DonorSignUp onRegistered={async (id) => (await donors.refresh(), signIn(id))} />}
    >
      {(orgId) => <DonorView config={config} orgId={orgId} />}
    </OrgGate>
  );
}

type Portal = 'aid' | 'donor' | 'coordinator' | 'audit' | 'give' | 'gov';

function Shell({ portal, product, config, user, onLogout, children }: { portal: Portal; product: string; config: AppConfig; user?: string; onLogout?: () => void; children: ReactNode }) {
  useEffect(() => {
    document.title = product;
  }, [product]);
  return (
    <div className={`app portal-${portal}`}>
      <header className="top">
        <div className="brand">
          <strong>{product}</strong>
        </div>
        {user && (
          <div className="user">
            <span>{user}</span>
            <button className="link" onClick={onLogout}>
              ログアウト
            </button>
          </div>
        )}
      </header>
      <main>{children}</main>
      <footer className="muted small">
        デモ用のプロトタイプです。接続先は{config.network === 'local' ? 'ローカル検証環境' : `XRPL ${config.network}`}、トークンは {config.token.displayName} です。住民と被害の数値は架空で、河川の洪水予報だけが気象庁の実データです。
      </footer>
    </div>
  );
}

/** Organisation sign-in for the staff portals. Demo only: the API trusts the chosen organisation (see README). */
function OrgGate({
  portal,
  product,
  config,
  orgs,
  note,
  signUp,
  children,
}: {
  portal: Portal;
  product: string;
  config: AppConfig;
  orgs: [string, string][];
  note: string;
  signUp?: (signIn: (orgId: string) => void) => ReactNode;
  children: (orgId: string) => ReactNode;
}) {
  const key = `openaid.${portal}.org`;
  const [orgId, setOrgId] = useState<string | null>(() => sessionStorage.getItem(key));
  const [choice, setChoice] = useState(orgs[0]?.[0] ?? '');
  const signIn = (id: string) => {
    sessionStorage.setItem(key, id);
    setOrgId(id);
  };
  const signedIn = orgs.find(([id]) => id === orgId);
  const logout = () => {
    sessionStorage.removeItem(key);
    setOrgId(null);
  };
  if (!signedIn) {
    return (
      <Shell portal={portal} product={product} config={config}>
        <section className="panel login">
          <h2>ログイン</h2>
          <div className="form-row">
            <label>
              組織
              <select id={`${portal}-org`} value={choice} onChange={(e) => setChoice(e.target.value)}>
                {orgs.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="primary big"
              disabled={!choice}
              onClick={() => signIn(choice)}
            >
              ログイン
            </button>
          </div>
          <p className="muted small">デモ版のため、{note}の認証は省略しています。</p>
        </section>
        {signUp?.(signIn)}
      </Shell>
    );
  }
  return (
    <Shell portal={portal} product={product} config={config} user={signedIn[1]} onLogout={logout}>
      {children(signedIn[0])}
    </Shell>
  );
}

/** Register a new donor organisation. Its XRPL account is created and set up by the platform's worker. */
function DonorSignUp({ onRegistered }: { onRegistered: (orgId: string) => Promise<void> }) {
  const [name, setName] = useState('');
  // The donor's key: made in this browser and kept here, or an address whose key the donor keeps elsewhere (D-03).
  const [ownAddress, setOwnAddress] = useState('');
  const [useOwn, setUseOwn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const register = async () => {
    setBusy(true);
    setError(null);
    try {
      const address = useOwn ? ownAddress.trim() : saveDonorKey(Wallet.generate().seed!).address;
      const r = await api<{ id: string }>('/api/donors', { method: 'POST', body: { name, address } });
      await onRegistered(r.id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="panel login">
      <h2>団体を新しく登録する</h2>
      <p className="muted small">NGO・企業・基金など、誰でも支援団体として参加できます。</p>
      <div className="form-row">
        <label>
          団体名
          <input id="donor-signup-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="〇〇基金" />
        </label>
        <label className="inline-form">
          <input type="checkbox" checked={useOwn} onChange={(e) => setUseOwn(e.target.checked)} /> 手元の口座を使う
          <Help>
            使わない場合は、このブラウザで団体の口座の鍵を作り、このブラウザにだけ保存します。手元の口座を使う場合、鍵は団体の署名エージェントやウォレットに置いたままにします。どちらの場合も、運営は鍵を受け取りません。
          </Help>
        </label>
        {useOwn && (
          <label>
            口座アドレス
            <input value={ownAddress} onChange={(e) => setOwnAddress(e.target.value)} placeholder="r…" />
          </label>
        )}
        <button className="primary big" disabled={!name.trim() || (useOwn && !ownAddress.trim()) || busy} onClick={register}>
          {busy ? '登録中…' : '登録してログイン'}
        </button>
      </div>
      <ErrorLine error={error} />
    </section>
  );
}

const PORTALS: [string, string, string, string][] = [
  ['/aid', '被災者', '南川市 災害支援金 受け取り', '住民が本人確認し、支援金を申請して受け取る。スマホ向け'],
  ['/donor', '支援団体', 'OpenAid 支援団体ポータル', '団体を登録し、出したお金の行き先と給付条件を管理する'],
  ['/give', '個人の寄付者', 'OpenAid 寄付', '支援団体の支援に、自分のウォレットから寄付して行き先を確かめる'],
  ['/coordinator', '自治体の災害対策本部', 'OpenAid 運営管理', '地区ごとの被害評価と、支援全体の進み具合を見る'],
  ['/audit', '独立監査人', 'OpenAid 監査', 'すべての給付が XRPL 台帳と一致しているかを確かめる'],
  ['/gov', '市役所（模擬政府）', '南川市 罹災証明', '住宅の被害調査の結果を登録し、罹災証明を住民の口座に記録する'],
];

function DemoIndex({ config }: { config: AppConfig }) {
  return (
    <div className="app portal-index">
      <header className="top">
        <div className="brand">
          <strong>OpenAid</strong> <span className="muted">デモ用の入口一覧</span>
        </div>
      </header>
      <main>
        <section className="panel">
          <h2>立場ごとに別のアプリです</h2>
          <p>実際には、それぞれ別の人が自分のアプリに自分のアカウントでログインして使います。デモでは別々のタブで開いてください。</p>
          <ul className="portal-list">
            {PORTALS.map(([path, who, name, what]) => (
              <li key={path}>
                <a href={path} target="_blank" rel="noreferrer">
                  <span className="muted small">{who}</span>
                  <strong>{name}</strong>
                  <span>{what}</span>
                  <code>{path}</code>
                </a>
              </li>
            ))}
          </ul>
        </section>
      </main>
      <footer className="muted small">このページはデモ用で、製品には含まれません。トークンは {config.token.displayName} です。</footer>
    </div>
  );
}
