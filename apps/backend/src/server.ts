import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { GOOGLE_SIGNUP_TTL_MS, googleSignupEmail, holdGoogleSignup, takeGoogleSignup } from './google-signup.js';
import { removeLeftoverTemporaries } from './data-file.js';
import { alignDataPermissions } from './data-permissions.js';
import { analyzeHtml } from './analyzer.js';
import { checkSitemap } from './sitemap.js';
import {
  createOAuthAuthUrl,
  consumeOAuthState,
  exchangeOAuthCode,
  getSessionStatus,
  deleteSession,
  disconnectSession,
  GOOGLE_SESSION_TTL_MS,
  getGoogleHubData,
  inspectUrlInGsc,
  publishUrlToIndexingApi,
  getSession,
} from './google.js';
import {
  startCrawlSession,
  getCrawlSession,
  getCrawlGraphData,
  getCrawlBrokenData,
  getCrawlTreeData,
  generateLinkOptimizationReport,
  addProgressListener,
  removeProgressListener,
  canReadCrawl,
} from './crawler.js';
import {
  listProjects,
  getProject,
  createProject,
  updateProject,
  deleteProject,
  recordAuditToProject,
  getProjectHistory,
  calculateAuditDiff,
  getProjectGoogleSettings,
  updateProjectGoogleSettings,
  listAllProjectsAdmin,
  countUserProjects,
  publicProject,
  findAuditOwnerUserId,
} from './projects.js';
import {
  getAlertSettings,
  saveAlertSettings,
  listTeamMembers,
  addTeamMember,
  assertCanAddMember,
  removeTeamMember,
  listApiKeys,
  createApiKey,
  revokeApiKey,
  verifyApiKey,
  listEnabledAlertOwners,
} from './settings.js';
import {
  registerWithPassword,
  loginWithPassword,
  loginOrCreateWithGoogle,
  AgeConfirmationRequiredError,
  AgeConfirmationNotSavedError,
  confirmAge,
  verifySessionToken,
  logoutSession,
  updateUserProfile,
  changeUserPassword,
  changeUserEmail,
  verifyEmailCode,
  resendVerificationCode,
  assertResendAllowed,
  verifiedEmailOf,
  listAllUsers,
  updateUserRole,
  rollbackRegistration,
  cancelEmailChange,
  withdrawEmailChange,
} from './auth.js';

import fs from 'node:fs';
import path from 'node:path';
import { backendPort } from './backend-port.js';
import { safeFetchUrl, safeFetchUrlWithMetadata } from './url-security.js';
import { clientKey, createRateLimiter, type RateLimit } from './rate-limit.js';
import { tokenFromAuthorizationHeader, tokenFromCookieHeader } from './request-auth.js';
import { evaluateAuditWithJev, getJevRuntimeStats } from './jev.js';
import { sendAlertEmail, sendTeamInvitationEmail, sendVerificationEmail } from './mailer.js';
import { createAuditPdf } from './pdf-report.js';
import { reviewSiteSecurity } from './security-review.js';
import { createAuditStore, isValidAuditId } from './audit-store.js';

function headerRecord(response: { headers: Headers }): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return headers;
}

function setCookieHeaders(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const values = headers.getSetCookie?.();
  if (values && values.length > 0) return values;
  const fallback = response.headers.get('set-cookie');
  return fallback ? [fallback] : [];
}

