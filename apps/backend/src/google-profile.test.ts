import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Google が確認済みと答えたアドレスだけを使う', async (t) => {
  const cwd = process.cwd();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'google-profile-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', ENCRYPTION_MASTER_KEY: 'test-only-key' });
  // 保存先は起動したフォルダーで決まるので、読み込む前に移る
  process.chdir(root);
  const { exchangeOAuthCode } = await import('./google.js');
  process.chdir(cwd);

  let profile: Record<string, unknown> = {};
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.includes('/token') ? { access_token: 'token' } : { id: 'g', email: 'a@example.com', ...profile }));
  for (const [verified_email, expected] of [[true, 'a@example.com'], [false, undefined], [undefined, undefined], ['true', undefined]]) {
    profile = { verified_email };
    assert.equal((await exchangeOAuthCode('code', 'https://example.com/callback')).email, expected);
  }
});
