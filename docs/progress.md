# 進捗（2026-12-09 時点）

## 動作確認済み（実 rippled 上）

| 項目 | 確認方法 |
|---|---|
| ローカル XRPL（xrpl-up, rippled 3.4.1 standalone）、TokenEscrow Amendment 有効 | `xrpl-up amendment info TokenEscrow` |
| Testnet でも TokenEscrow / Credentials / DID が有効 | `xrpl-up amendment list --network testnet` |
| 冪等な Bootstrap（アカウント・発行者フラグ・Trust Line・初回発行） | 再実行してもすべて "exists / already" になり、追加の tx が出ない |
| Token Escrow: Create / 第三者 Finish / Cancel / 期限後 Finish の拒否 / 誤 fulfillment の拒否 / 二重 Finish の拒否 | `packages/xrpl/test/token-escrow.int.test.ts` |
| Crypto-Condition（PREIMAGE-SHA-256 の DER 形式） | 既知ベクタとの一致テスト |
| 模擬政府での本人認証 → 署名付き資格証明 → Aid API での検証（改ざん・失効の拒否） | E2E |
| 支援専用ウォレット: ブラウザで生成、署名による所有証明（他人の鍵の拒否）、Operator による有効化、ブラウザでの TrustSet | E2E とブラウザで手動確認 |
| 複数ドナー（3者）・ドナーごとに異なる条件・ドナーごとに独立した Escrow | E2E とブラウザ |
| 被害度の段階、65歳以上の加算、再被災の加算、Zone 条件、世帯上限による減額 | 単体テストと E2E |
| 同一世帯からの同時申請の直列化（合計がちょうど上限の 6、ドナーごとに 1 件） | E2E |
| 一括請求・個別請求 → EscrowFinish → 着金 | E2E とブラウザ |
| 期限切れ → Worker が EscrowCancel → 元のドナーに返還 → 予算が再利用可能になる | E2E とブラウザ |
| Policy の更新は新バージョンとして保存（他ドナーからの更新は 403）、割当は決定時のバージョンを保持 | E2E |
| 監査: 割当ごとの DB と台帳の突合（全件一致）、ドナー画面での台帳残高・Escrow 合計との照合 | E2E とブラウザ |
| 気象庁の指定河川洪水予報の自動取り込み（`jma-watch`）: 新しい電文を原文のまま保存、市の河川でレベル3以上なら運営に通知、通知から災害を登録、進行中の災害の被害評価を更新（D-20）。実フィードへの接続はこの環境では未確認 | E2E（実電文の再生） |
| XRPL 接続が切れたあとの自動の再接続（Worker・API・模擬政府・署名エージェント）。接続を切って戻す障害テスト | 結合テスト（ローカルの rippled） |
| 罹災証明による大口の給付: 模擬政府が区分を XRPL Credential で発行し、国の分は証明が出てから区分の額で追加申請できる。証明の取り消しで Credential を削除。地区の一括判定（個別調査の結果は上書きしない）（D-19） | E2E とブラウザ |
| 給付の根拠（評価・条件・内訳）の SHA-256 を EscrowCreate の Memo に記録し、監査で DB と照合。拘束後に DB の判定を書き換えると不一致になる（D-18） | E2E |
| 公開台帳上の tx に個人情報がない（Memo は割当 UUID と根拠のハッシュのみ） | ブラウザで tx の生データを確認 |
| `make reset` → `make up` でゼロから再現できる | 実施済み |
| 支援団体の新規登録（口座の作成・XRP の送付・Trust Line を Worker が実行）、拠出額 0 での参加 | E2E とブラウザ |
| 個人の寄付: ブラウザで署名した Payment（Memo は拠出 ID のみ）を台帳で確認して拠出額に加える。二重登録で増えない、Memo なし・宛先違いは拒否 | E2E とブラウザ |
| 個人の寄付だけで予算を持つ団体の Escrow から、被災者に給付される | E2E |
| **公開 Testnet**（自前の Mock RLUSD 発行者、通貨コード `MockRLUSD`）で同じシナリオが動く | `make up NETWORK=testnet` → `make test-e2e NETWORK=testnet` で 10 件すべて成功（約 4 分 20 秒） |
| **公式のテスト RLUSD（`rpcFL7…`）** で、個人寄付と新規ドナー登録を含む全シナリオが Testnet で動く | 2026-12-09、`make test-e2e NETWORK=testnet`（各ドナー 1 RLUSD、スケール 0.01）で PoC 2 件・シナリオ 10 件すべて成功（約 5 分 20 秒）。XRPL Credential の発行・確認（D-16）を加えた後も再実行して成功。接続先は `wss://testnet.xrpl-labs.com`（作業環境のプロキシが `s.altnet` への TLS を切るため） |
| 公式のテスト RLUSD 発行者 `rpcFL7…` の Escrow 許可（`allowTrustLineLocking` ON） | `verify-token-escrow-permission.ts testnet rpcFL7…` が `tecINSUFFICIENT_FUNDS`（許可チェックは通過）。D-01 |
| 被害評価の河川信号に気象庁 指定河川洪水予報の実電文を使う | `jma.test.ts`（警戒レベルの読み取り、窓内の最大値、Name と Code の食い違いの拒否） |

