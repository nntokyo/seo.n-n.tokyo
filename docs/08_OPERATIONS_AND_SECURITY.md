# 08. 運用・インフラ・セキュリティ設計書 (OPERATIONS & SECURITY)

> **プロジェクト名称**: SEO Analyzer  
> **本番ドメイン**: `seo.n-n.tokyo`  
> **本番サーバーホスト**: `ssh home` (社内本番サーバー)  
> **Gitリポジトリ**: `git@nntokyo:nntokyo/seo.n-n.tokyo.git` (branch: `main`)  
> **Webルート**: `/Datas/www/seo.n-n.tokyo`  
> **注意**: 本リポジトリは公開リポジトリのため、実パスワード・機密情報は一切記載せず、プレースホルダー表記とします。

---

## 1. 本番サーバー環境概要 & ローリング構成

個人運営の本番サーバー `home` 上でPM2、Docker PostgreSQL 16、Caddyリバースプロキシ、および **GitHub Webhook駆動のローリング自動デプロイパイプライン** により運用します。

```mermaid
flowchart TD
    Client["一般ユーザー / Webブラウザ"] -->|HTTPS (Port 443)| Caddy["Caddy v2 リバースプロキシ\n(/etc/caddy/Caddyfile)\n(Let's Encrypt 自動SSL / HTTP/3 / Zstd)"]
    
    subgraph CaddyProxy["Caddy ルーティング"]
        Caddy -->|/webhook| WebhookService["127.0.0.1:9104 (GitHub Webhook)"]
        Caddy -->|/api/*, /sse/*| BackendService["127.0.0.1:5601 (seo-backend)"]
        Caddy -->|/*| FrontendService["127.0.0.1:5600 (seo-frontend)"]
    end

    subgraph ZeroDowntimePipeline["ローリング・デプロイ (/deploy.sh)"]
        GitHub["GitHub Push Event\n(main branch)"] -->|HMAC-SHA256署名| WebhookService
        WebhookService -->|非同期実行| DeployScript["ローリング・デプロイスクリプト\n(/Datas/www/seo.n-n.tokyo/infra/deploy.sh)"]
        
        DeployScript --> Step1["1. 依存関係インストール (pnpm install)"]
        Step1 --> Step2["2. DBマイグレーション適用 (prisma migrate deploy)"]
        Step2 --> Step3["3. バックグラウンド並列ビルド (pnpm build)"]
        Step3 --> Step4["4. PM2 reload (旧プロセス稼働維持のまま新プロセス起動)"]
        Step4 --> Step5{"5. 内部ヘルスチェック (HTTP 200確認)"}
        Step5 -- 成功 --> StepOK["デプロイ完了"]
        Step5 -- 失敗 --> StepFail["🚨 自動ロールバック (旧バージョン継続稼働)"]
    end

    BackendService --> PostgreSQL["Docker PostgreSQL 16 (Port 5432)\nDB: seo / User: seo"]
    BackendService --> Redis["Redis 7 (Port 6379)\n(BullMQ & キャッシュ)"]
```

---

## 2. システムがダウンしない耐障害性・高可用性アーキテクチャ

本システムでは、以下の5重の保護機構により旧成果物をビルド完了まで維持し、PM2 reloadとヘルスチェックで停止時間を最小化します。ただしfrontend/backendは各1インスタンスのfork modeであり、厳密な無瞬断は保証しません。

### ① 事前ビルドによる旧バージョン稼働維持（No Pre-kill）
一般的なデプロイスクリプトでは「プロセス停止 ➔ ビルド ➔ 起動」を行ってしまい数分間のダウンタイム（502 Bad Gateway）が発生しますが、本システムでは **「旧プロセスがリクエストを処理し続けている間にバックグラウンドで新コードをビルド（pnpm build）」** します。

### ② PM2 reload によるGraceful Reload
ビルドが100%成功した後、PM2の `reload` コマンドを使用します。これにより、新プロセスが起動してリッスンを開始するまで旧プロセスがトラフィックを受け持ち、切替時の停止時間を最小化します。単一forkプロセス構成のため、短い接続影響が発生する可能性があります。

### ③ 自動ヘルスチェック & 即時ロールバック機構
新プロセスのリロード後、内部エンドポイント（`http://127.0.0.1:5601/api/health` および `http://127.0.0.1:5600/`）に対して最大60秒間のヘルスチェックを実行。もし起動失敗や例外が発生した場合は、**即座に直前の正常コミットへ `git reset --hard` し、依存の部品も前の lockfile で入れ直して、旧バージョンへ復元** させます。

### ④ Caddyリバースプロキシの自動フォールバック & エラーハンドリング
Caddyはバックエンドやフロントエンドへの接続をヘルス監視し、仮に通信エラーが発生した場合でも `flush_interval -1` と適切なタイムアウト制御によりクライアントへのパケットドロップを防止します。

