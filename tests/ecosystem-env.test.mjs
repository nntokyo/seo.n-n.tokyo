import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const config = require.resolve('../ecosystem.config.cjs');
const source = new URL('../apps/backend/src/', import.meta.url);

const backendEnv = (values) => {
  const before = { ...process.env };
  Object.assign(process.env, values);
  delete require.cache[config];
  try {
    return require(config).apps.find((app) => app.name === 'seo-backend').env;
  } finally {
    for (const name of Object.keys(values)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
  }
};

test('バックエンドが読む設定は、理由があって外したもののほかは、すべて pm2 から渡す', () => {
  const fixed = new Set(['NODE_ENV', 'PORT', 'HOST']);
  const notPassed = new Set([
    'DATA_DIR', 'BACKEND_PORT', // 本番では既定の値を使う
    'TRUST_PROXY', 'BACKEND_HOST', // コンテナだけで使う
    'GOOGLE_API_KEY', // 誰でも使える口には、PageSpeed 専用の鍵だけを使う
  ]);
  const used = new Set();
  for (const file of fs.readdirSync(source).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
    for (const [, name] of fs.readFileSync(new URL(file, source), 'utf8').matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(name);
  }
  const names = [...used].filter((name) => !fixed.has(name));
  const env = backendEnv(Object.fromEntries(names.map((name) => [name, `value-${name}`])));
  assert.deepEqual(names.filter((name) => !env[name]).sort(), [...notPassed].sort());
});

test('使わない秘密は渡さず、消した設定は空で上書きする', () => {
  const env = backendEnv({ DEPLOY_WEBHOOK_SECRET: 'x', DATABASE_URL: 'x', GEMINI_API_KEY: '' });
  for (const name of ['DEPLOY_WEBHOOK_SECRET', 'DATABASE_URL']) assert.ok(!(name in env), name);
  assert.equal(env.GEMINI_API_KEY, '');
  // 初回の起動でシェルの値が渡らないよう、名前を省かず空にしておく
  assert.equal(env.GOOGLE_API_KEY, '');
});

test('コンテナにも、pm2 と同じ設定だけを渡す', () => {
  const compose = fs.readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8');
  const backend = compose.slice(compose.indexOf('\n  backend:'), compose.indexOf('\n  frontend:'));
  const passed = [...backend.matchAll(/^      ([A-Z][A-Z0-9_]*): /gm)].map(([, name]) => name);
  // TRUST_PROXY はコンテナだけ。残りはイメージが決める
  const names = Object.keys(backendEnv({})).filter((name) => !['NODE_ENV', 'PORT', 'HOST', 'SENDMAIL_PATH'].includes(name));
  assert.deepEqual(passed.sort(), ['TRUST_PROXY', ...names].sort());
  assert.doesNotMatch(compose, /env_file/);
});
