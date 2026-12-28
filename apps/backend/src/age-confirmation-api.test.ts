import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { hashToken } from './security.js';

const freePort = () => new Promise<number>((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address() as net.AddressInfo;
    server.close(() => resolve(port));
  });
});

test('18歳以上の確認：登録・Google の登録・前からの会員・Gemini・API キーの入口', { timeout: 60_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'age-api-test-'));
  const write = (name: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, '.data', name)), { recursive: true });
    fs.writeFileSync(path.join(root, '.data', name), JSON.stringify(value));
  };
  const users = () => JSON.parse(fs.readFileSync(path.join(root, '.data', 'auth', 'users.json'), 'utf8')) as any[];
  const createdAt = '2026-01-01T00:00:00.000Z';
  write('auth/users.json', [{ id: 'old', email: 'old@example.com', name: '前からの会員', provider: 'LOCAL', role: 'MEMBER', emailVerified: true, createdAt }]);
  write('auth/sessions.json', [{ token: hashToken('old-session'), userId: 'old', expiresAt: Date.now() + 3_600_000, createdAt }]);
  write('projects/proj_old.json', { id: 'proj_old', userId: 'old', name: 'p', rootUrl: 'https://example.com', targetDomain: 'example.com', createdAt, updatedAt: createdAt, googleSettings: { geminiApiKey: 'k' } });

  // Google の応答は作り物。ほかの宛先へは出さない
  const mock = path.join(root, 'mock-fetch.mjs');
  fs.writeFileSync(mock, `globalThis.fetch = async (input) => {
    const { hostname, pathname } = new URL(String(input?.url ?? input));
    if (hostname === 'oauth2.googleapis.com' && pathname === '/token') return Response.json({ access_token: 'a', expires_in: 3600 });
    if (hostname === 'www.googleapis.com' && pathname === '/oauth2/v2/userinfo') return Response.json({ id: 'g-new', email: 'g-new@example.com', verified_email: true, name: 'g' });
    throw new Error('試験では外へ通信しない');
  };`);
  const port = await freePort();
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test', BACKEND_PORT: String(port), HOST: '127.0.0.1', ENCRYPTION_MASTER_KEY: 'test-only-key', DATA_DIR: path.join(root, '.data', 'audits'), GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test' };
  const child = spawn(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, '--import', pathToFileURL(mock).href, path.join(__dirname, 'server.ts')], { cwd: root, env, stdio: 'ignore' });
  t.after(() => { child.kill(); });
  const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1${url}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: res.status, body: await res.json() as any };
  };
  const old = { Cookie: 'seo_auth_token=old-session' };
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`http://127.0.0.1:${port}/api/health`).then((res) => res.ok, () => false)) break;
      assert.ok(i < 150 && child.exitCode === null, 'サーバーが起動しない');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // 登録は、欄が true の時だけ
    for (const ageConfirmed of [undefined, false, 'true', 1]) {
      const res = await call('POST', '/auth/register', { email: 'new@example.com', password: 'password-for-test', ageConfirmed });
      assert.equal(res.status, 400);
      assert.match(res.body.error, /18歳以上/);
      const google = await call('POST', '/auth/google/signup', { ageConfirmed });
      assert.equal(google.status, 400);
      assert.match(google.body.error, /18歳以上/);
    }
    // 預かった情報が無ければ、欄を付けても登録しない
    assert.equal((await call('POST', '/auth/google/signup', { ageConfirmed: true }, { Cookie: 'google_signup=unknown' })).status, 400);
    assert.equal((await call('GET', '/auth/google/signup')).status, 404);
    assert.equal(users().length, 1);

    // Google で初めてログインした人：会員にする前に預かり、欄を付けた時だけ登録する
    const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((value) => value.startsWith(`${name}=`))?.split(';')[0] ?? '';
    const googleLogin = async () => {
      const start = await fetch(`http://127.0.0.1:${port}/api/v1/auth/google/url`);
      const state = new URL(((await start.json()) as any).authUrl).searchParams.get('state');
      return fetch(`http://127.0.0.1:${port}/api/v1/integrations/google/callback?code=c&state=${state}`, { headers: { Cookie: cookieOf(start, 'google_oauth_state') }, redirect: 'manual' });
    };
    const first = await googleLogin();
    assert.equal(first.headers.get('location'), '/login?google_signup=confirm');
    assert.equal(cookieOf(first, 'seo_auth_token'), '');
    assert.match(first.headers.getSetCookie().join(), /Path=\/api\/v1\/auth\/google\/signup; HttpOnly/);
    const held = { Cookie: cookieOf(first, 'google_signup') };
    assert.deepEqual(await call('GET', '/auth/google/signup', undefined, held), { status: 200, body: { email: 'g-new@example.com' } });
    assert.equal(users().length, 1);
    assert.equal((await call('DELETE', '/auth/google/signup', {}, held)).status, 200);
    assert.equal((await call('GET', '/auth/google/signup', undefined, held)).status, 404);
    assert.equal((await call('POST', '/auth/google/signup', { ageConfirmed: true }, held)).status, 400);
    const again = { Cookie: cookieOf(await googleLogin(), 'google_signup') };
    assert.equal((await call('POST', '/auth/google/signup', {}, again)).status, 400);
    assert.equal(users().length, 1);
    const joined = await call('POST', '/auth/google/signup', { ageConfirmed: true }, again);
    assert.equal(joined.body.user.ageConfirmed, true);
    assert.equal((await call('POST', '/auth/google/signup', { ageConfirmed: true }, again)).status, 400);
    assert.deepEqual(users().map((u) => u.email), ['old@example.com', 'g-new@example.com']);
    // 2 回目からは、確認の画面を挟まない
    assert.equal((await googleLogin()).headers.get('location'), '/login?google_login=success');

    // 前からの会員：確認の前もログインと API キーは使え、Gemini だけを止める
    assert.equal((await call('GET', '/auth/me', undefined, old)).body.user.ageConfirmed, false);
    const hub = await call('POST', '/google/hub-data', { url: 'https://example.com', projectId: 'proj_old' }, old);
    assert.equal(hub.status, 200);
    assert.match(hub.body.errors.gemini, /18歳以上の確認/);
    const key = await call('POST', '/settings/api-keys', { name: 'k', scopes: ['read', 'write'] }, old);
    assert.equal(key.status, 200);
    // 公開のサイトではない宛先なので 502。認証では断らない事を見る
    assert.equal((await call('POST', '/api/audit/quick', { url: `http://127.0.0.1:${port}/` }, { 'x-api-key': key.body.fullKey })).status, 502);

    // 確認：ログインした本人が、欄を付けた時だけ
    assert.equal((await call('POST', '/auth/confirm-age', { ageConfirmed: true })).status, 401);
    assert.equal((await call('POST', '/auth/confirm-age', {}, old)).status, 400);
    assert.equal(users()[0].ageConfirmation, undefined);
    assert.equal((await call('POST', '/auth/confirm-age', { ageConfirmed: true }, old)).status, 200);
    assert.equal((await call('GET', '/auth/me', undefined, old)).body.user.ageConfirmed, true);
    assert.deepEqual(Object.keys(users()[0].ageConfirmation).sort(), ['at', 'version']);
  } finally {
    child.kill();
    await new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve(null) : child.once('exit', resolve)));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
