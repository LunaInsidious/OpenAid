# 設計判断（暫定）

各項目: 判断 / 理由 / 採用しなかった案 / 見直しの要否

## D-01 Token Escrow の実現性
- **判断**: Trust Line 型トークン（RLUSD と同じ型）の TokenEscrow を、ローカル rippled 3.4.1 で検証済み。発行者は `asfAllowTrustLineLocking` と `DefaultRipple` を設定する。
- **確認したこと**: Create（ドナー残高から差し引かれ、Escrow オブジェクトに入る）、第三者による Finish、誤 fulfillment は `tecCRYPTOCONDITION_ERROR`、二重 Finish は `tecNO_TARGET`、期限前 Cancel と期限後 Finish はどちらも `tecNO_PERMISSION`、Cancel でドナーに返還される。
- Testnet でも TokenEscrow Amendment は有効。
- **公式 RLUSD での Escrow 可否（2026-12-09 更新）**: 発行者アドレスによって結果が異なる。
  - **ハッカソン指定の Testnet RLUSD 発行者 `rpcFL7MzZvGYFCihoUx9nrhhgAp4nSDdvG`**（XRPL Tech Primer p.6 に記載）: `allowTrustLineLocking` は **ON**。残高ゼロで EscrowCreate を実際に送信した結果は `tecINSUFFICIENT_FUNDS` だった。つまり許可のチェックは通過しており、Escrow は可能。
  - 別の Testnet 発行者 `rQhWct2fv4Vc4KRjRgMrxa8xPN9Zx9iLKV`: フラグは OFF で、結果は `tecNO_PERMISSION`。当初はこちらを公式と誤認して「ブロッカー」と判断していた。tryrlusd.com には「XRPL Testnet と Devnet は 2026-11-25 にリセットされ、RLUSD の発行者が新しくなった」と表示されている。`rQhWct…` はリセット前の発行者アドレスで、古い資料に残っていたものと思われる。
  - Mainnet（`rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De`）: XRPScan API で読み取っただけで、Mainnet には接続していない。Flags=0x819A0000 で、フラグは OFF。Mainnet RLUSD はハッカソンの対象外。
  - 判別の根拠: ローカルでの対照実験で、フラグ OFF なら `tecNO_PERMISSION`、ON なら `tecINSUFFICIENT_FUNDS` になることを確認済み。再現には `packages/xrpl/scripts/verify-token-escrow-permission.ts testnet <issuer>` を使う。
  - **判断（2026-12-09、ユーザー承認）**: Testnet では公式のテスト RLUSD（`rpcFL7…`）を使う。ローカルは自前の Mock RLUSD のまま。ドナー口座への RLUSD は、tryrlusd.com で受け取ったものを手動で送る。faucet の上限（1 ウォレットにつき 24 時間で 100 RLUSD）に合わせ、デモの金額を 1/100 に縮小した（予算は 20/40/100、世帯上限は 6）。
  - **更新（2026-12-10）**: 倍率を環境変数 `DEMO_AMOUNT_SCALE` にした。既定はローカル 1、Testnet 0.01。Testnet でのデモ録画は 0.5（予算 10/20/50、合計 80）にして、faucet 1 回分の 100 RLUSD に収める。ローカルの Mock RLUSD は、E2E を繰り返しても尽きないよう各ドナーに 100000 発行する。
- 見直し: 要（Testnet への移行時）

## D-02 Damage Oracle のデータソース
- **判断**: 河川の信号に、気象庁 防災情報XML の **指定河川洪水予報（実データ）** を使う。PULL 型の長期フィード（`extra_l.xml`、数日分を保持）から `pnpm --filter @openaid/api jma:archive <dir>` で電文を取得し、`apps/api/fixtures/jma/<dir>/` に**原文のまま**保存する。保存済みのファイルは再取得しない（気象庁の PULL 型利用者への要請に従う）。
- Zone ごとに、災害の発生から期限までの**最大警戒レベル**を 1 つの観測値（`jma_flood_forecast`、peak_level / 5）にする。provenance には電文のファイル名と sha256 を記録する。
- 警戒レベルは `Kind/Name`（「レベル３…」）と `Kind/Code` の十の位（観測値: 10 = 解除、20/21 = レベル2、30 = レベル3）の両方から読み、食い違えばエラーにする。コード表を推測で埋めないため。
- デモでは、架空の南川市の Zone を実在の予報区域に対応づけ、2026-12-06 の北部九州の実イベントをリプレイする: MK-01 → 六角川（890904000100、レベル3）、MK-02 → 牛津川（890904000300、レベル2）。MK-03（丘町）は指定河川がないので対応なし。架空の市に実在の自治体名を使わないため、市は架空のまま。
- 合成データの `river_gauge` は flood-2026 から外した（洪水予報は水位計から作られる情報で、同じ物理量を二重に数えないため）。降雨・衛星・浸水モデル・被害報告は引き続き合成。
- 採用しなかった案: JRC 統一河川情報システム（行政向けの業務システムで公開 API なし）、JARTIC・FASTALERT（契約ベースと見られ、締切までに利用できない。いずれもページ内容は未確認）。
- 見直し: 大雨警報（市町村単位）・土砂災害警戒情報の追加、雨量の実データ化、評価結果のハッシュを XRPL に記録。