### ⑤ 排他制御 (flock) による二重デプロイの完全防止
連続したGit PushやWebhookの重複受信があっても、`flock` ロックファイル（`/tmp/seo-n-n-tokyo-deploy.lock`）により多重実行を防止し、ビルドの破損を防ぎます。

---

## 3. インフラ諸元表 (Specification Matrix)

| 項目 | 本番設定値 | 役割・備考 |
|---|---|---|
| **公開FQDN** | `https://seo.n-n.tokyo` | Caddyによる自動Let's Encrypt SSL終端 |
| **Gitリポジトリ** | `git@nntokyo:nntokyo/seo.n-n.tokyo.git` | デプロイブランチ: `main` |
| **配置パス (BASE)** | `/Datas/www/seo.n-n.tokyo` | Webルート配下 |
| **フロントエンド** | `127.0.0.1:5600` (PM2: `seo-frontend`) | Next.js 16 UI / SSR |
| **バックエンド** | `127.0.0.1:5601` (PM2: `seo-backend`) | Fastify API / クローラー / Gemini |
| **GitHub Webhook** | `127.0.0.1:9104` (PM2: `seo-webhook`) | GitHub Pushイベント受信 & デプロイキック |
| **外部Webhookパス** | `https://seo.n-n.tokyo/webhook` | GitHubリポジトリ設定用URL |
| **データベース** | Docker PostgreSQL 16 (`127.0.0.1:5432`) | DB名: `seo`, ユーザー名: `seo` |
| **プロセスマネージャー** | PM2 (`ecosystem.config.cjs`) | 3プロセス統合管理 |
| **状態管理ファイル** | `/Datas/www/seo.n-n.tokyo/.state/deployed.sha` | 前回デプロイ成功Commit SHA |
| **ログ配置先** | `/Datas/www/seo.n-n.tokyo/logs/` | デプロイログ、PM2標準出力/エラーログ |

### PageSpeed APIの日次上限対応

PageSpeed Insights APIの成功結果は `.data/google-cache` に保存し、24時間は再利用します。7日を過ぎたファイルは消します。このディレクトリは公開領域およびGit管理の対象外とし、APIキーは保存しません。429発生時に自動再試行は行わず、期限切れキャッシュが存在する場合だけ暫定データとして返します。公開ハブでは、PageSpeed専用のシステムキーを、接続元ごとに1日100件、全体で1日5,000件の測定まで使用します。キーレスの呼び出しは禁止します。運用者はエラーに含まれる `project_number` と、Google Cloud Consoleで選択しているプロジェクトが一致することを確認し、必要に応じて `Queries per day` の上限変更を申請します。

---

## 4. GitHub Webhook の設定手順

GitHubリポジトリ（`git@nntokyo:nntokyo/seo.n-n.tokyo.git`）の Settings > Webhooks にて以下を設定します：

1. **Payload URL**: `https://seo.n-n.tokyo/webhook`
2. **Content type**: `application/json`
3. **Secret**: `.env` に定義した `DEPLOY_WEBHOOK_SECRET` と同一の文字列（HMAC-SHA256署名検証に使用）。**本番環境では必須**で、未設定の場合Webhookプロセスは起動に失敗します。開発時のみ `ALLOW_UNSIGNED_DEPLOY_WEBHOOK=true` で署名なしモードを明示的に許可できますが、`NODE_ENV=production` では無効です。
4. **Which events would you like to trigger this webhook?**: `Just the push event`
5. **Active**: 有効 (Check)


---

## 5. Prisma Migration 運用

本番デプロイでは `prisma db push` と `--accept-data-loss` を使用せず、リポジトリ管理されたmigrationだけを `prisma migrate deploy` で適用します。

- 開発時: `pnpm db:migrate:dev -- --name <migration-name>`
- 本番: `pnpm db:migrate:deploy`
- Client再生成: `pnpm db:generate`

初回導入用のbaseline migrationは `prisma/migrations/20260919000000_baseline/migration.sql` としてリポジトリ管理します。

既に同等スキーマが存在する本番DBでは、**DBバックアップ取得後に一度だけ** `pnpm db:migrate:baseline-existing` を実行してください。このコマンドは `PRISMA_BASELINE_EXISTING_DB=true` を設定して `infra/prisma-migrate-deploy.sh` を起動し、baselineを `prisma migrate resolve --applied` で登録してから未適用migrationをdeployします。成功後は `.state/prisma-baseline-20260919000000_baseline.resolved` が作成され、同一サーバーでの再resolveを防止します。

空の新規DBではbaselineフラグを使用せず通常の `pnpm db:migrate:deploy` / デプロイスクリプトを使用してください。baseline SQL自体が実行されて現在のスキーマを作成します。以後、破壊的変更はexpand/contract方式で段階的に行い、DB migrationのロールバックはアプリケーションのgit rollbackとは分離して扱います。

