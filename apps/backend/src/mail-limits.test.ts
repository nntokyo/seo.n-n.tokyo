import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const freePort = () => new Promise<number>((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address() as net.AddressInfo;
    server.close(() => resolve(port));
  });
});

test('メールを送る入口に回数の上限があり、招待は確認の済んだ会員だけが使える', { timeout: 90_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-limits-test-'));
  const outbox = path.join(root, 'outbox');
  fs.mkdirSync(outbox);
  const sendmail = path.join(root, 'sendmail');
  fs.writeFileSync(sendmail, `#!${process.execPath}
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(outbox)} + '/' + process.hrtime.bigint(), fs.readFileSync(0, 'utf8'));
`, { mode: 0o700 });
  const port = await freePort();
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test', BACKEND_PORT: String(port), HOST: '127.0.0.1', SENDMAIL_PATH: sendmail, EMAIL_FROM: 'no-reply@example.com', DATA_DIR: path.join(root, '.data', 'audits') };
  const child = spawn(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(__dirname, 'server.ts')], { cwd: root, env, stdio: 'ignore' });
  t.after(() => { child.kill(); }); // 時間切れでも、サーバーを残さない
  const mails = () => fs.readdirSync(outbox).sort().map((name) => fs.readFileSync(path.join(outbox, name), 'utf8'));
  // 接続元は、前段が付ける X-Forwarded-For で分ける
  const call = async (method: string, url: string, ip: string, body?: unknown, token?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body ?? {}),
    });
    return { status: res.status, retryAfter: Number(res.headers.get('retry-after')), body: await res.json() as any };
  };
  const register = (n: number, ip: string) => call('POST', '/api/v1/auth/register', ip, { email: `user${n}@example.com`, password: 'password-for-test', name: `会員${n}`, ageConfirmed: true });
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`http://127.0.0.1:${port}/api/health`).then((res) => res.ok, () => false)) break;
      assert.ok(i < 150 && child.exitCode === null, 'サーバーが起動しない');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // 登録：1 つの接続元から 1 時間に 5 回まで。別の接続元は止まらない
    const first = await register(1, '203.0.113.1');
    assert.equal(first.status, 200);
    for (let n = 2; n <= 5; n++) assert.equal((await register(n, '203.0.113.1')).status, 200);
    const over = await register(6, '203.0.113.1');
    assert.equal(over.status, 429);
    assert.ok(over.retryAfter > 0 && over.retryAfter <= 3600);
    assert.match(over.body.error, /回数の上限/);
    assert.equal(mails().length, 5);
    assert.equal((await register(6, '203.0.113.2')).status, 200);
    assert.equal(mails().length, 6);

    // 招待：確認が済むまで断り、済めば送れる。上限の後は送らない
    const token = first.body.token as string;
    const invite = (n: number, ip: string) => call('POST', '/api/v1/team/members', ip, { name: `相手${n}`, email: `member${n}@example.com`, role: 'viewer' }, token);
    for (let i = 0; i < 6; i++) assert.equal((await invite(0, '203.0.113.4')).status, 403); // 断った分は数えない
    assert.equal(mails().length, 6);
    const code = /\b(\d{6})\b/.exec(mails()[0].replace(/=\r?\n/g, ''))?.[1];
    assert.equal((await call('POST', '/api/v1/auth/verify-email', '203.0.113.1', { code }, token)).status, 200);
    assert.equal((await invite(1, '203.0.113.4')).status, 200);
    for (let i = 0; i < 6; i++) assert.equal((await invite(1, '203.0.113.4')).status, 400); // 追加済みの相手も数えない
    for (let n = 2; n <= 5; n++) assert.equal((await invite(n, '203.0.113.4')).status, 200);
    assert.equal((await invite(6, '203.0.113.4')).status, 429);
    assert.equal(mails().length, 11);
    // 接続元を替えても、1 人の会員が送れるのは 1 日 20 回まで
    for (let n = 11; n <= 25; n++) assert.equal((await invite(n, `198.51.100.${n}`)).status, 200);
    assert.equal((await invite(26, '198.51.100.26')).status, 429);
    assert.equal(mails().length, 26);

    // アドレスの変更と、確認コードの再送
    for (let n = 1; n <= 5; n++) assert.equal((await call('PUT', '/api/v1/auth/email', '203.0.113.5', { newEmail: `new${n}@example.com` }, token)).status, 200);
    assert.equal((await call('PUT', '/api/v1/auth/email', '203.0.113.5', { newEmail: 'new6@example.com' }, token)).status, 429);
    for (let i = 0; i < 6; i++) assert.equal((await call('POST', '/api/v1/auth/resend-verification', '203.0.113.6', {}, token)).status, 400); // 送った直後なので断る。数えない
    assert.equal(mails().length, 31);

    // 画面に古いトークンが残っていても、Cookie のログインで通る。変更をやめると、元のアドレスのまま
    const withCookie = async (method: string, url: string, cookie: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { Authorization: 'Bearer old-token', Cookie: `seo_auth_token=${cookie}` } });
      return { status: res.status, body: await res.json() as any };
    };
    assert.equal((await withCookie('GET', '/api/v1/auth/me', token)).body.user.pendingEmail, 'new5@example.com');
    assert.equal((await withCookie('DELETE', '/api/v1/auth/email', token)).status, 200);
    const me = (await withCookie('GET', '/api/v1/auth/me', token)).body.user;
    assert.deepEqual([me.email, me.emailVerified, me.pendingEmail], ['user1@example.com', true, undefined]);
    assert.equal((await withCookie('DELETE', '/api/v1/auth/email', 'other')).status, 401);
    // ログアウトは、Cookie のログインも終わらせる
    assert.equal((await withCookie('POST', '/api/v1/auth/logout', token)).status, 200);
    assert.equal((await withCookie('GET', '/api/v1/auth/me', token)).status, 401);

    // ログイン：1 つの接続元から 10 分に 30 回まで。別の接続元は止まらない
    const login = (n: number, ip: string) => call('POST', '/api/v1/auth/login', ip, { email: `nobody${n}@example.com`, password: 'password-for-test' });
    for (let n = 0; n < 30; n++) assert.equal((await login(n, '203.0.113.7')).status, 401);
    assert.equal((await login(30, '203.0.113.7')).status, 429);
    assert.equal((await login(30, '203.0.113.8')).status, 401);
  } finally {
    child.kill();
    await new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve(null) : child.once('exit', resolve)));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
