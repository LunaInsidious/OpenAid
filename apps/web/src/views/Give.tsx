import { useCallback, useEffect, useState } from 'react';
import { Client, Wallet } from 'xrpl';
import { api, fmtAmount, usePoll, type AppConfig } from '../api';
import { ErrorLine, Help, MONEY_HELP, SplitBar, TxHash } from '../components';

/** A contribution as the giver sees it: whose money, for what, and where it stands. */
interface Target {
  id: string;
  programme_name: string;
  donor_org_id: string;
  donor_name: string;
  donor_address: string;
  budget: string;
  available: string;
  reserved: string;
  locked: string;
  disbursed: string;
  reverted: string;
  unclaimed_expired: string;
  gift_count: number;
  gift_total: string;
  policy: { name: string; purpose: string };
}

interface MyGifts {
  gifts: { tx_hash: string; contribution_id: string; amount: string; received_at: string }[];
  contributions: Target[];
}

interface WalletState {
  exists: boolean;
  xrp: string;
  trustLine: boolean;
  token: string;
}

const SEED_KEY = 'openaid.give.seed';
const hex = (s: string) => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

/**
 * Individuals give to a donor organisation's contribution from their own wallet. The key stays in this
 * browser; the payment carries only the contribution id in its memo, and the API counts it once it has
 * read the validated payment from the ledger.
 */
export function GiveView({ config }: { config: AppConfig }) {
  const [seed, setSeed] = useState<string | null>(() => localStorage.getItem(SEED_KEY));
  const wallet = seed ? Wallet.fromSeed(seed) : null;
  const useSeed = (s: string | null) => {
    if (s) localStorage.setItem(SEED_KEY, s);
    else localStorage.removeItem(SEED_KEY);
    setSeed(s);
  };
  return (
    <>
      <section className="panel">
        <h2>被災地の支援に寄付する</h2>
        <p>
          寄付は、あなたのウォレットから支援団体の口座へ、XRPL 上で直接送ります。団体はそのお金を、自分の給付条件で被災者に給付します。期限までに受け取られなかった分は団体の口座に戻り、次の給付に使われます。
        </p>
        <p className="muted small">
          寄付の記録に残るのはウォレットのアドレスと金額だけで、名前などは台帳にも運営にも渡りません。団体の資金はまとめて扱われるため、あなたの寄付がどの被災者に届いたかまでは区別できません。団体の資金全体の行き先は、下の一覧で台帳の記録と一緒に確認できます。
        </p>
      </section>
      {wallet ? <GiverWallet config={config} wallet={wallet} onForget={() => useSeed(null)} /> : <WalletChooser onSeed={useSeed} />}
    </>
  );
}

function WalletChooser({ onSeed }: { onSeed: (seed: string) => void }) {
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    try {
      onSeed(Wallet.fromSeed(input.trim()).seed!);
    } catch {
      setError('シードの形式が正しくありません');
    }
  };
  return (
    <section className="panel">
      <h2>ウォレット</h2>
      <p>寄付に使うウォレットを、このブラウザに用意します。鍵はこのブラウザにだけ保存され、運営には送られません。</p>
      <div className="form-row">
        <button className="primary" onClick={() => onSeed(Wallet.generate().seed!)}>
          新しいウォレットを作る
        </button>
      </div>
      <div className="form-row">
        <label>
          持っているウォレットのシード
          <input id="give-seed" value={input} onChange={(e) => setInput(e.target.value)} placeholder="sEd…" autoComplete="off" />
        </label>
        <button disabled={!input} onClick={load}>
          読み込む
        </button>
      </div>
      <ErrorLine error={error} />
    </section>
  );
}

