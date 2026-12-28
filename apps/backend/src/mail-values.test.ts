import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MAX_NAME_LENGTH, escapeHtml, isSingleEmail, toMailName, toSingleLine } from './mail-values.js';
import { sendAlertEmail, sendTeamInvitationEmail, sendVerificationEmail } from './mailer.js';

const NOT_SINGLE = [
  'a@example.com,b@example.com', 'a@example.com, b@example.com', 'a@example.com;b@example.com',
  'a@example.com b@example.com', 'a@example.com\nb@example.com', 'a@example.com\r\nBcc: b@example.com',
  'A <a@example.com>', '<a@example.com>', '"a" a@example.com', 'a@example.com(b@example.com)',
  'a@example.com，b', 'a@example.com；b', 'a@example.com（b', 'a@example.com/b', 'a@ex%61mple.com',
  'group:a@example.com;', 'a@b@example.com', 'example.com', '@example.com', 'a@', '',
];

/** 送る代わりに、引数と本文をファイルに書く sendmail を用意する */
async function captureMails(run: () => Promise<void>): Promise<{ args: string[]; body: string }[]> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-values-test-'));
  const saved = { ...process.env };
  try {
    const script = path.join(root, 'sendmail');
    fs.writeFileSync(script, `#!${process.execPath}
const fs = require('node:fs');
const n = fs.readdirSync(${JSON.stringify(root)}).filter((f) => f.endsWith('.json')).length;
fs.writeFileSync(${JSON.stringify(root)} + '/' + n + '.json', JSON.stringify({ args: process.argv.slice(2), body: fs.readFileSync(0, 'utf8') }));
`, { mode: 0o700 });
    for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'NEXT_PUBLIC_APP_URL']) delete process.env[key];
    process.env.SENDMAIL_PATH = script;
    process.env.EMAIL_FROM = 'SEO Analyzer <no-reply@example.com>';
    await run();
    return fs.readdirSync(root).filter((f) => f.endsWith('.json')).sort()
      .map((f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')));
  } finally {
    process.env = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** メールの各部分を、送る前の文字に戻してつなげる */
function decodedBody(raw: string): string {
  return raw.replace(/\r\n/g, '\n').split(/\n\n/).map((part, i, all) => {
    const head = all[i - 1] ?? '';
    if (/Content-Transfer-Encoding: base64/i.test(head)) return Buffer.from(part.split('\n--')[0], 'base64').toString('utf8');
    if (/Content-Transfer-Encoding: quoted-printable/i.test(head)) {
      return Buffer.from(part.replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
    }
    return part;
  }).join('\n\n');
}

function decodedSubject(raw: string): string {
  const folded = /^Subject: (.*(?:\r?\n[ \t].*)*)/m.exec(raw)?.[1] ?? '';
  return folded.replace(/\?=\s+=\?/g, '?==?').replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_, kind: string, text: string) => (kind.toUpperCase() === 'B'
    ? Buffer.from(text, 'base64')
    : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1')
  ).toString('utf8'));
}

test('宛先は 1 件のアドレスの形だけを通す', () => {
  for (const value of ['taro@example.com', 'taro.yamada+seo@mail.example.co.jp', 'foo..bar@docomo.ne.jp', 'a@日本語.jp']) assert.equal(isSingleEmail(value), true, value);
  for (const value of NOT_SINGLE) assert.equal(isSingleEmail(value), false, JSON.stringify(value));
  assert.equal(isSingleEmail(['a@example.com']), false);
  assert.equal(isSingleEmail(`${'a'.repeat(250)}@example.com`), false);
});

test('1 件の形でない宛先には、どのメールも送らない', async () => {
  const mails = await captureMails(async () => {
    for (const to of NOT_SINGLE) {
      await assert.rejects(sendVerificationEmail(to, '123456'));
      await assert.rejects(sendTeamInvitationEmail(to, '太郎'));
      await assert.rejects(sendAlertEmail(to, 'サイト', 50, 'https://example.com'));
    }
  });
  assert.equal(mails.length, 0);
});

test('ふつうの宛先には、その 1 件だけに送る', async () => {
  const mails = await captureMails(() => sendVerificationEmail('taro@example.com', '123456'));
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].args.slice(-1), ['taro@example.com']);
  assert.equal(mails[0].args.filter((arg) => arg.includes('@')).length, 2); // 差出人と宛先
  assert.match(mails[0].body, /^To: taro@example\.com$/m);
  assert.match(decodedBody(mails[0].body), /123456/);
});

test('名前・プロジェクト名・URL は、HTML では文字のまま出る', async () => {
  const mark = '<b>"太郎" & \'花子\'</b>';
  const mails = await captureMails(async () => {
    await sendTeamInvitationEmail('taro@example.com', mark);
    await sendAlertEmail('taro@example.com', mark, 50, 'https://example.com/?a=1&b=<i>');
  });
  assert.equal(mails.length, 2);
  const [invitation, alert] = mails.map((mail) => decodedBody(mail.body));
  assert.ok(invitation.includes(`<p>${escapeHtml(mark)} さんから`));
  assert.ok(!invitation.includes(`<p>${mark}`));
  assert.ok(alert.includes(`<strong>${escapeHtml(mark)}</strong>`));
  assert.ok(alert.includes('<p>https://example.com/?a=1&amp;b=&lt;i&gt;</p>'));
});

