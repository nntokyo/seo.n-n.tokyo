import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('homepage navigation uses a compact tools hub entry', () => {
  const page = read('apps/frontend/src/app/_components/HomeInteractive.tsx');
  assert.match(page, /href="\/tools"/);
  assert.match(page, />ツール<\/span>/);
  assert.match(page, />Google連携<\/span>/);
  assert.match(page, />プロジェクト<\/span>/);
  assert.doesNotMatch(page, /<nav className="hidden xl:flex[\s\S]{0,2000}>llms\.txt生成/);
});

test('tools hub groups public product capabilities by user goal', () => {
  const page = read('apps/frontend/src/app/tools/page.tsx');
  assert.match(page, /まず診断/);
  assert.match(page, /技術SEO/);
  assert.match(page, /公式データと任意ファイル/);
  assert.doesNotMatch(page, /AI検索対応/);
  assert.match(page, /継続運用/);
  assert.match(page, /\/tools\/sitemap-analyzer/);
  assert.match(page, /\/tools\/llms-txt/);
  assert.match(page, /\/crawl\/new/);
  assert.match(page, /\/google\/hub/);
  assert.match(page, /\/projects/);
});

test('tools hub is included in sitemap', () => {
  const sitemap = read('apps/frontend/src/app/sitemap.ts');
  assert.match(sitemap, /\$\{baseUrl\}\/tools`/);
});