## D-03 ドナー鍵管理（2026-12-09 改訂: ドナー自身が署名する）
- **判断**: 運営（API・Worker）はドナーの鍵を持たない。ドナーの口座から出る取引（`EscrowCreate`、登録時の `TrustSet`）は、Worker が未署名のまま「署名依頼」として `xrpl_jobs` に置く（`awaiting_signature`、`unsigned_tx`）。ドナーは自分の鍵で署名し、署名済みの blob だけを `POST /api/signing-requests/:id` に返す。
- API は返ってきた blob を次の点で検証してから受け付ける（`verifySignedRequest`）。署名が有効で、署名鍵が依頼の口座のマスターキーであること。署名者が埋める項目（Sequence・Fee・LastLedgerSequence など）以外が依頼と完全に一致すること。手数料が 1000 drops 以下であること。LastLedgerSequence が検証済み台帳から 200 以内であること。受け付けた blob は Worker が送り、以後は運営の取引と同じく hash で確定させる。
- ドナー側の署名手段は 2 つ。どちらも同じ関数（`signPendingRequests`）とドナー自身のルール（`refuseReason`）を使う。
  - **署名エージェント**（`pnpm --filter @openaid/api donor-agent`）: ドナーが自分のマシンで動かす。依頼を 1 秒ごとに取りに行き、ルールに合うものに自動で署名する。手間は運営の自動署名と同じ。API とは HTTP だけで話し、API の内部コードを使わない。
  - **ブラウザ**: 支援団体ポータルの「署名待ち」。鍵はそのブラウザの localStorage にだけ置く。ボタンで署名するか、ページを開いている間だけ自動で署名する。
- ドナーのルール: 同じトークンであること、返還期限（`CancelAfter`）と条件（`Condition`）が付いた Escrow であること、自分あてでないこと、1 件の上限額以内であること。`TrustSet` は同じトークンのときだけ。それ以外（ただの Payment など）には署名しない。合わない依頼は辞退し（`POST /api/signing-requests/:id/decline`）、Worker がジョブを失敗にして予算と世帯上限の枠を戻す。10 分署名されない Escrow の依頼も同じく失敗にする。
- 運営が送るのは、Operator の取引（口座の有効化、Credential、EscrowFinish、EscrowCancel）と、ローカル用テストトークンの発行者の取引だけ。EscrowFinish と EscrowCancel は誰が送ってもよい取引なので、ドナーの鍵はいらない。
- 新規登録の団体は、自分の口座アドレスを持って登録する。ブラウザで鍵を作る（そのブラウザにだけ保存）か、手元の口座のアドレスを入れる。`organizations.xrpl_seed` 列は削除した。
- デモの 3 ドナー（市・県・国）の鍵は、bootstrap が作った state ファイル（gitignore 済み）にある。各ドナーの署名エージェントがそこから読む。API と Worker は起動時に、state ファイルのドナーの鍵を読み捨てる（`connectXrpl`）。
- 署名依頼は 1 署名者につき 1 件ずつ出す（Sequence の順序を保つため）。そのため Escrow の作成は、ドナーの署名の往復の分だけ遅くなる（ローカルで 1 件 1〜2 秒）。
- 制約: マスターキーでの署名だけを受け付ける（Regular Key とマルチシグは未対応）。依頼の一覧と辞退は、ほかのドナー向け API と同じくデモ用のヘッダー認証（`x-demo-org`）。署名済み blob の受付は認証なしでよい（依頼の口座の鍵でしか通らないため）。
- 採用しなかった案: 運営による代理署名（元の方式。運営がドナーの資金を動かせてしまう）。HSM/KMS（鍵を運営の手元に置く点は変わらない）。

