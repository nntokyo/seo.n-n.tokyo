import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { storedPath } from './stored-path.js';

const dir = path.resolve('/srv/app/.data/audits');

test('決めたフォルダーの直下の名前だけを通す', () => {
  for (const name of ['audit_abc_-x_Y.json', '_x.json', '-x.json', `${'a'.repeat(64)}-alerts.json`]) {
    assert.equal(storedPath(dir, name), path.join(dir, name));
  }
  for (const name of ['', '.', '..', '.env', '../auth/users.json', 'a/b.json', '/etc/x.json', 'a\\b.json', 'a\0.json', 'a.json\n', '%2e%2e%2fx.json', 'a'.repeat(201)]) {
    assert.throws(() => storedPath(dir, name), /形が不正/, JSON.stringify(name));
  }
});

test('値からファイルの場所を作る所は、全部 storedPath を通す', () => {
  const src = __dirname;
  for (const file of fs.readdirSync(src).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'stored-path.ts')) {
    const source = fs.readFileSync(path.join(src, file), 'utf8');
    const checked = [...source.matchAll(/path\.(?:join|resolve)\(([^()]*(?:\(\))?[^()]*)\)/g)];
    assert.equal(checked.length, [...source.matchAll(/path\.(?:join|resolve)\(/g)].length, `${file}: この試験で読み取れない path の呼び出しがある`);
    assert.doesNotMatch(source, /import\s*\{[^}]*\b(?:join|resolve)\b[^}]*\}\s*from\s*'(?:node:)?path'/, file);
    assert.doesNotMatch(source, /`\$\{\w*[dD]ir\}\//, file);
    for (const [call, args] of checked) {
      // 固定の文字列でできた場所（起動したフォルダー・決めたフォルダー）だけは、そのまま作ってよい
      const parts = args.split(',').map((v) => v.trim());
      const fixed = parts.every((v, i) => /^'[^']*'$/.test(v) || (i === 0 && /^(process\.cwd\(\)|\w+Dir)$/.test(v)));
      assert.ok(fixed, `${file}: ${call}`);
    }
  }
});

test('アプリが作らない名前のファイルが混ざっていても、API キーと通知の設定は使える', async () => {
  const cwd = process.cwd();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stored-path-test-'));
  try {
    process.chdir(root);
    const settings = await import('./settings.js');
    for (const name of ['._x-alerts.json', '._x-api-keys.json', 'a copy-api-keys.json']) fs.writeFileSync(path.join(root, '.data', 'settings', name), 'x');
    settings.saveAlertSettings('owner', { enabled: true });
    assert.deepEqual(settings.listEnabledAlertOwners(), ['owner']);
    assert.equal(settings.verifyApiKey('unknown-key'), null);
  } finally {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