test('メールに出す名前は、リンクになり得る形なら別の言葉にする', () => {
  for (const name of ['山田 太郎', 'J. Smith', 'J.R. Smith', 'Dr.花子', '営業部 No.3', "O'Brien"]) assert.equal(toMailName(name), `${name} さん`);
  for (const name of ['https://example.com', 'www.example', 'example.com', 'example．com', 'example。com', 'example.\u200Bcom', 'example.\uFE0Fcom', 'пример.рф', '192.0.2.1/login', '  ']) assert.equal(toMailName(name), 'チームの方', name);
});

test('名前の改行を落とし、長さを抑える', async () => {
  assert.equal(toSingleLine(' あ\r\nい\tう ', 50), 'あ い う');
  assert.equal(toSingleLine('あ'.repeat(60), MAX_NAME_LENGTH), `${'あ'.repeat(MAX_NAME_LENGTH)}…`);
  const mails = await captureMails(() => sendAlertEmail('taro@example.com', 'site\r\nBcc: other@example.com', 50, 'https://example.com'));
  assert.equal(mails[0].args.filter((arg) => arg.includes('@')).length, 2);
  assert.doesNotMatch(mails[0].body, /^Bcc:/mi);
  assert.match(mails[0].body, /^Subject: .*$/m);
  assert.ok(decodedSubject(mails[0].body).endsWith('アラート: site Bcc: other@example.com'));
  assert.ok(!decodedBody(mails[0].body).includes('site\r\nBcc') && !decodedBody(mails[0].body).includes('site\nBcc'));
});

test('前からいる会員は、名前が長くても、これまでどおりログインと確認コードの再送ができる', async () => {
  const cwd = process.cwd();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-existing-test-'));
  try {
    process.chdir(root);
    const salt = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const password = 'password-for-test';
    const base = { provider: 'LOCAL', role: 'MEMBER', passwordSalt: salt, passwordAlgorithm: 'scrypt-v1', passwordHash: crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex'), createdAt: '2026-10-01T00:00:00.000Z' };
    fs.mkdirSync(path.join(root, '.data', 'auth'), { recursive: true });
    fs.writeFileSync(path.join(root, '.data', 'auth', 'users.json'), JSON.stringify([
      { ...base, id: 'usr_1', email: 'taro@example.com', name: '太郎', emailVerified: true },
      { ...base, id: 'usr_2', email: 'hanako@example.com', name: 'あ'.repeat(MAX_NAME_LENGTH + 10), emailVerified: false },
    ]));
    // ほかの試験が読み込んだ auth.ts と一覧を分けるため、別の読み込みにする
    const auth = await import(`./auth.js?existing=${Date.now()}`) as typeof import('./auth.js');
    assert.equal(auth.loginWithPassword({ email: 'taro@example.com', password }).user.id, 'usr_1');
    assert.equal(auth.loginWithPassword({ email: 'hanako@example.com', password }).user.id, 'usr_2');
    const { verificationCode } = auth.resendVerificationCode('usr_2');
    const mails = await captureMails(() => sendVerificationEmail('hanako@example.com', verificationCode));
    assert.equal(mails.length, 1);
    assert.equal(auth.verifyEmailCode('usr_2', verificationCode).emailVerified, true);
  } finally {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('登録・アドレスの変更・招待・通知先の入口で、1 件の形でない宛先と長すぎる名前を断る', async () => {
  const cwd = process.cwd();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-entry-test-'));
  try {
    process.chdir(root);
    const auth = await import('./auth.js');
    const settings = await import('./settings.js');
    const password = 'password-for-test';
    const long = 'あ'.repeat(MAX_NAME_LENGTH + 1);
    const { user } = auth.registerWithPassword({ email: ' Taro@Example.com ', password, name: '太郎', ageConfirmed: true });
    assert.equal(user.email, 'taro@example.com');
    for (const email of NOT_SINGLE) {
      assert.throws(() => auth.registerWithPassword({ email, password, ageConfirmed: true }), Error, email);
      assert.throws(() => auth.changeUserEmail(user.id, email), Error, email);
      assert.throws(() => settings.addTeamMember('owner', '花子', email, 'viewer'), Error, email);
      if (email) assert.throws(() => settings.saveAlertSettings('owner', { notificationEmail: email }), Error, email);
    }
    assert.throws(() => auth.registerWithPassword({ email: 'b@example.com', password, name: long, ageConfirmed: true }));
    assert.throws(() => auth.updateUserProfile(user.id, { name: long }));
    for (const name of [long, { length: 1e9 }, 123]) assert.throws(() => settings.addTeamMember('owner', name as string, 'b@example.com', 'viewer'));
    assert.equal(auth.changeUserEmail(user.id, 'jiro@example.com').email, 'jiro@example.com');
    assert.equal(settings.addTeamMember('owner', '花子', 'hanako@example.com', 'viewer').email, 'hanako@example.com');
    assert.equal(settings.saveAlertSettings('owner', { notificationEmail: '' }).notificationEmail, '');
    // 前に保存された形の違う値があっても、通知を切れる
    const file = path.join(root, '.data', 'settings', `${crypto.createHash('sha256').update('old').digest('hex')}-alerts.json`);
    fs.writeFileSync(file, JSON.stringify({ enabled: true, notificationEmail: 'a@example.com, b@example.com', __ownerId: 'old' }));
    assert.equal(settings.saveAlertSettings('old', { ...settings.getAlertSettings('old'), enabled: false }).enabled, false);
  } finally {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
