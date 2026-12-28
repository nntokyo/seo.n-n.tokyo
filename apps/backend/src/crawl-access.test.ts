import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { hashToken } from './security.js';

test('巡回と診断の結果を読める人：会員のものは本人だけ。持ち主の記録が無いものは表示しない', { timeout: 60_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crawl-access-test-'));
  const write = (name: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, '.data', name)), { recursive: true });
    fs.writeFileSync(path.join(root, '.data', name), JSON.stringify(value));
  };
  const createdAt = '2026-01-01T00:00:00.000Z';
  const ids = ['mine', 'other'];
  write('auth/users.json', ids.map((id) => ({ id, email: `${id}@example.com`, name: id, provider: 'LOCAL', role: 'MEMBER', emailVerified: true, createdAt })));
  write('auth/sessions.json', ids.map((id) => ({ token: hashToken(`${id}-session`), userId: id, expiresAt: Date.now() + 3_600_000, createdAt })));
  const crawl = (id: string, ownerId?: string | null, status = 'completed') => write(`crawls/${id}.json`, {
    ownerId, session: { id, targetUrl: 'https://example.com/', rootDomain: 'example.com', status, totalPages: 0, maxPages: 10, crawledPages: 0, brokenLinksCount: 0, orphanPagesCount: 0, avgDepth: 0, startedAt: createdAt },
    nodes: [], edges: [], brokenLinks: [],
  });
  crawl('crawl_member', 'mine');
  crawl('crawl_guest', null);
  crawl('crawl_before');
  crawl('crawl_running', 'mine', 'running');
  const audit = (id: string, _ownerId?: string | null) => write(`audits/${id}.json`, {
    _ownerId, id, url: 'https://example.com/', timestamp: createdAt, overallScore: 50, scores: { seo: 50, meta: 50, performance: 50, aeo_llmo: 50 }, metrics: [],
  });
  audit('audit_1_member', 'mine');
  audit('audit_1_guest', null);
  audit('audit_1_history');
  audit('audit_1_before');
  write('projects/proj_1.json', { id: 'proj_1', userId: 'mine', name: 'x', targetUrl: 'https://example.com/', createdAt, updatedAt: createdAt });
  write('project-history/proj_1.json', [{ id: 'h1', projectId: 'proj_1', auditId: 'audit_1_history', createdAt }]);

  const port = await new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test', BACKEND_PORT: String(port), HOST: '127.0.0.1', ENCRYPTION_MASTER_KEY: 'test-only-key' };
  const base = `http://127.0.0.1:${port}`;
  const as = (user?: string): Record<string, string> => (user ? { Cookie: `seo_auth_token=${user}-session` } : {});
  let child: ChildProcess | undefined;
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  const start = async () => {
    child = spawn(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(__dirname, 'server.ts')], { cwd: root, env, stdio: 'ignore' });
    for (let i = 0; ; i++) {
      if (await fetch(`${base}/api/health`).then((res) => res.ok, () => false)) return;
      assert.ok(i < 150 && child.exitCode === null, 'サーバーが起動しない');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  t.after(async () => {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const get = (route: string, user?: string) => fetch(`${base}${route}`, { headers: as(user), signal: AbortSignal.timeout(5000) });
  const crawlAs = async (user?: string) => {
    const res = await fetch(`${base}/api/v1/crawl/start`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...as(user) }, body: JSON.stringify({ url: `${base}/` }) });
    assert.equal(res.status, 200);
    return ((await res.json()) as { sessionId: string }).sessionId;
  };
  const readers = ['mine', 'other', undefined];
  const check = async (id: string, allowed: (string | undefined)[]) => {
    for (const user of readers) {
      for (const part of ['status', 'graph', 'broken', 'tree', 'clusters']) {
        const res = await get(`/api/v1/crawl/${id}/${part}`, user);
        const body = await res.text();
        assert.equal(res.status, allowed.includes(user) ? 200 : 404, `${id} ${part} ${user}`);
        assert.doesNotMatch(body, /ownerId/);
        // 読めないときの答えは、無い番号と同じ
        if (res.status === 404) assert.equal(body, await (await get('/api/v1/crawl/crawl_unknown/status', user)).text());
      }
      if (!allowed.includes(user)) assert.equal((await get(`/sse/crawl/${id}`, user)).status, 404, `${id} sse ${user}`);
    }
  };

  const checkAudit = async (id: string, allowed: (string | undefined)[]) => {
    for (const user of readers) {
      for (const suffix of ['', '/pdf']) {
        const res = await get(`/api/v1/audit/results/${id}${suffix}`, user);
        const body = await res.text();
        assert.equal(res.status, allowed.includes(user) ? 200 : 404, `${id}${suffix} ${user}`);
        assert.doesNotMatch(body, /ownerId/);
        if (res.status === 404) assert.equal(body, await (await get(`/api/v1/audit/results/audit_1_unknown${suffix}`, user)).text());
      }
    }
  };

  await start();
  const member = await crawlAs('mine');
  const guest = await crawlAs();
  const checkAll = async () => {
    for (const id of ['crawl_member', 'crawl_running', member]) await check(id, ['mine']);
    for (const id of ['crawl_guest', guest]) await check(id, readers);
    for (const id of ['crawl_before', 'crawl_unknown']) await check(id, []);
    for (const id of ['audit_1_member', 'audit_1_history']) await checkAudit(id, ['mine']);
    await checkAudit('audit_1_guest', readers);
    for (const id of ['audit_1_before', 'audit_1_unknown']) await checkAudit(id, []);
    // 無い番号は、URL を付けて開いても作らない
    for (const user of readers) assert.equal((await get(`/api/v1/audit/results/audit_1_unknown?url=${encodeURIComponent(base)}`, user)).status, 404);
    assert.ok(!fs.existsSync(path.join(root, '.data', 'audits', 'audit_1_unknown.json')));
  };
  await checkAll();

  // 起動し直して、保存した結果から読んでも同じ
  for (const [id, owner] of [[member, 'mine'], [guest, null]] as const) {
    const file = path.join(root, '.data', 'crawls', `${id}.json`);
    for (let i = 0; !fs.existsSync(file); i++) {
      assert.ok(i < 100, '結果が保存されない');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).ownerId, owner);
  }
  await stop();
  await start();
  await checkAll();
});
