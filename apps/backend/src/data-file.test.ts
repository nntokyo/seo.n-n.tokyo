import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { removeLeftoverTemporaries, writeDataFile } from './data-file.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-file-test-'));

test('保存データを入れ替え、決めた権限にし、途中のファイルを残さない', () => {
  const file = path.join(dir, 'users.json');
  fs.writeFileSync(file, 'old', { mode: 0o600 });
  writeDataFile(file, '新しい内容');
  assert.equal(fs.readFileSync(file, 'utf8'), '新しい内容');
  assert.equal(fs.statSync(file).mode & 0o777, 0o660);
  assert.deepEqual(fs.readdirSync(dir), ['users.json']);
});

test('書き込みの途中で失敗しても、元の内容が残る', (t) => {
  const file = path.join(dir, 'users.json');
  writeDataFile(file, '元の内容');
  for (const step of ['writeFileSync', 'chmodSync', 'renameSync'] as const) {
    const mock = t.mock.method(fs, step, () => { throw new Error('ENOSPC'); });
    assert.throws(() => writeDataFile(file, '新しい内容'), /ENOSPC/, step);
    mock.mock.restore();
    assert.equal(fs.readFileSync(file, 'utf8'), '元の内容', step);
    assert.deepEqual(fs.readdirSync(dir), ['users.json'], step);
  }
});

test('入れ替える前に、中身をディスクに書き出す', (t) => {
  const order: string[] = [];
  const { fsyncSync, renameSync } = fs;
  t.mock.method(fs, 'fsyncSync', (file: number) => { order.push('fsync'); fsyncSync(file); });
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => { order.push('rename'); renameSync(from, to); });
  writeDataFile(path.join(dir, 'users.json'), '内容');
  assert.deepEqual(order, ['fsync', 'rename']);
});

test('起動時に、書きかけの一時ファイルだけを消す', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-left-test-'));
  fs.mkdirSync(path.join(root, 'auth'));
  const names = ['auth/users.json', 'auth/users.json.123.tmp', 'auth/other.tmp', 'a.json.9.tmp'];
  for (const name of names) fs.writeFileSync(path.join(root, name), 'x');
  removeLeftoverTemporaries(root);
  assert.deepEqual(names.filter((name) => fs.existsSync(path.join(root, name))), ['auth/users.json', 'auth/other.tmp']);
});

test('保存データを直接上書きする所を残さない', () => {
  const found = fs.readdirSync(__dirname)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'data-file.ts')
    .filter((name) => /fs\.(writeFile|writeFileSync|appendFileSync)\(/.test(fs.readFileSync(path.join(__dirname, name), 'utf8')));
  assert.deepEqual(found, []);
});
