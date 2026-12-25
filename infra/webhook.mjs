#!/usr/bin/env node
/**
 * GitHub Webhook 自動デプロイサーバー
 * 
 * GitHubの push イベント (X-Hub-Signature-256) を検証し、
 * main ブランチへのプッシュを検知してゼロダウンタイム・デプロイ (/deploy.sh) を起動します。
 *
 * ポート: 127.0.0.1:9104
 * Caddy: https://seo.n-n.tokyo/webhook -> 127.0.0.1:9104
 */
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { requestLogLine } from './webhook-log.mjs';
import { classifyDeploy, markFromOutput, isAsyncTrigger, STATUS_ALREADY_LATEST, STATUS_STARTED } from './webhook-result.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const currentDir = dirname(fileURLToPath(import.meta.url));
const baseDir = resolve(currentDir, '..');

// .env ファイルの自動読み込み (Node.js 20.6+)
try {
  process.loadEnvFile(resolve(baseDir, '.env'));
} catch {}

const port = Number.parseInt(process.env.DEPLOY_WEBHOOK_PORT || '9104', 10);
const host = process.env.DEPLOY_WEBHOOK_HOST || '127.0.0.1';
const secret = process.env.DEPLOY_WEBHOOK_SECRET || '';
const allowUnsignedWebhook = process.env.ALLOW_UNSIGNED_DEPLOY_WEBHOOK === 'true' && process.env.NODE_ENV !== 'production';
const targetBranch = process.env.DEPLOY_TARGET_BRANCH || 'main';
const deployScript = process.env.DEPLOY_SCRIPT || resolve(currentDir, 'deploy.sh');
const maxPayloadBytes = 1024 * 1024; // 1MB

if (!secret && !allowUnsignedWebhook) {
  throw new Error('DEPLOY_WEBHOOK_SECRET is required. Unsigned deploy webhooks are disabled by default.');
}

if (!secret && allowUnsignedWebhook) {
  console.warn('[seo-webhook] WARNING: unsigned webhook mode is enabled for non-production use only');
}

let isDeploying = false;

// systemd での配備を待つ長さ（deploy-trigger@.service の TimeoutStartSec=2h に合わせる）
const ASYNC_DEPLOY_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const MAX_PENDING = 20;
const SHA_RE = /^[0-9a-f]{40}$/;
const ZERO_SHA = '0'.repeat(40);
const readTrimSafe = (fn) => {
  try { return String(fn()).trim(); } catch { return ''; }
};
const gitArgs = (...args) => ['-c', `safe.directory=${readTrimSafe(() => fs.realpathSync(baseDir)) || baseDir}`, '-C', baseDir, ...args];
const gitQuiet = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 };

/**
 * HEAD の SHA。1 秒ごとに呼ぶので、git を起動せずに .git のファイルを直接読む（読めないときだけ git に聞く）。
 * webhook は webapp で動き、リポジトリは ryo の持ち物なので、git を呼ぶときは safe.directory を付ける。
 */
function readHeadSha() {
  const gitDir = resolve(baseDir, '.git');
  const head = readTrimSafe(() => fs.readFileSync(resolve(gitDir, 'HEAD'), 'utf8'));
  if (SHA_RE.test(head)) return head;
  const m = /^ref: (refs\/[^\s]+)$/.exec(head);
  if (m) {
    const loose = readTrimSafe(() => fs.readFileSync(resolve(gitDir, m[1]), 'utf8'));
    if (SHA_RE.test(loose)) return loose;
    const packed = readTrimSafe(() => fs.readFileSync(resolve(gitDir, 'packed-refs'), 'utf8'));
    const line = packed.split('\n').find((l) => l.endsWith(` ${m[1]}`));
    if (line && SHA_RE.test(line.slice(0, 40))) return line.slice(0, 40);
  }
  return readTrimSafe(() => execFileSync('git', gitArgs('rev-parse', 'HEAD'), gitQuiet));
}

/** 本番の今の状態（deployed.sha と HEAD） */
function readDeployState() {
  const deployedSha = readTrimSafe(() => fs.readFileSync(resolve(baseDir, '.state', 'deployed.sha'), 'utf8'));
  return { deployedSha, headSha: readHeadSha() };
}

// 祖先かどうかは同じ組み合わせなら変わらないので覚えておき、git は deployed.sha が変わったときだけ呼ぶ
const ancestorCache = new Map();
function isAncestor(older, newer) {
  if (!SHA_RE.test(older) || !SHA_RE.test(newer) || older === newer) return false;
  const key = `${older}:${newer}`;
  if (ancestorCache.has(key)) return ancestorCache.get(key);
  let result = false;
  try {
    execFileSync('git', gitArgs('merge-base', '--is-ancestor', older, newer), gitQuiet);
    result = true;
  } catch {}
  if (ancestorCache.size > 200) ancestorCache.clear();
  ancestorCache.set(key, result);
  return result;
}

