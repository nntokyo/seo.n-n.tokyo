import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mailRoute, sendVerificationEmail } from './mailer.js';

const TO = 'taro@example.com';
const LINE = /^\d{4}-\d\d-\d\dT[\d:.]+Z メールの接続: (.+)$/;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-log-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** その場で作る証明書。リポジトリに鍵を置かない */
function certificate() {
  const key = path.join(root, 'key.pem');
  const cert = path.join(root, 'cert.pem');
  if (!fs.existsSync(cert)) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    // 検証は切らず、このテストのプロセスの中だけで信頼する（Node 22.19 以上が要る）
    tls.setDefaultCACertificates([fs.readFileSync(cert, 'utf8')]);
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

type Mode = { starttls?: boolean; implicit?: boolean; rejectAuth?: boolean; rejectTo?: boolean; rejectBody?: boolean };

/** 手元の SMTP の受け口。受け取った本文の数を返す */
async function smtpServer(mode: Mode) {
  const state = { received: 0 };
  const sockets = new Set<net.Socket>();
  const talk = (socket: net.Socket) => {
    let inData = false;
    let buffer = '';
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            if (!mode.rejectBody) state.received++;
            socket.write(mode.rejectBody ? '554 no\r\n' : '250 ok\r\n');
          }
        } else if (/^EHLO/i.test(line)) {
          socket.write(`250-test\r\n${mode.starttls && !(socket instanceof tls.TLSSocket) ? '250-STARTTLS\r\n' : ''}250 AUTH PLAIN\r\n`);
        } else if (/^STARTTLS/i.test(line)) {
          socket.removeAllListeners('data');
          socket.write('220 go\r\n');
          talk(new tls.TLSSocket(socket, { isServer: true, ...certificate() }));
          return;
        } else if (/^AUTH/i.test(line)) socket.write(mode.rejectAuth ? '535 no\r\n' : '235 ok\r\n');
        else if (/^RCPT/i.test(line)) socket.write(mode.rejectTo ? '550 no\r\n' : '250 ok\r\n');
        else if (/^DATA/i.test(line)) { inData = true; socket.write('354 go\r\n'); }
        else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  };
  const greet = (socket: net.Socket) => { talk(socket); socket.write('220 test\r\n'); };
  const server = mode.implicit ? tls.createServer(certificate(), greet) : net.createServer(greet);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    port: (server.address() as net.AddressInfo).port,
    close: () => { sockets.forEach((socket) => socket.destroy()); server.close(); },
  };
}

/** 環境変数と出力を差し替えて 1 通送り、出力の全部を返す */
async function capture(t: test.TestContext, env: Record<string, string>, print?: () => void) {
  const saved = { ...process.env };
  const output: string[] = [];
  const write = (...args: unknown[]) => { output.push(args.join(' ')); print?.(); };
  const mocks = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => t.mock.method(console, name, write));
  try {
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_SECURE', 'SENDMAIL_PATH']) delete process.env[key];
    Object.assign(process.env, env);
    const error = await sendVerificationEmail(TO, '123456').then(() => null, (e: Error) => e);
    return { output, error };
  } finally {
    mocks.forEach((mock) => mock.mock.restore());
    process.env = saved;
  }
}

async function viaSmtp(t: test.TestContext, mode: Mode, print?: () => void) {
  const server = await smtpServer(mode);
  try {
    const result = await capture(t, {
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.port), SMTP_USER: 'smtp-user', SMTP_PASS: 'smtp-pass',
      SMTP_SECURE: String(!!mode.implicit),
    }, print);
    return { ...result, received: server.state.received };
  } finally {
    server.close();
  }
}

// 1 行だけで、行の形が決まっているので、宛先・利用者名・相手の名前・確認コードは入らない
for (const [name, mode, expected] of [
  ['途中で暗号化に切り替えた', { starttls: true }, '465=いいえ 暗号化=はい'],
  ['最初から暗号化した', { implicit: true }, '465=いいえ 暗号化=はい'],
  ['暗号化しなかった', {}, '465=いいえ 暗号化=いいえ'],
] as [string, Mode, string][]) {
  test(`送信の記録：${name}とき、種類だけを 1 行残す`, async (t) => {
    const { output, error, received } = await viaSmtp(t, mode);
    assert.equal(error, null);
    assert.equal(received, 1);
    assert.deepEqual(output.map((line) => LINE.exec(line)?.[1]), [expected]);
  });
}

for (const [name, mode] of [
  ['認証に失敗した', { rejectAuth: true }],
  ['暗号化の後で認証に失敗した', { starttls: true, rejectAuth: true }],
  ['宛先を断られた', { rejectTo: true }],
  ['本文を断られた', { rejectBody: true }],
] as [string, Mode][]) {
  test(`送信の記録：${name}ときは、何も残さない`, async (t) => {
    const { output, error, received } = await viaSmtp(t, mode);
    assert.ok(error);
    assert.equal(received, 0);
    assert.deepEqual(output, []);
  });
}

test('送信の記録：接続できないときは、何も残さない', async (t) => {
  const server = await smtpServer({});
  server.close();
  const { output, error } = await capture(t, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.port), SMTP_USER: 'u', SMTP_PASS: 'p' });
  assert.ok(error);
  assert.deepEqual(output, []);
});

test('送信の記録：記録に失敗しても、送信は成功のまま', async (t) => {
  const { error, received } = await viaSmtp(t, {}, () => { throw new Error('記録できない'); });
  assert.equal(error, null);
  assert.equal(received, 1);
});

test('送信の記録：sendmail で送ったときは、暗号化を未確認とする', async (t) => {
  const script = path.join(root, 'sendmail');
  fs.writeFileSync(script, '#!/bin/sh\ncat > /dev/null\n', { mode: 0o700 });
  const { output, error } = await capture(t, { SENDMAIL_PATH: script });
  assert.equal(error, null);
  assert.deepEqual(output.map((line) => LINE.exec(line)?.[1]), ['sendmail 暗号化=未確認']);
});

test('メールの送り方：SMTP は 3 つそろった時だけ。sendmail も無ければ、無いと分かる', (t) => {
  const names = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SENDMAIL_PATH'];
  const before = names.map((name) => process.env[name]);
  t.after(() => names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }));
  Object.assign(process.env, { SMTP_HOST: 'smtp.invalid', SMTP_USER: 'u', SMTP_PASS: 'p', SENDMAIL_PATH: '/nonexistent' });
  assert.equal(mailRoute(), 'SMTP');
  process.env.SMTP_PASS = '';
  assert.equal(mailRoute(), null);
  process.env.SENDMAIL_PATH = process.execPath;
  assert.equal(mailRoute(), 'sendmail');
});
