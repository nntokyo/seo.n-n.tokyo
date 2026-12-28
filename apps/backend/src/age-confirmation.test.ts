import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.ENCRYPTION_MASTER_KEY = 'test-only-key';
const cwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'age-confirmation-test-'));
const usersFile = path.join(root, '.data', 'auth', 'users.json');
const password = 'long-enough-password';
const google = (googleId: string, email: string) => ({ googleId, email, name: googleId });
const stored = () => JSON.parse(fs.readFileSync(usersFile, 'utf8')) as any[];

let auth: typeof import('./auth.js');
let signup: typeof import('./google-signup.js');
let hub: typeof import('./google.js');
test.before(async () => {
  fs.mkdirSync(path.dirname(usersFile), { recursive: true });
  fs.writeFileSync(usersFile, JSON.stringify([
    { id: 'old', email: 'old@example.com', name: '前からの会員', provider: 'GOOGLE', googleId: 'g-old', role: 'MEMBER', emailVerified: true, createdAt: '2026-01-01T00:00:00.000Z' },
  ]));
  // 保存先は起動したフォルダーで決まるので、読み込む前に移る
  process.chdir(root);
  auth = await import('./auth.js');
  signup = await import('./google-signup.js');
  hub = await import('./google.js');
  process.chdir(cwd);
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('欄を付けないと登録できない（メール）', () => {
  for (const ageConfirmed of [false, undefined, 'true', 1] as any[]) {
    assert.throws(() => auth.registerWithPassword({ email: 'new@example.com', password, ageConfirmed }), auth.AgeConfirmationRequiredError);
  }
  assert.equal(auth.listAllUsers().length, 1);
  assert.equal(auth.registerWithPassword({ email: 'new@example.com', password, ageConfirmed: true }).user.ageConfirmed, true);
});

test('欄を付けないと登録できない（Google の初めてのログイン）。断るときは、ほかの登録も変えない', () => {
  assert.throws(() => auth.loginOrCreateWithGoogle(google('g-new', 'g-new@example.com')), auth.AgeConfirmationRequiredError);
  // new@example.com は未確認の登録。確認の前にアドレスを外さない
  assert.throws(() => auth.loginOrCreateWithGoogle(google('g-owner', 'new@example.com')), auth.AgeConfirmationRequiredError);
  assert.ok(auth.listAllUsers().some((u) => u.email === 'new@example.com'));
  assert.equal(auth.loginOrCreateWithGoogle(google('g-new', 'g-new@example.com'), true).user.ageConfirmed, true);
});

test('残すのは、確認した日時と文の版だけ', () => {
  const user = stored().find((u) => u.email === 'g-new@example.com');
  assert.deepEqual(Object.keys(user.ageConfirmation).sort(), ['at', 'version']);
  assert.equal(user.ageConfirmation.version, auth.AGE_CONFIRMATION_VERSION);
});

test('前からの会員は、確認の前もログインできる。確認は 1 回で、最初の記録が残る', (t) => {
  const { user, token } = auth.loginOrCreateWithGoogle(google('g-old', 'old@example.com'));
  assert.equal(user.ageConfirmed, false);
  assert.equal(auth.verifySessionToken(token)?.ageConfirmed, false);
  // 保存できなかった確認は、済んだことにしない
  const failed = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }); });
  const quiet = t.mock.method(console, 'error', () => {});
  assert.throws(() => auth.confirmAge('old'), auth.AgeConfirmationNotSavedError);
  assert.equal(auth.verifySessionToken(token)?.ageConfirmed, false);
  failed.mock.restore();
  quiet.mock.restore();
  assert.equal(auth.confirmAge('old').ageConfirmed, true);
  const first = stored().find((u) => u.id === 'old').ageConfirmation;
  auth.confirmAge('old');
  assert.deepEqual(stored().find((u) => u.id === 'old').ageConfirmation, first);
  assert.equal(auth.verifySessionToken(token)?.ageConfirmed, true);
});

test('確認の記録を保存できなければ、確認も登録も無かったことにして失敗させる', (t) => {
  auth.registerWithPassword({ email: 'taken@example.com', password, ageConfirmed: true });
  const before = JSON.stringify(auth.listAllUsers());
  const failed = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }); });
  t.mock.method(console, 'error', () => {});
  assert.throws(() => auth.registerWithPassword({ email: 'lost@example.com', password, ageConfirmed: true }), auth.AgeConfirmationNotSavedError);
  assert.throws(() => auth.loginOrCreateWithGoogle(google('g-lost', 'g-lost@example.com'), true), auth.AgeConfirmationNotSavedError);
  // 未確認の登録から外したアドレスも戻す
  assert.throws(() => auth.loginOrCreateWithGoogle(google('g-taken', 'taken@example.com'), true), auth.AgeConfirmationNotSavedError);
  assert.equal(JSON.stringify(auth.listAllUsers()), before);
  failed.mock.restore();
  assert.equal(auth.registerWithPassword({ email: 'lost@example.com', password, ageConfirmed: true }).user.ageConfirmed, true);
});

test('Google から預かった情報は、1 回だけ、10 分の間だけ使える', () => {
  const profile = google('g-hold', 'hold@example.com');
  const token = signup.holdGoogleSignup(profile, 1000);
  assert.equal(signup.googleSignupEmail(token, 1000), 'hold@example.com');
  assert.equal(signup.googleSignupEmail(token, 1000 + signup.GOOGLE_SIGNUP_TTL_MS), null);
  assert.equal(signup.googleSignupEmail('unknown', 1000), null);
  assert.equal(signup.takeGoogleSignup('unknown', 1000), null);
  assert.equal(signup.takeGoogleSignup(undefined, 1000), null);
  assert.deepEqual(signup.takeGoogleSignup(token, 1000), profile);
  assert.equal(signup.takeGoogleSignup(token, 1000), null);
  const late = signup.holdGoogleSignup(profile, 1000);
  assert.equal(signup.takeGoogleSignup(late, 1000 + signup.GOOGLE_SIGNUP_TTL_MS), null);
});

test('Gemini を呼ぶのは、確認の済んだ会員の分だけ。ほかのデータはそのまま返す', async (t) => {
  const called: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: any) => {
    called.push(new URL(String(input?.url ?? input)).hostname);
    return new Response('{}', { status: 400 });
  });
  const gemini = () => called.filter((host) => host === 'generativelanguage.googleapis.com').length;
  for (const options of [{ customGeminiKey: 'k' }, { isSuperAdmin: true }, { customGeminiKey: 'k', geminiAllowed: false }]) {
    called.length = 0;
    const data = await hub.getGoogleHubData(undefined, 'https://example.com', { customGoogleApiKey: 'p', ...options });
    assert.match(data.errors.gemini ?? '', /18歳以上の確認/);
    assert.equal(gemini(), 0);
    assert.ok(called.includes('pagespeedonline.googleapis.com'), '表示速度の取得は止めない');
  }
  await hub.getGoogleHubData(undefined, 'https://example.com', { customGeminiKey: 'k', geminiAllowed: true });
  assert.ok(gemini() > 0);
});
