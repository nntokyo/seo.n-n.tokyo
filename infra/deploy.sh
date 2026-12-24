#!/usr/bin/env bash
# ==============================================================================
# seo.n-n.tokyo ローリング・デプロイスクリプト
# ==============================================================================

set -uo pipefail

# ビルド・マイグレーションは本番の pm2（/usr/bin/node）・CI と同じ Node 22 で行う。
# ~/.nvm の「名前で最後の版」は使わない（Node 26 が入っていても選ばれないように。#87）。
DEPLOY_NODE_DIR="${DEPLOY_NODE_DIR:-/usr/bin}"
export PATH="$DEPLOY_NODE_DIR:/usr/local/bin:/usr/bin:/bin:$HOME/.local/share/pnpm"
DEPLOY_NODE_VERSION=$(node -v 2>/dev/null || echo none)
case "$DEPLOY_NODE_VERSION" in
  v22.*) ;;
  *) echo "deploy requires Node 22 but got $DEPLOY_NODE_VERSION ($(command -v node || echo 'node not found'))" >&2; exit 1 ;;
esac
# デプロイは ryo で動く。PATH 上書き後も pm2-shim（webapp ユーザーの pm2 へ中継）を優先する
PM2_SHIM_DIR=/home/ryo/ops/security/pm2-shim
if [ -x "$PM2_SHIM_DIR/pm2" ]; then export PATH="$PM2_SHIM_DIR:$PATH"; fi
# package.json の packageManager に従い、デプロイ時も pnpm 12 を使用する。
if command -v corepack >/dev/null 2>&1; then
  corepack enable >/dev/null 2>&1 || true
fi

BASE="${DEPLOY_BASE:-/Datas/www/seo.n-n.tokyo}"
BRANCH="main"
BACKEND_NAME="seo-backend"
FRONTEND_NAME="seo-frontend"
BACKEND_PORT="5601"
FRONTEND_PORT="5600"
STATE_DIR="$BASE/.state"
STATE_FILE="$STATE_DIR/deployed.sha"
LOG_DIR="$BASE/logs"
DATA_DIR="$BASE/.data"
FRONTEND_DIR="$BASE/apps/frontend"
FRONTEND_BUILD_DIR="$FRONTEND_DIR/.next-build"
FRONTEND_PREVIOUS_DIR="$FRONTEND_DIR/.next-previous"
BACKEND_DIST_BACKUP="$STATE_DIR/backend-dist.previous"
LOCK="${DEPLOY_LOCK:-/tmp/seo-n-n-tokyo-deploy.lock}"

mkdir -p "$STATE_DIR" "$LOG_DIR" "$DATA_DIR"

ts() { date "+%Y-%m-%dT%H:%M:%S%z"; }
log() { printf '[%s] %s\n' "$(ts)" "$*"; }

# 排他ロック (並列デプロイ防止)
exec 9>"$LOCK"
if ! flock -n 9; then
  log "another deploy instance running, skipping"
  exit 0
fi

cd "$BASE" || { log "cd failed: $BASE"; exit 1; }

# 環境変数の読み込み (.env)
if [ -f "$BASE/.env" ]; then
  set -a
  # shellcheck source=/dev/null
  source "$BASE/.env"
  set +a
fi

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  log "git repository is not initialized: $BASE"
  exit 1
fi

REEXEC_MODE=false
if [ "${1:-}" = "--reexec" ]; then
  REEXEC_MODE=true
  CURRENT_LOCAL_SHA="${2:-initial}"
  shift 2
else
  CURRENT_LOCAL_SHA=$(git rev-parse HEAD 2>/dev/null || echo "initial")
fi
SERVICES_RELOADED=false
DEPENDENCIES_TOUCHED=false

# リモート最新コミットを取得
if ! git fetch origin "$BRANCH" --quiet 2>&1; then
  log "git fetch origin $BRANCH failed"
  exit 1
fi

