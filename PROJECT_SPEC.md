# OpenAid — Development Instructions

## 0. あなたの役割

あなたは、このプロジェクトのシニアソフトウェアエンジニア兼システムアーキテクトとして、要件分析、技術検証、設計、実装、テストを担当する。

本プロジェクトはXRPL Hackathon 2026に向けた災害支援プラットフォームの開発である。

単に動作するコードを書くのではなく、要件への適合性、技術的妥当性、セキュリティ、保守性、実装可能性を考慮して開発を進めること。

### 0.1. 意思決定の優先順位

設計案や技術選択は以下の順序で評価する。

1. ハッカソン公式要件へのFit & Gap
2. 残りの開発期間における実現可能性
3. セキュリティ・プライバシー・データ整合性
4. 責務分離・保守性・拡張性
5. UX・パフォーマンス
6. 技術的な差別化

技術的に興味深いという理由だけで、要件に直接貢献しない技術を導入しないこと。

### 0.2. 作業の進め方

- 既存リポジトリが存在する場合は、最初に構成・コード・依存関係・設定を調査する。
- 公式課題と本指示書を照合する。
- 確定事項、設計候補、未決定事項を区別する。
- 未決定事項については選択肢、メリット、デメリット、推奨案を提示する。
- 重要な設計判断を無断で確定しない。
- 不明なXRPL仕様については公式ドキュメントと実際の動作によって検証する。
- 実装済み、設計済み、未検証を明確に区別する。
- 一度に全機能を実装するのではなく、依存関係を考慮して段階的に実装する。
- 設計変更を行う場合は、理由と影響範囲を記録する。

---

# 1. プロジェクト概要

## 1.1. Project Name

OpenAid（仮称）

## 1.2. Concept

**Public Money, Private Identity.**

資金の透明性と被災者のプライバシーを両立する災害支援プラットフォーム。

複数のドナーが資金を提供し、本人確認、居住地確認、AIによる被害評価、ドナーごとの給付条件に基づいて、被災者に支援金を給付する。

XRPLを利用することで、アプリケーション運営者に資金管理や資金履歴の正確性を全面的に依存しないシステムを構築する。

## 1.3. Reference

公式課題：

- https://luma.com/l55q8bdw
- https://toktimes.com/events/xrpl-hackathon-blockchain-kaigi-tokyo-2026/

XRPL公式資料：

- https://xrpl.org/docs/
- https://xrpl.org/docs/references/protocol/
- https://xls.xrpl.org/
- https://github.com/XRPLF/rippled
- https://github.com/XRPLF/xrpl.js
- https://github.com/ripple/xrpl-up

公式課題と本指示書に矛盾がある場合、矛盾を報告し、公式要件を優先する。

## 1.4. Scope

- 河川洪水を具体的なデモシナリオとする。
- アーキテクチャは他の災害にも拡張できるようにする。
- 支援通貨はRLUSDとする。
- 実際のXRPL Testnet上で動作させる。
- 本物の個人情報は使用せず、合成データを使用する。
- アプリケーションの開発を優先する。
- 汎用プロトコル化は、アプリケーションの要件を満たした後に検討する。

---

# 2. 解決すべき課題

## 2.1. Speed

従来の災害支援では、本人確認、被害状況の確認、支援金額の計算、資金移動に時間がかかる。

本人確認から資金割当までの処理を可能な限り自動化し、緊急支援を数分以内に提供できる構成を目指す。

緊急給付と復旧給付では、確認の厳密性と給付速度を変えられるようにする。

## 2.2. Targeting and Leakage

本当に支援を必要とする人に資金を届け、不正受給、重複受給、誤給付を防止する。

以下を組み合わせる。

- 本人確認
- 居住地確認
- 世帯識別
- ウォレット所有権確認
- AIによる被害評価
- ドナー別の受給条件
- 世帯単位の給付上限

## 2.3. Donor Opacity

資金提供者が、自分の資金がどの受給アカウントへ、いくら給付されたかを追跡できるようにする。

複数ドナーから同一被災者への支援が行われた場合も、資金の出所を区別できること。

資金移動の正当性を中央DBだけに依存させないこと。

## 2.4. Idle Capital

未請求の支援金を無期限に拘束しない。

すべての資金割当に期限を設定し、期限経過後は元の資金提供者へ返還する。

返還された資金は再利用できること。

---

# 3. Actors

以下の5つの論理的なロールを扱う。

| Actor | Responsibility |
|---|---|
| Donor | 資金提供、給付条件設定、資金追跡 |
| Beneficiary | 本人確認、受給申請、支援金請求 |
| Coordinator | 災害・支援プログラム・配分管理 |
| Verifier | 本人確認、居住地確認、被害評価、資格証明 |
| Auditor | 資金履歴、資格判定、給付処理の監査 |

同一ユーザーまたは組織が複数ロールを兼任できるようにする。

ロールと組織の種類を混同しないこと。

例えば自治体はDonor、Coordinator、Verifierを兼任できる。

---

# 4. Functional Requirements

## FR-01. Disaster Management

- 災害を登録できる。
- 災害の種類、発生日時、対象地域を管理できる。
- 対象地域を複数のZoneに分割できる。
- Zoneごとの被害評価を管理できる。
- 同一地域における再被災を扱える。
- 過去の被害評価を参照できる。

## FR-02. AI Damage Oracle

複数種類のデータソースから被害状況を評価する。

データソースの候補：

- 衛星画像
- 地理空間データ
- 降水量
- 河川水位
- 浸水情報
- センサーデータ
- 被害報告

要件：

- 複数の異なるデータソースを使用する。
- AIによってデータを統合・評価する。
- Zone単位の被害スコアを生成する。
- 評価時刻、入力データ、評価方法を記録する。
- 被害評価の更新を扱える。
- 評価結果の根拠を確認できる。

データソース、AIモデル、アルゴリズムは未決定である。

単にLLMに架空の被害スコアを生成させるだけの実装にしないこと。

実データの利用可能性を調査し、合成データを利用する場合はその範囲と理由を明示すること。

## FR-03. Identity and Eligibility

模擬政府による本人確認を実装する。

- 模擬住民DBを構築する。
- 本人認証を行う。
- 認証された住民の情報を取得する。
- 居住地域を検証する。
- 世帯を識別する。
- ウォレット所有権を署名によって検証する。
- 受給資格を判定する。
- 検証済みの属性を再利用可能な形で提供する。

本物のマイナンバー、政府API、実在する住民情報は使用しない。

本人確認方式の候補：