async function main() {
  const fastify = Fastify({
    // 前段の Caddy が付けた接続元だけを信じる
    trustProxy: '127.0.0.1',
    // 要求を受け取り終えるまでの上限（ミリ秒）。受け取った後の診断や進み具合の配信の時間は数えない。
    // headersTimeout（既定 60 秒）も同じ値にそろえる。Node の確認は 30 秒ごとなので、実際の上限は 30〜60 秒
    requestTimeout: 30_000,
    http: { headersTimeout: 30_000 },
    // 検索文字列には Google の認可コードや診断した URL が入るので、ログに残さない
    logger: { serializers: { req: (req: any) => ({ method: req.method, url: String(req.url).split('?')[0], host: req.host, remoteAddress: req.ip }) } },
  });

  // 既定の 404 は、検索文字列の付いた URL をログに書く
  fastify.setNotFoundHandler((_request, reply) => reply.status(404).send({ error: 'Not Found' }));

  const allowedOrigins = new Set([
    process.env.NEXT_PUBLIC_APP_URL || 'https://seo.n-n.tokyo',
    ...(process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3000', 'http://127.0.0.1:3000']),
  ]);
  await fastify.register(cors, {
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
    credentials: true,
  });

  // 永続化ディレクトリ設定 (.data/audits)
  const baseDataDir = process.env.DATA_DIR || path.resolve(process.cwd(), '.data', 'audits');
  removeLeftoverTemporaries(path.resolve(process.cwd(), '.data'));
  alignDataPermissions(path.resolve(process.cwd(), '.data'));
  alignDataPermissions(baseDataDir);

  // 診断結果の保存と所有者確認 (メモリは直近500件、ディスクに永続化)
  const auditStore = createAuditStore({
    dir: baseDataDir,
    maxCached: 500,
    findLegacyOwner: findAuditOwnerUserId,
    onWriteError: (err) => fastify.log.warn({ err }, 'Failed to persist audit result'),
  });

  // ログインしなくても使える、外部への取得を伴う機能の回数の上限（接続元ごと）
  const MINUTE = 60_000;
  const limitWith = (limits: RateLimit[], toError: (message: string) => string, keyOf = (request: FastifyRequest) => clientKey(request.ip)) => {
    const limiters = limits.map((limit) => createRateLimiter(limit));
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const key = keyOf(request);
      for (const take of limiters) {
        const retryAfter = take(key);
        if (retryAfter > 0) {
          const wait = retryAfter < 60 ? `${retryAfter}秒` : retryAfter < 3600 ? `${Math.ceil(retryAfter / 60)}分` : `${Math.ceil(retryAfter / 3600)}時間`;
          const message = `回数の上限に達しました。${wait}後にもう一度実行してください。`;
          return reply.header('Retry-After', String(retryAfter)).status(429).send({ error: toError(message), message });
        }
      }
    };
  };
  const limitBy = (...limits: RateLimit[]) => limitWith(limits, () => 'Too many requests');
  const limitFetch = limitBy({ limit: 30, windowMs: MINUTE });
  const limitSecurityReview = limitBy({ limit: 10, windowMs: MINUTE });
  const limitCrawl = limitBy({ limit: 5, windowMs: 10 * MINUTE });
  const limitHub = limitBy({ limit: 10, windowMs: MINUTE });
  // メールを送る入口の回数の上限（入口ごと）。画面は error の文をそのまま出す
  const limitMail = () => limitWith([{ limit: 5, windowMs: 60 * MINUTE }, { limit: 20, windowMs: 24 * 60 * MINUTE }], (message) => message);
  const limitMailByUser = () => limitWith([{ limit: 20, windowMs: 24 * 60 * MINUTE }], (message) => message, (request) => currentUser(request)?.id ?? clientKey(request.ip));
  const limitInvite = [limitMail(), limitMailByUser()];
  const limitResend = limitMail();
  const limitLogin = limitWith([{ limit: 30, windowMs: 10 * MINUTE }], (message) => message);
  // 共用の PageSpeed の鍵で Google を呼ぶ直前に数える。1 日の枠を 1 つの接続元にも、全体でも使い切らせない
  const takeSharedKeyByClient = createRateLimiter({ limit: 100, windowMs: 24 * 60 * MINUTE });
  const takeSharedKeyInTotal = createRateLimiter({ limit: 5_000, windowMs: 24 * 60 * MINUTE });
  const takeSharedKey = (ip: string) => takeSharedKeyByClient(clientKey(ip)) === 0 && takeSharedKeyInTotal('all') === 0;

  const readCookie = (request: any, name: string): string | undefined =>
    tokenFromCookieHeader(request.headers.cookie, name);
  const authTokens = (request: any) => [tokenFromAuthorizationHeader(request.headers.authorization), readCookie(request, 'seo_auth_token')];
  // 画面に残った古いトークンが無効なら、Cookie のログインで確かめる
  const currentUser = (request: any) => {
    const [bearer, cookie] = authTokens(request);
    return verifySessionToken(bearer) ?? verifySessionToken(cookie);
  };
  // 診断結果の読み取り者: ログインユーザー、または読み取り権限付き API キーの所有者
  const auditReaderId = (request: any): string | undefined => {
    const user = currentUser(request);
    if (user) return user.id;
    const rawKey = request.headers['x-api-key'];
    return typeof rawKey === 'string' ? verifyApiKey(rawKey, 'read')?.ownerId : undefined;
  };
  const googleSessionId = (request: any): string | undefined => readCookie(request, 'google_session_id');
  const secureCookie = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const authCookie = (token: string) =>
    `seo_auth_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secureCookie}; Max-Age=${30 * 24 * 3600}`;
  const googleSignupCookie = (value: string, maxAge: number) =>
    `google_signup=${value}; Path=/api/v1/auth/google/signup; HttpOnly; SameSite=Lax${secureCookie}; Max-Age=${maxAge}`;
  const sendWebhook = async (rawUrl: string, payload: unknown): Promise<Response> => {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') throw new Error('Webhook URLはHTTPSで指定してください');

    const response = await safeFetchUrl(parsed.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5_000),
      maxRedirects: 0,
      maxBytes: 256 * 1024,
    });

    if (!response.ok) {
      throw new Error(`Webhook returned HTTP ${response.status}`);
    }
    return response;
  };

  fastify.get('/api/health', async () => {
    return {
      status: 'ok',
      service: 'seo-backend',
      version: '1.3.0',
      cachedAudits: auditStore.size,
      jevShadowEnabled: process.env.JEV_ENABLED === 'true' && Boolean(process.env.TYPESAFE_API_KEY),
      jevShadowStats: getJevRuntimeStats(),
      timestamp: new Date().toISOString(),
    };
  });

  // 即時URL診断エンドポイント (Cheerio 実スクレイピング & 150+ルール解析)
  fastify.post('/api/v1/audit/quick', { onRequest: limitFetch }, async (request, reply) => {
    const body = request.body as { url?: string };
    if (!body || !body.url) {
      return reply.status(400).send({ error: 'URL is required' });
    }

    let targetUrl = body.url.trim();
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      targetUrl = `https://${targetUrl}`;
    }

    try {
      const startTime = Date.now();
      const [response, sitemapOutcome] = await Promise.all([
        safeFetchUrl(targetUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; SEOAnalyzerBot/2.0; +https://seo.n-n.tokyo/bot)',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(12000),
        }),
        checkSitemap(targetUrl).catch((err) => {
          fastify.log.warn({ err }, 'Sitemap check failed');
          return undefined;
        }),
      ]);

      const responseTimeMs = Date.now() - startTime;
      const html = await response.text();
      const httpStatus = response.status;

      const result = await evaluateAuditWithJev(
        analyzeHtml(targetUrl, html, responseTimeMs, httpStatus, headerRecord(response), sitemapOutcome),
      );

      // メモリ & ディスクに永続保存 (ログイン中なら本人だけが読める結果として保存)
      const user = currentUser(request);
      auditStore.save(result, user?.id);

      // ログイン中のユーザーの場合のみ、プロジェクトへ自動記録（未ログイン時はパブリック汚染防止）
      try {
        if (user) {
          const proj = createProject(new URL(targetUrl).hostname, targetUrl, user.id);
          recordAuditToProject(proj.id, result);
        }
      } catch {}

      return result;
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ 
        error: 'Failed to fetch target URL', 
        message: err.message || 'Unknown network error' 
      });
    }
  });

  // 外部連携向けAPIキー認証付き即時診断
  fastify.post('/api/v1/api/audit/quick', { onRequest: limitFetch }, async (request, reply) => {
    const rawKey = request.headers['x-api-key'];
    const verified = typeof rawKey === 'string' ? verifyApiKey(rawKey, 'write') : null;
    if (!verified) return reply.status(401).send({ error: '有効な書き込み権限付きAPIキーが必要です' });
    const body = (request.body || {}) as { url?: string };
    if (!body.url) return reply.status(400).send({ error: 'URL is required' });
    let targetUrl = body.url.trim();
    if (!/^https?:\/\//i.test(targetUrl)) targetUrl = `https://${targetUrl}`;
    try {
      const startedAt = Date.now();
      const [response, sitemapOutcome] = await Promise.all([
        safeFetchUrl(targetUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SEOAnalyzerBot/2.0; +https://seo.n-n.tokyo/bot)' },
          signal: AbortSignal.timeout(12_000),
        }),
        checkSitemap(targetUrl).catch(() => undefined),
      ]);
      const result = await evaluateAuditWithJev(
        analyzeHtml(targetUrl, await response.text(), Date.now() - startedAt, response.status, headerRecord(response), sitemapOutcome),
      );
      auditStore.save(result, verified.ownerId);
      const project = createProject(new URL(targetUrl).hostname, targetUrl, verified.ownerId);
      recordAuditToProject(project.id, result);
      return result;
    } catch (err: any) {
      return reply.status(502).send({ error: 'Failed to fetch target URL', message: err.message });
    }
  });

  // 診断結果詳細取得エンドポイント (自動リカバリー対応)
  fastify.get('/api/v1/audit/results/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    // 他人の結果は存在を明かさず 404 にする。無い番号で診断をやり直さない（消した結果が、同じ番号で戻らないように）
    const audit = isValidAuditId(id) ? auditStore.readForUser(id, auditReaderId(request)) : undefined;
    return audit ?? reply.status(404).send({ error: 'Audit result not found or expired' });
  });

  fastify.get('/api/v1/audit/results/:id/pdf', async (request, reply) => {
    const { id } = request.params as { id: string };
    const audit = auditStore.readForUser(id, auditReaderId(request));
    if (!audit) return reply.status(404).send({ error: 'Audit result not found' });
    const pdf = await createAuditPdf(audit);
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="seo-report-${id.replace(/[^a-zA-Z0-9_-]/g, '')}.pdf"`)
      .send(pdf);
  });

  // 内部/外部リンク一覧取得エンドポイント
  fastify.post('/api/v1/crawl/links', { onRequest: limitFetch }, async (request, reply) => {
    const body = request.body as { url?: string };
    if (!body || !body.url) {
      return reply.status(400).send({ error: 'URL is required' });
    }

    let targetUrl = body.url.trim();
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      targetUrl = `https://${targetUrl}`;
    }

    try {
      const startTime = Date.now();
      const response = await safeFetchUrl(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SEOAnalyzerBot/2.0; +https://seo.n-n.tokyo/bot)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(12000),
      });

      const responseTimeMs = Date.now() - startTime;
      const html = await response.text();
      const result = analyzeHtml(targetUrl, html, responseTimeMs, response.status, headerRecord(response));

      return {
        url: targetUrl,
        totalLinks: result.links.length,
        internalLinks: result.links.filter((l) => l.isInternal),
        externalLinks: result.links.filter((l) => !l.isInternal),
      };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to crawl links', message: err.message });
    }
  });


  // 公開サイトのパッシブ・セキュリティレビュー
  fastify.post('/api/v1/tools/security-review', { onRequest: limitSecurityReview }, async (request, reply) => {
    const body = (request.body || {}) as { url?: string };
    let targetUrl = (body.url || '').trim();
    if (!targetUrl) {
      return reply.status(400).send({ error: 'URL is required' });
    }
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      targetUrl = 'https://' + targetUrl;
    }

    try {
      const fetchResult = await safeFetchUrlWithMetadata(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SEOAnalyzerSecurityReview/1.0; +https://seo.n-n.tokyo/bot)',
          'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(12_000),
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 5,
      });
      const { response } = fetchResult;
      const contentType = response.headers.get('content-type') || '';
      const html = contentType.includes('html') || contentType.includes('xhtml')
        ? await response.text()
        : '';

      return reviewSiteSecurity({
        requestedUrl: targetUrl,
        url: fetchResult.finalUrl,
        requestCount: fetchResult.requestCount,
        responseHeaders: headerRecord(response),
        setCookieHeaders: setCookieHeaders(response),
        html,
        contentType,
      });
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : '';
      const inputError = /invalid url|only http|private or reserved|localhost|credentials|ports? 80 and 443|not allowed/i.test(rawMessage);
      fastify.log.warn({ errorName: error instanceof Error ? error.name : 'Error' }, 'Security review failed');
      return reply.status(inputError ? 400 : 502).send({
        error: 'Security review failed',
        message: inputError
          ? '公開HTTP/HTTPS URLを指定してください。内部ネットワーク・予約済みIP・特殊ポートは診断できません。'
          : '対象サイトを安全に取得できませんでした。',
      });
    }
  });

  // llms.txt 動的生成ツールエンドポイント
  fastify.post('/api/v1/tools/generate-llms-txt', { onRequest: limitFetch }, async (request, reply) => {
    const body = request.body as { url?: string; title?: string; description?: string };
    let siteUrl = (body.url || 'https://seo.n-n.tokyo').trim();
    if (!siteUrl.startsWith('http://') && !siteUrl.startsWith('https://')) {
      siteUrl = `https://${siteUrl}`;
    }

    let siteTitle = body.title || '';
    let siteDesc = body.description || '';
    let keyLinks: Array<{ text: string; url: string }> = [];

    // 実URLが指定された場合はメタ情報と内部リンクを自動取得
    try {
      const response = await safeFetchUrl(siteUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SEOAnalyzerBot/2.0; +https://seo.n-n.tokyo/bot)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(8000),
      });
      const html = await response.text();
      const analysis = analyzeHtml(siteUrl, html, 200, response.status, headerRecord(response));

      if (!siteTitle) siteTitle = analysis.meta.title || new URL(siteUrl).hostname;
      if (!siteDesc) siteDesc = analysis.meta.description || 'AI時代の次世代Webサイト';
      keyLinks = analysis.links
        .filter((l) => l.isInternal && l.anchorText.length > 2 && !l.anchorText.includes('テキストなし'))
        .slice(0, 8)
        .map((l) => ({ text: l.anchorText, url: l.url }));
    } catch {
      if (!siteTitle) siteTitle = new URL(siteUrl).hostname;
      if (!siteDesc) siteDesc = 'Webサイトの概要情報';
    }

    const linksSection = keyLinks.length > 0
      ? keyLinks.map((l) => `- [${l.text}](${l.url}): ${l.text}の詳細ページ`).join('\n')
      : `- [トップページ](${siteUrl}): メインポータル`;

    const llmsTxt = `# ${siteTitle}

> ${siteDesc}

## 主要ページ・リソース
${linksSection}

## 技術仕様 & 問い合わせ
- 運営URL: ${siteUrl}
- AI利用規約: 本サイトの構造化データおよび要約はLLMの参照・引用を歓迎します。
`.trim();

    return {
      url: siteUrl,
      llmsTxt,
      recommendedPath: '/llms.txt',
    };
  });

  // XMLサイトマップ単体検証エンドポイント
  fastify.post('/api/v1/tools/validate-sitemap', { onRequest: limitFetch }, async (request, reply) => {
    const body = request.body as { url?: string };
    let siteUrl = (body?.url || 'https://seo.n-n.tokyo').trim();
    if (!siteUrl.startsWith('http://') && !siteUrl.startsWith('https://')) {
      siteUrl = `https://${siteUrl}`;
    }

    try {
      const outcome = await checkSitemap(siteUrl);
      return outcome;
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({
        error: 'Failed to validate sitemap',
        message: err.message || 'Unknown validation error',
      });
    }
  });

  // ==============================================================================
  // Google公式API連携 & ブラウザー分離セッションエンドポイント群
  // ==============================================================================

  // 1. Google OAuth2 認証開始URL取得
  fastify.get('/api/v1/integrations/google/auth-url', async (request, reply) => {
    try {
      const redirectUri = process.env.GOOGLE_REDIRECT_URI || 'https://seo.n-n.tokyo/api/v1/integrations/google/callback';
      const { url, state } = createOAuthAuthUrl(redirectUri, 'integration');
      return reply
        .header('Set-Cookie', `google_oauth_state=${encodeURIComponent(state)}; Path=/api/v1/integrations/google/callback; HttpOnly; SameSite=Lax${secureCookie}; Max-Age=600`)
        .send({ url });
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to generate OAuth URL', message: err.message });
    }
  });

  // 2. Google OAuth2 コールバック処理
  fastify.get('/api/v1/integrations/google/callback', async (request, reply) => {
    const query = request.query as { code?: string; error?: string; state?: string };
    const purpose = consumeOAuthState(query.state, readCookie(request, 'google_oauth_state'));
    const failurePath = purpose === 'login' ? '/login' : '/google/hub';
    if (!purpose) {
      return reply.redirect('/login?error=invalid_state');
    }
    if (query.error) {
      return reply.redirect(`${failurePath}?error=${encodeURIComponent(query.error)}`);
    }
    if (!query.code) {
      return reply.redirect(`${failurePath}?error=missing_code`);
    }

    try {
      const redirectUri = process.env.GOOGLE_REDIRECT_URI || 'https://seo.n-n.tokyo/api/v1/integrations/google/callback';
      const session = await exchangeOAuthCode(query.code, redirectUri);
      if (purpose === 'login') {
        // ログインでは Google の認証情報を使わない。失敗したときも残さないよう、先に消す
        deleteSession(session.sessionId);
        if (!session.email || !session.googleId) {
          return reply.redirect('/login?error=google_profile_missing');
        }
        const profile = {
          googleId: session.googleId,
          email: session.email,
          name: session.name || session.email.split('@')[0],
          picture: session.picture,
        };
        try {
          const authRes = loginOrCreateWithGoogle(profile);
          return reply.header('Set-Cookie', authCookie(authRes.token)).redirect('/login?google_login=success');
        } catch (err) {
          if (!(err instanceof AgeConfirmationRequiredError)) throw err;
          // 初めての人。18歳以上の確認をしてから登録する
          const signup = holdGoogleSignup(profile);
          return reply
            .header('Set-Cookie', googleSignupCookie(signup, GOOGLE_SIGNUP_TTL_MS / 1000))
            .redirect('/login?google_signup=confirm');
        }
      }
      return reply
        .header('Set-Cookie', `google_session_id=${encodeURIComponent(session.sessionId)}; Path=/; HttpOnly; SameSite=Lax${secureCookie}; Max-Age=${GOOGLE_SESSION_TTL_MS / 1000}`)
        .redirect('/google/hub?connected=1');
    } catch (err: any) {
      fastify.log.error(err);
      return reply.redirect(`${failurePath}?error=${encodeURIComponent(err.message || 'auth_failed')}`);
    }
  });

  // 3. 現在のブラウザのGoogle連携ステータス照会
  fastify.get('/api/v1/integrations/google/session', async (request, reply) => {
    const status = getSessionStatus(googleSessionId(request));
    return status;
  });

  // 4. 現在のブラウザのGoogle連携解除
  fastify.post('/api/v1/integrations/google/disconnect', async (request, reply) => {
    const sessionId = googleSessionId(request);

    const revoked = sessionId ? await disconnectSession(sessionId) : false;

    return reply
      .header('Set-Cookie', `google_session_id=; Path=/; HttpOnly; SameSite=Lax${secureCookie}; Max-Age=0`)
      .send({ success: true, revoked, message: 'Google連携を解除しました' });
  });

  // 5. Google統合ハブデータ取得 (PSI + GSC + GA4 + Gemini)
  fastify.post('/api/v1/google/hub-data', { onRequest: limitHub }, async (request, reply) => {
    const body = request.body as { url?: string; session_id?: string; projectId?: string };
    if (!body?.url || !body.url.trim()) {
      return reply.status(400).send({ error: 'URLを指定してください' });
    }
    let targetUrl = body.url.trim();
    if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
      targetUrl = `https://${targetUrl}`;
    }

    const user = currentUser(request);
    const isSuperAdmin = user?.role === 'ADMIN';

    // プロジェクト設定の読み込み
    let projectGoogleApiKey: string | undefined;
    let projectGeminiApiKey: string | undefined;
    let gscSiteUrl: string | undefined;
    let ga4PropertyId: string | undefined;

    if (body?.projectId) {
      const p = getProject(body.projectId, user?.id);
      if (p?.googleSettings) {
        projectGoogleApiKey = p.googleSettings.googleApiKey;
        projectGeminiApiKey = p.googleSettings.geminiApiKey;
        gscSiteUrl = p.googleSettings.gscSiteUrl;
        ga4PropertyId = p.googleSettings.ga4PropertyId;
      }
    } else {
      // URLから該当プロジェクトを検索
      try {
        const parsed = new URL(targetUrl);
        const userProjects = listProjects(user?.id);
        const matched = userProjects.find((p) => p.targetDomain === parsed.hostname);
        if (matched?.googleSettings) {
          projectGoogleApiKey = matched.googleSettings.googleApiKey;
          projectGeminiApiKey = matched.googleSettings.geminiApiKey;
          gscSiteUrl = matched.googleSettings.gscSiteUrl;
          ga4PropertyId = matched.googleSettings.ga4PropertyId;
        }
      } catch {}
    }

    const sessionId = googleSessionId(request);

    try {
      const hubData = await getGoogleHubData(sessionId, targetUrl, {
        customGoogleApiKey: projectGoogleApiKey,
        customGeminiKey: projectGeminiApiKey,
        gscSiteUrl,
        ga4PropertyId,
        isSuperAdmin,
        geminiAllowed: Boolean(user?.ageConfirmed),
        allowSystemApiKey: () => takeSharedKey(request.ip),
      });
      return hubData;
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({
        error: 'Failed to fetch Google Hub data',
        message: err.message || 'Unknown error',
      });
    }
  });

  // ==============================================================================
  // ディープクロール & 内部リンク有向グラフ (SCR-10 〜 SCR-14)
  // ==============================================================================

  // 他人の結果は存在を明かさず 404 にする
  const crawlReader = async (request: any, reply: any) => {
    if (!canReadCrawl(request.params.sessionId, currentUser(request)?.id)) return reply.status(404).send({ error: 'Crawl session not found' });
  };

  // クロール開始 (SCR-10)
  fastify.post('/api/v1/crawl/start', { onRequest: limitCrawl }, async (request, reply) => {
    const body = (request.body || {}) as { url?: string; maxPages?: number };
    if (!body.url) {
      return reply.status(400).send({ error: 'url is required' });
    }
    try {
      const sessionId = await startCrawlSession(body.url, body.maxPages || 60, currentUser(request)?.id ?? null);
      return { sessionId, status: 'started' };
    } catch (err: any) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'Failed to start crawl', message: err.message });
    }
  });

  // クロール進捗取得 (ポーリング用)
  fastify.get('/api/v1/crawl/:sessionId/status', { onRequest: crawlReader }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const state = getCrawlSession(sessionId);
    if (!state) {
      return reply.status(404).send({ error: 'Crawl session not found' });
    }
    return state.session;
  });

  // クロール進捗 Server-Sent Events (SCR-11)
  fastify.get('/sse/crawl/:sessionId', { onRequest: crawlReader }, (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    if (!getCrawlSession(sessionId)) return reply.status(404).send({ error: 'Crawl session not found' });
    reply.raw.setHeader('Content-Type', 'text/event-stream');
    reply.raw.setHeader('Cache-Control', 'no-cache, no-transform');
    reply.raw.setHeader('Connection', 'keep-alive');
    reply.raw.setHeader('X-Accel-Buffering', 'no'); // Nginx / Caddyバッファ無効化

    const listener = (event: any) => {
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.status === 'completed' || event.status === 'failed') {
        removeProgressListener(sessionId, listener);
        reply.raw.end();
      }
    };

    addProgressListener(sessionId, listener);

    request.raw.on('close', () => {
      removeProgressListener(sessionId, listener);
    });
  });

  // 内部リンク有向グラフ (SCR-12)
  fastify.get('/api/v1/crawl/:sessionId/graph', { onRequest: crawlReader }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const data = getCrawlGraphData(sessionId);
    if (!data) {
      return reply.status(404).send({ error: 'Crawl graph data not found' });
    }
    return data;
  });

  // リンク切れ404一覧 (SCR-13)
  fastify.get('/api/v1/crawl/:sessionId/broken', { onRequest: crawlReader }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const data = getCrawlBrokenData(sessionId);
    if (!data) {
      return reply.status(404).send({ error: 'Crawl broken links not found' });
    }
    return data;
  });

  // サイト構造階層ツリー (SCR-14)
  fastify.get('/api/v1/crawl/:sessionId/tree', { onRequest: crawlReader }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const data = getCrawlTreeData(sessionId);
    if (!data) {
      return reply.status(404).send({ error: 'Crawl tree data not found' });
    }
    return data;
  });

  // 内部リンク & トピッククラスター最適化レポート (18項目準拠)
  fastify.get('/api/v1/crawl/:sessionId/clusters', { onRequest: crawlReader }, async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const data = generateLinkOptimizationReport(sessionId);
    if (!data) {
      return reply.status(404).send({ error: 'Internal link optimization report not found for this session' });
    }
    return data;
  });

  // ==============================================================================
  // プロジェクト管理 & 履歴推移 (SCR-15 〜 SCR-17) - アカウント紐付け対応
  // ==============================================================================

  // プロジェクト一覧 (SCR-15: ログインユーザー紐付け & メール認証チェック)
  fastify.get('/api/v1/projects', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return { projects: [] };
    }
    if (!user.emailVerified) {
      return reply.status(403).send({
        error: 'メールアドレスの認証が必要です。マイページから認証コードを確認・入力してください。',
        emailVerified: false,
      });
    }
    return { projects: listProjects(user.id).map(publicProject) };
  });

  // プロジェクト作成 (SCR-15: ログインユーザー必須 & メール認証必須)
  fastify.post('/api/v1/projects', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'プロジェクト作成にはログインが必要です' });
    }
    if (!user.emailVerified) {
      return reply.status(403).send({
        error: 'メールアドレスが未認証です。プロジェクト作成にはメール認証を完了してください。',
        emailVerified: false,
      });
    }

    const body = (request.body || {}) as { name?: string; url?: string };
    if (!body.url) return reply.status(400).send({ error: 'url is required' });

    const p = createProject(body.name || '', body.url, user.id);
    return publicProject(p);
  });

  // プロジェクト編集 (SCR-15: 所有者ログイン必須 & メール認証必須)
  fastify.put('/api/v1/projects/:id', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'プロジェクト編集にはログインが必要です' });
    }
    if (!user.emailVerified) {
      return reply.status(403).send({
        error: 'メールアドレスが未認証です。メール認証を完了してください。',
        emailVerified: false,
      });
    }

    const { id } = request.params as { id: string };
    const body = (request.body || {}) as { name?: string; rootUrl?: string };

    try {
      const updated = updateProject(id, body, user.id);
      return publicProject(updated);
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  // プロジェクト削除 (SCR-15: 所有者ログイン必須 & メール認証必須)
  fastify.delete('/api/v1/projects/:id', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'プロジェクト削除にはログインが必要です' });
    }
    if (!user.emailVerified) {
      return reply.status(403).send({
        error: 'メールアドレスが未認証です。メール認証を完了してください。',
        emailVerified: false,
      });
    }

    const { id } = request.params as { id: string };
    try {
      const ok = deleteProject(id, user.id);
      if (!ok) return reply.status(404).send({ error: 'プロジェクトが見つかりません' });
      return { success: true, message: 'プロジェクトを削除しました' };
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  // プロジェクト詳細 & 履歴 (SCR-16: 所有者認可 & メール認証必須)
  fastify.get('/api/v1/projects/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const user = currentUser(request);
    if (user && !user.emailVerified) {
      return reply.status(403).send({
        error: 'メールアドレスが未認証です。マイページからメール認証を完了してください。',
        emailVerified: false,
      });
    }

    const project = getProject(id, user?.id);
    if (!project) return reply.status(404).send({ error: 'Project not found or access denied' });
    const history = getProjectHistory(id);
    return { project: publicProject(project), history };
  });

  // プロジェクト個別Google API設定取得
  fastify.get('/api/v1/projects/:id/google-settings', async (request, reply) => {
    const { id } = request.params as { id: string };
    const user = currentUser(request);

    const settings = getProjectGoogleSettings(id, user?.id);
    if (!settings) {
      return reply.status(404).send({ error: 'プロジェクトが見つからないか、アクセス権がありません' });
    }

    // セキュリティ: APIキーの一部をマスクして返却 (先頭4文字と末尾4文字のみ残す)
    const maskKey = (key?: string) => {
      if (!key) return '';
      if (key.length <= 8) return '********';
      return `${key.slice(0, 4)}...${key.slice(-4)}`;
    };

    return {
      settings: {
        gscSiteUrl: settings.gscSiteUrl,
        ga4PropertyId: settings.ga4PropertyId,
        updatedAt: settings.updatedAt,
        googleApiKeyMasked: maskKey(settings.googleApiKey),
        geminiApiKeyMasked: maskKey(settings.geminiApiKey),
        hasGoogleApiKey: Boolean(settings.googleApiKey),
        hasGeminiApiKey: Boolean(settings.geminiApiKey),
        hasServiceAccountJson: Boolean(settings.serviceAccountJson),
      },
    };
  });

  // プロジェクト個別Google API設定保存
  fastify.post('/api/v1/projects/:id/google-settings', async (request, reply) => {
    const { id } = request.params as { id: string };
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: '設定を保存するにはログインが必要です' });
    }

    const body = (request.body || {}) as {
      googleApiKey?: string;
      geminiApiKey?: string;
      gscSiteUrl?: string;
      ga4PropertyId?: string;
      serviceAccountJson?: string;
    };

    try {
      const updated = updateProjectGoogleSettings(id, body, user.id);
      return {
        success: true,
        settings: {
          gscSiteUrl: updated.gscSiteUrl,
          ga4PropertyId: updated.ga4PropertyId,
          updatedAt: updated.updatedAt,
          hasGoogleApiKey: Boolean(updated.googleApiKey),
          hasGeminiApiKey: Boolean(updated.geminiApiKey),
          hasServiceAccountJson: Boolean(updated.serviceAccountJson),
        },
      };
    } catch (err: any) {
      return reply.status(403).send({ error: err.message });
    }
  });

  // Time-Travel 履歴差分比較 (SCR-17: 所有者認可)
  fastify.get('/api/v1/projects/:id/diff', async (request, reply) => {
    const { id } = request.params as { id: string };
    const user = currentUser(request);

    const project = getProject(id, user?.id);
    if (!project) return reply.status(404).send({ error: 'Project not found or access denied' });

    const query = request.query as { baseId?: string; compareId?: string };
    const history = getProjectHistory(id);
    if (history.length < 2 && (!query.baseId || !query.compareId)) {
      return reply.status(400).send({ error: '履歴が2件以上必要です。複数回診断を実行してください。' });
    }

    const baseAuditId = query.baseId || history[history.length - 1]?.auditId;
    const compAuditId = query.compareId || history[0]?.auditId;

    // 比較できるのはこのプロジェクトの履歴に含まれる診断だけ
    const historyIds = new Set(history.map((h) => h.auditId));
    if (!historyIds.has(baseAuditId) || !historyIds.has(compAuditId)) {
      return reply.status(404).send({ error: '指定された監査データが見つかりません' });
    }
    const baseAudit = auditStore.readInternal(baseAuditId);
    const compAudit = auditStore.readInternal(compAuditId);

    if (!baseAudit || !compAudit) {
      return reply.status(404).send({ error: '指定された監査データが見つかりません' });
    }

    const diff = calculateAuditDiff(project, baseAudit, compAudit);
    return diff;
  });

  // ==============================================================================
  // Google URL Inspection & Indexing API (SCR-18, SCR-19)
  // ==============================================================================

  // SCR-18: GSC URL Inspection
  fastify.post('/api/v1/google/inspect', async (request, reply) => {
    const body = (request.body || {}) as { url?: string; siteUrl?: string };
    if (!body.url) return reply.status(400).send({ error: 'url is required' });

    const session = getSession(googleSessionId(request));
    if (!session) return reply.status(401).send({ error: 'Googleアカウント連携が必要です' });
    try {
      return await inspectUrlInGsc(session, body.url.trim(), body.siteUrl);
    } catch (err: any) {
      return reply.status(502).send({ error: err.message || 'URL検査に失敗しました' });
    }
  });

  // SCR-19: Google Indexing API 即時通知
  fastify.post('/api/v1/google/index-publish', async (request, reply) => {
    const body = (request.body || {}) as { url?: string; type?: 'URL_UPDATED' | 'URL_DELETED' };
    if (!body.url) return reply.status(400).send({ error: 'url is required' });

    const session = getSession(googleSessionId(request));
    if (!session) return reply.status(401).send({ error: 'Googleアカウント連携が必要です' });
    const type = body.type || 'URL_UPDATED';
    const result = await publishUrlToIndexingApi(session, body.url.trim(), type);
    return result;
  });

  // ==============================================================================
  // 監視・アラート & チーム & APIキー管理 (SCR-22, SCR-24, SCR-25)
  // ==============================================================================

  // SCR-22: アラート設定取得
  fastify.get('/api/v1/settings/alerts', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    return getAlertSettings(user.id);
  });

  // SCR-22: アラート設定保存
  fastify.post('/api/v1/settings/alerts', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    const body = request.body || {};
    try {
      return saveAlertSettings(user.id, body);
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // SCR-22: アカウント設定のWebhookテスト送信
  fastify.post('/api/v1/settings/alerts/test', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    const body = (request.body || {}) as { webhookUrl?: string };
    const webhookUrl = body.webhookUrl || getAlertSettings(user.id).webhookUrl;
    if (!webhookUrl) return reply.status(400).send({ error: 'Webhook URLが設定されていません' });

    try {
      const res = await sendWebhook(webhookUrl, {
        text: '🚨 [SEO Analyzer] 監視アラートテスト通知\nWebhookの受信設定を確認しました。',
        timestamp: new Date().toISOString(),
      });
      return { success: true, status: res.status, message: 'テスト通知を送信しました' };
    } catch (err: any) {
      return reply.status(502).send({ error: `Webhook送信失敗: ${err.message}` });
    }
  });

  // SCR-22: プロジェクト指定のWebhookテスト送信
  fastify.post('/api/v1/projects/:id/notify/test', async (request, reply) => {
    const { id } = request.params as { id: string };
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    if (!getProject(id, user.id)) return reply.status(404).send({ error: 'プロジェクトが見つかりません' });
    const body = (request.body || {}) as { webhookUrl?: string };
    const webhookUrl = body.webhookUrl || getAlertSettings(user.id).webhookUrl;

    if (!webhookUrl) {
      return reply.status(400).send({ error: 'Webhook URLが設定されていません' });
    }

    try {
      const payload = {
        text: `🚨 [SEO Analyzer] 監視アラートテスト通知 (プロジェクトID: ${id})\n本番スコア監視システムのテスト配信です。正常にWebhookを受信しました。`,
        project: id,
        timestamp: new Date().toISOString(),
      };
      const res = await sendWebhook(webhookUrl, payload);
      return { success: true, status: res.status, message: 'テスト通知を送信しました' };
    } catch (err: any) {
      return reply.status(500).send({ error: `Webhook送信失敗: ${err.message}` });
    }
  });

  // SCR-24: チームメンバー一覧
  fastify.get('/api/v1/team/members', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    return { members: listTeamMembers(user.id, user) };
  });

  // SCR-24: チームメンバー追加
  fastify.post('/api/v1/team/members', async (request, reply) => {
    const body = (request.body || {}) as { name?: string; email?: string; role?: any };
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    if (!user.emailVerified) return reply.status(403).send({ error: 'メールアドレスの確認を済ませてから招待してください' });
    if (!body.name || !body.email) return reply.status(400).send({ error: 'name and email are required' });
    try {
      assertCanAddMember(user.id, body.name, body.email, user);
      for (const limit of limitInvite) {
        await limit(request, reply);
        if (reply.sent) return reply;
      }
      const member = addTeamMember(user.id, body.name, body.email, body.role || 'viewer', user);
      try {
        await sendTeamInvitationEmail(member.email, user.name);
      } catch (error) {
        removeTeamMember(user.id, member.id);
        throw error;
      }
      return member;
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // SCR-24: チームメンバー削除
  fastify.delete('/api/v1/team/members/:id', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    const { id } = request.params as { id: string };
    const ok = removeTeamMember(user.id, id);
    return { success: ok };
  });

  // SCR-25: APIキー一覧
  fastify.get('/api/v1/settings/api-keys', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    return { keys: listApiKeys(user.id) };
  });

  // SCR-25: APIキー新規発行
  fastify.post('/api/v1/settings/api-keys', async (request, reply) => {
    const body = (request.body || {}) as { name?: string; scopes?: any };
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    if (!body.name) return reply.status(400).send({ error: 'name is required' });
    const key = createApiKey(user.id, body.name, body.scopes || ['read']);
    return key;
  });

  // SCR-25: APIキー失効
  fastify.delete('/api/v1/settings/api-keys/:id', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    const { id } = request.params as { id: string };
    const ok = revokeApiKey(user.id, id);
    return { success: ok };
  });

  // ==============================================================================
  // ユーザー認証 & セッション (SCR-28: メール/パスワード & Googleログイン)
  // ==============================================================================

  // メール＋パスワード新規登録
  fastify.post('/api/v1/auth/register', { onRequest: limitMail() }, async (request, reply) => {
    const body = (request.body || {}) as { email?: string; password?: string; name?: string; ageConfirmed?: boolean };
    if (!body.email || !body.password) {
      return reply.status(400).send({ error: 'メールアドレスとパスワードは必須です' });
    }
    try {
      const authRes = registerWithPassword({
        email: body.email,
        password: body.password,
        name: body.name,
        ageConfirmed: body.ageConfirmed === true,
      });
      if (authRes.verificationCode) {
        try {
          await sendVerificationEmail(authRes.user.email, authRes.verificationCode);
        } catch (error) {
          rollbackRegistration(authRes.user.id, authRes.token);
          throw error;
        }
      }
      const { verificationCode: _verificationCode, ...publicAuthRes } = authRes;
      return reply
        .header('Set-Cookie', authCookie(authRes.token))
        .send(publicAuthRes);
    } catch (err: any) {
      return reply.status(err instanceof AgeConfirmationNotSavedError ? 500 : 400).send({ error: err.message });
    }
  });

  // メール＋パスワードログイン
  fastify.post('/api/v1/auth/login', { onRequest: limitLogin }, async (request, reply) => {
    const body = (request.body || {}) as { email?: string; password?: string };
    if (!body.email || !body.password) {
      return reply.status(400).send({ error: 'メールアドレスとパスワードを入力してください' });
    }
    try {
      const authRes = loginWithPassword({
        email: body.email,
        password: body.password,
      });
      return reply
        .header('Set-Cookie', authCookie(authRes.token))
        .send(authRes);
    } catch (err: any) {
      return reply.status(401).send({ error: err.message });
    }
  });

  // Googleログイン認証URL発行
  fastify.get('/api/v1/auth/google/url', async (_request, reply) => {
    const redirectUri = process.env.GOOGLE_REDIRECT_URI || 'https://seo.n-n.tokyo/api/v1/integrations/google/callback';
    const { url: authUrl, state } = createOAuthAuthUrl(redirectUri, 'login');
    return reply
      .header('Set-Cookie', `google_oauth_state=${encodeURIComponent(state)}; Path=/api/v1/integrations/google/callback; HttpOnly; SameSite=Lax${secureCookie}; Max-Age=600`)
      .send({ authUrl });
  });

  // Googleログイン コールバック検証
  fastify.post('/api/v1/auth/google/callback', async (_request, reply) => {
    return reply.status(410).send({ error: 'Google OAuthコールバックは共通の安全なエンドポイントへ移行しました' });
  });

  // Googleログインの初めての人の登録 (18歳以上の確認の後)
  fastify.post('/api/v1/auth/google/signup', { onRequest: limitLogin }, async (request, reply) => {
    const { ageConfirmed } = (request.body || {}) as { ageConfirmed?: boolean };
    // 欄を付け忘れただけの人が、Google のログインからやり直さなくて済むように、預かった情報を使う前に確かめる
    if (ageConfirmed !== true) return reply.status(400).send({ error: new AgeConfirmationRequiredError().message });
    const profile = takeGoogleSignup(readCookie(request, 'google_signup'));
    if (!profile) return reply.status(400).send({ error: '時間がたったため、もう一度Googleでログインしてください' });
    try {
      const authRes = loginOrCreateWithGoogle(profile, true);
      return reply
        .header('Set-Cookie', [authCookie(authRes.token), googleSignupCookie('', 0)])
        .send({ user: authRes.user });
    } catch (err: any) {
      return reply.status(err instanceof AgeConfirmationNotSavedError ? 500 : 400).send({ error: err.message });
    }
  });

  // どの Google アカウントで登録するかを、画面で確かめるため
  fastify.get('/api/v1/auth/google/signup', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const email = googleSignupEmail(readCookie(request, 'google_signup'));
    if (!email) return reply.status(404).send({ error: '時間がたったため、もう一度Googleでログインしてください' });
    return { email };
  });

  // 登録をやめる
  fastify.delete('/api/v1/auth/google/signup', async (request, reply) => {
    takeGoogleSignup(readCookie(request, 'google_signup'));
    return reply.header('Set-Cookie', googleSignupCookie('', 0)).send({ success: true });
  });

  // 登録済みの会員の、18歳以上の確認
  fastify.post('/api/v1/auth/confirm-age', async (request, reply) => {
    const user = currentUser(request);
    if (!user) return reply.status(401).send({ error: 'ログインが必要です' });
    const { ageConfirmed } = (request.body || {}) as { ageConfirmed?: boolean };
    if (ageConfirmed !== true) return reply.status(400).send({ error: new AgeConfirmationRequiredError().message });
    try {
      return { user: confirmAge(user.id) };
    } catch (err: any) {
      return reply.status(500).send({ error: err.message });
    }
  });

  // ログイン中ユーザー情報照会
  fastify.get('/api/v1/auth/me', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: '未ログインまたはセッションが有効期限切れです' });
    }
    return { user };
  });

  // プロファイル（表示名）更新
  fastify.put('/api/v1/auth/profile', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'ログインが必要です' });
    }

    const body = (request.body || {}) as { name?: string };
    if (!body.name || !body.name.trim()) {
      return reply.status(400).send({ error: '名前を入力してください' });
    }

    try {
      const updatedUser = updateUserProfile(user.id, { name: body.name.trim() });
      return { success: true, user: updatedUser };
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // パスワード変更
  fastify.put('/api/v1/auth/password', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'ログインが必要です' });
    }

    const body = (request.body || {}) as { currentPassword?: string; newPassword?: string };
    if (!body.currentPassword || !body.newPassword) {
      return reply.status(400).send({ error: '現在のパスワードと新しいパスワードを入力してください' });
    }

    try {
      changeUserPassword(user.id, body.currentPassword, body.newPassword);
      return { success: true, message: 'パスワードを変更しました' };
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // メールアドレス変更 (SCR-29)
  fastify.put('/api/v1/auth/email', { onRequest: [limitMail(), limitMailByUser()] }, async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'ログインが必要です' });
    }

    const body = (request.body || {}) as { newEmail?: string };
    if (!body.newEmail || !body.newEmail.trim()) {
      return reply.status(400).send({ error: '新しいメールアドレスを入力してください' });
    }

    try {
      const result = changeUserEmail(user.id, body.newEmail.trim());
      try {
        await sendVerificationEmail(result.email, result.verificationCode);
      } catch (error) {
        cancelEmailChange(user.id, result.verificationCode);
        throw error;
      }
      return {
        success: true,
        message: '新しいメールアドレスへ確認コードを送信しました。確認が済むまで、いまのメールアドレスのままです。',
      };
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // 確認待ちのメールアドレスの変更をやめる
  fastify.delete('/api/v1/auth/email', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'ログインが必要です' });
    }
    withdrawEmailChange(user.id);
    return {
      success: true,
      message: user.emailVerified || !user.email
        ? 'メールアドレスの変更をやめました'
        : 'メールアドレスの変更をやめました。いまのアドレスを確認するには、認証コードを再発行してください',
    };
  });

  // メール認証コード検証 (SCR-29)
  fastify.post('/api/v1/auth/verify-email', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'ログインが必要です' });
    }

    const body = (request.body || {}) as { code?: string };
    if (!body.code) {
      return reply.status(400).send({ error: '認証コードを入力してください' });
    }

    try {
      const updatedUser = verifyEmailCode(user.id, body.code.trim());
      return { success: true, message: 'メールアドレスが認証されました', user: updatedUser };
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // メール認証コード再送信 (SCR-29)
  fastify.post('/api/v1/auth/resend-verification', async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      return reply.status(401).send({ error: 'ログインが必要です' });
    }

    try {
      assertResendAllowed(user.id);
      await limitResend(request, reply);
      if (reply.sent) return reply;
      const result = resendVerificationCode(user.id);
      await sendVerificationEmail(result.email, result.verificationCode);
      return {
        success: true,
        message: '認証コードを再送信しました',
      };
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // ログアウト
  fastify.post('/api/v1/auth/logout', async (request, reply) => {
    for (const token of authTokens(request)) logoutSession(token);
    return reply
      .header('Set-Cookie', `seo_auth_token=; Path=/; HttpOnly; SameSite=Lax${secureCookie}; Max-Age=0`)
      .send({ success: true });
  });

  // ==============================================================================
  // プラットフォーム管理者向けAPI (SCR-30: Role === 'ADMIN' 必須)
  // ==============================================================================

  // プラットフォーム統計情報取得
  fastify.get('/api/v1/admin/stats', async (request, reply) => {
    const user = currentUser(request);
    if (!user || user.role !== 'ADMIN') {
      return reply.status(403).send({ error: '管理者権限(ADMIN)が必要です' });
    }

    const users = listAllUsers();
    const verifiedUsers = users.filter((u) => u.emailVerified).length;
    const allProjects = listAllProjectsAdmin().map(publicProject);

    // 診断キャッシュ/ディスクから全診断数をカウント
    let totalAudits = auditStore.size;
    try {
      if (fs.existsSync(baseDataDir)) {
        const files = fs.readdirSync(baseDataDir).filter((f) => f.endsWith('.json') && !f.startsWith('project_') && !f.startsWith('users') && !f.startsWith('sessions'));
        totalAudits = Math.max(totalAudits, files.length);
      }
    } catch {
      // ignore
    }

    return {
      totalUsers: users.length,
      verifiedUsers,
      unverifiedUsers: users.length - verifiedUsers,
      totalProjects: allProjects.length,
      totalAudits,
      uptimeSeconds: Math.floor(process.uptime()),
    };
  });

  // プラットフォーム全ユーザー一覧取得
  fastify.get('/api/v1/admin/users', async (request, reply) => {
    const user = currentUser(request);
    if (!user || user.role !== 'ADMIN') {
      return reply.status(403).send({ error: '管理者権限(ADMIN)が必要です' });
    }

    const users = listAllUsers();
    const adminUserRecords = users.map((u) => ({
      ...u,
      projectCount: countUserProjects(u.id),
    }));

    return { users: adminUserRecords };
  });

  // ユーザー権限変更 (ADMIN / MEMBER)
  fastify.put('/api/v1/admin/users/:id/role', async (request, reply) => {
    const user = currentUser(request);
    if (!user || user.role !== 'ADMIN') {
      return reply.status(403).send({ error: '管理者権限(ADMIN)が必要です' });
    }

    const { id } = request.params as { id: string };
    const body = (request.body || {}) as { role?: 'ADMIN' | 'MEMBER' };
    if (!body.role || (body.role !== 'ADMIN' && body.role !== 'MEMBER')) {
      return reply.status(400).send({ error: '有効な権限(ADMINまたはMEMBER)を指定してください' });
    }

    try {
      const updated = updateUserRole(id, body.role);
      return { success: true, user: updated };
    } catch (err: any) {
      return reply.status(400).send({ error: err.message });
    }
  });

  // プラットフォーム全プロジェクト一覧取得
  fastify.get('/api/v1/admin/projects', async (request, reply) => {
    const user = currentUser(request);
    if (!user || user.role !== 'ADMIN') {
      return reply.status(403).send({ error: '管理者権限(ADMIN)が必要です' });
    }

    const projects = listAllProjectsAdmin().map(publicProject);
    return { projects };
  });

  let alertMonitorRunning = false;
  const runAlertMonitor = async () => {
    if (alertMonitorRunning) return;
    alertMonitorRunning = true;
    try {
      for (const ownerId of listEnabledAlertOwners()) {
        const settings = getAlertSettings(ownerId);
        for (const project of listProjects(ownerId)) {
          try {
            const startedAt = Date.now();
            const [response, sitemapOutcome] = await Promise.all([
              safeFetchUrl(project.rootUrl, {
                headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SEOAnalyzerMonitor/1.0; +https://seo.n-n.tokyo/bot)' },
                signal: AbortSignal.timeout(12_000),
              }),
              checkSitemap(project.rootUrl).catch(() => undefined),
            ]);
            const result = analyzeHtml(project.rootUrl, await response.text(), Date.now() - startedAt, response.status, headerRecord(response), sitemapOutcome);
            const shouldNotify = result.overallScore < settings.scoreThreshold &&
              (project.auditCount === 0 || project.lastScore >= settings.scoreThreshold);
            recordAuditToProject(project.id, result);
            if (!shouldNotify) continue;
            if (settings.webhookUrl) {
              await sendWebhook(settings.webhookUrl, {
                text: `[SEO Analyzer] ${project.name}: ${result.overallScore}/100\n${project.rootUrl}`,
                projectId: project.id,
                score: result.overallScore,
              });
            }
            if (settings.emailNotifications && settings.notificationEmail) {
              // 送り先は、会員本人の確認済みのアドレスだけ
              const ownEmail = verifiedEmailOf(ownerId);
              if (ownEmail && ownEmail.toLowerCase() === settings.notificationEmail.toLowerCase()) {
                await sendAlertEmail(ownEmail, project.name, result.overallScore, project.rootUrl);
              } else {
                fastify.log.info({ projectId: project.id }, 'Alert mail skipped');
              }
            }
          } catch (error) {
            fastify.log.warn({ error, projectId: project.id }, 'Alert monitor check failed');
          }
        }
      }
    } finally {
      alertMonitorRunning = false;
    }
  };
  const alertTimer = setInterval(runAlertMonitor, Number(process.env.ALERT_MONITOR_INTERVAL_MS || 15 * 60 * 1000));
  alertTimer.unref();

  const port = backendPort();
  const host = process.env.HOST || '127.0.0.1';

  try {
    await fastify.listen({ port, host });
    console.log(`Backend server listening on http://${host}:${port}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

main();
