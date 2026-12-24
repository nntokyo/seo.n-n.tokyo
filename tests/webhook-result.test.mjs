// webhook から起動した配備の結果の判定（infra/webhook-result.mjs）のテスト（#90）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyDeploy, markFromOutput, isAsyncTrigger } from '../infra/webhook-result.mjs';

const A = 'aaaaaaa111111111111111111111111111111111';
const B = 'bbbbbbb222222222222222222222222222222222';

test('push された SHA ＝ deployed.sha ＝ HEAD で終了コード 0 なら OK', () => {
  const r = classifyDeploy({ code: 0, runStatus: 'STARTED', targetSha: A, deployedSha: `${A}\n`, headSha: A });
  assert.equal(r.status, 'OK');
  assert.equal(r.line, '[seo-webhook] deploy OK target=aaaaaaa deployed=aaaaaaa head=aaaaaaa code=0 mark=STARTED');
});

test('続けて push されて新しい方まで出たとき（push された SHA が deployed.sha の祖先）も OK と書き、その旨を添える', () => {
  const r = classifyDeploy({ code: 0, runStatus: 'STARTED', targetSha: A, deployedSha: B, headSha: B, targetIsAncestor: true });
  assert.equal(r.status, 'OK');
  assert.match(r.line, /\(a newer push was deployed\)$/);
});

test('終了コード 0 でも deployed.sha が push された SHA と違えば FAIL（12/18 17:28 の回）', () => {
  const r = classifyDeploy({ code: 0, targetSha: A, deployedSha: B, headSha: B });
  assert.equal(r.status, 'FAIL');
  assert.match(r.line, /deploy FAIL target=aaaaaaa deployed=bbbbbbb head=bbbbbbb code=0/);
});

test('HEAD が違う・終了コードが 0 でない・シグナルで止まった・起動に失敗・SHA が無いときも FAIL', () => {
  assert.equal(classifyDeploy({ code: 0, targetSha: A, deployedSha: A, headSha: B }).status, 'FAIL');
  assert.equal(classifyDeploy({ code: 1, targetSha: A, deployedSha: A, headSha: A }).status, 'FAIL');
  const killed = classifyDeploy({ code: null, signal: 'SIGTERM', targetSha: A, deployedSha: B, headSha: A });
  assert.equal(killed.status, 'FAIL');
  assert.match(killed.line, /code=null signal=SIGTERM/);
  assert.match(classifyDeploy({ code: null, error: 'spawn bash ENOENT', targetSha: A }).line, /deploy FAIL .*error=spawn bash ENOENT/);
  assert.equal(classifyDeploy({ code: 0, targetSha: '', deployedSha: '', headSha: '' }).status, 'FAIL');
});

test('ロックで飛ばした回と already at latest の回は、終了コード 0 のときだけ、それぞれ別の行で残す', () => {
  const lock = classifyDeploy({ code: 0, runStatus: 'SKIPPED_LOCK', targetSha: A, deployedSha: B, headSha: B });
  assert.equal(lock.status, 'SKIPPED_LOCK');
  assert.match(lock.line, /^\[seo-webhook\] deploy SKIPPED_LOCK target=aaaaaaa deployed=bbbbbbb/);
  const latest = classifyDeploy({ code: 0, runStatus: 'ALREADY_LATEST', targetSha: A, deployedSha: A, headSha: A });
  assert.equal(latest.status, 'ALREADY_LATEST');
  assert.equal(classifyDeploy({ code: 1, runStatus: 'SKIPPED_LOCK', targetSha: A, deployedSha: A, headSha: A }).status, 'FAIL');
});

test('already at latest でも deployed.sha・HEAD が push された SHA と合わなければ FAIL', () => {
  const r = classifyDeploy({ code: 0, runStatus: 'ALREADY_LATEST', targetSha: A, deployedSha: B, headSha: B });
  assert.equal(r.status, 'FAIL');
  assert.match(r.line, /mark=ALREADY_LATEST/);
  assert.equal(classifyDeploy({ code: 0, runStatus: 'ALREADY_LATEST', targetSha: A, deployedSha: A, headSha: B }).status, 'FAIL');
});