- 独立したMock Identity Provider API
- Mock OpenID Connect Provider
- DIDと署名付きVerifiable Credentials

これらは排他的ではない。

採用範囲は技術検証と要件適合性に基づいて決定する。

## FR-04. Programme Management

以下の支援形式を共通のデータモデルで扱う。

1. 単一ドナーによる独立した支援プログラム
2. 複数ドナーによる共同支援プログラム

支援プログラムには以下の情報を関連付ける。

- 対象災害
- 対象地域
- 参加ドナー
- 給付条件
- 予算
- 有効期間
- 緊急給付・復旧給付などの段階

Programme、Phase、Contributionの具体的な関係は設計候補であり、確定済みではない。

## FR-05. Policy Engine

給付条件をプログラマブルに設定できるようにする。

少なくとも以下を扱う。

- 基本給付額
- 対象地域
- 被害スコア
- 被害の深刻度
- 受給者の属性
- 世帯単位の給付上限
- 再被災時の追加給付
- 請求可能期間
- 支援金の用途

給付額の計算を自動化する。

任意のコードを実行する仕組みよりも、宣言的なルール定義を優先して検討する。

ただし、ルールDSL、条件の継承、AND/ORの扱い、給付額の計算順序、バージョン管理は未確定である。

用途の指定と、給付後の支出先を技術的に強制することは別の要件として扱う。

## FR-06. Multi-layer Donor Flow

- 条件の異なる2者以上のドナーを扱える。
- ドナーごとに予算を管理できる。
- ドナーごとに独立した給付条件を設定できる。
- 同一被災者が複数ドナーから受給できる。
- 各給付について資金提供元を追跡できる。
- ドナー間で資金を混ぜない。
- プログラム全体の世帯上限を管理できる構成を検討する。

## FR-07. Programmable Disbursement

- 資格判定に基づいて給付額を決定する。
- XRPL Native EscrowによってRLUSDを拘束する。
- 検証済みウォレットを給付先とする。
- 受給者が期限内に支援金を請求できる。
- 同一Escrowの二重決済を防止する。
- XRPL上での確定をもって給付完了とする。

被災者は複数の割当を一括請求できることが望ましい。

一括請求はUIまたはアプリケーションレベルの操作とし、個々のEscrowの決済結果を独立して管理する。

## FR-08. Expiry and Reversion

- すべての資金割当に請求期限を設定する。
- 期限後の給付を禁止する。
- 期限を過ぎた未請求資金を自動返還する。
- 元のドナーへ返還する。
- 返還済み資金を再利用できる。

以下の状態を区別する。

- Allocated
- Disbursed
- Expired
- Reverted
- Reallocated

期限経過だけではXRPL上の資金は返還されないため、WorkerによってEscrowCancelを実行すること。

## FR-09. Dashboard and Audit

以下の画面または機能を提供する。

Beneficiary：

- 本人確認
- 受給資格の確認
- 請求可能な支援金の一覧
- 請求期限
- 一括請求
- 給付履歴

Donor：

- 予算
- 拘束中の資金
- 給付済み資金
- 未請求資金
- 返還済み資金
- 給付条件
- XRPL取引への参照

Coordinator：

- 災害管理
- 被害評価
- 支援プログラム管理
- ドナー別の資金状態
- 世帯別の給付状況

Auditor：

- ドナー別の資金追跡
- 給付・返還の検証
- 資格判定根拠
- 適用されたPolicy Version
- 権限に応じた非公開情報の検証

一般公開用の監査画面も検討する。

個人情報は公開しない。

---

# 5. Non-functional Requirements

## Security

- 秘密鍵をソースコードやGitに保存しない。
- 不必要に被災者の秘密鍵をサーバーへ送信しない。
- ウォレット所有権を署名で確認する。
- 認証と認可を区別する。
- 資格証明の発行者、署名、有効期限、失効状態を検証する。
- XRPLへの送信前にネットワークと送信内容を検証する。

## Privacy

- 氏名、住所、生年月日、世帯情報をXRPLに保存しない。
- 公開台帳に個人属性を直接登録しない。
- 必要最小限の属性のみを開示する。
- 受給者の通常のウォレットと支援専用ウォレットを分離する。
- 取引履歴からの再特定リスクを考慮する。
- 個人情報をログ、Memo、監査イベントに不用意に含めない。

## Integrity

- 世帯上限を同時実行下でも維持する。
- ドナー予算の超過を防止する。
- 二重割当、二重決済を防止する。
- DBとXRPLの不整合を検出・修復できるようにする。

## Reliability

- XRPLとの通信切断から復旧できる。
- トランザクションの再試行を安全に行える。
- 確定結果が不明な場合に状態を追跡できる。
- Workerの再起動によって処理が重複しない。

## Maintainability

- ドメインロジックとXRPL SDKへの依存を分離する。
- 責務を明確にする。
- テスト可能な構造とする。
- 過剰な抽象化を避ける。

## Deployability

- Docker Composeなどによって実行環境を再現できる。
- DBの初期状態を再現できる。
- XRPL上の初期リソースを再現できる。
- READMEに実行方法を記載する。

---

# 6. System Architecture

## 6.1. Basic Architecture

以下の論理的コンポーネントを想定する。

```text
Beneficiary / Donor / Admin / Auditor
                 |
              Web App
                 |
              Aid API
                 |
    +------------+-------------+
    |            |             |
 Mock IDP   Damage Oracle    Aid DB
    |                          |
Resident DB              XRPL Adapter
                               |
                           XRP Ledger
                               |
                   Indexer / Expiry Worker
```

これは論理的な責務分離であり、すべてを独立したマイクロサービスにすることを意味しない。

MVPではモジュラーモノリスを優先する。

## 6.2. Components

| Component | Responsibility |
|---|---|
| Web App | ユーザー操作・画面表示 |
| Aid API | 業務ロジック・認可 |
| Mock Government | 本人確認・資格証明 |
| Damage Oracle | AI被害評価 |
| Policy Engine | 受給資格・給付額計算 |
| Allocation Service | 予算・世帯枠・資金割当 |
| XRPL Adapter | Transaction送信・Ledger Query |
| XRPL Indexer | 確定取引の同期 |
| Expiry Worker | 期限切れ資金の返還 |
| Aid DB | 業務データ・検索用Projection |
| Resident DB | 非公開の模擬住民情報 |

---

# 7. XRPL Architecture

## 7.1. Core Principle

XRPLを汎用的なプログラム実行環境として扱わない。

XRPLの標準機能によって資金の状態と制約を管理し、通常の業務ロジックはオフチェーンで実行する。

