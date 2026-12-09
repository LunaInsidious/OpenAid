# OpenAid

**Public Money, Private Identity.** 災害支援金を、ドナーごとに分離した XRPL Token Escrow で拘束・給付・返還するプロトタイプ。

提出用の説明文書（前提条件・信頼モデル・脅威モデル・実運用に必要な条件）: [docs/submission-note.md](docs/submission-note.md)

> プロトタイプです。合成データを使います。トークンは、ローカルでは **Mock RLUSD**（ローカルのテスト用発行者が発行したもので、公式 RLUSD ではない）、Testnet では公式のテスト RLUSD です。

## いちばん簡単な起動（Docker だけ）

```bash
docker compose up --build
```

ログに `OpenAid is up` と出たら、http://localhost:5173 を開きます。初回はイメージのビルドに数分かかります。

- 必要なのは Docker だけです。Node.js、pnpm、xrpl-up は要りません。
- 構成: XRPL ノード（xrpld 3.4.1 standalone。公開ネットワークには接続しない）、Postgres、アプリ（Mock Government・API・Worker・Web UI）。
- 起動するたびに新しい台帳で、まっさらなデモから始まります。`docker compose down` で全データが消えます。
- 下の「起動」の手順（`make up`）と同じポートを使うので、両方を同時には動かせません。
- Apple Silicon では、xrpld を amd64 エミュレーションで動かします（xrpld の公式パッケージは amd64 版のみ）。

## 必要なもの（開発用の起動）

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
| http://localhost:5173 | Web UI（立場ごとのアプリの一覧） |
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
3. 受け取った RLUSD を、通常の Payment でドナー口座に送ります。必要な額は、下の「金額の倍率」で決まります。

#### 金額の倍率（`DEMO_AMOUNT_SCALE`）

初期データの金額（予算・給付額・世帯上限）は、下の「デモ用アカウント」の表の値に倍率を掛けたものです。既定の倍率は、ローカルでは 1、Testnet では 0.01 です。環境変数 `DEMO_AMOUNT_SCALE` で変えられます。

| 用途 | 倍率 | 予算（市 / 県 / 国） | ドナー口座に送る額の目安 |
|---|---|---|---|
| Testnet での開発と `make test-e2e NETWORK=testnet` | 0.01（既定） | 0.2 / 0.4 / 1 | 各 2 程度（市は PoC テスト用に +0.015） |
| Testnet でのデモ録画 | 0.5 | 10 / 20 / 50 | 市 12 / 県 22 / 国 55（合計 89。faucet 1 回分の 100 に収まる） |

```bash
DEMO_AMOUNT_SCALE=0.5 make up NETWORK=testnet
```

初期データは一度しか入らないので、倍率を変えるときは先に `aid_testnet` を消します（Testnet 上のアカウントと残高はそのまま残ります）。

```bash
./scripts/services.sh stop
docker compose -f infra/compose.yaml exec -T postgres psql -U openaid -d aid -c 'DROP DATABASE aid_testnet WITH (FORCE)'
```

`make test-e2e NETWORK=testnet` は倍率を指定せずに（0.01 で）実行します。E2E 専用の DB に初期データを入れ直すので、デモ用の `aid_testnet` には影響しません。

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

| ドナー | 予算 | 条件 | 受け取り期限 |
|---|---|---|---|
| 南川市 | 20 | 被害スコア ≥ 0.3 → 1 | 7日 |
| 川守県 | 40 | スコア ≥ 0.5 → 1.5（≥ 0.8 なら 2）、65歳以上は +0.5 | 7日 |
| 国 | 100 | MK-01/02 かつスコア ≥ 0.8 → 3、再被災は +2 | **2分**（期限切れのデモ用） |

表の金額に倍率（既定はローカル 1、Testnet 0.01。「Testnet で動かす」を参照）を掛けた額が実際の金額です。世帯上限は 1 世帯あたり 6 で、全ドナーの合計に適用します。ドナーの優先順（市 → 県 → 国）に枠を埋めます。

## デモの流れ

立場ごとに別のアプリです。それぞれ別のタブで開き、そのアプリにログインして進めます（http://localhost:5173/ に一覧があります）。

| URL | 使う人 | ログイン |
|---|---|---|
| `/aid` | 被災者（スマホ向け） | 模擬政府の住民番号と PIN |
| `/donor` | 支援団体（市・県・国） | 団体を選ぶ |
| `/coordinator` | 南川市 災害対策本部 | 職員としてログイン |
| `/audit` | 独立監査人 | 監査人としてログイン |
| `/give` | 個人の寄付者 | ログインなし（ブラウザ内のウォレット） |

