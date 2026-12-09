import { useEffect, useState } from 'react';
import { api, fmtAmount, usePoll, type AppConfig } from '../api';
import { duration, ErrorLine, Help, MONEY_HELP, SplitBar, StateBadge, TxHash } from '../components';
import { houseDamageLabel } from '../labels';
import { SigningRequests } from './SigningRequests';

interface Policy {
  name: string;
  purpose: string;
  eligibility: { zones?: string[]; min_damage_score?: number; require_age_over_65?: boolean; min_house_damage?: string };
  grant: {
    base_amount: string;
    severity_tiers?: { min_score: number; amount: string }[];
    elderly_bonus?: string;
    repeat_hit_bonus?: string;
    house_damage_amounts?: Record<string, string>;
  };
  claim_ttl_seconds: number;
}

interface DonorSummary {
  org: { id: string; name: string; xrpl_address: string; xrpl_ready_at: string | null };
  pledge: { id: string; budget: string; policy: Policy; created_at: string } | null;
  contributions: {
    id: string;
    programme_id: string;
    programme_name: string;
    budget: string;
    available: string;
    reserved: string;
    locked: string;
    disbursed: string;
    reverted: string;
    unclaimed_expired: string;
    policy_version: number;
    policy: Policy;
    gift_count: number;
    gift_total: string;
  }[];
  /** null until the platform has funded the new donor's account and set its trust line. */
  ledger: { address: string; balance: string; escrowCount: number; escrowedTotal: string; untrackedCount: number; untrackedTotal: string } | null;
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

const n = Number;

export function DonorView({ config, orgId }: { config: AppConfig; orgId: string }) {
  const summary = usePoll(() => api<DonorSummary>(`/api/donors/${orgId}`), 2000, [orgId]);
  const allocations = usePoll(() => api<Allocation[]>('/api/audit/allocations'), 2000, []);
  const s = summary.data?.org.id === orgId ? summary.data : null;
  const mine = (allocations.data ?? []).filter((a) => a.donor_org_id === orgId);
  const unit = config.token.displayName;

  const dbEscrowed = (s?.contributions ?? []).reduce((t, c) => t + n(c.locked) + n(c.unclaimed_expired), 0);
  const ledgerTracked = s?.ledger ? n(s.ledger.escrowedTotal) - n(s.ledger.untrackedTotal) : 0;
  const matches = Math.abs(dbEscrowed - ledgerTracked) < 1e-9;
  if (s && !s.ledger) {
    return (
      <section className="panel">
        <h2>{s.org.name}</h2>
        <p>団体の XRPL 口座を準備しています。数秒で終わります。</p>
        <p className="muted small">手数料と準備金に使う XRP を運営が送ります。そのあと、{unit} を受け取る設定に団体の鍵で署名してください。</p>
        <p className="muted small">
          口座 <code>{s.org.xrpl_address}</code>
        </p>
        <ErrorLine error={summary.error} />
        <SigningRequests config={config} orgId={orgId} address={s.org.xrpl_address} />
      </section>
    );
  }
  return (
    <>
      {s?.ledger && (
        <section className="panel">
          <p className="small">
            団体の口座 <code>{s.org.xrpl_address}</code>　拠出に使う {unit} は、この口座に送ってください。個人からの寄付もこの口座に届きます。
          </p>
        </section>
      )}
      {s?.ledger && <SigningRequests config={config} orgId={orgId} address={s.org.xrpl_address} />}
      {s?.ledger && (
        <div className="ledger-check panel">
          <span className={matches ? 'ok' : 'warn'}>
            {matches ? '台帳と一致' : '台帳と差異あり'}
            <Help>
              アプリの記録で拘束中の額と、XRPL 台帳にある Escrow の合計を比べています。処理中の取引があると、確定するまでの数秒だけ差が出ることがあります。
            </Help>
          </span>
          <span className="muted small">
            台帳で拘束中 {fmtAmount(ledgerTracked)} ／ アプリの記録 {fmtAmount(dbEscrowed)} ／ 口座残高 {fmtAmount(s.ledger.balance)} {unit}
          </span>
          {s.ledger.untrackedCount > 0 && (
            <span className="muted small">
              記録外の Escrow {s.ledger.untrackedCount} 件 {fmtAmount(s.ledger.untrackedTotal)} {unit}
              <Help>台帳にはあるが、このアプリの記録にない Escrow です。テストなど、アプリを通さずに作られたものです。</Help>
            </span>
          )}
        </div>
      )}
      {s?.ledger && <Pledge orgId={orgId} unit={unit} balance={s.ledger.balance} pledge={s.pledge} onChanged={summary.refresh} />}
      {s?.ledger && (
        <JoinProgramme orgId={orgId} unit={unit} joined={s.contributions.map((c) => c.programme_id)} balance={s.ledger.balance} onJoined={summary.refresh} />
      )}
      {s &&
        s.contributions.map((c) => {
          const pending = n(c.locked) + n(c.reserved);
          return (
            <section key={c.id} className="panel">
              <h2>{c.programme_name}</h2>
              <div className="row-line">
                <span>
                  拠出額 <strong>{fmtAmount(c.budget)}</strong> {unit}
                </span>
                <AddBudget orgId={orgId} contributionId={c.id} unit={unit} onAdded={summary.refresh} />
              </div>
              <SplitBar
                total={n(c.budget)}
                parts={[
                  { label: '給付済み', value: n(c.disbursed), tone: 'done' },
                  { label: '拘束中', value: pending, tone: 'go', help: MONEY_HELP.locked },
                  { label: '返還処理中', value: n(c.unclaimed_expired), tone: 'bad', help: MONEY_HELP.returning },
                  { label: '未割当', value: n(c.available), tone: 'idle', help: MONEY_HELP.available },
                ]}
              />
              <p className="muted small">
                返還済み累計 {fmtAmount(c.reverted)} {unit}
                <Help>受け取り期限を過ぎて団体の口座に戻った額の累計です。戻った分は未割当に含まれ、次の給付に使われます。</Help>
                {c.gift_count > 0 && `　個人からの寄付 ${c.gift_count}件 ${fmtAmount(c.gift_total)} ${unit}`}
                {c.gift_count > 0 && <Help>拠出額に含まれています。個人の寄付は、台帳で着金を確かめてから拠出額に加えています。</Help>}
              </p>
              <PolicySummary policy={c.policy} version={c.policy_version} unit={unit} />
              <PolicyEditor key={`${c.id}-${c.policy_version}`} orgId={orgId} contributionId={c.id} policy={c.policy} onSaved={summary.refresh} />
            </section>
          );
        })}
      <section className="panel">
        <h2>給付先（{mine.length}件）</h2>
        {mine.length === 0 ? (
          <p className="muted">まだありません</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>
                    受給者
                    <Help>受給者ごとの仮名の ID です。団体には、氏名や住所を渡しません。</Help>
                  </th>
                  <th>受け取り口座</th>
                  <th className="num">金額</th>
                  <th>状態</th>
                  <th>条件</th>
                  <th>台帳の記録</th>
                </tr>
              </thead>
              <tbody>
                {mine.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <code>{a.beneficiary}</code>
                    </td>
                    <td className="small">
                      <code>{a.destination.slice(0, 12)}…</code>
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
          </div>
        )}
      </section>
      <ErrorLine error={summary.error} />
    </>
  );
}

function PolicySummary({ policy: p, version, unit }: { policy: Policy; version?: number; unit: string }) {
  const who = [
    p.eligibility.zones ? `地区 ${p.eligibility.zones.join('・')} に住む人` : 'すべての被災地区の人',
    p.eligibility.min_damage_score !== undefined && `地区の被害スコアが ${p.eligibility.min_damage_score} 以上`,
    p.eligibility.require_age_over_65 && '65歳以上',
    p.eligibility.min_house_damage && `罹災証明が${houseDamageLabel(p.eligibility.min_house_damage)}以上`,
  ].filter(Boolean);
  const certified = Object.entries(p.grant.house_damage_amounts ?? {});
  const tiers = [...(p.grant.severity_tiers ?? [])].sort((a, b) => b.min_score - a.min_score);
  const ttl = p.claim_ttl_seconds;
  return (
    <div className="policy">
      <h3>
        給付条件「{p.name}」{version !== undefined && <span className="muted small">第{version}版</span>}
        <Help>条件を変えると新しい版になります。すでに割り当てた分は、割り当てたときの版のままです。</Help>
      </h3>
      <dl>
        <dt>対象</dt>
        <dd>{who.join('、')}</dd>
        <dt>金額</dt>
        <dd>
          {certified.length > 0 && (
            <>
              罹災証明に応じて {certified.map(([level, amount]) => `${houseDamageLabel(level)} ${fmtAmount(amount)}`).join('、')} {unit}
              <Help>罹災証明は市町村が住宅を調べて出す証明です。模擬政府が受給者の口座に XRPL Credential として発行し、その区分で額が決まります。証明が出るまでは、この分は給付されません。</Help>
            </>
          )}
          {!(certified.length > 0 && p.eligibility.min_house_damage) && (
            <>
              {certified.length > 0 && '、ほかは'}基本 {fmtAmount(p.grant.base_amount)} {unit}
            </>
          )}
          {tiers.map((t) => `、スコア ${t.min_score} 以上なら ${fmtAmount(t.amount)}`).join('')}
          {p.grant.elderly_bonus && `、65歳以上は +${fmtAmount(p.grant.elderly_bonus)}`}
          {p.grant.repeat_hit_bonus && `、過去にも被災した地区なら +${fmtAmount(p.grant.repeat_hit_bonus)}`}
        </dd>
        <dt>
          受け取り期限
          <Help>被災者への給付が決まって Escrow を作った時点から数えます。過ぎても受け取られなければ、その分は自動で団体の口座に戻ります。</Help>
        </dt>
        <dd>{duration(ttl)}</dd>
      </dl>
    </div>
  );
}

function PolicyEditor({ orgId, contributionId, policy, onSaved }: { orgId: string; contributionId: string; policy: Policy; onSaved: () => void }) {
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
      setMsg(`第${r.version}版として保存しました。すでに割り当てた分は、決めたときの条件のままです。`);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <details className="editor">
      <summary>条件を JSON で変更する</summary>
      <textarea id={`policy-${contributionId}`} className="code" rows={14} value={text} onChange={(e) => setText(e.target.value)} />
      <button className="primary" onClick={save}>
        新しい版として保存
      </button>
      {msg && <p className="ok">{msg}</p>}
      <ErrorLine error={error} />
    </details>
  );
}

interface Programme {
  id: string;
  name: string;
  disaster_name: string;
  household_cap: string;
  closes_at: string;
  open: boolean;
}

/** Open programmes this donor has not joined yet, with a form to join one. */
/** A standing pledge: joined automatically, on these terms, when the coordinator opens a programme. */
function Pledge({ orgId, unit, balance, pledge, onChanged }: { orgId: string; unit: string; balance: string; pledge: DonorSummary['pledge']; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = async () => {
    try {
      await api(`/api/donors/${orgId}/pledge`, { method: 'DELETE', org: orgId });
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <section className="panel">
      <h2>
        自動参加
        <Help>
          出す額と給付条件を先に決めておくと、運営が支援プロジェクトを作った時点でこの条件で参加します。参加のたびに口座残高を確かめ、足りなければその支援には参加しません。
        </Help>
      </h2>
      {pledge ? (
        <>
          <p>
            新しい支援に 1 件あたり <strong>{fmtAmount(pledge.budget)} {unit}</strong> で自動参加します。
          </p>
          <PolicySummary policy={pledge.policy} unit={unit} />
        </>
      ) : (
        <p className="muted">自動参加は設定していません。支援が始まったら、下の「参加を募集している支援」から参加してください。</p>
      )}
      <div className="inline-form">
        <button aria-expanded={editing} onClick={() => setEditing(!editing)}>
          {editing ? '閉じる' : pledge ? '設定を変える' : '自動参加を設定する'}
        </button>
        {pledge && <button onClick={() => void cancel()}>自動参加をやめる</button>}
      </div>
      {editing && (
        <PolicyForm
          title="自動参加の設定"
          submitLabel="設定する"
          unit={unit}
          balance={balance}
          budgetHint="新しい支援ひとつごとに出す額です。参加するときに、ほかの支援で使う予定の分を除いた残高で確かめます。"
          onSubmit={async (budget, policy) => {
            await api(`/api/donors/${orgId}/pledge`, { method: 'PUT', org: orgId, body: { budget, policy } });
            setEditing(false);
            onChanged();
          }}
        />
      )}
      <ErrorLine error={error} />
    </section>
  );
}

function JoinProgramme({ orgId, unit, joined, balance, onJoined }: { orgId: string; unit: string; joined: string[]; balance: string; onJoined: () => void }) {
  const programmes = usePoll(() => api<Programme[]>('/api/programmes'), 10_000, []);
  const [target, setTarget] = useState<string | null>(null);
  const candidates = (programmes.data ?? []).filter((p) => p.open && !joined.includes(p.id));
  if (candidates.length === 0) return null;
  return (
    <section className="panel">
      <h2>参加を募集している支援（{candidates.length}件）</h2>
      <table>
        <thead>
          <tr>
            <th>支援</th>
            <th>災害</th>
            <th className="num">1世帯の上限</th>
            <th>締め切り</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {candidates.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.disaster_name}</td>
              <td className="num">{fmtAmount(p.household_cap)}</td>
              <td>{new Date(p.closes_at).toLocaleDateString('ja-JP')}</td>
              <td>
                <button aria-expanded={target === p.id} onClick={() => setTarget(target === p.id ? null : p.id)}>
                  {target === p.id ? '閉じる' : '参加する'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {target && (
        <PolicyForm
          key={target}
          title={`「${candidates.find((p) => p.id === target)!.name}」に参加`}
          submitLabel="参加する"
          unit={unit}
          balance={balance}
          onSubmit={async (budget, policy) => {
            await api('/api/contributions', { method: 'POST', org: orgId, body: { programmeId: target, budget, policy } });
            setTarget(null);
            onJoined();
          }}
        />
      )}
    </section>
  );
}

/** Budget and policy, for joining a programme now or pledging to join future ones. */
function PolicyForm({
  title,
  submitLabel,
  unit,
  balance,
  budgetHint,
  onSubmit,
}: {
  title: string;
  submitLabel: string;
  unit: string;
  balance: string;
  budgetHint?: string;
  onSubmit: (budget: string, policy: Policy) => Promise<void>;
}) {
  const [f, setF] = useState({ budget: '', name: '', purpose: '', minScore: '0.5', base: '', elderly: '', ttl: '7', ttlUnit: '86400' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const policy: Policy = {
        name: f.name,
        purpose: f.purpose,
        eligibility: { min_damage_score: Number(f.minScore) },
        grant: { base_amount: f.base, ...(f.elderly ? { elderly_bonus: f.elderly } : {}) },
        claim_ttl_seconds: Math.round(Number(f.ttl) * Number(f.ttlUnit)),
      };
      await onSubmit(f.budget, policy);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="form">
      <h3>{title}</h3>
      <div className="form-grid">
        <label>
          拠出額（{unit}）
          <input inputMode="decimal" value={f.budget} onChange={set('budget')} placeholder="0.2" />
          <small className="hint">
            口座残高 {fmtAmount(balance)}。{budgetHint ?? 'ほかの支援で使う予定の分を除いた額まで出せます。0 にして、個人からの寄付だけで始めることもできます。'}
          </small>
        </label>
        <label>
          給付の名前
          <input value={f.name} onChange={set('name')} placeholder="〇〇 見舞金" />
        </label>
        <label>
          使い道
          <input value={f.purpose} onChange={set('purpose')} placeholder="当面の生活費" />
        </label>
        <label>
          対象：地区の被害スコア
          <input inputMode="decimal" value={f.minScore} onChange={set('minScore')} />
          <small className="hint">0〜1。この値以上の地区の住民が対象です。</small>
        </label>
        <label>
          1人あたりの額（{unit}）
          <input inputMode="decimal" value={f.base} onChange={set('base')} placeholder="0.01" />
        </label>
        <label>
          65歳以上への加算
          <input inputMode="decimal" value={f.elderly} onChange={set('elderly')} />
          <small className="hint">空欄なら加算しません。</small>
        </label>
        <div className="field">
          <label htmlFor="join-ttl">受け取り期限</label>
          <span className="inline-form">
            <input id="join-ttl" inputMode="numeric" value={f.ttl} onChange={set('ttl')} />
            <select aria-label="受け取り期限の単位" value={f.ttlUnit} onChange={set('ttlUnit')}>
              <option value="86400">日</option>
              <option value="3600">時間</option>
              <option value="60">分</option>
            </select>
          </span>
          <small className="hint">給付が決まってから数えます。過ぎても受け取られなければ、団体の口座に戻ります。</small>
        </div>
      </div>
      <button className="primary" disabled={busy} onClick={submit}>
        {busy ? '登録中…' : submitLabel}
      </button>
      <ErrorLine error={error} />
    </div>
  );
}

function AddBudget({ orgId, contributionId, unit, onAdded }: { orgId: string; contributionId: string; unit: string; onAdded: () => void }) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setError(null);
    try {
      await api(`/api/contributions/${contributionId}/budget`, { method: 'POST', org: orgId, body: { amount } });
      setAmount('');
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <span className="inline-form">
      <input aria-label={`追加で拠出する額（${unit}）`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="追加額" />
      <button disabled={!amount} onClick={add}>
        追加で拠出
      </button>
      <ErrorLine error={error} />
    </span>
  );
}