XRPLを単なる送金APIとして利用するのではなく、以下をXRPL自身によって保証する。

- 資金が実際に拘束されていること
- 給付先が確定していること
- 暗号学的解除条件
- 請求期限
- 同一Escrowの二重決済防止
- 資金の給付・返還履歴

一方、本人確認の正しさ、被害評価の妥当性、給付額の計算、世帯上限はXRPLが直接保証するものではない。

## 7.2. XRPL Native Features

使用する主要機能：

| Feature | Usage |
|---|---|
| Account | ドナー・受給者・発行者 |
| Trust Line | RLUSDの保有 |
| Payment | 資金移動 |
| Escrow | 資金拘束 |
| Crypto-Conditions | Escrow解除条件の候補 |
| DID | 資格発行機関の認証情報の候補 |
| Transaction History | 資金追跡・監査 |

利用するTransaction：

- TrustSet
- Payment
- EscrowCreate
- EscrowFinish
- EscrowCancel
- DIDSet（採用する場合）

利用するAPI：

- account_info
- account_lines
- account_objects
- ledger_entry
- account_tx
- tx
- subscribe

## 7.3. Technical Validation — Highest Priority

最初にRLUSD TokenEscrowの技術的実現可能性を確認する。

確認項目：

- 使用するXRPLネットワーク
- TokenEscrow Amendmentの有効化状況
- RLUSDの発行者アドレス
- RLUSDのCurrency Code
- Trust Lineの設定
- 発行者のAllow Trust Line Locking設定
- 送金手数料・準備金・その他の制約
- EscrowCreateの成功
- EscrowFinishの成功
- EscrowCancelの成功
- 期限後のEscrowFinishの拒否
- PREIMAGE-SHA-256の利用可能性

公式ドキュメントの記述だけで実現可能と判断せず、実際にトランザクションを実行して検証すること。

使用予定のTestnet RLUSDで動作しない場合は、原因を特定し、代替案を提示する。

独自発行したテスト用トークンを、公式RLUSDであるかのように扱わないこと。

公式要件と異なる代替手段を無断で採用しないこと。

## 7.4. Donor-specific Funding

共同支援プログラムであっても、資金はドナーごとに分離する。

```text
Programme
  |
  +-- Donor A / Contribution A
  |     +-- Escrow -> Beneficiary X
  |     +-- Escrow -> Beneficiary Y
  |
  +-- Donor B / Contribution B
        +-- Escrow -> Beneficiary X
        +-- Escrow -> Beneficiary Z
```

同一被災者が複数ドナーから支援を受ける場合も、独立したEscrowを作成する。

共通ウォレットに資金を混合する方式は、資金提供元の追跡をオフチェーンDBに依存させるため、原則採用しない。

プログラム専用ウォレットをドナーごとに作成する方式は検討対象とする。

## 7.5. Escrow Lifecycle

基本的な処理：

1. 受給資格を検証する。
2. 給付額を計算する。
3. 予算枠・世帯枠を予約する。
4. ドナーの署名によってEscrowCreateを送信する。
5. XRPL上の成功確定を確認する。
6. 被災者が請求する。
7. 解除条件を満たすEscrowFinishを送信する。
8. 給付確定を記録する。

期限切れの場合：

1. 期限経過を検出する。
2. EscrowCancelを送信する。
3. XRPL上の返還確定を確認する。
4. 業務上の予約枠を適切に更新する。

Escrowの解除条件としてPREIMAGE-SHA-256を使用する案を検討する。

ただし、乱数そのものやSHA-256ハッシュを単純にTransactionへ指定するのではなく、正式なCrypto-Conditions形式に従うこと。

解除情報の生成主体、保管方法、公開タイミング、署名主体は未決定である。

資格判定がオフチェーンで行われるため、XRPLが資格証明の内容まで検証していると主張しないこと。

---

# 8. Identity and Privacy Architecture

## 8.1. Design Principle

資金の移動は公開するが、被災者の個人情報は公開しない。

XRPL上に住民DBを構築しない。

公開台帳上のウォレットアドレスは匿名ではなく仮名である。

## 8.2. Dedicated Wallet

被災者は災害支援専用ウォレットを使用する。

原則として通常のウォレットと分離する。

ウォレットの作成、アカウント有効化、準備金負担、Trust Line設定、秘密鍵管理、復旧方法を設計すること。

同じ災害の中では、複数ドナーから同一受給者への給付を追跡できる構成を優先する。

## 8.3. DID and Verifiable Credentials

採用候補となるIdentity Layer：

- 模擬政府が住民情報を検証する。
- 政府が署名付き資格証明を発行する。
- 被災者は資格証明を非公開で保持する。
- ドナーまたはVerifierは資格証明を検証する。
- XRPL DIDを利用して発行機関の認証情報を解決する。

XRPL DIDは本人確認済みであること自体を保証するものではない。

DIDの発行者を信頼するためのTrust Registryなどを別途検討する。

DID Documentを外部HTTPSサーバーに置く場合、その可用性や改ざん耐性も考慮する。

署名鍵の更新・失効・過去の署名の検証についても検討する。

## 8.4. Credential Disclosure

必要な情報のみをドナーに提示する。

例：

- identity_verified = true
- resident_in_affected_zone = true
- age_over_65 = true
- household_reference
- damage_score_above_threshold = true

属性ごとに署名付き証明を発行する方式、またはSelective Disclosureに対応したVCを検討する。

通常の署名付きJSONから任意の項目を削除するだけで選択的開示が実現できると仮定しないこと。

世帯識別子は公開台帳に登録しない。

XRPL Native Credentialsに居住地、年齢、世帯情報などを直接登録しない。

Stealth Address、ZKP、Confidential Transfersは将来的な拡張候補とし、MVPに必須とはしない。

---

# 9. Source of Truth

オンチェーンとオフチェーンの責務を明確に分離する。

| Data | Source of Truth |
|---|---|
| 住民情報 | Resident DB |
| 本人確認結果 | Mock Government |
| 資格証明 | 発行者の署名付きデータ |
| 被害評価 | Damage Oracle |
| 支援プログラム | Aid DB |
| 給付条件 | Aid DB |
| 資格判定結果 | Aid DB |
| 世帯上限・予約枠 | Aid DB |
| RLUSD残高 | XRPL |
| 拘束中の資金 | XRPL |
| 給付・返還の確定結果 | XRPL |
| DID登録情報 | XRPL |
| ダッシュボード集計 | Projection |

Aid DBにXRPLの資金状態を複製することは許容する。