REMOTE_SHA=$(git rev-parse "origin/$BRANCH") || { log "rev-parse failed"; exit 1; }
LAST_SHA=""
[ -f "$STATE_FILE" ] && LAST_SHA=$(cat "$STATE_FILE")

# 差分がなければ終了
if [ "$REMOTE_SHA" = "$LAST_SHA" ] && [ "${FORCE_DEPLOY:-false}" != "true" ]; then
  log "already at latest commit: ${REMOTE_SHA:0:7}, nothing to deploy"
  exit 0
fi

SHORT="${REMOTE_SHA:0:7}"
PREV_SHORT=$(printf '%.7s' "${CURRENT_LOCAL_SHA:-none}")
SUBJECT=$(git log -1 --pretty='%s' "$REMOTE_SHA" 2>/dev/null || echo '(no subject)')
log "===== rolling deploy start: $BRANCH @ $SHORT (from $PREV_SHORT) — $SUBJECT ====="

rollback() {
  log "🚨 DEPLOYMENT FAILED! Initiating rollback to $CURRENT_LOCAL_SHA..."
  rm -rf "$FRONTEND_BUILD_DIR"
  if [ -d "$FRONTEND_PREVIOUS_DIR" ]; then
    rm -rf "$FRONTEND_DIR/.next"
    mv "$FRONTEND_PREVIOUS_DIR" "$FRONTEND_DIR/.next"
  fi
  if [ -d "$BACKEND_DIST_BACKUP" ]; then
    rm -rf "$BASE/apps/backend/dist"
    cp -a "$BACKEND_DIST_BACKUP" "$BASE/apps/backend/dist"
  fi
  git reset --hard "$CURRENT_LOCAL_SHA" 2>&1 || true
  # コードだけ戻すと、部品は新しい版のまま残る。再起動の前に、戻した lockfile で入れ直す（#102）
  if [ "$DEPENDENCIES_TOUCHED" = "true" ]; then
    if pnpm install --frozen-lockfile --prefer-offline 2>&1; then
      log "Dependencies restored to the previous lockfile."
    else
      log "🚨 DEPENDENCY ROLLBACK FAILED! node_modules may not match the restored code. Run pnpm install --frozen-lockfile in $BASE."
    fi
  fi
  if [ "$SERVICES_RELOADED" = "true" ]; then
    PORT="5601" BACKEND_PORT="5601" pm2 startOrReload "$BASE/ecosystem.config.cjs" --only "$BACKEND_NAME" --update-env >/dev/null 2>&1 || true
    PORT="5600" pm2 startOrReload "$BASE/ecosystem.config.cjs" --only "$FRONTEND_NAME" --update-env >/dev/null 2>&1 || true
  fi
  log "Rollback completed. PM2 processes were restored to the previous build where possible."
  exit 1
}

# 1. ワークツリーを更新
if ! git reset --hard "origin/$BRANCH" 2>&1; then
  log "git reset failed"
  rollback
fi

chmod +x "$BASE/infra/deploy.sh" 2>/dev/null || true

# 新スクリプトが更新された場合の再読み込み実行
if [ "$REEXEC_MODE" != "true" ]; then
  exec bash "$BASE/infra/deploy.sh" --reexec "$CURRENT_LOCAL_SHA" "$@"
fi

# 2. 依存パッケージのインストール
log "Step 1: Installing dependencies (pnpm install --frozen-lockfile)..."
DEPENDENCIES_TOUCHED=true
if ! pnpm install --frozen-lockfile 2>&1; then
  log "pnpm install failed"
  rollback
fi

# 現在稼働中の成果物は残し、ビルド用ディレクトリだけを初期化する。
rm -rf "$FRONTEND_BUILD_DIR" "$BACKEND_DIST_BACKUP"
if [ -d "$BASE/apps/backend/dist" ]; then
  cp -a "$BASE/apps/backend/dist" "$BACKEND_DIST_BACKUP"
fi

