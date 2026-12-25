import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.ENCRYPTION_MASTER_KEY = 'test-only-key';
const cwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'google-session-test-'));
const dir = path.join(root, '.data', 'google-sessions');
fs.mkdirSync(dir, { recursive: true });

const DAY = 24 * 3600 * 1000;
const record = (sessionId: string, connectedAt: number) => ({
  sessionId,
  accessToken: `access-${sessionId}`,
  refreshToken: `refresh-${sessionId}`,
  expiresAt: Date.now() - DAY,
  scopes: [],
  connectedAt: new Date(connectedAt).toISOString(),
});
const file = (id: string) => path.join(dir, `${id}.json`);
const write = (id: string, connectedAt: number, extra = {}) =>
  fs.writeFileSync(file(id), JSON.stringify({ ...record(id, connectedAt), ...extra }));
const ids = { old: crypto.randomUUID(), active: crypto.randomUUID(), sweep: crypto.randomUUID(), offline: crypto.randomUUID(), pc: crypto.randomUUID(), phone: crypto.randomUUID(), other: crypto.randomUUID(), racing: crypto.randomUUID() };
write(ids.old, Date.now() - 8 * DAY);
write(ids.sweep, Date.now() - 6 * DAY);
for (const id of [ids.active, ids.offline, ids.racing]) write(id, Date.now() - DAY);
write(ids.pc, Date.now() - DAY, { googleId: 'same' });
write(ids.phone, Date.now() - DAY, { googleId: 'same' });
write(ids.other, Date.now() - DAY, { googleId: 'different' });
fs.writeFileSync(file('broken'), 'not a session');

// 保存先は起動したフォルダーで決まるので、読み込む前に移る
let google: typeof import('./google.js');
test.before(async () => {
  process.chdir(root);
  google = await import('./google.js');
  process.chdir(cwd);
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('起動時に、期限の切れた連携の認証情報だけを消す', () => {
  assert.equal(fs.existsSync(file(ids.old)), false);
  assert.equal(google.getSession(ids.old), null);
  assert.ok(google.getSession(ids.active));
  assert.equal(fs.existsSync(file('broken')), true);
  // 連携した日時が読めない記録は、期限切れとして扱う
  assert.equal(google.isGoogleSessionExpired({ connectedAt: '' }), true);
});

test('動いている間に期限が切れた連携も消す', () => {
  google.deleteExpiredSessions(Date.now() + 2 * DAY);
  assert.equal(google.getSession(ids.sweep), null);
  assert.equal(fs.existsSync(file(ids.sweep)), false);
  assert.ok(google.getSession(ids.active));
});

test('解除すると認証情報を消し、Google に許可の取り消しを頼む。頼めなくても消す', async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(`${url} ${init.body}`);
    if (String(init.body).includes(ids.offline)) throw new Error('network');
    return new Response('{}');
  });
  assert.equal(await google.disconnectSession(ids.active), true);
  assert.equal(await google.disconnectSession(ids.offline), false);
  assert.equal(await google.disconnectSession('unknown'), false);
  assert.deepEqual(calls, [
    `https://oauth2.googleapis.com/revoke token=refresh-${ids.active}`,
    `https://oauth2.googleapis.com/revoke token=refresh-${ids.offline}`,
  ]);
  for (const id of [ids.active, ids.offline]) {
    assert.equal(google.getSession(id), null);
    assert.equal(fs.existsSync(file(id)), false);
  }
});

test('Google に取り消しを頼めなくても、同じ Google アカウントの連携は全部消す。別のアカウントは残す', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 400 }));
  assert.equal(await google.disconnectSession(ids.pc), false);
  assert.equal(google.getSession(ids.phone), null);
  assert.equal(fs.existsSync(file(ids.phone)), false);
  assert.ok(google.getSession(ids.other));
});

test('更新の応答を待つ間に解除した連携は、書き戻さない', async (t) => {
  let answer = (_: Response) => {};
  t.mock.method(globalThis, 'fetch', (url: string) =>
    url.endsWith('/token') ? new Promise<Response>((resolve) => { answer = resolve; }) : Promise.resolve(new Response('{}')));
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
  const refreshing = google.getFreshAccessToken(google.getSession(ids.racing)!);
  await google.disconnectSession(ids.racing);
  answer(Response.json({ access_token: 'new', expires_in: 3600 }));
  await refreshing;
  assert.equal(google.getSession(ids.racing), null);
  assert.equal(fs.existsSync(file(ids.racing)), false);
});