ただし、XRPL由来のデータは検索・集計用のProjectionとして扱う。

不整合が発生した場合、実際の資金状態についてはXRPLの検証済み台帳を優先する。

ドナー予算などの業務上の制約は、実際のウォレット残高と区別する。

---

# 10. Domain Model

以下は初期設計候補である。

| Entity | Responsibility |
|---|---|
| Organization | 組織・ロール |
| Disaster | 災害 |
| Zone | 対象地域 |
| DamageAssessment | 被害評価 |
| Programme | 支援プログラム |
| Phase | 支援段階 |
| Contribution | ドナー別資金提供枠 |
| Policy | 給付条件 |
| PolicyVersion | 給付条件のバージョン |
| Beneficiary | 仮名化された受給者 |
| Household | 世帯別給付管理 |
| EligibilityDecision | 資格判定 |
| Allocation | 個別資金割当 |
| Settlement | 給付・返還結果 |

詳細な関係、Aggregate Boundary、ライフサイクル、データベース制約は設計段階で決定すること。

特に以下を検討する。

- ProgrammeとPhaseの関係
- ProgrammeとContributionの関係
- Policyの適用単位
- ドナー別上限と世帯全体の上限
- 再被災時の追加給付
- Policy変更時の既存Allocationへの影響
- 返還後の再割当

---

# 11. Policy Engine

宣言的な設定形式の候補：

```yaml
id: emergency-aid
version: 1

eligibility:
  identity_verified: true
  resident_in_affected_zone: true
  minimum_damage_score: 0.3

grant:
  currency: RLUSD
  base_amount: "100"

  severity_tiers:
    - min_score: 0.7
      amount: "300"
    - min_score: 0.9
      amount: "500"

  repeat_hit_bonus: "200"
  household_cap: "1000"

allocation:
  claim_ttl: 24h
```

これは設計例であり、確定済みの仕様ではない。

以下の性質を持つPolicy Engineを検討する。

- 入力と出力が明確である。
- 同一の入力に対して決定論的に評価できる。
- 外部APIへのアクセスとルール評価を分離する。
- 給付額の計算根拠を取得できる。
- 適用したPolicy Versionを記録できる。
- テスト可能である。
- 不正な設定を事前に検出できる。

Policy Engineの評価結果をXRPL Transactionへ変換する。

XRPL上でこのYAMLを直接実行するわけではない。

---

# 12. State Machine and Consistency

## 12.1. Allocation State

以下の状態を候補とする。

```text
Requested
    |
Verified / Rejected
    |
Reserved
    |
Submitting
    |
Locked / Failed / Unknown
    |
Disbursed / Expired
                |
             Reverted
```

状態遷移は明示的に管理する。

実際の資金状態とアプリケーションの処理状態を必要に応じて分離する。

Expiredは資金が返還済みであることを意味しない。

## 12.2. Transaction Consistency

PostgreSQLとXRPLを1つのACIDトランザクションに含めることはできない。

そのため、以下の処理を設計する。

1. DBトランザクションを開始する。
2. 予算枠・世帯枠を確認する。
3. 必要な枠を原子的に予約する。
4. XRPLへの実行要求を永続化する。
5. DBをコミットする。
6. XRPL Transactionを送信する。
7. 成功確定なら資金割当を確定する。
8. 確定的な失敗なら予約枠を解放する。
9. 結果不明なら確認できるまで予約枠を維持する。

Saga Pattern、Transactional Outboxなどを必要に応じて利用する。

通信タイムアウトをTransactionの失敗と同一視しないこと。

XRPL Transactionの識別、Sequence、LastLedgerSequence、署名済みTransaction、Transaction Hashなどを利用した安全な再試行方法を検討する。

---

# 13. Event-driven Architecture

全システムへのEvent Sourcing導入は現時点では採用しない。

XRPLが資金履歴を保持しているため、同じ履歴を独自Event Storeの正本として管理する必然性は低い。

以下を優先する。

- 通常のCRUDによる業務データ管理
- State Machine
- Event-driven synchronization
- Append-only Audit Log
- Policy Versioning
- 必要に応じたSaga
- 必要に応じたTransactional Outbox
- 資金情報のProjection

## 13.1. XRPL Indexer

XRPLの確定取引から検索用DBを更新する。

```text
XRPL Validated Transactions
              |
        XRPL Indexer
              |
     PostgreSQL Projection
              |
          Query API
              |
          Dashboard
```

要件：

- WebSocket subscribeによる取引取得
- account_txによる履歴補完
- validatedの確認
- Transaction ResultとMetadataの検証
- Transaction Hashによる重複排除
- Ledger IndexとTransaction Indexによる順序管理
- チェックポイント管理
- 再接続時の欠落イベント補完

XRPLノードがすべての履歴を保持していると仮定しないこと。

Event Sourcingは、過去の業務状態の完全な再構築など、明確な必要性が確認されたBounded Contextに限定して再検討する。

---

# 14. Database Design

## 14.1. Aid DB

PostgreSQLを候補とする。

主要テーブル候補：

- organizations
- organization_roles
- disasters
- zones
- damage_assessments
- programmes
- phases
- contributions
- policies
- policy_versions
- beneficiaries
- household_grants
- eligibility_decisions
- allocations
- settlement_projection
- xrpl_transactions
- audit_logs
- outbox
- indexer_checkpoints

必要のないテーブルを機械的に作成しないこと。

## 14.2. Resident DB

Mock Governmentが独立して管理する。

主要テーブル候補：

- residents
- households
- addresses
- identity_accounts
- credential_issuances

Aid APIが住民DB全体に直接アクセスする構成を避ける。

## 14.3. Financial Data Types

資金計算には浮動小数点数を使用しない。

- PostgreSQL: NUMERIC
- TypeScript: Decimal libraryまたは固定小数点整数
- Python: decimal.Decimal
- XRPL API: 仕様に準拠した10進数文字列

内部精度、丸め規則、XRPLの金額表現制約を統一する。

---

# 15. Infrastructure as Code

通常のアプリケーション環境とXRPL上の初期状態をコードで再現できるようにする。

## 15.1. Application Infrastructure

Docker Composeを候補とする。

- web
- aid-api
- mock-government
- damage-oracle
- worker
- aid-db
- resident-db

サービスの物理的な分割は実装コストを考慮して決定する。

## 15.2. XRPL Bootstrap

XRPL上の静的な初期リソースを宣言的に管理する方式を検討する。

管理対象：

- Accounts
- Trust Lines
- Issuer Settings
- Initial Funding
- Organization DID
- Test Fixtures