団体・職員・監査人のログインはデモ用で、組織を選ぶだけです（API は組織をヘッダで受け取るだけで、本当の認証はしていません）。

初期データには、進行中の災害「2026年 南川 河川洪水」と支援プロジェクトが 1 件入っています。

### 災害の立ち上げ（運営 → 支援団体）

1. **運営**（`/coordinator`）で「災害を登録」を押す。被災した地区にチェックを入れ、地区ごとに連携する河川（気象庁 指定河川洪水予報）、被害の受付件数、雨量を入れる。発生日時は `2026-12-06 17:00` 以降にする（リポジトリに保存した気象庁の実電文がこの日のもの）。
   - 登録すると、気象庁の電文から各河川の最大警戒レベルを取り込み、データが 2 種類以上ある地区の被害スコアを計算する。「根拠を見る」で各データの値と出典を確認できる。
2. 同じ画面の「支援プロジェクトを作成」で、名前、1 世帯の上限、受付の締め切りを決める。
3. **支援団体**（`/donor`）に「参加を募集している支援」が出る。「参加する」で拠出額と給付条件（対象の被害スコア、1 人あたりの額、受け取り期限）を決める。拠出額は XRPL 台帳の口座残高で確認し、足りなければ登録できない。あとから「追加で拠出」もできる。

### 給付（被災者）

4. **被災者**（`/aid`）で `1001-0001`（PIN `1234`）でログインする。初回は「口座を開設する」を押す。ウォレットの生成、署名による所有証明、運営による有効化、Trust Line の署名（ブラウザ内）が自動で続く。鍵はブラウザから出ない。
5. ホームか「申請」タブから支援を開き、支援団体ごとの判定と受け取れる額（1 世帯の上限で調整済み）を確認して「申請する」。支援団体ごとに別の EscrowCreate が実行される。
6. ホームの「まとめて受け取る」か、明細の「受け取る」で EscrowFinish が実行され、着金する。明細の「台帳の記録を見る」で台帳上の生データを確認できる（Memo は割当 ID のみで、個人情報は含まない）。「口座」タブの残高は台帳から直接読んでいる。
7. 期限切れの例：`1002-0001` で申請し、南川市の分だけ受け取る。国の分は受け取り期限が 2 分なので、放置すると Worker が EscrowCancel を実行し、「期限切れ・ドナーに返還」になる。

### 確認（支援団体・監査）

8. **支援団体**：支援プロジェクトごとに、予算の内訳（給付済み / 拘束中 / 返還処理中 / 未割当）と、口座全体が XRPL 台帳と一致しているかを見る。給付条件は「条件を JSON で変更する」で新しい版として保存できる（すでに割り当てた分は元の版のまま）。
9. **監査**（`/audit`）：「全件を台帳と照合」で、全給付が台帳（Escrow オブジェクトと取引結果）と一致しているかを確認する。操作ログには、災害登録・プロジェクト作成・参加・追加拠出・団体登録・個人の寄付も残る。

### 新しい支援団体と個人の寄付

ドナーは種別を持ちません。自治体でも NGO でも企業でも、同じ仕組みで参加します。

10. **支援団体**（`/donor`）のログイン画面の「団体を新しく登録する」で団体名を入れる。団体専用の XRPL 口座が作られ、Worker が XRP の送付と RLUSD の受け取り設定を済ませる（数秒）。拠出額 0 で支援に参加できる。
11. **個人**（`/give`）で「新しいウォレットを作る」。ローカルでは「テスト用の XRP を受け取る」→「受け取りを設定する」→「テスト用の Mock RLUSD を受け取る」で準備できる。Testnet では faucet で XRP を受け取り、RLUSD は https://tryrlusd.com で受け取る（持っているウォレットのシードを読み込んでもよい）。
12. 寄付先（団体の拠出）を選んで額を入れ、「寄付する」。ブラウザで署名した Payment が団体の口座に届く。Memo には拠出の ID だけを入れる。API は台帳でその Payment を確認してから、届いた額を拠出額に加える。同じ取引を二度登録しても増えない。
13. 個人の画面に、自分の寄付（台帳の記録）と、寄付先の資金の行き先（給付済み・拘束中・返還処理中・未割当）が出る。団体の資金はまとめて扱うので、自分の寄付がどの被災者に届いたかまでは区別できない。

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
