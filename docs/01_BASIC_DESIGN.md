# 01. システム基本設計書 & 全画面一覧 (BASIC DESIGN)

> **プロジェクト名称**: SEO Analyzer  
> **ドキュメント種別**: システム基本設計書（アーキテクチャ・全39画面一覧＋404ページ・業務フロー・非機能要件）  
> **版数**: 3.0.0 (全画面拡張 & パッシブセキュリティ・SEOガイド・ツールハブ統合版)

---

## 1. システム全体アーキテクチャ (分離アーキテクチャ)

本システムは、低遅延なリアルタイム単一URL監査、数千ページ規模の非同期ディープクロール、Google公式API統合、およびAI表示最適化（GEO/LLMO）を統合したハイパフォーマンスWebプラットフォームです。

フロントエンド（UI/SSR）とバックエンド（API/Worker/Crawler）は物理的プロセス・ポート・コードベースを完全に分離し、Caddyリバースプロキシによって統一FQDN（`https://seo.n-n.tokyo`）の下で透過的にルーティングされます。

```mermaid
graph TD
    Client["Webブラウザ (PC / モバイル)\nhttps://seo.n-n.tokyo"]
    Caddy["Caddy v2 リバースプロキシ\n(SSL終端 / HTTP3 / Zstd / SSEバッファ無効化)"]
    
    Client -->|HTTPS 443| Caddy

    subgraph CaddyRouting["Caddy URLルーティング"]
        Caddy -->|/webhook| WebhookWorker["Port 9104: GitHub Webhook Server\n(HMAC-SHA256署名検証 & ゼロダウンタイムデプロイ)"]
        Caddy -->|/api/*, /sse/*| BackendApp["Port 5601: バックエンド (Fastify / Node.js)\n(REST API, SSE Stream, Playwright, Gemini)"]
        Caddy -->|/* (UI, Pages)| FrontendApp["Port 5600: フロントエンド (Next.js 16)\n(React 19, shadcn/ui, Tailwind v4, D3.js)"]
    end

    subgraph BackendWorkers["バックエンド内部処理 & キュー基盤"]
        FastWorker["Fast HTML Analyzer (Cheerio)"]
        BrowserWorker["Headless Chromium Cluster (Playwright)"]
        AiWorker["AI / GEO Engine (Google Gemini 3.8 Flash API)"]
        GoogleHub["Google API Hub (PSI, Search Console, Web Risk, Indexing)"]
        RedisStore[("Redis 7 (キュー & キャッシュ)")]
    end

    subgraph DataStore["永続データストア"]
        Postgres[("Docker PostgreSQL 16 (Port 5432 - DB: seo)")]
        Storage[("Cloud Storage / ローカル reports/")]
    end

    BackendApp --> FastWorker & BrowserWorker & AiWorker & GoogleHub
    BackendApp --> Postgres
    BackendApp --> RedisStore
    FrontendApp -.->|SSR内部フェッチ /api/*| BackendApp
```

---

## 2. システム高可用性 & ゼロダウンタイム原則

1. **完全非同期・独立稼働**: バックエンドで重いPlaywrightクロールやAI解析を実行中であっても、フロントエンドのNext.js UIの表示速度には一切影響を与えません。
2. **ゼロダウンタイム・デプロイ**: GitHub Webhook受信時、新コードのビルドとヘルスチェックが完全に通過するまで旧プロセスがトラフィックを処理し続けるため、デプロイ中も502エラーやダウンタイムは発生しません。
3. **自動ロールバック**: 新規コミットで万が一ビルドエラーや起動例外が発生した場合、自動的に直前の正常コミットへロールバックし、システム稼働を維持します。

---

## 3. 全39画面一覧マトリクス & インタラクティブUI設計規約

すべての画面において、表示されるボタン、タブ、リンク、アクションカードは単なる装飾（ダミーUI）であってはならず、クリック時に即座に状態変更・画面遷移・コピー・モーダル表示などのフィードバックを提供する完全なインタラクティブ性を備えます。