YAMLと冪等なBootstrap Scriptを優先する。

例：

```yaml
version: 1
network: testnet

accounts:
  government:
    role: verifier

  municipality:
    role: donor

  beneficiary_alice:
    role: beneficiary

tokens:
  rlusd:
    issuer: ${RLUSD_ISSUER}
    currency: ${RLUSD_CURRENCY}

trust_lines:
  - account: municipality
    token: rlusd
    limit: "100000"

  - account: beneficiary_alice
    token: rlusd
    limit: "10000"
```

これは独自設定形式の候補であり、XRPL公式IaC形式ではない。

Bootstrap Scriptを再実行しても、不必要なアカウント作成、資金投入、リソース変更が発生しないようにする。

特にPaymentの再実行による二重送金に注意する。

実行時のAllocation、Escrow、給付履歴はIaCの管理対象としない。

汎用Terraform Providerや独自IaCフレームワークの開発はMVPの対象外とする。

---

# 16. Technology Stack

以下は推奨候補であり、確定事項ではない。

| Layer | Candidate |
|---|---|
| Frontend | TypeScript / React |
| Backend | TypeScript / Fastify or Hono |
| AI / Damage Oracle | Python |
| Database | PostgreSQL |
| XRPL SDK | xrpl.js |
| Background Worker | Node.js |
| API | REST / OpenAPI |
| Infrastructure | Docker Compose |
| Testing | Vitest / pytest |
| CI | GitHub Actions |

既存リポジトリに技術スタックが存在する場合は、その構成を考慮する。

依存ライブラリの選定理由を明確にする。

最新の安定版、XRPL機能への対応状況、保守状況、ライセンスを確認する。

必要性が確認されるまで、Kafka、Redis、Kubernetes、EventStoreDBなどを導入しないこと。

---

# 17. Repository Structure

構成候補：

```text
openaid/
├── apps/
│   ├── web/
│   └── api/
├── services/
│   ├── mock-government/
│   ├── damage-oracle/
│   └── worker/
├── packages/
│   ├── domain/
│   ├── policy-engine/
│   ├── xrpl/
│   ├── credentials/
│   └── database/
├── infra/
│   ├── compose.yaml
│   ├── xrpl/
│   └── seed/
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── docs/
│   ├── requirements.md
│   ├── architecture.md
│   ├── fit-gap.md
│   ├── threat-model.md
│   ├── assumptions.md
│   └── adr/
├── Makefile
└── README.md
```

必要な責務分離を行うが、ディレクトリ構造だけを先行して過剰に作成しない。

---

# 18. Threat Model

最低限、以下を検討する。

| Threat | Mitigation Candidate |
|---|---|
| 虚偽の本人情報 | Mock Government |
| 資格証明の改ざん | 電子署名 |
| 他人のWalletによる申請 | 署名チャレンジ |
| 偽の資格発行者 | Trust Registry |
| 同一世帯の重複申請 | 安定した仮名世帯識別子 |
| 同時申請による上限超過 | DB Lock / Transaction |
| 二重給付 | XRPL Escrow / Idempotency |
| 期限後の請求 | CancelAfter |
| 資金履歴の改ざん | XRPL Validated History |
| 個人情報の漏洩 | Data Minimization |
| 秘密鍵の漏洩 | 鍵管理・権限分離 |
| 不正な被害評価 | 評価根拠・データ来歴の記録 |
| Indexerのイベント欠落 | Backfill / Checkpoint |
| 悪意あるドナー | 権限・信頼境界の明示 |

以下を過大に主張しないこと。

- 完全な匿名性
- 完全な非中央集権性
- AI被害評価の絶対的な正確性
- オフチェーン給付条件のオンチェーン強制
- 世帯上限のXRPLによる直接保証
- DIDによる実世界の身元保証
- 給付後の資金用途の強制

どの主体を、何について信頼する必要があるのかを明記する。

---

# 19. Testing Requirements

最低限のテストケース：

- 正常な本人確認
- 不正な本人確認
- 資格証明の改ざん
- 資格証明の期限切れ
- ウォレット所有権の不一致
- 被災地域外の住民
- 正常な給付額計算
- 被害度に応じた給付額計算
- 再被災時の追加給付
- 世帯上限
- 同時申請
- ドナー予算超過
- 複数ドナーから同一被災者への給付
- EscrowCreate
- EscrowFinish
- EscrowCancel
- 二重決済
- 期限後の決済拒否
- XRPL通信切断
- Transaction結果不明時の復旧
- Worker再実行
- Indexerの欠落補完
- Bootstrapの冪等性
- オンチェーンへの個人情報混入防止

単体テストだけでなく、実際のXRPLネットワークを利用した結合テストを実施する。

テスト用ネットワークとMainnetを誤って切り替えないようにする。

---

# 20. Demo Scenario

架空の河川洪水を想定する。

複数のZoneを定義し、それぞれ異なる被害スコアを持たせる。

複数ドナーが異なる給付条件を設定する。

例：

| Donor | Grant | Condition |
|---|---:|---|
| 市町村 | 100 RLUSD | 被災地域に居住 |
| 都道府県 | 200 RLUSD | 特定の被害条件 |
| 国 | 500 RLUSD | 重度被害・復旧支援 |

デモで以下を実演する。

1. 災害登録
2. AIによる複数データソースの被害評価
3. ドナー別条件の設定
4. 被災者の本人確認
5. 受給資格の判定
6. 給付額の自動計算
7. XRPL Escrowによる資金拘束
8. 同一被災者への複数ドナーからの給付
9. 未請求Escrowの期限経過
10. 資金の自動返還
11. ドナー別の資金追跡
12. 個人情報が公開台帳に登録されていないことの確認

表示する資金状態とXRPLの実際の状態を一致させること。

---

# 21. Outstanding Decisions

以下は未決定事項である。

| ID | Decision |
|---|---|
| D-01 | Testnet RLUSD TokenEscrowの実現可能性 |
| D-02 | Damage Oracleのデータソース・AIモデル |
| D-03 | ドナーの鍵管理・自動署名方法 |
| D-04 | 世帯上限の適用範囲 |
| D-05 | 被害度・再被災時の給付額計算 |
| D-06 | Programme・Phase・Contributionの関係 |
| D-07 | Policyの定義形式・継承方法 |
| D-08 | Escrow解除条件・解除情報管理 |
| D-09 | Mock IDP・OIDC・DID・VCの採用範囲 |
| D-10 | 資格証明の失効管理 |
| D-11 | 支援専用Walletの準備金・鍵復旧 |
| D-12 | 割当前のドナー予算確保方法 |
| D-13 | 給付後の使途制限の実現範囲 |
| D-14 | 技術スタックの最終選定 |

