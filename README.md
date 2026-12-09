# OpenAid

**Public Money, Private Identity.** 災害支援金を、ドナーごとに分離した XRPL Token Escrow で拘束・給付・返還するプロトタイプ。

> 現在はローカル開発用のプロトタイプです。合成データ、ローカル rippled、**Mock RLUSD**（ローカルのテスト用発行者が発行したトークンで、公式 RLUSD ではない）を使います。

## 必要なもの

- Node.js 22+ / pnpm 10+
- Docker（Postgres と rippled 用）
- [xrpl-up](https://github.com/ripple/xrpl-up) CLI（`npm i -g xrpl-up`。ローカル rippled sandbox の起動に使う）

## 起動

```bash
make setup   # 依存関係のインストールと .env の作成
make up      # Postgres + ローカル XRPL + bootstrap + seed + 全サービス
```

| URL | 内容 |
|---|---|
| http://localhost:5173 | Web UI（ヘッダでロールを切り替える） |
| http://localhost:8787 | Aid API |
| http://localhost:8788 | Mock Government（ID プロバイダ） |
| ws://localhost:6006 | ローカル rippled（xrpl-up） |

その他のコマンド: `make status`, `make logs`, `make down`（データは残る）, `make reset`（ローカル DB・台帳・ローカル XRPL state をすべて消去）。

### Testnet で動かす

```bash
make up NETWORK=testnet
```

公開 Testnet に接続します。アカウントは faucet で作り、XRP も faucet から受け取ります。トークンは**公式のテスト RLUSD**（発行者 `rpcFL7MzZvGYFCihoUx9nrhhgAp4nSDdvG`）です。この発行者は Escrow を許可しています（`docs/decisions.md` の D-01）。

私たちはこのトークンを発行できないので、ドナー口座に事前に RLUSD を入れておく必要があります。手順は次のとおりです。

1. `make up NETWORK=testnet` を実行します。ドナー口座が作られ、トラストラインが張られます。ログに各ドナーのアドレスと残高が表示されます。
2. https://tryrlusd.com で、自分の Testnet ウォレットにテスト RLUSD を受け取ります（GitHub ログインが必要です。1 ウォレットにつき 24 時間で 100 RLUSD まで）。
3. 受け取った RLUSD を、通常の Payment でドナー口座に送ります。予算をまかなうには、国に 100、県に 40 以上、市に 20 以上が必要です。

aid DB はネットワークごとに分けています（`aid` と `aid_testnet`）。Testnet のアカウントは `.local/xrpl-state.testnet.json` に保存され、再実行しても再利用されます。ローカルに戻すときは `make up` を実行します。

API と Mock Government は 127.0.0.1 にだけバインドします。ロール切替は簡易認証なので、外部に公開しないでください。

## デモ用アカウント

被災者（合成住民。PIN はすべて `1234`）:

| 住民番号 | Zone | 備考 |
|---|---|---|
| 1001-0001 | MK-01 河川沿い（severe・再被災） | 65歳以上、世帯 H-1001 |
| 1001-0002 | MK-01 | 1001-0001 と同じ世帯 → 世帯で重複受給できない |
| 1002-0001 | MK-01 | 65歳未満 |
| 1003-0001 | MK-01 | 別世帯（E2E の期限切れテストで使う） |
| 2001-0001 | MK-02 低地（major） | 国の条件の対象外 |
| 3001-0001 | MK-03 丘（minor） | すべてのドナーの対象外 |
| 9001-0001 | 被災地域外 | 被害評価がないため対象外 |

ドナー（それぞれ専用の XRPL アカウントを持つ。トークンはローカルでは Mock RLUSD、Testnet では公式のテスト RLUSD）:

| ドナー | 予算 | 条件 | 請求期限 |
|---|---|---|---|
| 南川市 | 20 | 被害スコア ≥ 0.3 → 1 | 15分 |
| 川守県 | 40 | スコア ≥ 0.5 → 1.5（≥ 0.8 なら 2）、65歳以上は +0.5 | 15分 |
| 国 | 100 | MK-01/02 かつスコア ≥ 0.8 → 3、再被災は +2 | **2分**（期限切れのデモ用） |

金額は、Testnet の RLUSD faucet の上限（1 ウォレットにつき 24 時間で 100 RLUSD）に収まるよう小さくしています。世帯上限は 1 世帯あたり 6 で、全ドナーの合計に適用します。ドナーの優先順（市 → 県 → 国）に枠を埋めます。

## デモの流れ

1. **コーディネーター**: Zone 別の被害評価を確認する（5 種類のデータソースそれぞれの寄与度と入力データを表示）。「再評価」を押すと新しい評価が追記される。
2. **被災者**: `1001-0001` でログインする → 専用ウォレットを生成して所有を証明する（鍵はブラウザから出ない）→ 運営アカウントが準備金を送付 → Trust Line をブラウザで署名する → 受給資格（ドナーごとの判定根拠）を確認する → **申請**。
   - ドナーごとに別の EscrowCreate が実行される: 市 1 + 県 2.5 + 国 2.5（5 から世帯上限で減額）。
3. 「**まとめて請求**」を押す → 3 件の EscrowFinish → 6 RLUSD が着金する。Tx ハッシュを押すと台帳上の生データが表示される（Memo は割当 ID のみで、個人情報は含まない）。
4. `1002-0001` でログインし、申請後に市の分だけ「請求」して国の分は放置する → 2 分後に Worker が EscrowCancel を実行し、**ドナーへ返還済み**になる。
5. **ドナー**: 予算・未割当・拘束中・給付済み・返還済みを確認し、**台帳上の実残高・Escrow 合計**と照合する。Policy を JSON で編集すると新しいバージョンとして保存される。
6. **監査**: 「全件を XRPL 台帳と突合」で、DB の状態と台帳（Escrow オブジェクト・Tx 結果）の一致を割当ごとに確認する。監査ログも見られる。

## テスト

```bash
make test       # 単体テスト（Policy Engine, Damage Oracle, Crypto-Condition の既知ベクタ）
make test-e2e   # aid DB を初期化してから、実 rippled に対する Token Escrow PoC とシナリオ全体を実行
```

`make test-e2e` は `make up` 済みの環境が前提です。aid DB を作り直します（台帳はそのまま）。

## 構成

```
apps/api        Aid API（Hono）と XRPL Worker（唯一の XRPL 書き込み主体）
apps/mock-gov   模擬政府 ID プロバイダ（独自の resident DB、Ed25519 署名の資格証明）
apps/web        React UI
packages/xrpl   XRPL アダプタ（ネットワークガード、送信と確定判定、Escrow、Crypto-Condition、bootstrap）
infra/          compose.yaml（Postgres）, xrpl/local.yaml（XRPL の宣言的初期状態）
docs/           progress.md, decisions.md
```

Mainnet には接続しません。`XRPL_NETWORK` は `local|testnet|devnet` だけを受け付け、接続先 URL と server の network_id も検証します。