| 画面ID | 画面名称 | ルーティング (Frontend) | 連携バックエンドAPI |
|---|---|---|---|
| **SCR-01** | トップ / 即時URL診断 | `/` | `POST /api/v1/audit/quick` |
| **SCR-02** | 診断リアルタイム進捗 | `/audit/progress/:id` | `GET /sse/audit/:id` (SSE) |
| **SCR-03** | 総合診断ダッシュボード (アクションプラン含む) | `/audit/:id` | `GET /api/v1/audit/results/:id` |
| **SCR-04** | メタ不具合インスペクター | `/audit/:id/meta` | `GET /api/v1/audit/:id/meta-defects` |
| **SCR-05** | Raw vs Rendered DOM差分 | `/audit/:id/dom-diff` | `GET /api/v1/audit/:id/dom-diff` |
| **SCR-06** | AI表示 (GEO) シミュレータ| `/audit/:id/ai-preview` | `GET /api/v1/audit/:id/ai-preview` |
| **SCR-07** | 具体的修正コード提案 | `/audit/:id/proposals` | `GET /api/v1/audit/:id/proposals` |
| **SCR-08** | Core Web Vitals詳細 | `/audit/:id/cwv` | `GET /api/v1/audit/:id/cwv` |
| **SCR-09** | 構造化データ検証 | `/audit/:id/schema` | `GET /api/v1/audit/:id/schema` |
| **SCR-10** | ディープクロール管理 | `/crawl/new` | `POST /api/v1/crawl/start` |
| **SCR-11** | クロールリアルタイム進捗 | `/crawl/:sessionId` | `GET /sse/crawl/:sessionId` |
| **SCR-12** | 内部リンク有向グラフ | `/crawl/:sessionId/graph` | `GET /api/v1/crawl/:sessionId/graph` |
| **SCR-13** | リンク切れ (404) 一覧 | `/crawl/:sessionId/broken`| `GET /api/v1/crawl/:sessionId/broken` |
| **SCR-14** | サイト構造階層ツリー | `/crawl/:sessionId/tree` | `GET /api/v1/crawl/:sessionId/tree` |
| **SCR-15** | プロジェクト一覧・管理 | `/projects` | `GET /api/v1/projects`, `POST /api/v1/projects`, `PUT /api/v1/projects/:id`, `DELETE /api/v1/projects/:id` |
| **SCR-16** | プロジェクト統合ハブ・実行機能詳細 | `/projects/:id` | `GET /api/v1/projects/:id`, `POST /api/v1/audit/quick` |
| **SCR-17** | Time-Travel 履歴差分 | `/projects/:id/diff` | `GET /api/v1/projects/:id/diff` |
| **SCR-18** | GSC URL Inspection | `/google/inspect` | `POST /api/v1/google/inspect` |
| **SCR-19** | Google Indexing 通知 | `/google/indexing` | `POST /api/v1/google/index-publish` |
| **SCR-20** | llms.txt 自動合成ツール | `/tools/llms-txt` | `POST /api/v1/tools/generate-llms-txt`|
| **SCR-21** | PDFレポート出力 | `/reports/:id` | `GET /api/v1/reports/:id/pdf` (または `/api/v1/audit/results/:id/pdf`) |
| **SCR-22** | 監視アラート・通知設定 | `/settings/alerts` | `GET /api/v1/settings/alerts`, `POST /api/v1/settings/alerts`, `POST /api/v1/settings/alerts/test` |
| **SCR-23** | Google APIアカウント連携 | `/settings/integrations` | `GET /api/v1/integrations/google/auth-url`, `GET /api/v1/integrations/google/session`, `POST /api/v1/integrations/google/disconnect` |
| **SCR-24** | チーム・メンバー管理 | `/settings/team` | `GET /api/v1/team/members`, `POST /api/v1/team/members`, `DELETE /api/v1/team/members/:id` |
| **SCR-25** | APIキー・Webhook管理 | `/settings/api-keys` | `GET /api/v1/settings/api-keys`, `POST /api/v1/settings/api-keys`, `DELETE /api/v1/settings/api-keys/:id` |
| **SCR-26** | サイトマップ&ハブ・カノニカル分析 | `/tools/sitemap-analyzer` | `POST /api/v1/tools/validate-sitemap` |
| **SCR-27** | Google公式統合ハブ (PSI/GSC/GA4/Gemini/SEO機会) | `/google/hub` | `POST /api/v1/google/hub-data` |
| **SCR-28** | ユーザー認証 (ログイン・新規登録) | `/login` | `POST /api/v1/auth/login`, `POST /api/v1/auth/register`, `POST /api/v1/auth/google/callback` |
| **SCR-29** | マイページ (アカウント・プロファイル管理) | `/account` | `GET /api/v1/auth/me`, `PUT /api/v1/auth/profile`, `PUT /api/v1/auth/password`, `PUT /api/v1/auth/email`, `POST /api/v1/auth/verify-email`, `POST /api/v1/auth/logout` |
| **SCR-30** | プラットフォーム管理画面 (スーパー管理者専用) | `/admin` | `GET /api/v1/admin/stats`, `GET /api/v1/admin/users`, `PUT /api/v1/admin/users/:id/role`, `GET /api/v1/admin/projects` |
| **SCR-31** | 公開サイト・パッシブセキュリティレビュー | `/tools/security-review` | `POST /api/v1/tools/security-review` |
| **SCR-32** | トピッククラスター分析 | `/crawl/:sessionId/clusters` | `GET /api/v1/crawl/:sessionId/clusters` |
| **SCR-33** | SEO実践ガイド一覧・ハブ | `/guides` | フロントエンド静的・動的ガイド目次 |
| **SCR-34** | SEO診断完全ガイド | `/guides/seo-diagnosis` | フロントエンド実践解説ガイド |
| **SCR-35** | XMLサイトマップ活用ガイド | `/guides/xml-sitemap` | フロントエンド実践解説ガイド |
| **SCR-36** | llms.txt導入・AI最適化ガイド | `/guides/llms-txt` | フロントエンド実践解説ガイド |
| **SCR-37** | 目的別ツール一覧ハブ | `/tools` | 単体ツール集約ナビゲーション |
| **SCR-38** | このサイトについて (About・運営方針) | `/about` | 運営情報・利用規約・免責事項 |
| **SCR-39** | プライバシーポリシー & 広告運用規約 | `/privacy` | プライバシーポリシー・AdSense・Cookie運用規約 |
| **ERR-01** | 404 Not Found 専用エラー画面 | `/not-found` (未一致URL全域) | `global-not-found.tsx` / `not-found.tsx` |