---

## 6. 認証セキュリティと永続化移行方針

ローカルパスワードは新規作成・変更時にNode.jsのscryptでハッシュ化します。旧PBKDF2-SHA512（10,000 iterations）で保存された既存ユーザーは、ログイン成功時にscryptへ自動rehashされるため、一括パスワードリセットは不要です。

- ログイン失敗: 同一メールアドレスで15分間に5回失敗すると15分ブロック
- メール認証コード: `crypto.randomInt()` による6桁コード
- 認証コード試行: 1コードあたり最大5回
- 認証コード再送: 60秒のクールダウン
- セッショントークン: 平文ではなくSHA-256ハッシュを保存

Google連携の認証情報は `.data/google-sessions` に暗号化して保存し、連携から7日で削除します。読めない記録は消さず、起動時に件数だけをログに出します。

現行のusers/sessionsは互換性維持のため `.data/auth/*.json` を継続利用します。次段階ではPrisma/PostgreSQLへ `AuthUser` / `AuthSession` / `EmailVerification` 相当のモデルを追加し、既存JSONを一度だけ読み込むmigrationスクリプトで移行します。移行完了まではJSONファイルをバックアップ対象とし、ファイル権限をサーバー実行ユーザーのみに制限します。

---

## 7. 外部リクエストのSSRF防御アーキテクチャ & プラットフォームセキュリティ運用

### 7.1 SSRF (Server-Side Request Forgery) 多層防御
即時URL診断、XMLサイトマップ検証、およびパッシブ・セキュリティレビュー（`/tools/security-review`）では、外部ユーザーが指定した任意のURLに対してサーバーサイドからHTTPリクエストを送信します。内部インフラやクラウドメタデータへの不正アクセスを完全に遮断するため、以下の多層SSRF防御を強制適用しています：

```mermaid
flowchart TD
    ReqURL["外部指定URL (例: https://target.example.com)"] --> ValidateScheme{"プロトコル検証\n(http / https のみ？)"}
    ValidateScheme -- NO (file://, gopher://等) --> BlockProto["🚨 遮断 (Invalid Protocol)"]
    
    ValidateScheme -- YES --> ResolveDNS["DNS名前解決 (A / AAAA レコード)"]
    ResolveDNS --> CheckPrivateIP{"プライベート / ループバック / メタデータIPか？\n(127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12,\n192.168.0.0/16, 169.254.169.254, ::1, fc00::/7等)"}
    
    CheckPrivateIP -- YES --> BlockIP["🚨 遮断 (SSRF: Forbidden Target IP)"]
    CheckPrivateIP -- NO --> SafeFetch["検証済みIPへのセキュアFetch実行\n(タイムアウト: 10秒 / 最大サイズ制限)"]
    
    SafeFetch --> CheckRedirect{"HTTP 3xx リダイレクト？"}
    CheckRedirect -- NO --> Finish["レスポンス取得 & パッシブ解析"]
    CheckRedirect -- YES (<= 3回) --> ReCheck["リダイレクト先URLを再検証 (プロトコル & IP検査)"]
    ReCheck --> CheckPrivateIP
    CheckRedirect -- YES (> 3回) --> BlockLoop["🚨 遮断 (Redirect Chain Exceeded)"]
```

1. **プロトコル制限**: `http:` および `https:` のみを許可し、`file:`, `ftp:`, `gopher:`, `javascript:` 等の特殊スキームは即時拒否。
2. **DNS名前解決とIPレンジ遮断**:
   - リクエスト直前にDNS名前解決を行い、解決先IPがRFC 1918プライベートアドレス、ループバック（`127.0.0.1`）、リンクローカル（`169.254.169.254` などのクラウドメタデータエンドポイント）、キャリアグレードNAT（`100.64.0.0/10`）、マルチキャスト等に該当する場合は通信を拒絶。
   - DNS Rebinding攻撃を防ぐため、名前解決されたIPアドレスを直接指定するか、再解決時の整合性を担保。
3. **リダイレクト追従の安全制御**:
   - リダイレクトは最大3回までに制限。リダイレクトの各ホップごとにURLプロトコルと解決先IPのSSRF検査を再実行。

### 7.2 プラットフォームセキュリティ保守 & Next.jsセキュリティ修正
- **Next.js セキュリティアップデート**: 公式セキュリティアドバイザリ（Server Actions, Image Optimizer, Cache Poisoning等）に即時追従し、最新の安定版Next.js 16.3へ継続追従。
- **グローバル404 Not Found 運用**: 本番環境における未一致URL、不正パストラバーサル試行、存在しないルーティングに対しては、Next.jsのカスタム404ページ（`global-not-found.tsx` / `not-found.tsx`）を適用し、システム内部パスの漏洩防止と正規サイト機能への安全な回帰導線を確保。
