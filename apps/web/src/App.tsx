import { useState } from 'react';
import { api, usePoll, type AppConfig } from './api';
import { ErrorLine } from './components';
import { AuditorView } from './views/Auditor';
import { BeneficiaryView } from './views/Beneficiary';
import { CoordinatorView } from './views/Coordinator';
import { DonorView } from './views/Donor';

const ROLES = [
  ['beneficiary', '被災者'],
  ['donor', 'ドナー'],
  ['coordinator', 'コーディネーター'],
  ['auditor', '監査'],
] as const;
type Role = (typeof ROLES)[number][0];

export function App() {
  const [role, setRole] = useState<Role>(() => (localStorage.getItem('openaid.role') as Role | null) ?? 'beneficiary');
  const config = usePoll(() => api<AppConfig>('/api/config'), 60_000, []);
  const choose = (r: Role) => {
    localStorage.setItem('openaid.role', r);
    setRole(r);
  };
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <strong>OpenAid</strong> <span className="muted">Public Money, Private Identity.</span>
        </div>
        <nav>
          {ROLES.map(([r, label]) => (
            <button key={r} className={r === role ? 'active' : ''} onClick={() => choose(r)}>
              {label}
            </button>
          ))}
        </nav>
        {config.data && (
          <div className="net">
            XRPL: <strong>{config.data.network}</strong> / {config.data.token.displayName}
          </div>
        )}
      </header>
      <main>
        <ErrorLine error={config.error} />
        {config.data && role === 'beneficiary' && <BeneficiaryView config={config.data} />}
        {config.data && role === 'donor' && <DonorView config={config.data} />}
        {role === 'coordinator' && <CoordinatorView />}
        {role === 'auditor' && <AuditorView />}
      </main>
      <footer className="muted small">
        プロトタイプ: 合成データ・ローカルXRPL・Mock RLUSD（公式RLUSDではありません）。ロール切替は簡易認証です。
      </footer>
    </div>
  );
}