// systemd に依頼した配備の終わりを待っている push。1 秒ごとの確認は、全部まとめて 1 本で回す
const pending = new Map(); // targetSha -> { startedAt, before, forced }
let pollTimer = null;
function logResult(targetSha, st, extra = {}, note = '') {
  const targetIsAncestor = st.deployedSha !== targetSha && isAncestor(targetSha, st.deployedSha);
  console.log(classifyDeploy({ code: 0, runStatus: STATUS_STARTED, targetSha, ...st, targetIsAncestor, ...extra }).line + note);
}
function pollPending() {
  pollTimer = null;
  if (pending.size === 0) return;
  const st = readDeployState();
  const now = Date.now();
  for (const [targetSha, p] of pending) {
    const settled = st.deployedSha && st.deployedSha === st.headSha;
    // 依頼のあとに deployed.sha が push された SHA になったか、（強制 push でなければ）それより新しい版まで進んだら終わり
    const done = settled && (st.deployedSha === targetSha
      || (!p.forced && st.deployedSha !== p.before.deployedSha && isAncestor(targetSha, st.deployedSha)));
    if (done) {
      pending.delete(targetSha);
      logResult(targetSha, st, {}, ` (systemd, waited ${Math.round((now - p.startedAt) / 1000)}s)`);
    } else if (now - p.startedAt >= ASYNC_DEPLOY_TIMEOUT_MS) {
      pending.delete(targetSha);
      logResult(targetSha, st, { error: 'timed out waiting for the systemd deploy (journalctl -u deploy-trigger@seo)' });
    }
  }
  if (pending.size > 0) {
    pollTimer = setTimeout(pollPending, 1000);
    pollTimer.unref?.();
  }
}
function waitForSystemdDeploy(targetSha, before, forced) {
  if (pending.has(targetSha)) return; // 同じ push の再送は、前の待ちにまとめる
  if (pending.size >= MAX_PENDING) {
    const [oldest] = pending.keys();
    pending.delete(oldest);
    console.log(`[seo-webhook] deploy FAIL target=${oldest.slice(0, 7)} error=gave up waiting (more than ${MAX_PENDING} pushes pending)`);
  }
  pending.set(targetSha, { startedAt: Date.now(), before, forced });
  if (!pollTimer) pollPending();
}

