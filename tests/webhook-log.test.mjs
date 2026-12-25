import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { requestLogLine } from '../infra/webhook-log.mjs';

const at = new Date('2026-12-25T06:00:00Z');

test('Caddy が足した接続元を使い、送り手が書いた値と形の不正な値は使わない', () => {
  const line = (options) => requestLogLine({ at, status: 401, ...options });
  assert.equal(line({ peer: '127.0.0.1', forwardedFor: '1.2.3.4, 203.0.113.9' }), '[seo-webhook] request at=2026-12-25T06:00:00.000Z from=203.0.113.9 status=401');
  assert.match(line({ peer: '203.0.113.7', forwardedFor: '1.2.3.4' }), /from=203\.0\.113\.7 /);
  assert.match(line({ peer: '127.0.0.1', forwardedFor: 'x\nfake' }), /from=unknown /);
  assert.match(line({ peer: '::ffff:127.0.0.1' }), /from=::ffff:127\.0\.0\.1 /);
});

test('動いている webhook が、結果だけを記録し、署名と本文を残さない', async (t) => {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  const secret = 'test-only-secret';
  const child = spawn(process.execPath, [fileURLToPath(new URL('../infra/webhook.mjs', import.meta.url))], {
    env: { PATH: process.env.PATH, DEPLOY_WEBHOOK_SECRET: secret, DEPLOY_WEBHOOK_PORT: String(port), DEPLOY_WEBHOOK_HOST: '127.0.0.1', DEPLOY_SCRIPT: '/usr/bin/false' },
  });
  t.after(() => child.kill());
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  const until = async (pattern) => {
    for (let i = 0; i < 200 && !pattern.test(output); i += 1) await new Promise((done) => setTimeout(done, 25));
    assert.match(output, pattern);
  };
  await until(/listening/);
  const body = '{"marker":"body-text"}';
  const sign = (key) => `sha256=${crypto.createHmac('sha256', key).update(body).digest('hex')}`;
  const send = (signature) => fetch(`http://127.0.0.1:${port}/webhook`, {
    method: 'POST', body, headers: { 'x-github-event': 'ping', 'x-hub-signature-256': signature, 'x-forwarded-for': '203.0.113.9' },
  });
  assert.equal((await send(sign('wrong'))).status, 401);
  assert.equal((await send(sign(secret))).status, 200);
  await until(/from=203\.0\.113\.9 status=401[\s\S]*from=203\.0\.113\.9 status=200/);
  // 途中で切れた合図と、大きすぎる合図でも、接続元が残る
  const raw = net.connect(port, '127.0.0.1');
  await once(raw, 'connect');
  raw.write('POST /webhook HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: 203.0.113.9\r\nContent-Length: 100\r\n\r\npart', () => setTimeout(() => raw.destroy(), 50));
  await until(/from=203\.0\.113\.9 status=aborted/);
  await fetch(`http://127.0.0.1:${port}/webhook`, { method: 'POST', body: 'x'.repeat(1024 * 1024 + 1), headers: { 'x-forwarded-for': '203.0.113.9' } }).catch(() => {});
  await until(/from=203\.0\.113\.9 status=413/);
  for (const hidden of [secret, sign(secret), sign('wrong'), 'body-text']) assert.ok(!output.includes(hidden));
});
