import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('../apps/frontend/src/app/audit/[id]/page.tsx', import.meta.url), 'utf8');

test('診断の結果が無いときは、自動で診断し直さず、URLを入れた欄を出す', () => {
  const start = page.indexOf('fetch(`/api/v1/audit/results/${id}`)');
  const end = page.indexOf('const handleInlineReaudit');
  assert.ok(start > 0 && end > start);
  const afterLookup = page.slice(start, end);
  assert.doesNotMatch(afterLookup, /audit\/quick/);
  assert.match(afterLookup, /setInlineUrl\(queryUrl\)/);
});