## D-17 ドナーの事前の約束（2026-12-09）
- **背景**: 課題の「速さ」の失敗は「評価・申請・承認が順番で、手作業」。これまでは運営が支援プロジェクトを作ったあと、各ドナーが 1 団体ずつ画面で参加していた。この手順が、災害から給付までの間に人の操作として残っていた。
- **判断**: ドナーは災害の前に「新しい支援ごとに出す額」と給付条件（Policy）を約束できる（`pledges`、1 団体 1 件）。運営が支援プロジェクトを作ると、約束のある団体はその場で参加する（`applyPledges`）。参加は手で参加するときと同じ処理（`joinProgramme`）で、口座残高による額の確認も同じ。まかなえない約束はその支援だけ参加せず、理由を監査ログと運営の画面に出す。参加順（＝世帯上限を埋める順）は約束の古い順。
- できた拠出には `pledge_id` を残し、約束から自動で参加したことを追えるようにした。参加後の拠出は通常の拠出と同じで、条件の変更や追加の拠出ができる。
- デモの 3 ドナーは、初期データの拠出と同じ条件で約束している。
- 効果: 災害の登録とプロジェクトの作成のあとは、被災者の申請から着金まで人の操作がない（Escrow はドナーの署名エージェントが署名する。D-03）。
- 台帳に載せない理由: 受給者が決まる前は Escrow の宛先を固定できない。約束の段階では資金を拘束せず、給付が決まったときにドナーが Escrow に署名する。
- 採用しなかった案: 災害の種類・地域で約束を絞る（いまは南川市の河川洪水しか扱わないため不要）。約束の段階で資金を運営の口座に預ける（運営がドナーの資金を持つことになる）。

## D-16 受給資格の XRPL Credential（2026-12-09、同日改訂: 発行者を模擬政府に移した）
- **判断**: 受給資格の証明は、模擬政府が自分の XRPL 口座から受給者の口座へ `CredentialCreate`（CredentialType = `OpenAid/VerifiedResident`）で発行する。中身は固定の文字列だけで、個人情報も地区も入れない。運営は発行しない。
- 発行を頼むのは被災者のブラウザ。模擬政府に、政府が出した本人確認の資格情報（JWT）と、受給者の口座の鍵による署名（jti と口座アドレスを含む文に対する署名）を渡す（`POST /xrpl-credentials`）。模擬政府は JWT の署名・期限・失効と、口座の鍵の署名を確かめてから発行する。だから運営は、本人のものでない口座に証明を発行させられない。
- 資格を失効させると（`POST /credentials/:jti/revoke`）、模擬政府はその資格情報で発行した証明を `CredentialDelete` で台帳から消す。
- 運営は証明を DB に持たず、台帳を直接読む。申請の受付時（API）と `EscrowCreate` の直前（Worker）に、政府の口座が発行した証明が検証済み台帳にあるかを確かめる（`ledger_entry`）。なければ受け付けない・署名しない。後者でジョブが失敗すると、予算と世帯上限の枠が戻る。
- 運営は政府の XRPL 口座のアドレスを、JWKS と同じく政府の公開エンドポイントから取得する（`/.well-known/xrpl-credential-issuer`）。ネットワークが違えば起動しない。
- 受給者の `CredentialAccept` は求めない。署名を 1 回増やさないため。台帳上の存在だけを確認する。
- 効果: 「この口座は政府の本人確認を通った」ことを、運営の DB を見ずに台帳で確かめられる。運営が DB を書き換えても、証明のない口座へは Escrow が作られない。失効は台帳に反映され、以後の給付が止まる。
- 制約: すでに作った Escrow は失効後も受け取れる（Escrow の受け取りは台帳上の条件と preimage だけで決まる）。政府の鍵は bootstrap が作ったテスト鍵で、模擬政府のプロセスだけが読む（API と Worker は読み捨てる）。
- 採用しなかった案: 運営が発行する（初版。運営が証明を偽れる）。証明に地区を入れる（個人に近い情報を公開台帳に載せることになる）。