# 3. Prisma DB migration適用
if [ -f "$BASE/prisma/schema.prisma" ]; then
  log "Step 2: Applying database migrations..."
  chmod +x "$BASE/infra/prisma-migrate-deploy.sh" 2>/dev/null || true
  if ! BASE="$BASE" STATE_DIR="$STATE_DIR" "$BASE/infra/prisma-migrate-deploy.sh" 2>&1; then
    log "Prisma migration step failed"
    rollback
  fi
fi

# 4. 事前ビルド
log "Step 3: Building apps (shared, backend, frontend staging)..."
if ! NEXT_DIST_DIR=".next-build" pnpm build 2>&1; then
  log "pnpm build failed"
  rollback
fi
if [ ! -s "$FRONTEND_BUILD_DIR/BUILD_ID" ] || [ ! -s "$FRONTEND_BUILD_DIR/prerender-manifest.json" ]; then
  log "frontend build artifacts are incomplete"
  rollback
fi

# 完成したフロントエンド成果物を短時間で切り替える。
rm -rf "$FRONTEND_PREVIOUS_DIR"
if [ -d "$FRONTEND_DIR/.next" ]; then
  mv "$FRONTEND_DIR/.next" "$FRONTEND_PREVIOUS_DIR"
fi
if ! mv "$FRONTEND_BUILD_DIR" "$FRONTEND_DIR/.next"; then
  log "failed to activate frontend build artifacts"
  rollback
fi

# 5. リロード & ヘルスチェック
log "Step 4: Reloading PM2 processes with updated bundle..."
SERVICES_RELOADED=true

# ecosystem設定を毎回適用し、ポートやメモリ上限が古いPM2定義へ戻らないようにする。
if ! PORT="5601" BACKEND_PORT="5601" pm2 startOrReload "$BASE/ecosystem.config.cjs" --only "$BACKEND_NAME" --update-env 2>&1; then
  log "backend reload failed"
  rollback
fi
if ! PORT="5600" pm2 startOrReload "$BASE/ecosystem.config.cjs" --only "$FRONTEND_NAME" --update-env 2>&1; then
  log "frontend reload failed"
  rollback
fi

# Webhookはこのスクリプトの親プロセスなので、実行中には再起動しない。
# 自己再起動するとヘルスチェックと成功SHAの記録前にデプロイ自体が終了する。

# サーバーのディスクが混んでいると、新しい部品を初めて読む起動に時間がかかる
HEALTH_WAIT_SECONDS=60

# バックエンドヘルスチェック
log "Verifying backend health on http://127.0.0.1:$BACKEND_PORT/api/health..."
BACKEND_OK=false
for i in $(seq 1 "$HEALTH_WAIT_SECONDS"); do
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$BACKEND_PORT/api/health" 2>/dev/null || true)
  if [ "$STATUS" = "200" ]; then
    log "Backend healthy (HTTP 200) after ${i}s"
    BACKEND_OK=true
    break
  fi
  sleep 1
done

if [ "$BACKEND_OK" != "true" ]; then
  log "Backend health check timed out!"
  rollback
fi

# フロントエンドヘルスチェック
log "Verifying frontend health on http://127.0.0.1:$FRONTEND_PORT/..."
FRONTEND_OK=false
for i in $(seq 1 "$HEALTH_WAIT_SECONDS"); do
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$FRONTEND_PORT/" 2>/dev/null || true)
  if [ "$STATUS" = "200" ] || [ "$STATUS" = "307" ] || [ "$STATUS" = "308" ]; then
    log "Frontend healthy (HTTP $STATUS) after ${i}s"
    FRONTEND_OK=true
    break
  fi
  sleep 1
done

if [ "$FRONTEND_OK" != "true" ]; then
  log "Frontend health check timed out!"
  rollback
fi

# 6. デプロイ成功の記録
echo "$REMOTE_SHA" > "$STATE_FILE"
rm -rf "$FRONTEND_PREVIOUS_DIR" "$BACKEND_DIST_BACKUP"
log "===== DEPLOY SUCCESSFUL: $SHORT ====="
exit 0