## 実行したテスト（最新）
- `make test`（2026-12-09）: api の単体テスト 16 件（Policy・Damage Oracle 10 件、気象庁電文 6 件）、xrpl の単体テスト 3 件 → すべて成功
- `make test-e2e`（2026-12-10、ローカル台帳、倍率 1）: Token Escrow PoC 2 件と E2E シナリオ 10 件 → すべて成功

## 発見して修正した問題
- Trust Line トークンの Escrow には `locked_balance` がない（MPT だけの概念）。Create 時にドナー残高から差し引かれる。テストの前提を修正した。
- ローカルの準備金は 5 XRP より大きい → ウォレット有効化の額を台帳の準備金設定から算出するようにした。
- PoC テストがアプリ用のドナーを使っていたため、台帳に DB で追跡されない Escrow が残った → ドナー画面で台帳と照合して "untracked" と表示するようにし、PoC はテストごとに専用ドナーを使うようにした。

## 実装済みだが E2E 未カバー
- 立場ごとのアプリ（`/aid` `/donor` `/coordinator` `/audit`）への UI 分割
- 運営による災害登録（地区・連携河川・被害受付件数・雨量の入力 → 気象庁電文の取り込み → 被害評価）、支援プロジェクトの作成、支援団体の参加・追加拠出（`services/setup.ts`）。E2E シナリオは seed 済みのプロジェクトを使っており、この流れは通っていない

## 既知の問題と制約
- 運営はドナーの鍵を持たない。ドナーの取引は署名依頼になり、ドナーが署名エージェントかブラウザで署名する（D-03）。デモの 3 ドナーの鍵は bootstrap が作ったテスト鍵で、各ドナーの署名エージェントだけが読む。Operator の鍵は運営のテスト鍵（KMS などは未使用）。
- 団体の新規登録は誰でもできる（認証なし）。登録のたびに Operator が XRP を約 7 送る（Testnet では faucet で補充）。
- 被災者のウォレット鍵は localStorage に保存している。復旧手段はない。
- ロール切替は簡易認証。ドナー API は `x-demo-org` ヘッダを見るだけで、詐称できる。そのため API と Mock Government は 127.0.0.1 にだけバインドする（他のマシンから届かない）。サーバとして公開する前に、組織認証（OIDC / API キー）の実装が必要。
- 常駐の Indexer（subscribe / account_tx の backfill）はない。DB と台帳の不整合は検出・表示するが、自動修復はしない。
- 失効の確認はセッション作成時だけ。
- Damage Oracle の重みは手で決めたもの（学習していない）。河川の信号だけが気象庁の実電文で、SAR・浸水モデルは合成データ、雨量・被害受付は seed では合成・災害登録では職員の手入力。
- Phase（緊急 / 復旧）のエンティティはない。大口の給付は罹災証明で分けている（D-19）。
- Escrow の送信は署名者ごとに 1 件ずつ（ローカルでは約 1 tx/秒/署名者）。
- EscrowCancel が失敗した割当は `expired` のまま残り、自動リトライしない（恒久的な失敗での無限ループを避けるため）。監査の突合では不一致として表示される。
- Testnet のトークンは公式のテスト RLUSD に切り替えた（発行者 `rpcFL7…`）。faucet の上限が 1 ウォレットにつき 24 時間で 100 RLUSD のため、デモの金額を 1/100 に縮小した。E2E を 1 回実行すると、受給者への給付で十数 RLUSD を消費する。Operator の XRP も 1 回あたり約 43 減る。
- 再被災の判定は「同じ Zone コードで、過去の災害の評価が 0.3 以上」という単純なルール。

## 未実装の要件（PROJECT_SPEC より）
- XRPL DID と Trust Registry、選択的開示 VC（SD-JWT など）
- 実データによる Damage Oracle（Python のモデル）
- 一般公開用の監査画面
- Indexer、チェックポイント、欠落の補完
- XRPL との通信切断時の E2E テスト、Worker 再起動時の E2E テスト（設計上は hash で確定判定する作りだが、テストはまだない）
- Playwright による UI の E2E テスト（今回はブラウザ自動操作で手動確認した）
- 公式提出要件で欠けているもの（`docs/fit-gap.md`）: デモ動画

## 次に改善すべきこと
締め切りは 12/11 23:59 JST。優先順位は `docs/fit-gap.md` の最後の節に従う。
1. Worker のクラッシュ・再起動、XRPL 切断の結合テスト
2. Indexer（account_tx の backfill）と、不整合の自動修復
