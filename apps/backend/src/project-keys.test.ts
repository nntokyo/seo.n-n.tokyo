import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const cwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-keys-test-'));
let projects: typeof import('./projects.js');

test.before(async () => {
  process.env.ENCRYPTION_MASTER_KEY = 'ab'.repeat(32);
  process.env.DATA_DIR = path.join(root, '.data', 'audits');
  // 保存先は起動したフォルダーで決まることがあるので、読み込む前に移る
  process.chdir(root);
  projects = await import('./projects.js');
  process.chdir(cwd);
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const OWNER = 'usr_owner';
const create = () => {
  const { id } = projects.createProject('見本', 'https://example.com', OWNER);
  projects.updateProjectGoogleSettings(id, { googleApiKey: 'google-key', geminiApiKey: 'gemini-key', gscSiteUrl: 'sc-domain:example.com' }, OWNER);
  return id;
};
const fileOf = (id: string) => {
  const name = (fs.readdirSync(root, { recursive: true }) as string[]).find((f) => path.basename(f) === `${id}.json`)!;
  return path.join(root, name);
};
const saved = (id: string) => JSON.parse(fs.readFileSync(fileOf(id), 'utf8')).googleSettings;

test('null を送った項目だけが、保存したファイルからも消える', () => {
  const id = create();
  assert.ok(saved(id).geminiApiKey);
  projects.updateProjectGoogleSettings(id, { geminiApiKey: null }, OWNER);

  const now = projects.getProjectGoogleSettings(id, OWNER)!;
  assert.equal('geminiApiKey' in now, false);
  assert.equal(now.googleApiKey, 'google-key');
  assert.equal(now.gscSiteUrl, 'sc-domain:example.com');
  assert.equal('geminiApiKey' in saved(id), false);
  assert.ok(saved(id).googleApiKey);
});

test('空の文字列と、送らない項目は、いまの値を残す', () => {
  const id = create();
  projects.updateProjectGoogleSettings(id, { googleApiKey: ' ', gscSiteUrl: null }, OWNER);
  const now = projects.getProjectGoogleSettings(id, OWNER)!;
  assert.equal(now.googleApiKey, 'google-key');
  assert.equal(now.geminiApiKey, 'gemini-key');
  assert.equal(now.gscSiteUrl, undefined);
});

test('決めた項目のほかは保存しない', () => {
  const id = create();
  projects.updateProjectGoogleSettings(id, { other: 'x', googleApiKey: 1 } as never, OWNER);
  assert.equal('other' in projects.getProjectGoogleSettings(id, OWNER)!, false);
  assert.equal(projects.getProjectGoogleSettings(id, OWNER)!.googleApiKey, 'google-key');
});

test('持ち主でなければ消せない', () => {
  const id = create();
  for (const user of ['usr_other', undefined]) {
    assert.throws(() => projects.updateProjectGoogleSettings(id, { googleApiKey: null }, user), /権限がありません/);
  }
  assert.equal(projects.getProjectGoogleSettings(id, OWNER)!.googleApiKey, 'google-key');
});

test('保存に失敗したら、消えたことにしない', (t) => {
  const id = create();
  t.mock.method(console, 'error', () => {});
  const key = process.env.ENCRYPTION_MASTER_KEY;
  delete process.env.ENCRYPTION_MASTER_KEY; // 残りのキーを暗号化できず、保存が失敗する
  try {
    assert.throws(() => projects.updateProjectGoogleSettings(id, { geminiApiKey: null }, OWNER));
  } finally {
    process.env.ENCRYPTION_MASTER_KEY = key;
  }
  assert.equal(projects.getProjectGoogleSettings(id, OWNER)!.geminiApiKey, 'gemini-key');
  assert.ok(saved(id).geminiApiKey);
});
