import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const cwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stored-id-test-'));
const data = (...parts: string[]) => path.join(root, '.data', ...parts);
let google: typeof import('./google.js');
let crawler: typeof import('./crawler.js');

test.before(async () => {
  // 保存先は起動したフォルダーで決まるので、読み込む前に移る
  process.chdir(root);
  google = await import('./google.js');
  crawler = await import('./crawler.js');
  process.chdir(cwd);
});

test('Google 連携の ID は、発行した形だけを受け付ける', () => {
  const id = crypto.randomUUID();
  const own = data('google-sessions', `${id}.json`);
  const other = data('other.json');
  fs.writeFileSync(own, '{}');
  fs.writeFileSync(other, '{}');
  for (const bad of ['../other', '', id.toUpperCase(), `${id}/../../other`]) google.deleteSession(bad);
  assert.equal(fs.existsSync(other), true);
  assert.equal(fs.existsSync(own), true);
  google.deleteSession(id);
  assert.equal(fs.existsSync(own), false);
});

test('クロール結果の ID は、発行した形だけを受け付ける', () => {
  const stored = JSON.stringify({ session: { sessionId: 'x' }, nodes: [] });
  fs.writeFileSync(data('crawls', 'crawl_0123456789abcdef.json'), stored);
  fs.writeFileSync(data('other.json'), stored);
  assert.ok(crawler.getCrawlSession('crawl_0123456789abcdef'));
  assert.equal(crawler.getCrawlSession('../other'), null);
});
