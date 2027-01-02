# 画面（frontend）と API（backend）のイメージ。使い方は docs/CONTAINER.md
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS base
WORKDIR /app

FROM base AS builder
RUN corepack enable && corepack prepare pnpm@12.26.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY prisma ./prisma
COPY prisma.config.ts ./
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json ./apps/frontend/
COPY packages/shared/package.json ./packages/shared/
RUN pnpm install --frozen-lockfile
COPY . .
# 画面に埋め込まれる公開の値と、/api・/sse の送り先。どれもビルドのときに決まる
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_DOMAIN
ARG NEXT_PUBLIC_GA_MEASUREMENT_ID
ARG GOOGLE_SITE_VERIFICATION
ARG INTERNAL_API_URL=http://backend:5601
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_OUTPUT=standalone
RUN pnpm build
RUN pnpm --filter @seo/backend deploy --prod --legacy /out/backend

FROM base AS backend
ENV NODE_ENV=production TZ=Asia/Tokyo PORT=5601 HOST=0.0.0.0
# イメージの sendmail は外へ届けられない。SMTP の設定が無いときに、使えるとみなさない
ENV SENDMAIL_PATH=/nonexistent
# 削除のコマンドは別のコンテナで動く。自分の 127.0.0.1 を見て「止まっている」と決めない
ENV BACKEND_HOST=backend
WORKDIR /app/apps/backend
COPY --from=builder /out/backend/package.json ./
COPY --from=builder /out/backend/node_modules ./node_modules
COPY --from=builder /app/apps/backend/dist ./dist
RUN mkdir .data && chown node:node .data
USER node
EXPOSE 5601
CMD ["node", "dist/server.js"]

FROM base AS frontend
ENV NODE_ENV=production TZ=Asia/Tokyo PORT=5600 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=builder /app/apps/frontend/.next/standalone ./
COPY --from=builder /app/apps/frontend/.next/static ./apps/frontend/.next/static
COPY --from=builder /app/apps/frontend/public ./apps/frontend/public
USER node
EXPOSE 5600
CMD ["node", "apps/frontend/server.js"]
