import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { deleteResult } from './delete-result.js';

function setup(t: { after: (fn: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delete-result-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, '.data');
  const write = (name: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(dataDir, name)), { recursive: true });
    fs.writeFileSync(path.join(dataDir, name), JSON.stringify(value));
  };
  const at = '2026-01-01T20:00:00.000Z';
  for (const [id, owner] of [['member', 'user_1'], ['guest', null], ['before', undefined], ['history', undefined]] as const) {
    write(`audits/audit_1_${id}.json`, { id: `audit_1_${id}`, url: 'https://secret.example/', timestamp: at, _ownerId: owner });
    write(`crawls/crawl_${id}.json`, { ownerId: owner, session: { id: `crawl_${id}`, targetUrl: 'https://secret.example/', startedAt: at } });
  }
  write('project-history/proj_1.json', [{ auditId: 'audit_1_history' }]);
  write('projects/proj_1.json', { id: 'proj_1', userId: 'user_1' });
  // 持ち主の無いプロジェクトの履歴は、会員のものにしない
  write('project-history/proj_2.json', [{ auditId: 'audit_1_before' }]);
  write('projects/proj_2.json', { id: 'proj_2' });
  // プロジェクトのファイルが無い履歴は、消さない側に倒す
  write('audits/audit_1_orphan.json', { id: 'audit_1_orphan', url: 'https://secret.example/', timestamp: at });
  write('project-history/proj_3.json', [{ auditId: 'audit_1_orphan' }]);
  write('auth/users.json', [{ id: 'user_1' }]);
  const files = () => (fs.readdirSync(dataDir, { recursive: true }) as string[])
    .filter((name) => name.endsWith('.json')).sort().map((name) => [name, fs.readFileSync(path.join(dataDir, name), 'utf8')]);
  const run = (id: string, apply: boolean) => deleteResult({ dataDir, auditsDir: path.join(dataDir, 'audits'), id, apply });
  return { root, files, run };
}

test('指定が無ければ、種類・作った日・持ち主の有無を出すだけ', (t) => {
  const s = setup(t);
  const before = s.files();
  const expected = { audit_1_member: '会員', audit_1_history: '会員', audit_1_orphan: '会員', audit_1_guest: 'なし', audit_1_before: '記録なし', crawl_member: '会員', crawl_guest: 'なし', crawl_before: '記録なし' };
  for (const [id, owner] of Object.entries(expected)) {
    assert.deepEqual(s.run(id, false), { kind: id.startsWith('audit') ? '診断' : '巡回', createdOn: '2026-01-02', owner, deleted: false });
  }
  assert.deepEqual(s.files(), before);
});

test('ログインなしの結果と記録の無い結果を、1 件だけ消す。ほかのファイルは変えない', (t) => {
  const s = setup(t);
  for (const id of ['audit_1_guest', 'audit_1_before', 'crawl_guest', 'crawl_before']) {
    const before = s.files();
    assert.equal(s.run(id, true)?.deleted, true);
    assert.deepEqual(s.files(), before.filter(([name]) => !name.endsWith(`/${id}.json`)));
    assert.equal(s.files().length, before.length - 1);
    assert.equal(s.run(id, true), null);
  }
});

test('会員の結果、無い番号、形の違う番号では、何も消さない', (t) => {
  const s = setup(t);
  const before = s.files();
  for (const id of ['audit_1_member', 'audit_1_history', 'audit_1_orphan', 'crawl_member']) assert.throws(() => s.run(id, true), /会員の結果/);
  for (const id of ['audit_1_none', 'crawl_none', 'crawl_GUEST', 'audit_1_GUEST']) assert.equal(s.run(id, true), null);
  for (const id of ['', '*', 'crawl_*', 'audit_1_guest.json', '../auth/users', 'crawl_../../auth/users', 'user_1', 'audit_1_guest\naudit_1_before', 'crawl_guest crawl_before', '/crawl/crawl_guest']) {
    assert.throws(() => s.run(id, true), /番号の形/, id);
  }
  assert.deepEqual(s.files(), before);
});

test('コマンド：番号は標準入力。中身を出さない。バックエンドが動いている間は消さない', async (t) => {
  const s = setup(t);
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as net.AddressInfo;
  const command = (input: string, ...args: string[]) => spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(__dirname, 'delete-result.ts'), ...args], {
    cwd: s.root, input, encoding: 'utf8', env: { PATH: process.env.PATH, BACKEND_PORT: String(port) },
  });
  const before = s.files();
  const shown = command('audit_1_member\n');
  assert.equal(shown.status, 0, shown.stderr);
  assert.doesNotMatch(shown.stdout + shown.stderr, /secret|user_1/);
  assert.match(command('crawl_before\n', '--delete').stderr, /バックエンドが動いています/);
  assert.equal(command('crawl_none\n').status, 2);
  assert.equal(command('crawl_guest\ncrawl_before\n').status, 1);
  assert.equal(command('crawl_before\n', '--all').status, 1);
  assert.deepEqual(s.files(), before);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(command('crawl_before\n', '--delete').status, 0);
  assert.equal(s.files().length, before.length - 1);
});

test('コマンド：バックエンドの名前を引けない時は、止まっているとみなさない', (t) => {
  const s = setup(t);
  const before = s.files();
  for (const [script, input] of [['delete-result.ts', 'crawl_before\n'], ['withdraw-member.ts', 'nobody@example.com\n']]) {
    const done = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(__dirname, script), '--delete'], {
      cwd: s.root, input, encoding: 'utf8', env: { PATH: process.env.PATH, BACKEND_HOST: 'backend.invalid' },
    });
    assert.equal(done.status, 1);
    assert.match(done.stderr, /バックエンドが動いています/);
  }
  assert.deepEqual(s.files(), before);
});

test('結果のフォルダーが無ければ、該当なしとは別の失敗にする', (t) => {
  const s = setup(t);
  for (const dir of ['audits', 'crawls']) fs.renameSync(path.join(s.root, '.data', dir), path.join(s.root, dir));
  for (const id of ['audit_1_guest', 'crawl_guest']) assert.throws(() => s.run(id, true), /フォルダーがありません/);
});