test('目印は deploy.sh の行の頭に合わせて探し、件名やビルドの出力の途中の同じ文には当たらない', () => {
  assert.equal(markFromOutput('[2026-12-18T17:28:01+0900] another deploy instance running, skipping\n'), 'SKIPPED_LOCK');
  assert.equal(markFromOutput('[2026-12-18T17:28:01+0900] already at latest commit: 580f15e, nothing to deploy\n'), 'ALREADY_LATEST');
  const started = [
    '[2026-12-18T17:40:22+0900] ===== rolling deploy start: main @ 580f15e (from 6913a88) — docs: another deploy instance running, skipping =====',
    'build: already at latest commit: abcdef0, nothing to deploy',
    '[2026-12-18T17:41:53+0900] ===== DEPLOY SUCCESSFUL: 580f15e =====',
  ].join('\n');
  assert.equal(markFromOutput(started), 'STARTED');
  assert.equal(markFromOutput('pnpm: another deploy instance running, skipping\n'), '');
  assert.equal(markFromOutput(''), '');
});

test('目印の文は deploy.sh が実際に出す文と一致している', () => {
  const deploy = readFileSync(new URL('../infra/deploy.sh', import.meta.url), 'utf8');
  assert.ok(deploy.includes('log "another deploy instance running, skipping"'));
  assert.ok(deploy.includes('log "already at latest commit: ${REMOTE_SHA:0:7}, nothing to deploy"'));
  assert.ok(deploy.includes('log "===== rolling deploy start: '));
  assert.ok(deploy.includes("log() { printf '[%s] %s\\n' \"$(ts)\" \"$*\"; }"));
});

test('webhook は配備の出力をパイプではなく pm2 のログのファイルに流し、終わったら結果の行を書く', () => {
  const src = readFileSync(new URL('../infra/webhook.mjs', import.meta.url), 'utf8');
  assert.match(src, /process\.env\.pm_out_log_path/);
  assert.match(src, /stdio: logFd !== null \? \['ignore', logFd, logFd\] : 'ignore'/);
  assert.doesNotMatch(src, /stdio: \['ignore', 'pipe', 'pipe'\]/);
  assert.match(src, /child\.on\('exit'/);
  assert.match(src, /child\.on\('error'/);
  assert.match(src, /classifyDeploy\(/);
  assert.match(src, /deploy SKIPPED_BUSY/);
  assert.match(src, /deploy START/);
  assert.match(src, /readFd = fs\.openSync\(logPath, 'r'\)/);
  assert.match(src, /env: \{ PATH: process\.env\.PATH/);
  assert.doesNotMatch(src, /\.\.\.process\.env/);
});

test('deploy-trigger の依頼の行（systemd に配備させる型）を行の頭で見分ける', () => {
  assert.equal(isAsyncTrigger('[deploy-trigger] seo: デプロイを依頼しました (journalctl -u deploy-trigger@seo で確認)\n'), true);
  assert.equal(isAsyncTrigger('[2026-12-18T17:40:22+0900] ===== rolling deploy start: main @ a (from b) — x ====='), false);
  assert.equal(isAsyncTrigger('build: [deploy-trigger] seo: x'), false);
  assert.equal(isAsyncTrigger(''), false);
});

test('webhook は systemd の配備のとき、1 秒ごとに deployed.sha と HEAD を見て、終わってから判定する', () => {
  const src = readFileSync(new URL('../infra/webhook.mjs', import.meta.url), 'utf8');
  assert.match(src, /isAsyncTrigger\(output\)/);
  assert.match(src, /setTimeout\(pollPending, 1000\)/);
  assert.match(src, /ASYNC_DEPLOY_TIMEOUT_MS = 2 \* 60 \* 60 \* 1000/);
  assert.match(src, /before.deployedSha === targetSha/);
  assert.match(src, /MAX_PENDING/);
});