---

## 4. ユーザー認証・認可アーキテクチャ (AUTH ARCHITECTURE)

本システムは、セキュアなマルチテナント利用およびプロジェクト保護のため、**「メールアドレス＋パスワード認証」** および **「Googleアカウント認証 (OAuth 2.0)」** のハイブリッドログイン方式を採用します。

```mermaid
graph TD
    Client["フロントエンド (Web UI)"]
    AuthAPI["認証API (/api/v1/auth/*)"]
    GoogleAuth["Google OAuth 2.0 (Google Identity)"]
    UserStore[("ユーザーDB / セッションストア")]

    Client -->|メールアドレス + パスワード| AuthAPI
    Client -->|Googleでログイン (ワンクリック)| GoogleAuth
    GoogleAuth -->|OAuthコールバック (IDトークン/アクセストークン)| AuthAPI
    AuthAPI -->|Argon2/PBKDF2 ハッシュ検証 / Google検証| UserStore
    AuthAPI -->|JWT認証トークン (HttpOnly / Bearer) 発行| Client
```

### 認証方式 & メール検証の仕様
1. **メールアドレス＋パスワード認証**:
   - パスワードはソルト付き暗号化ハッシュ（PBKDF2 / Argon2）で不可逆暗号化して保存。
   - 新規登録時は「未認証（`emailVerified: false`）」状態となり、6桁のメール認証コードを発行・入力させる。
   - メールアドレス変更時は、新しいアドレスへ認証コードを送る。確認が済むまで、元のアドレスと認証状態を残す。