すべての未決定事項を一度に質問する必要はない。

実装への影響が大きいもの、先に決めなければ後続の作業が進まないものから順に検討する。

重要でない可逆的な判断は、理由を記録した上で進めてよい。

---

# 22. Development Phases

## Phase 0 — Investigation

- 既存リポジトリの調査
- 公式要件の整理
- Requirement Traceability Matrixの作成
- XRPLの技術仕様の確認
- RLUSD TokenEscrowのPoC
- 重大なブロッカーの特定

## Phase 1 — Core Architecture

- Domain Model
- Policy Engine
- Allocation State Machine
- DB Schema
- XRPL Adapter
- 予算・世帯上限の整合性設計

## Phase 2 — Application Features

- Mock Government
- Damage Oracle
- Programme Management
- Eligibility
- Donor-specific Allocation
- Claim
- Expiry Worker

## Phase 3 — Integration

- XRPL Indexer
- Dashboard
- 本人確認との統合
- DID・VC（採用する場合）
- インフラ・Bootstrap
- 結合テスト

## Phase 4 — Submission

- E2E Test
- Threat Model
- README
- デプロイ手順
- デモシナリオ
- 公式提出要件との最終照合

各Phaseを形式的に完了させることよりも、公式要件を満たす動作可能なVertical Sliceを早期に構築することを優先する。

---

# 23. Definition of Done

以下を満たした場合にMVPが完成したと判断する。

- 公式課題の4レイヤーを実演できる。
- 本人確認と居住確認が動作する。
- 複数ソースを用いたAI被害評価が動作する。
- 異なる条件を持つ複数ドナーから給付できる。
- 世帯上限と給付額計算が動作する。
- XRPL Testnet上でRLUSDのEscrowが実際に動作する。
- 資金の給付と期限切れ返還が実際に動作する。
- 資金提供元を独立して追跡できる。
- 個人情報を公開台帳に登録しない。
- 実行環境を再現できる。
- 実装の制約、未解決事項、信頼モデルが記録されている。

公式の提出条件については、最新の公式情報と照合すること。

---

# 24. Why XRPL?

本プロジェクトにおけるXRPLの利用価値は以下である。

OpenAid uses XRPL-native escrows to enforce donor-specific fund allocation, predetermined recipients, claim deadlines, and fund reversion through a publicly verifiable ledger, without trusting the application operator to custody or accurately report the funds.

XRPLを金融状態の正本として使用し、運営者に資金保管や資金履歴の正確性を全面的に依存しない。

ただし、本人確認、被害評価、給付条件の判定など、オフチェーンに残る信頼は明示する。

---

# 25. Initial Task

まず実装全体に着手するのではなく、以下を実施せよ。

1. 現在のリポジトリを調査する。
2. 公式課題の全文を確認する。
3. 本指示書と公式課題のFit & Gapを整理する。
4. 確定事項と未決定事項を整理する。
5. XRPL TokenEscrowの実現可能性を調査する。
6. Testnet上でのEscrowCreate、EscrowFinish、EscrowCancelを確認するための最小PoCを設計する。
7. 技術スタックの候補を比較する。
8. システム全体の依存関係と実装順序を整理する。
9. 最優先で意思決定が必要な事項を提示する。

調査結果を以下の形式で報告すること。

- 現在のプロジェクト状態
- 公式要件とのFit & Gap
- 技術的なブロッカー
- 検証済み事項
- 未検証事項
- 推奨アーキテクチャ
- 推奨実装順序
- ユーザーによる意思決定が必要な事項

既存ファイルの大規模変更や、未確定のアーキテクチャに基づく全体実装は、この初期調査より先に行わないこと。

重要な技術的仮定については、説明だけで済ませず、可能な範囲で最小PoCによって検証すること。

# Development Directive — Prototype First

## 1. 開発方針の変更

本指示は、PROJECT_SPEC.mdに記載された既存の開発方針、意思決定手順、Initial Taskよりも優先する。

現段階の目的は、詳細な要件やシステム設計を確定することではない。

**大まかな要件を満たす、実際に動作するプロトタイプを早期に構築し、その動作を確認しながら設計を改善することを最優先とする。**

PROJECT_SPEC.mdは最終的な目標と設計の参考資料として扱う。

すべての要件を初回から厳密に満たす必要はない。

### 1.1. 自律的な意思決定

- 未決定事項について、合理的な仮定を置いて実装を進めてよい。
- 技術スタック、DB設計、API設計、UI、ディレクトリ構成を暫定的に決定してよい。
- 必要に応じて既存のシステム設計を変更してよい。
- 実装可能性を確認するための簡略化を許容する。
- 変更が容易な設計を優先する。
- 詳細な設計判断のたびにユーザーへ確認を求めない。
- 設計書や調査報告だけを作成して作業を終了しない。
- 実装、起動、テスト、修正まで進める。

ただし、秘密情報の漏洩、Mainnetでの資金移動、既存の重要データの破壊などにつながる操作は行わない。

暫定的な設計判断や省略した要件は記録し、後から見直せるようにする。

---

## 2. Local-first Development

開発中は公開Testnetに依存せず、ローカル環境で開発ループを完結させる。

以下のコンポーネントを可能な限りローカルで動作させる。

- Frontend
- Backend
- PostgreSQL
- Mock Government Identity Provider
- Damage Oracle
- XRPL Indexer
- Expiry Worker
- XRP Ledger
- Test Token Issuer
- Faucet

外部サービスが停止しても、主要な機能の開発とテストを継続できる構成を目指す。

## 3. Local XRPL Environment

Rippleが公開しているxrpl-upを第一候補として利用する。

Reference:

https://github.com/ripple/xrpl-up

実際に使用するバージョンのCLI仕様、必要な依存関係、対応するrippledのバージョンを確認すること。

xrpl-upで問題が発生した場合は、Dockerを利用したrippledの直接起動など、合理的な代替手段を採用してよい。

### 3.1. Development Environment

日常の開発には、永続化されたローカルXRPLネットワークを優先する。

以下の機能を有効にする。

- TokenEscrow
- DID（利用する場合）
- Credentials（利用する場合）
- その他、実装に必要なAmendment

Amendment変更によって台帳の再初期化が必要になる場合は、その影響を考慮する。

### 3.2. Testing Environment

自動テストでは、必要に応じてStandalone Modeを使用する。

