import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'api-key-used-')));

test('API キーを最後に使った時刻は、1 分に 1 回だけ保存する', async (t) => {
  const { createApiKey, verifyApiKey } = await import('./settings.js');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00Z') });
  const { fullKey } = createApiKey('owner', 'test', ['read']);
  assert.ok(fullKey);
  const used = () => verifyApiKey(fullKey)?.key.lastUsedAt;
  assert.equal(used(), '2026-01-01T00:00:00.000Z');
  t.mock.timers.tick(59_000);
  assert.equal(used(), '2026-01-01T00:00:00.000Z');
  t.mock.timers.tick(1_000);
  assert.equal(used(), '2026-01-01T00:01:00.000Z');
});
