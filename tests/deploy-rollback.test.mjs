import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

// infra/deploy.sh を、使い捨てのリポジトリと代わりのコマンドで動かす（本番の pnpm・pm2 には触れない）。
const script = new URL('../infra/deploy.sh', import.meta.url);

// home では deploy.sh が本物の pm2 への中継を優先するため、動かさない。
const options = { skip: fs.existsSync('/home/ryo/ops/security/pm2-shim/pm2') };

function runDeploy(t, { healthy, failRestore = false }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seo-deploy-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const [origin, base, bin] = ['origin', 'base', 'bin'].map((name) => path.join(root, name));
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  const commit = (version) => {
    fs.writeFileSync(path.join(origin, 'pnpm-lock.yaml'), version);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', version);
    return git(origin, 'rev-parse', 'HEAD');
  };

  fs.mkdirSync(path.join(origin, 'infra'), { recursive: true });
  fs.copyFileSync(script, path.join(origin, 'infra/deploy.sh'));
  fs.writeFileSync(path.join(origin, '.gitignore'), 'installed\ncalls\n.state\nlogs\n.data\napps\n');
  git(origin, 'init', '-q', '-b', 'main');
  const oldSha = commit('v1');
  git(root, 'clone', '-q', origin, base);
  fs.writeFileSync(path.join(base, 'installed'), 'v1');
  for (const dir of ['apps/backend/dist', 'apps/frontend/.next']) {
    fs.mkdirSync(path.join(base, dir), { recursive: true });
    fs.writeFileSync(path.join(base, dir, 'version'), 'v1');
  }
  const newSha = commit('v2');

  fs.mkdirSync(bin);
  const command = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  command('node', 'echo v22.0.0');
  command('corepack', 'exit 0');
  command('flock', 'exit 0');
  command('sleep', 'exit 0');
  command('curl', `printf ${healthy ? '200' : '000'}`);
  command('pm2', 'echo "pm2 $(cat installed) $(cat pnpm-lock.yaml) $(cat apps/backend/dist/version)" >> calls');
  command('pnpm', `case "$1" in
  install) ${failRestore ? 'if [ "$(cat pnpm-lock.yaml)" = v1 ]; then exit 1; fi;' : ''} cat pnpm-lock.yaml > installed ;;
  build) mkdir -p apps/frontend/.next-build; for f in BUILD_ID prerender-manifest.json version; do printf v2 > apps/frontend/.next-build/$f; done; printf v2 > apps/backend/dist/version ;;
esac`);

  const result = spawnSync('bash', [path.join(base, 'infra/deploy.sh')], {
    encoding: 'utf8',
    env: { ...process.env, DEPLOY_NODE_DIR: bin, DEPLOY_BASE: base, DEPLOY_LOCK: path.join(root, 'lock') },
  });
  const read = (file) => fs.readFileSync(path.join(base, file), 'utf8').trim();
  return { result, read, head: git(base, 'rev-parse', 'HEAD'), oldSha, newSha };
}

test('起動の確認に失敗したら、コード・ビルド・部品をすべて前の版に戻してから再起動する', options, (t) => {
  const { result, read, head, oldSha } = runDeploy(t, { healthy: false });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(head, oldSha);
  assert.equal(read('installed'), 'v1');
  assert.equal(read('apps/backend/dist/version'), 'v1');
  assert.equal(read('apps/frontend/.next/version'), 'v1');
  // 初めの 2 回は新しい版の起動、あとの 2 回は戻したあとの再起動。
  assert.deepEqual(read('calls').split('\n'), ['pm2 v2 v2 v2', 'pm2 v2 v2 v2', 'pm2 v1 v1 v1', 'pm2 v1 v1 v1']);
});

test('部品を戻せなかったときは、はっきりログに出す', options, (t) => {
  const { result } = runDeploy(t, { healthy: false, failRestore: true });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /DEPENDENCY ROLLBACK FAILED/);
});

test('成功した配備では、新しい版のままにする', options, (t) => {
  const { result, read, head, newSha } = runDeploy(t, { healthy: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(head, newSha);
  assert.equal(read('installed'), 'v2');
  assert.equal(read('.state/deployed.sha'), newSha);
  assert.deepEqual(read('calls').split('\n'), ['pm2 v2 v2 v2', 'pm2 v2 v2 v2']);
});