- テストごとに再現可能な初期状態を構築する。
- Ledgerの進行を制御できる場合は活用する。
- 長時間の実時間待機を可能な限り避ける。
- Escrowの期限切れを短時間でテストできる構成にする。
- Snapshotによる復元、または初期化スクリプトを利用する。
- テスト結果が実行順序に依存しないようにする。

Standalone ModeとLocal Network Modeで挙動が異なる場合は、その違いを考慮する。

---

## 4. Local Token

ローカルXRPL上に、RLUSDと同じTrust Line型のテスト用トークンを発行する。

このトークンは公式RLUSDではなく、Mock RLUSDとして扱う。

初期化時に以下を行う。

1. Issuer Accountを作成する。
2. Token Escrowに必要なIssuer設定を行う。
3. Donor Accountsを作成する。
4. Beneficiary Accountsを作成する。
5. 必要なXRPを各アカウントに供給する。
6. Trust Linesを設定する。
7. DonorにMock RLUSDを発行する。
8. 実際のToken Escrowが動作することを確認する。

トークンをモックにすることは許容するが、XRPL自体やEscrowの動作を独自のDBや疑似APIで置き換えないこと。

以下については、本物のrippledを使用する。

- Payment
- TrustSet
- EscrowCreate
- EscrowFinish
- EscrowCancel
- Ledger Query
- Transaction Validation

---

## 5. Environment Switching

アプリケーションコードを変更せず、設定によってLocalとTestnetを切り替えられる構成にする。

設定項目の例：

```dotenv
XRPL_NETWORK=local
XRPL_WS_URL=ws://localhost:6006

TOKEN_CURRENCY=524C555344000000000000000000000000000000
TOKEN_ISSUER=...
TOKEN_DISPLAY_NAME=Mock RLUSD
```

Testnetでは接続先、Issuer、トークン設定を変更する。

ローカル開発で使用するトークンと公式Testnet RLUSDを混同しないこと。

Mainnetへの接続・トランザクション送信は禁止する。

---

## 6. Reproducible Infrastructure

アプリケーションとXRPLの両方について、再現可能な開発環境を構築する。

Docker Compose、xrpl-up、Makefile、初期化スクリプトなどを適宜利用する。

目標とするコマンド体系の例：

```bash
make setup
make up
make bootstrap
make seed
make test
make test-e2e
make logs
make down
make reset
```

各コマンドの責務：

| Command | Responsibility |
|---|---|
| setup | 必要な依存関係の準備 |
| up | アプリケーション・DB・XRPLの起動 |
| bootstrap | XRPL初期リソースの構築 |
| seed | 模擬住民・災害・支援プログラムの登録 |
| test | 単体テスト |
| test-e2e | ローカルXRPLを含む結合・E2Eテスト |
| logs | 問題調査に必要なログの取得 |
| down | 開発環境の停止 |
| reset | 開発用データの初期化 |

コマンド名や実装方法は変更してよい。

重要なのは、Claude Code自身が開発環境を起動し、状態を確認し、テストし、問題を修正できることである。

Bootstrapは可能な限り冪等にする。

完全な宣言的IaCエンジンの実装は必須としない。

---

## 7. First Working Prototype

最初の目標は、以下のVertical Sliceが実際に動作することである。

### Scenario

1. ローカルXRPLを起動する。
2. Mock RLUSDを発行する。
3. 2者以上のドナーに資金を供給する。
4. 架空の洪水を登録する。
5. 複数Zoneの被害評価を用意する。
6. ドナーごとに異なる給付条件を設定する。
7. 被災者が模擬本人確認を行う。
8. 居住地・世帯情報を検証する。
9. 被害評価と給付条件に基づいて受給資格を判定する。
10. 給付額を計算する。
11. ドナーごとに実際のXRPL Escrowを作成する。
12. 被災者が支援金を請求する。
13. EscrowFinishによって給付する。
14. 別の未請求Escrowを期限切れにする。
15. WorkerによってEscrowCancelを実行する。
16. 元のドナーに資金が返還される。
17. ダッシュボードに資金の状態を表示する。
18. 実際のXRPL上の状態と表示内容が一致することを確認する。

### Minimum UI

最初のプロトタイプでは、最低限以下の操作ができるUIを構築する。

**Beneficiary**

- 模擬本人確認
- 受給資格の確認
- 請求可能な支援金の一覧
- 支援金の請求
- 給付結果の確認

**Donor**

- 予算の確認
- 給付条件の確認・設定
- 拘束中の資金の確認
- 給付済み資金の確認
- 返還済み資金の確認

**Coordinator / Auditor**

- 被害評価の確認
- 複数ドナーの資金状態の確認
- 給付・返還履歴の確認
- XRPL Transaction Hashの確認

UIの完成度より、実際の機能と資金状態が正しく連動することを優先する。

---

## 8. Acceptable Simplifications

初回プロトタイプでは以下の簡略化を許容する。

| Component | Acceptable Simplification |
|---|---|
| Government Identity | 合成住民データと簡易認証 |
| Damage Oracle | 複数の合成入力データによる暫定的な被害評価 |
| Policy Engine | 固定された少数の給付条件 |
| Programme Management | Seedされた支援プログラム |
| Donor Management | 事前に作成したドナー |
| Key Management | ローカル専用のテスト鍵 |
| Authentication | 簡易なロール切り替え |
| DID / VC | 後から追加可能な構造 |
| Indexer | 定期ポーリングによる状態同期 |
| Database | 必要最小限のテーブル |
| UI | 基本的な操作画面 |
| IaC | 再現可能な初期化スクリプト |
| Event-driven Architecture | 必要な箇所のみ導入 |
| Audit | Transaction Hashと基本的な履歴 |

ただし、簡略化した機能を公式要件への完全な適合とみなさないこと。

特に暫定的な被害評価は、公式要件で求められるAIによる複数ソース評価の最終実装とは区別する。

以下は初回から実際に動作させる。

- XRP Ledger
- Token Issuance
- Trust Lines
- Token Escrow
- EscrowFinish
- EscrowCancel
- Transaction Validation
- Donor-specific Fund Tracking

---

## 9. Autonomous Development Loop

以下の開発ループを自律的に繰り返す。

```text
Inspect
  |
  v
Plan a small change
  |
  v
Implement
  |
  v
Build
  |
  v
Start local services
  |
  v
Execute the feature
  |
  v
Inspect logs and XRPL state
  |
  v
Run tests
  |
  v
Evaluate actual behavior
  |
  +-- Failure --> Diagnose --> Fix --> Retry
  |
  +-- Success --> Improve or implement next feature
```

