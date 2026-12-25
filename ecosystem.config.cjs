/**
 * PM2 起動設定
 *
 * 1. バックエンド (seo-backend: Port 5601)
 * 2. フロントエンド (seo-frontend: Port 5600)
 * 3. GitHub Webhook 自動デプロイ (seo-webhook: Port 9104)
 *
 * 本リポジトリは公開リポジトリのため、機密情報・パスワード・秘密鍵は一切含めません。
 * 接続情報・環境変数はサーバー上の .env (git除外) から安全に読み込まれます。
 */
// pm2 は前に渡した値を持ち続けるので、無いものは空で上書きする（バックエンドは空を未設定として扱う）
const fromEnv = (names) => Object.fromEntries(names.map((name) => [name, process.env[name] || ""]));

module.exports = {
  apps: [
    {
      name: "seo-backend",
      cwd: "/Datas/www/seo.n-n.tokyo/apps/backend",
      script: "dist/server.js",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
        PORT: "5601",
        HOST: "127.0.0.1",
        // 再読み込みのとき、pm2 はここに名前を書いたものしか渡さない。deploy.sh が読み込んだ .env から、バックエンドが使うものだけを渡す。
        // 誰でも使える /google/hub-data に回数の制限を入れるまで使わせない。初回の起動ではシェルの値も渡るので、空で上書きする
        GOOGLE_API_KEY: "",
        GOOGLE_PAGESPEED_API_KEY: "",
        ...fromEnv([
          "NEXT_PUBLIC_APP_URL",
          "ENCRYPTION_MASTER_KEY",
          "GOOGLE_CLIENT_ID",
          "GOOGLE_CLIENT_SECRET",
          "GOOGLE_REDIRECT_URI",
          "GOOGLE_WEB_RISK_API_KEY",
          "GEMINI_API_KEY",
          "GEMINI_MODEL",
          "ADMIN_EMAILS",
          "JEV_ENABLED",
          "TYPESAFE_API_KEY",
          "JEV_MODEL",
          "JEV_TIMEOUT_MS",
          "JEV_MIN_CONFIDENCE",
          "JEV_VALIDATE_GEMINI_OUTPUT",
          "SMTP_HOST",
          "SMTP_PORT",
          "SMTP_SECURE",
          "SMTP_USER",
          "SMTP_PASS",
          "EMAIL_FROM",
          "SENDMAIL_PATH",
          "ALERT_MONITOR_INTERVAL_MS",
        ]),
      },
      max_memory_restart: "768M",
    },
    {
      name: "seo-frontend",
      cwd: "/Datas/www/seo.n-n.tokyo/apps/frontend",
      script: "node_modules/next/dist/bin/next",
      args: "start -H 127.0.0.1 -p 5600",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
        PORT: "5600",
        HOST: "127.0.0.1",
        INTERNAL_API_URL: "http://127.0.0.1:5601",
        NEXT_PUBLIC_APP_URL: "https://seo.n-n.tokyo",
        NEXT_PUBLIC_DOMAIN: "seo.n-n.tokyo",
        // .envから明示的に渡し、動的な/ads.txtで参照できるようにする。広告は出さない。
        GOOGLE_ADSENSE_PUBLISHER_ID: process.env.GOOGLE_ADSENSE_PUBLISHER_ID,
      },
      max_memory_restart: "512M",
    },
    {
      name: "seo-webhook",
      cwd: "/Datas/www/seo.n-n.tokyo",
      script: "infra/webhook.mjs",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
        DEPLOY_WEBHOOK_PORT: "9104",
        DEPLOY_WEBHOOK_HOST: "127.0.0.1",
        DEPLOY_TARGET_BRANCH: "main",
      },
      max_memory_restart: "128M",
    },
  ],
};