## D-15 支援団体の新規登録と個人の寄付（2026-12-10）
- **判断**: ドナーは種別を持たない。誰でも団体名と自分の口座アドレスで登録でき、Worker が Operator からの XRP 送付 → 団体自身が署名する TrustSet の順に口座を準備する（`xrpl_jobs` の `activate_donor` → `donor_trust_set`。D-03）。
- 個人は 1 人ずつドナーにせず、団体の拠出（Contribution）に寄付する。ドナー × 受給者ごとに Escrow を作る設計なので、個人をドナーにすると Escrow の本数・ドナー側の準備金・鍵の管理が人数分に増えるため。
- 寄付は個人がブラウザで署名する Payment で、Memo（`openaid/gift`）に拠出 ID だけを入れる。API は tx hash から台帳上の検証済み Payment を読み、成功・宛先が拠出の団体の口座・`delivered_amount` がトークンであることを確かめてから、届いた額を拠出額に加える。tx hash を主キーにして二重登録を防ぐ。台帳で着金した分だけ予算が増えるので、予算が口座残高を超えない（D-12）。
- 拠出額 0 での参加を許す（寄付だけで始める団体のため）。
- 制約: 団体の資金はまとめて扱うので、個人の寄付がどの受給者に届いたかは台帳でも区別できない。寄付者に見せるのは、寄付先の拠出全体の内訳。
- 採用しなかった案: 個人ごとのドナー化（上記の理由）、寄付の按分による推定表示（推定を事実のように見せるため）。
- 見直し: 団体登録の審査（KYC）、団体の鍵の保管（KMS など）、寄付の受付期間・上限。

## D-04 世帯上限
- **判断**: Programme 単位で全ドナー合計に適用する（6）。ドナーの `priority` の順に枠を埋め、超過分は減額する（内訳に「household cap applied」と記録）。`household_grants` 行の `FOR UPDATE` で同時申請を直列化する。同じドナーから同じ世帯への有効な割当は部分 UNIQUE INDEX で 1 件に制限する。
- 返還（reverted）または失敗した割当は上限枠と予算を解放する。
- 見直し: ドナー別の上限が必要になったら Policy に追加する。

## D-05 被害度・再被災時の給付額
- **判断**: ドナーの Policy の `grant` で決める。`severity_tiers` のうち被害スコアが届く最上位の段の額を基本額とし（どの段にも届かなければ `base_amount`）、65 歳以上なら `elderly_bonus`、再被災なら `repeat_hit_bonus` を足す。その後、世帯上限（D-04）で減額する。
- 再被災は「同じ Zone コードで、過去の災害の最新評価が 0.3 以上」とする（`services/assessments.ts`）。
- 見直し: 再被災の判定を、Zone コードの一致ではなく地理的な重なりで行う。

## D-06 Programme / Contribution
- **判断**: `Programme`（災害・世帯上限・期間）1 : N `Contribution`（ドナー・予算・Policy のバージョン・優先度）。Phase はまだモデル化していない（請求期限はドナーの Policy で分けている）。
- 見直し: 要（緊急 / 復旧の Phase）。

## D-07 Policy
- **判断**: 宣言的な JSON（`eligibility` / `grant` / `claim_ttl_seconds` / `purpose`）。`policy_versions` に追記していき、割当は決定時のバージョンを保持する。評価は純粋関数で、根拠（checks と breakdown）を返す。保存前に静的検証する。
- 採用しなかった案: 任意コードの実行、汎用ルール DSL（AND/OR のネスト）。
- 見直し: 条件が増えたら AND/OR を導入する。

## D-08 Escrow の解除条件
- **判断**: PREIMAGE-SHA-256（DER 形式）。preimage はサーバが割当ごとに生成して DB に保存し、API からは返さない。請求時に Operator アカウントが EscrowFinish を代理送信する（受給者は手数料不要）。宛先は EscrowCreate の時点で固定されるため、第三者が送信しても資金は受給者にしか届かない。
- 意味: 「運営が請求を承認するまで解除できない」ことを台帳で保証する。資格判定の正しさ自体を台帳が保証するわけではない。
- 見直し: 受給者に fulfillment を渡し、受給者自身が Finish する方式も可能。

