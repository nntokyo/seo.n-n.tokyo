import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { alignDataPermissions } from './data-permissions.js';

test('広すぎる権限も狭すぎる権限もそろえ、中身とリンクの先は変えない', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-perm-'));
  const outside = path.join(root, 'outside.txt');
  const data = path.join(root, '.data');
  fs.mkdirSync(path.join(data, 'auth'), { recursive: true });
  const users = path.join(data, 'auth', 'users.json');
  for (const file of [outside, users]) {
    fs.writeFileSync(file, '[]');
    fs.chmodSync(file, 0o664);
  }
  fs.chmodSync(path.join(data, 'auth'), 0o775);
  const session = path.join(data, 'auth', 'session.json');
  fs.writeFileSync(session, '{}');
  fs.chmodSync(session, 0o600);
  fs.symlinkSync(outside, path.join(data, 'link'));
  alignDataPermissions(data);
  const mode = (target: string) => fs.statSync(target).mode & 0o777;
  assert.equal(mode(users), 0o660);
  assert.equal(mode(session), 0o660);
  assert.equal(mode(path.join(data, 'auth')), 0o770);
  assert.equal(mode(outside), 0o664);
  assert.equal(fs.readFileSync(users, 'utf8'), '[]');
  assert.doesNotThrow(() => alignDataPermissions(path.join(root, 'missing')));
});

test('保存データを書く所は、すべて決めた権限を付ける', () => {
  const src = path.dirname(require.resolve('./data-permissions.ts'));
  for (const file of fs.readdirSync(src).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
    for (const line of fs.readFileSync(path.join(src, file), 'utf8').split('\n')) {
      if (line.includes('writeFileSync(')) assert.match(line, /mode: DATA_FILE_MODE/, `${file}: ${line.trim()}`);
      assert.doesNotMatch(line, /appendFile|createWriteStream|copyFile|fs\.promises|fs\/promises/, `${file}: ${line.trim()}`);
      if (line.includes('mkdirSync(')) assert.match(line, /mode: DATA_DIR_MODE/, `${file}: ${line.trim()}`);
    }
  }
});
