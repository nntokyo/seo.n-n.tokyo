import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'psi-')));
const google = import('./google.js');

test('共用の鍵は、Google を呼ぶときだけ数え、上限なら呼ばない。プロジェクトの鍵は数えない', async (t) => {
  const { fetchPsiData } = await google;
  process.env.GOOGLE_PAGESPEED_API_KEY = 'shared';
  const keys: Array<string | null> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname.startsWith('pagespeed')) keys.push(url.searchParams.get('key'));
    return Response.json({ lighthouseResult: { categories: { performance: { score: 0.9 } }, audits: {} } });
  });
  let taken = 0;
  const take = () => ++taken <= 1;
  await fetchPsiData('https://example.com/a', undefined, take);
  await fetchPsiData('https://example.com/a', undefined, take);
  assert.equal(taken, 1, 'キャッシュから返す分は数えない');
  await assert.rejects(fetchPsiData('https://example.com/b', undefined, take), /上限に達しました/);
  await fetchPsiData('https://example.com/b', 'own', take);
  assert.equal(taken, 2);
  assert.deepEqual(keys, ['shared', 'own']);
});

test('7 日より古い測定の結果だけを消す', async () => {
  const { deleteOldPsiFiles } = await google;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psi-old-'));
  const name = (c: string) => path.join(dir, `psi-${c.repeat(64)}.json`);
  const files = [name('a'), name('b'), path.join(dir, 'other.json')];
  for (const file of files) fs.writeFileSync(file, '{}');
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  for (const file of [files[0], files[2]]) fs.utimesSync(file, old, old);
  deleteOldPsiFiles(dir);
  assert.deepEqual(files.map((file) => fs.existsSync(file)), [false, true, true]);
});