## D-09 本人確認
- **判断**: 独立した Mock Government（独自の DB とロール）が Ed25519 署名の JWT 資格証明を発行する。主体 ID と世帯 ID は RP ごとの HMAC による仮名（RP 間で名寄せできない）。Aid API は JWKS で署名・発行者・aud・exp を検証し、失効状態も問い合わせる。
- 採用しなかった案（今回は）: SD-JWT / BBS+ による選択的開示、XRPL DID による発行者鍵の解決。
- 見直し: 要。属性ごとの選択的開示と、DID による Trust Registry。

## D-10 失効
- Mock Government の `/credentials/:jti/status` に、セッション作成時に問い合わせる。セッション中の失効は反映しない。

## D-11 支援専用ウォレット
- **判断**: ブラウザで生成し、seed を localStorage に保存する（プロトタイプ）。所有はチャレンジ署名で証明する。有効化（準備金）は Operator が送付し、額は台帳の準備金設定から算出する。TrustSet は受給者がブラウザで署名する。
- 見直し: 要。鍵の復旧手段、準備金の回収（AccountDelete）、ウォレットアプリとの連携。

## D-12 予算の確保
- **判断**: 業務上の予算（DB）とウォレット残高（台帳）を分ける。割当時に `contributions` 行をロックし、有効な割当の合計が予算を超えないことを確認する。資金の実際の拘束は EscrowCreate。
- 見直し: 予算の合計がウォレット残高を超えないかの検証を追加する。

## D-13 給付後の使途制限
- **判断**: 実装しない。Policy の `purpose` は記録と表示のためだけで、給付後の RLUSD は受給者が自由に使える。
- 理由: 使途を台帳上で制限するには、受取先の許可リスト（加盟店）や Deposit Authorization、トークンの凍結が要り、プロトタイプの範囲を超える。
- 見直し: 復旧 Phase の住宅修繕などで必要になったら、加盟店の許可リスト方式を検討する。

## XRPL 書き込みの一貫性
- **判断**: XRPL への書き込みは Worker プロセスだけが行う（advisory lock で単一インスタンス）。API は `xrpl_jobs` に積むだけ（Outbox）。Worker は署名済み blob・hash・LastLedgerSequence を **送信前に** 保存し、その後は hash で確定判定する。LLS を過ぎても台帳になく、その区間の台帳が完全に揃っている場合のみ再署名する。同じ署名者の送信中 tx は 1 件までにして、Sequence の競合を避ける。
- 期限判定は壁時計ではなく **検証済み台帳の close time** で行う。
- 見直し: スループットが必要になったら Tickets を使う。

## Indexer
- **判断**: プロトタイプでは常駐 Indexer を作っていない。代わりに (a) Worker が自分の送った tx を hash で確定させ、(b) 監査画面の突合で DB と台帳（Escrow オブジェクト・Tx 結果）を比較し、(c) ドナー画面で台帳上の Escrow を keylet で照合し、DB に対応のないものを「untracked」として表示する。
- 見直し: 要（subscribe と account_tx の backfill による Projection）。

## Damage Oracle
- **判断**: 最大 6 種類のデータソース（気象庁 指定河川洪水予報・河川水位・降水量・SAR・浸水モデル・被害報告）を 0..1 に正規化し、固定重みのロジスティックモデルで統合する（`fusion-logistic-v0`）。欠損したソースは重みを再配分して補正し、信頼度に反映する。2 ソース未満は拒否する。入力 ID・特徴量・寄与度を保存する。
- flood-2026 では河川の信号に気象庁の実電文を使い、河川水位（`river_gauge`）は使わない（D-02）。`river_gauge` は過去の災害 flood-2024（再被災の判定用）の合成データにだけ残っている。
- 運営の災害登録では、地区ごとに気象庁の河川・被害受付件数・雨量を入れ、2 種類以上そろった地区だけ評価する。
- **制約**: 河川以外の入力値は合成データか職員の手入力で、重みは手で決めたもの（学習していない）。公式要件の「AI による評価」の最終形ではない。
- 見直し: 要（実データ: 国土交通省の水位、気象庁の解析雨量、Sentinel-1 SAR など。モデルの学習・評価）。

## 技術スタック
- TypeScript モノレポ（pnpm）、Hono、postgres.js、jose、xrpl.js 5、React + Vite、Vitest、Postgres 17（compose）、xrpl-up（rippled 3.4.1 standalone）。
- Damage Oracle は Python ではなく TS で API 内に実装した（モジュラーモノリス。プロトタイプの開発速度を優先）。
