import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { isListening, withdrawMember } from './withdraw-member.js';

const hash = (id: string) => crypto.createHash('sha256').update(id).digest('hex');

function setup(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'withdraw-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, '.data', name)), { recursive: true });
    fs.writeFileSync(path.join(root, '.data', name), JSON.stringify(value));
  };
  const user = (id: string, role = 'MEMBER') => ({ id, email: `${id}@example.com`, name: `名前-${id}`, role, passwordHash: 'x' });
  write('auth/users.json', [user('leave'), { ...user('stay'), pendingChange: { email: 'leave@example.com' } }, user('boss', 'ADMIN'), { ...user('noaddress'), email: '' }]);
  write('auth/sessions.json', [{ token: 'a', userId: 'leave' }, { token: 'b', userId: 'stay' }, { token: 'c', userId: 'leave' }]);
  for (const id of ['leave', 'stay']) {
    write(`settings/${hash(id)}-api-keys.json`, [{ id: 'key', tokenHash: 'h', ownerId: id }]);
    write(`settings/${hash(id)}-alerts.json`, { __ownerId: id, notificationEmail: `${id}@example.com` });
    write(`projects/proj_${id}.json`, { id: `proj_${id}`, userId: id, googleSettings: { geminiApiKey: 'enc:secret' } });
    write(`crawls/crawl_1_${id}.json`, { ownerId: id, session: {} });
    write(`audits/audit_1_${id}.json`, { id: `audit_1_${id}`, _ownerId: id });
    write(`audits/audit_2_${id}.json`, { id: `audit_2_${id}` });
    write(`project-history/proj_${id}.json`, [{ auditId: `audit_2_${id}` }, { auditId: 'audit_3_both' }]);
  }
  write(`settings/${hash('stay')}-team.json`, [{ id: 'm', email: 'Leave@example.com', name: 'x' }]);
  write(`settings/${hash('other')}-alerts.json`, { __ownerId: 'other', notificationEmail: 'LEAVE@example.com' });
  write('crawls/crawl_guest.json', { session: {} });
  write('projects/proj_none.json', { id: 'proj_none' });
  write('audits/audit_3_both.json', { id: 'audit_3_both' });
  write('audits/audit_4_guest.json', { id: 'audit_4_guest' });
  const list = () => (fs.readdirSync(path.join(root, '.data'), { recursive: true }) as string[]).filter((f) => f.endsWith('.json')).sort();
  const run = (email: string, apply: boolean) =>
    withdrawMember({ dataDir: path.join(root, '.data'), auditsDir: path.join(root, '.data', 'audits'), email, apply });
  return { root, list, run, read: (name: string) => fs.readFileSync(path.join(root, '.data', name), 'utf8') };
}

const EXPECTED = { members: 1, sessions: 2, settings: 2, apiKeys: 1, projects: 1, histories: 1, audits: 2, crawls: 1, othersTeams: 1, othersAlerts: 1, othersPending: 1, withoutEmail: 1 };

test('指定が無ければ、数えるだけで何も変えない', (t) => {
  const s = setup(t);
  const before = s.list().map((f) => s.read(f));
  assert.deepEqual(s.run('leave@example.com', false), { before: EXPECTED });
  assert.deepEqual(s.list().map((f) => s.read(f)), before);
});

test('1 人のデータだけを消し、ほかの人のファイルは中身も変えない', (t) => {
  const s = setup(t);
  const others = s.list().filter((f) => !f.includes(hash('leave')) && !f.includes('_leave') && !f.startsWith('auth'));
  const contents = others.map((f) => s.read(f));
  const result = s.run(' Leave@Example.com ', true);
  assert.deepEqual(result.before, EXPECTED);
  assert.deepEqual(result.after, { members: 0, sessions: 0, settings: 0, apiKeys: 0, projects: 0, histories: 0, audits: 0, crawls: 0, othersTeams: 1, othersAlerts: 1, othersPending: 1, withoutEmail: 1 });
  assert.deepEqual(s.list(), [...others, 'auth/sessions.json', 'auth/users.json'].sort());
  assert.deepEqual(others.map((f) => s.read(f)), contents);
  assert.deepEqual(JSON.parse(s.read('auth/users.json')).map((u: any) => u.id), ['stay', 'boss', 'noaddress']);
  assert.deepEqual(JSON.parse(s.read('auth/sessions.json')).map((x: any) => x.token), ['b']);
});

test('途中で止まっても、もう一度動かせば残りを消す', (t) => {
  const { rmSync } = fs;
  // 消すファイルは 7 つ（設定 2・診断 2・巡回 1・履歴 1・プロジェクト 1）。それぞれの直前で止める
  for (let stop = 0; stop < 7; stop++) {
    const s = setup(t);
    let calls = 0;
    const mock = t.mock.method(fs, 'rmSync', (...args: Parameters<typeof fs.rmSync>) => {
      if (calls++ === stop) throw new Error('途中で停止');
      rmSync(...args);
    });
    assert.throws(() => s.run('leave@example.com', true), /途中で停止/);
    mock.mock.restore();
    assert.equal(s.run('leave@example.com', true).after?.members, 0);
    assert.deepEqual(s.list().filter((f) => f.includes(hash('leave')) || f.includes('_leave')), [], `${stop} 回目`);
  }
});

test('該当なし・空・管理者は、何も消さない', (t) => {
  const s = setup(t);
  const before = s.list();
  assert.equal(s.run('nobody@example.com', true).before.members, 0);
  assert.equal(s.run('leave@example.co', true).after, undefined);
  assert.throws(() => s.run('  ', true));
  assert.throws(() => s.run('boss@example.com', true), /管理者/);
  assert.deepEqual(s.list(), before);
});

test('コマンド：アドレスは標準入力。出力に値を出さない。バックエンドが動いている間は消さない', async (t) => {
  const s = setup(t);
  const script = path.join(__dirname, 'withdraw-member.ts');
  const tsx = pathToFileURL(require.resolve('tsx')).href;
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as net.AddressInfo;
  const command = (args: string[], input = 'leave@example.com\n') => spawnSync(process.execPath, ['--import', tsx, script, ...args], {
    cwd: s.root, input, encoding: 'utf8', env: { PATH: process.env.PATH, BACKEND_PORT: String(port) },
  });
  assert.equal(await isListening(port), true);
  const counted = command([]);
  assert.equal(counted.status, 0, counted.stderr);
  assert.doesNotMatch(counted.stdout + counted.stderr, /example\.com|名前|proj_|enc:/);
  const refused = command(['--delete']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /バックエンドが動いています/);
  assert.equal(JSON.parse(s.read('auth/users.json')).length, 4);
  assert.equal(command([], 'nobody@example.com\n').status, 2);
  assert.equal(command(['--force']).status, 1);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(command(['--delete']).status, 0);
  assert.equal(JSON.parse(s.read('auth/users.json')).length, 3);
});

test('結果のフォルダーが無ければ、0 件とは数えず、何も消さずに失敗する', (t) => {
  for (const missing of ['audits', 'crawls']) {
    const s = setup(t);
    fs.renameSync(path.join(s.root, '.data', missing), path.join(s.root, missing));
    const before = s.list().map((f) => s.read(f));
    for (const apply of [false, true]) assert.throws(() => s.run('leave@example.com', apply), /フォルダーがありません/);
    assert.deepEqual(s.list().map((f) => s.read(f)), before);
  }
});
