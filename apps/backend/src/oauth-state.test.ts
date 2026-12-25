import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

let google: typeof import('./google.js');
test.before(async () => {
  // 保存先を本物の .data から離す
  process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'seo-oauth-')));
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  google = await import('./google.js');
});

test('state は上限を超えると古いものから消え、期限が切れたものは使えない', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const create = () => google.createOAuthAuthUrl('https://example.com/callback').state;
  const first = create();
  const second = create();
  for (let i = 2; i < 50_000; i += 1) create();
  const last = create();
  assert.equal(google.consumeOAuthState(first, first), null);
  assert.equal(google.consumeOAuthState(second, second), 'integration');
  assert.equal(google.consumeOAuthState(last, last), 'integration');
  const old = create();
  t.mock.timers.tick(10 * 60 * 1000 + 1);
  assert.equal(google.consumeOAuthState(old, old), null);
  const next = create();
  assert.equal(google.consumeOAuthState(next, next), 'integration');
});