function GiverWallet({ config, wallet, onForget }: { config: AppConfig; wallet: Wallet; onForget: () => void }) {
  const [state, setState] = useState<WalletState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const unit = config.token.displayName;
  const local = config.network === 'local';

  const withClient = useCallback(
    async <T,>(fn: (c: Client) => Promise<T>): Promise<T> => {
      const client = new Client(config.wsUrl);
      await client.connect();
      try {
        return await fn(client);
      } finally {
        await client.disconnect();
      }
    },
    [config.wsUrl],
  );

  const refresh = useCallback(async () => {
    try {
      const s = await withClient(async (c) => {
        const info = await c.request({ command: 'account_info', account: wallet.address, ledger_index: 'validated' }).catch((err: { data?: { error?: string } }) => {
          if (err.data?.error === 'actNotFound') return null;
          throw err;
        });
        if (!info) return { exists: false, xrp: '0', trustLine: false, token: '0' };
        const lines = await c.request({ command: 'account_lines', account: wallet.address, peer: config.token.issuer, ledger_index: 'validated' });
        const line = lines.result.lines.find((l) => l.currency === config.token.currency);
        return { exists: true, xrp: String(Number(info.result.account_data.Balance) / 1e6), trustLine: Boolean(line), token: line?.balance ?? '0' };
      });
      setState(s);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [withClient, wallet.address, config.token]);

  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [refresh]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const getXrp = () =>
    run('xrp', async () => {
      if (local) await api('/api/give/test-funds', { method: 'POST', body: { address: wallet.address, asset: 'xrp' } });
      else await withClient((c) => c.fundWallet(wallet).then(() => undefined));
    });
  const setTrust = () =>
    run('trust', () =>
      withClient(async (c) => {
        const r = await c.submitAndWait(
          { TransactionType: 'TrustSet', Account: wallet.address, LimitAmount: { currency: config.token.currency, issuer: config.token.issuer, value: '1000000' } },
          { wallet },
        );
        const code = (r.result.meta as { TransactionResult: string }).TransactionResult;
        if (code !== 'tesSUCCESS') throw new Error(`受け取り設定に失敗しました（${code}）`);
      }),
    );
  const getToken = () => run('token', () => api('/api/give/test-funds', { method: 'POST', body: { address: wallet.address, asset: 'token' } }).then(() => undefined));

  const ready = Boolean(state?.exists && state.trustLine);
  return (
    <>
      <section className="panel">
        <div className="row-line">
          <h2>あなたのウォレット</h2>
          <button className="link" onClick={onForget}>
            このブラウザから消す
          </button>
        </div>
        <dl className="facts">
          <dt>アドレス</dt>
          <dd>
            <code>{wallet.address}</code>
          </dd>
          <dt>
            残高
            <Help>このブラウザが XRPL 台帳から直接読んだ値です。運営のサーバは通していません。</Help>
          </dt>
          <dd>{state ? `${fmtAmount(state.token)} ${unit} ／ ${fmtAmount(state.xrp)} XRP` : '…'}</dd>
        </dl>
        {state && !state.exists && (
          <div className="form-row">
            <button className="primary" disabled={busy !== null} onClick={getXrp}>
              {busy === 'xrp' ? '受け取り中…' : local ? 'テスト用の XRP を受け取る' : 'Testnet の faucet から XRP を受け取る'}
            </button>
            <span className="hint">手数料と口座の準備金に使います。</span>
          </div>
        )}
        {state?.exists && !state.trustLine && (
          <div className="form-row">
            <button className="primary" disabled={busy !== null} onClick={setTrust}>
              {busy === 'trust' ? '設定中…' : `${unit} の受け取りを設定する`}
            </button>
          </div>
        )}
        {ready && state && Number(state.token) === 0 && (
          <div className="form-row">
            {local ? (
              <button className="primary" disabled={busy !== null} onClick={getToken}>
                {busy === 'token' ? '受け取り中…' : `テスト用の ${unit} を受け取る`}
              </button>
            ) : (
              <span className="small">
                https://tryrlusd.com で、上のアドレスにテスト用の RLUSD を受け取ってください。受け取りには GitHub のログインが要ります。
              </span>
            )}
          </div>
        )}
        <ErrorLine error={error} />
      </section>
      {ready && state && <GiveForm config={config} wallet={wallet} balance={state.token} onGiven={refresh} />}
      <MyGiftList config={config} address={wallet.address} />
    </>
  );
}

function GiveForm({ config, wallet, balance, onGiven }: { config: AppConfig; wallet: Wallet; balance: string; onGiven: () => Promise<void> }) {
  const targets = usePoll(() => api<Target[]>('/api/gifts/targets'), 5000, []);
  const [target, setTarget] = useState<string>('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const unit = config.token.displayName;
  const list = targets.data ?? [];
  const chosen = list.find((t) => t.id === target);

  const give = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    setDone(null);
    const client = new Client(config.wsUrl);
    try {
      await client.connect();
      const r = await client.submitAndWait(
        {
          TransactionType: 'Payment',
          Account: wallet.address,
          Destination: chosen.donor_address,
          Amount: { currency: config.token.currency, issuer: config.token.issuer, value: amount },
          // The contribution id only: which pot this gift is for. Nothing about the giver.
          Memos: [{ Memo: { MemoType: hex(config.giftMemoType), MemoData: hex(chosen.id) } }],
        },
        { wallet },
      );
      const code = (r.result.meta as { TransactionResult: string }).TransactionResult;
      if (code !== 'tesSUCCESS') throw new Error(`送金に失敗しました（${code}）`);
      await api('/api/gifts', { method: 'POST', body: { txHash: r.result.hash } });
      setDone(`${chosen.donor_name} に ${fmtAmount(amount)} ${unit} を寄付しました。`);
      setAmount('');
      targets.refresh();
      await onGiven();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      await client.disconnect();
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <h2>寄付先を選ぶ</h2>
      {list.length === 0 ? (
        <p className="muted">いま寄付を受け付けている支援はありません</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th></th>
              <th>支援団体</th>
              <th>支援</th>
              <th>使い道</th>
              <th className="num">拠出額</th>
              <th className="num">給付済み</th>
              <th className="num">
                個人の寄付
                <Help>この拠出に届いた個人の寄付の件数と合計です。拠出額に含まれています。</Help>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id}>
                <td>
                  <input type="radio" name="give-target" aria-label={`${t.donor_name} ${t.policy.name}`} checked={target === t.id} onChange={() => setTarget(t.id)} />
                </td>
                <td>{t.donor_name}</td>
                <td>
                  {t.programme_name}
                  <div className="muted small">{t.policy.name}</div>
                </td>
                <td>{t.policy.purpose}</td>
                <td className="num">{fmtAmount(t.budget)}</td>
                <td className="num">{fmtAmount(t.disbursed)}</td>
                <td className="num">
                  {t.gift_count}件 {fmtAmount(t.gift_total)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="form-row">
        <label>
          金額（{unit}）
          <input id="give-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1" />
          <small className="hint">残高 {fmtAmount(balance)}</small>
        </label>
        <button className="primary big" disabled={!chosen || !(Number(amount) > 0) || busy} onClick={give}>
          {busy ? '送金中…' : chosen ? `${chosen.donor_name} に寄付する` : '寄付する'}
        </button>
      </div>
      {done && <p className="ok">{done}</p>}
      <ErrorLine error={error ?? targets.error} />
    </section>
  );
}

function MyGiftList({ config, address }: { config: AppConfig; address: string }) {
  const mine = usePoll(() => api<MyGifts>(`/api/gifts?giver=${address}`), 3000, [address]);
  const unit = config.token.displayName;
  const m = mine.data;
  if (!m || m.gifts.length === 0) return null;
  const n = Number;
  return (
    <section className="panel">
      <h2>あなたの寄付（{m.gifts.length}件）</h2>
      <table>
        <thead>
          <tr>
            <th>日時</th>
            <th>寄付先</th>
            <th className="num">金額</th>
            <th>台帳の記録</th>
          </tr>
        </thead>
        <tbody>
          {m.gifts.map((g) => {
            const c = m.contributions.find((x) => x.id === g.contribution_id);
            return (
              <tr key={g.tx_hash}>
                <td>{new Date(g.received_at).toLocaleString('ja-JP')}</td>
                <td>{c ? `${c.donor_name}「${c.policy.name}」` : g.contribution_id}</td>
                <td className="num">{fmtAmount(g.amount)}</td>
                <td className="small">
                  <TxHash hash={g.tx_hash} label="送金" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <h3>
        寄付先の資金の行き先
        <Help>団体の資金はまとめて扱うので、あなたの寄付がどの被災者に届いたかまでは区別できません。ここには寄付先の拠出全体の内訳を出しています。</Help>
      </h3>
      {m.contributions.map((c) => (
        <div key={c.id} className="policy">
          <h4>
            {c.donor_name}「{c.policy.name}」
          </h4>
          <p className="muted small">
            {c.programme_name}　拠出額 {fmtAmount(c.budget)} {unit}　うち個人の寄付 {c.gift_count}件 {fmtAmount(c.gift_total)} {unit}
          </p>
          <SplitBar
            total={n(c.budget)}
            parts={[
              { label: '給付済み', value: n(c.disbursed), tone: 'done' },
              { label: '拘束中', value: n(c.locked) + n(c.reserved), tone: 'go', help: MONEY_HELP.locked },
              { label: '返還処理中', value: n(c.unclaimed_expired), tone: 'bad', help: MONEY_HELP.returning },
              { label: '未割当', value: n(c.available), tone: 'idle', help: MONEY_HELP.available },
            ]}
          />
        </div>
      ))}
      <ErrorLine error={mine.error} />
    </section>
  );
}