2. **Googleログイン (OAuth 2.0 / Google Identity)**:
   - Googleアカウントでワンクリックログイン。
   - Google側で本人確認済みであるため、初期状態で「メール認証済み（`emailVerified: true`）」として自動付与。
3. **セッション維持 & トークン管理**:
   - `JWT (JSON Web Token)` または暗号化セッションIDをCookie / Bearerヘッダーで管理。
   - ログインユーザーの所属組織（Organization）に応じたプロジェクト・監査履歴の完全分離。

---

## 5. 世界公開 (Public SaaS) 前提のデータ完全分離 & セキュリティ原則

本システム（`https://seo.n-n.tokyo`）はインターネット上に全世界公開されるため、不特定多数の利用者が同一システムにアクセスします。情報漏洩および不正操作を完全に防止するため、以下の**「テナント完全分離規約」**を厳格に適用します。

### ① プロジェクト・監査履歴の完全秘匿（ゼロリーク原則）
- **未認証アクセス制限**: 未ログイン状態の第三者が `/api/v1/projects` にアクセスした場合、他人が登録したプロジェクトを1件たりとも返却してはならない（常に空配列 `[]` または要ログインエラー `401` を返却）。
- **ユーザー紐付け必須**: プロジェクト（ドメイン監視・監査履歴・差分比較）の作成・編集・削除は、認証済みアカウント（`userId`）の所有下でのみ実行可能。
- **認可チェック (IDOR防止)**: プロジェクト詳細 (`/projects/:id`) や差分 (`/projects/:id/diff`) の取得時、リクエスト元のユーザーが所有者または同組織メンバーでない限り `404 Not Found` または `403 Forbidden` を返却し、ID推測によるデータ漏洩を防止。

### ② メール未認証ユーザーのプロジェクト機能遮断規約
- **プロジェクト利用の前提条件**: メールアドレス認証が完了していないアカウント（`emailVerified: false`）は、プロジェクトの新規作成、編集、削除、一覧閲覧、詳細ダッシュボードの利用が完全に禁止される（403 Forbidden を返却）。
- これにより、使い捨ての不正メールアドレスによるスパムプロジェクト作成やサーバーリソースの枯渇を未然に防止する。

### ③ クイック即時診断のパブリック分離
- トップページ（`/`）で未ログインのまま実行される単一URLクイック診断結果は、登録済みユーザーのプライベートプロジェクトとは一切紐付けず、一時診断キャッシュ（TTL 24時間）として隔離処理する。
- 診断結果を永続監視・履歴追跡したい場合は、アカウント作成/ログイン後に「プロジェクトに追加」を行わせる。

### ④ Google APIトークン・GSC/GA4データの保護 & スーパー管理者専用ポリシー
- Google連携情報（リフレッシュトークン、アクセストークン、Search Console検索データ、GA4指標）は、該当する認証ユーザーのブラウザセッション・アカウントに厳密に閉じ込め、他の利用者に一切漏洩しない構造を維持する。
- サーバー環境変数（`GOOGLE_API_KEY`, `GEMINI_API_KEY`）は、プラットフォーム管理画面およびスーパー管理者（`role === 'ADMIN'`）のみが利用でき、一般テナントは自プロジェクトに個別設定したAPIキーのみが使用される。PageSpeed専用キー（`GOOGLE_PAGESPEED_API_KEY`）だけは例外で、接続元ごとの回数の上限の中で誰でも利用できる。