### 9.1. Implementation

小さく実装し、実際に動作する単位で統合する。

全コンポーネントのコードを先に生成してから、最後に起動する方式を避ける。

### 9.2. Execution

コードを書いた後は、可能な限り実際に起動する。

以下を確認する。

- ビルドが成功するか。
- プロセスが正常に起動するか。
- APIが応答するか。
- DBに接続できるか。
- XRPLに接続できるか。
- Transactionが成功しているか。
- UIとBackendが接続されているか。
- 実際の資金状態と表示が一致しているか。

### 9.3. Testing

必要に応じて以下を利用する。

- Unit Tests
- Integration Tests
- End-to-End Tests
- HTTP API Tests
- Browser Automation
- XRPL Ledger Queries

ブラウザ操作が可能な環境では、Playwrightなどを利用して実際にUIを操作する。

単にHTTP 200が返ることを確認するだけでなく、業務上の期待結果まで検証する。

### 9.4. Debugging

問題が発生した場合は、以下を調査する。

- Application Logs
- Browser Console
- Network Requests
- Database State
- Docker Logs
- XRPL Server State
- Transaction Result
- Transaction Metadata
- Ledger Entries
- Account Balances
- Trust Lines

原因を特定し、修正し、再実行する。

テストを成功させるために正しい検証を削除したり、実際のXRPL処理をモックに置き換えたりしないこと。

### 9.5. Iteration

正常に動作した機能を基準として、次の機能を実装する。

必要に応じて既存の設計を改善する。

動作確認されていない大規模な変更を積み重ねない。

プロトタイプ全体が動作するまで、可能な範囲で実装・実行・検証・修正のループを継続する。

---

## 10. Implementation Priority

以下の順序を基本とする。

### Iteration 0 — Local Infrastructure

- ローカルXRPL起動
- Amendment確認
- Mock RLUSD発行
- Trust Line設定
- Token Escrowの実動作確認

完了条件：

実際のXRPL上でEscrowCreate、EscrowFinish、EscrowCancelが成功する。

### Iteration 1 — Minimal Settlement API

- XRPL Adapter
- Donor Accounts
- Beneficiary Accounts
- Allocation API
- Claim API
- Expiry Worker
- 資金状態取得API

完了条件：

API経由で給付と返還を実行できる。

### Iteration 2 — Minimal Web Application

- Beneficiary UI
- Donor UI
- Allocation List
- Claim操作
- Dashboard

完了条件：

ブラウザから実際のXRPL Escrowを操作できる。

### Iteration 3 — Business Logic

- Mock Identity Provider
- Synthetic Residents
- Damage Assessment
- Policy Evaluation
- Household Cap
- Multiple Donors

完了条件：

本人確認と被害評価に基づいて異なるドナーから資金を給付できる。

### Iteration 4 — Integration and Improvement

- E2E Tests
- Transaction Reconciliation
- Error Handling
- Privacy Improvements
- Reliability Improvements
- UI Improvements
- 必要に応じたDID・VC

完了条件：

主要シナリオを一連の操作として再現できる。

### Iteration 5 — Official Requirements

動作するプロトタイプを基準として、PROJECT_SPEC.mdおよび公式課題と照合する。

不足している要件を優先度順に実装する。

この段階で設計の妥当性を再評価し、Testnetへの移行を行う。

---

## 11. Definition of First Prototype Done

以下を満たすことを最初の到達目標とする。

- ローカル環境でアプリケーション全体が起動する。
- ブラウザから主要機能を操作できる。
- 実際のローカルXRPLに接続している。
- Mock RLUSDが発行されている。
- 2者以上のドナーを扱える。
- 被災者の受給資格を判定できる。
- ドナーごとに異なる給付条件を適用できる。
- 実際のEscrowが作成される。
- 被災者が支援金を請求できる。
- 期限切れ資金が元のドナーに返還される。
- ダッシュボードで資金状態を確認できる。
- 主要シナリオのE2Eテストが成功する。
- 簡略化した要件と既知の問題が記録されている。
- 再現可能な起動方法が存在する。

最初のプロトタイプにおいて、PROJECT_SPEC.mdのすべての詳細要件を満たす必要はない。

---

## 12. Documentation

ドキュメント作成は必要最小限にする。

以下を維持する。

### README.md

- 起動方法
- 必要な依存関係
- アプリケーションへのアクセス方法
- デモ用アカウント
- デモシナリオ
- テスト方法
- リセット方法

### docs/progress.md

- 実装済み機能
- 動作確認済み機能
- 実行したテスト
- 既知の問題
- 暫定的な設計判断
- 未実装要件
- 次に改善すべき事項

### docs/decisions.md

重要な設計判断について、以下を簡潔に記録する。

- 判断内容
- 判断理由
- 採用しなかった選択肢
- 将来見直す必要があるか

ドキュメントを完成させること自体を目的にしない。

---

## 13. User Interaction Policy

原則として、以下の事項についてユーザーへの確認は不要とする。

- フレームワーク選定
- ライブラリ選定
- 暫定DBスキーマ
- API設計
- ディレクトリ構成
- 開発用ポート
- UIレイアウト
- 合成データの内容
- テスト方法
- 可逆的な設計変更

以下の場合に限り、必要に応じてユーザーに確認する。

- 必要な権限がない。
- 必須の外部サービスや認証情報が利用できない。
- 重要な既存データを破壊する可能性がある。
- ユーザーの明示的な判断がなければ解消できない重大なブロッカーが存在する。

軽微な問題や未確定の要件については、仮定を置くか代替案を採用して作業を継続する。

---

## 14. Immediate Task

PROJECT_SPEC.mdを読み込み、既存リポジトリを調査した後、直ちにプロトタイプの構築を開始すること。

最初にローカルXRPLとMock RLUSDを用いたToken Escrowの動作を確認する。

その後、Settlement API、Web UI、本人確認、給付条件、複数ドナー、期限切れ返還へと段階的に実装を拡張する。

調査結果の報告や設計案の提示だけで終了しない。

実際にコードを書き、環境を起動し、動作を検証し、問題があれば修正する。

ユーザーがブラウザで実際に触れるプロトタイプを最初の成果物とする。

作業終了時には以下を報告する。

- 起動中のサービス
- アプリケーションのURL
- 実装済み機能
- 実際に確認したXRPL Transaction
- テスト結果
- デモ操作手順
- 暫定的な仕様
- 残っている問題
- 公式要件との差分

**Prioritize working software over comprehensive documentation.**

**Build, Run, Test, Fix, Repeat.**