function isValidSignature(payload, signature) {
  if (!secret) return allowUnsignedWebhook;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(payload).digest('hex')}`;
  const actualBuffer = Buffer.from(signature || '', 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

function reply(res, statusCode, body) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  // 時刻、接続元、結果だけを残す。署名・本文は残さない
  if (req.method === 'POST') {
    // 途中で切れるとソケットの接続元が読めなくなるので、受けた時点で控える
    const peer = req.socket.remoteAddress;
    const forwardedFor = req.headers['x-forwarded-for'];
    res.on('close', () => console.log(requestLogLine({ status: res.headersSent ? res.statusCode : 0, peer, forwardedFor })));
  }

  if (req.method === 'GET' && (req.url === '/health' || req.url === '/' || req.url === '/webhook')) {
    reply(res, 200, { status: 'ok', service: 'seo-deploy-webhook', deploying: isDeploying, signatureVerification: Boolean(secret) });
    return;
  }

  if (req.method !== 'POST' || (req.url !== '/webhook' && req.url !== '/')) {
    reply(res, 404, { error: 'Not Found' });
    return;
  }

  const chunks = [];
  let receivedBytes = 0;

  req.on('data', (chunk) => {
    receivedBytes += chunk.length;
    if (receivedBytes > maxPayloadBytes) {
      reply(res, 413, { error: 'Payload Too Large' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const signature = req.headers['x-hub-signature-256'];
    const event = req.headers['x-github-event'];

    if (!isValidSignature(rawBody, signature)) {
      reply(res, 401, { error: 'Invalid HMAC signature' });
      return;
    }

    if (event === 'ping') {
      reply(res, 200, { message: 'pong, webhook configured successfully' });
      return;
    }

    if (event !== 'push') {
      reply(res, 200, { message: `Ignored event: ${event}` });
      return;
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      reply(res, 400, { error: 'Invalid JSON body' });
      return;
    }

    const branch = payload.ref ? payload.ref.replace('refs/heads/', '') : '';
    if (branch !== targetBranch) {
      reply(res, 200, { message: `Ignored branch: ${branch}` });
      return;
    }

    if (isDeploying) {
      console.log(`[seo-webhook] deploy SKIPPED_BUSY target=${String(payload.after || 'none').slice(0, 7)} (a deploy started by this webhook is still running)`);
      reply(res, 429, { message: 'Deployment already in progress' });
      return;
    }

    // 非同期で安全にデプロイスクリプトを実行
    isDeploying = true;
    reply(res, 202, {
      message: 'Deployment triggered',
      commit: payload.after ? payload.after.substring(0, 7) : 'latest',
      pusher: payload.pusher ? payload.pusher.name : 'unknown'
    });

    // 配備の出力は pm2 の seo-webhook のログ（pm2 が渡す pm_out_log_path）に、ファイルとして直接追記する。
    // webapp は logs/deploy.log（ryo:ryo）に書けないため、以前は出力がどこにも残らなかった（#90）。
    // パイプを通さないので、webhook が配備の途中で止まっても配備は切れない。
    // DEPLOY_SCRIPT は root 所有の deploy-trigger（依頼ファイルを置き、systemd が ryo として deploy.sh を動かす）。
    // そのときの deploy.sh の出力は journal（journalctl -u deploy-trigger@seo）に出て、ここには依頼の 1 行だけが残る。
    const targetSha = typeof payload.after === 'string' ? payload.after : '';
    console.log(`[seo-webhook] deploy START target=${targetSha.slice(0, 7) || 'none'}`);

    let logFd = null;
    const logPath = process.env.pm_out_log_path || '';
    if (logPath) {
      try { logFd = fs.openSync(logPath, 'a'); } catch (err) { console.log(`[seo-webhook] cannot open deploy log ${logPath}: ${err.code || err.message}`); }
    } else {
      console.log('[seo-webhook] pm_out_log_path is not set; deploy output is not recorded');
    }

    // この回の出力がログのどこから始まるか。読み取り用にも同じファイルを配備の前に開いておき、
    // ログが回されて（名前を変えて作り直されて）も、deploy.sh が書いたファイルそのものを読む
    let logStart = -1;
    let readFd = null;
    if (logFd !== null) {
      try {
        readFd = fs.openSync(logPath, 'r');
        logStart = fs.fstatSync(logFd).size;
      } catch {}
    }
    const readRunOutput = () => {
      if (readFd === null || logStart < 0) return '';
      try {
        const size = fs.fstatSync(readFd).size;
        if (size < logStart) return ''; // 途中で切り詰められた（copytruncate）
        const length = Math.min(size - logStart, 4 * 1024 * 1024);
        const buf = Buffer.alloc(length);
        const bytesRead = fs.readSync(readFd, buf, 0, length, logStart);
        return buf.subarray(0, bytesRead).toString('utf8');
      } catch {
        return '';
      }
    };

    // 依頼の前の状態（ALREADY_LATEST の判定と、配備が進んだかの見分けに使う）
    const before = readDeployState();
    const forced = payload.forced === true;

    let finished = false;
    const finish = ({ code = null, signal = null, error = '' }) => {
      if (finished) return;
      finished = true;
      isDeploying = false;
      const output = readRunOutput();
      if (readFd !== null) {
        try { fs.closeSync(readFd); } catch {}
      }

      // 今の DEPLOY_SCRIPT（/usr/local/libexec/deploy-trigger/seo.sh）は依頼ファイルを置いてすぐ戻り、
      // 配備は systemd（deploy-trigger@seo、ryo）が行う。その出力は journal に出る。
      // このときは配備が終わるまで、1 秒ごとに deployed.sha と HEAD を見て待ってから判定する（#90 の続き）。
      if (isAsyncTrigger(output) && code === 0 && !signal && !error) {
        if (!SHA_RE.test(targetSha) || targetSha === ZERO_SHA) {
          console.log(classifyDeploy({ code, error: 'push has no target SHA', targetSha, ...readDeployState() }).line);
          return;
        }
        const alreadyThere = before.deployedSha && before.deployedSha === before.headSha
          && (before.deployedSha === targetSha || (!forced && isAncestor(targetSha, before.deployedSha)));
        if (alreadyThere) {
          logResult(targetSha, before, { runStatus: STATUS_ALREADY_LATEST }, ' (systemd)');
          return;
        }
        waitForSystemdDeploy(targetSha, before, forced);
        return;
      }
      const st = readDeployState();
      const targetIsAncestor = st.deployedSha !== targetSha && isAncestor(targetSha, st.deployedSha);
      console.log(classifyDeploy({ code, signal, error, runStatus: markFromOutput(output), targetSha, ...st, targetIsAncestor }).line);
    };

    // 配備は別の環境（systemd・ryo）で動くので、webhook の秘密などは渡さない（PATH だけ）
    let child;
    try {
      child = spawn('bash', [deployScript], {
        cwd: baseDir,
        detached: true,
        stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
        env: { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' },
      });
    } catch (err) {
      finish({ error: err.message });
    } finally {
      // 子は書き込み用のファイルを受け継いだので、こちらは閉じてよい
      if (logFd !== null) {
        try { fs.closeSync(logFd); } catch {}
      }
    }
    if (!child) return;

    child.on('error', (err) => finish({ error: err.message }));
    child.on('exit', (code, signal) => finish({ code, signal }));

    child.unref();

    // 安全のため最大10分でロック解除
    setTimeout(() => {
      isDeploying = false;
    }, 10 * 60 * 1000);
  });
});

server.listen(port, host, () => {
  console.log(`[seo-webhook] listening on http://${host}:${port}/webhook`);
});
