import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const cwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-role-test-'));
let auth: typeof import('./auth.js');

test.before(async () => {
  // 保存先は起動したフォルダーで決まるので、読み込む前に移る
  process.chdir(root);
  auth = await import('./auth.js');
  process.chdir(cwd);
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
test.beforeEach(() => { process.env.ADMIN_EMAILS = ' Boss@example.com, '; });

const password = 'long-enough-password';
const google = (googleId: string, email: string) => auth.loginOrCreateWithGoogle({ googleId, email, name: googleId }, true);
const find = (id: string) => auth.listAllUsers().find((u) => u.id === id)!;

test('一覧が空でも、最初に登録した人は管理者にならない', () => {
  const local = auth.registerWithPassword({ email: 'first@example.com', password, ageConfirmed: true });
  assert.equal(local.user.role, 'MEMBER');
  assert.equal(local.user.emailVerified, false);
  assert.ok(local.verificationCode);
  auth.rollbackRegistration(local.user.id, local.token);
  assert.equal(auth.listAllUsers().length, 0);
  assert.equal(auth.loginOrCreateWithGoogle({ googleId: 'g-first', email: 'first@example.com', name: 'first' }, true).user.role, 'MEMBER');
});

test('ADMIN_EMAILS のアドレスは、確認が済むまで管理者にならない', () => {
  const res = auth.registerWithPassword({ email: 'boss@example.com', password, ageConfirmed: true });
  assert.equal(res.user.role, 'MEMBER');
  assert.equal(auth.loginWithPassword({ email: 'boss@example.com', password }).user.role, 'MEMBER');
  assert.equal(auth.verifyEmailCode(res.user.id, res.verificationCode!).role, 'ADMIN');
  const other = auth.registerWithPassword({ email: 'other@example.com', password, ageConfirmed: true });
  assert.equal(auth.verifyEmailCode(other.user.id, other.verificationCode!).role, 'MEMBER');
});

test('ADMIN_EMAILS が空なら、誰も管理者にならない', () => {
  process.env.ADMIN_EMAILS = '';
  assert.equal(auth.loginOrCreateWithGoogle({ googleId: 'g-empty', email: 'empty@example.com', name: 'x' }, true).user.role, 'MEMBER');
});

test('未確認のアドレスで先に登録した他人とは別の登録が、本人の Google ログインで作られる', () => {
  process.env.ADMIN_EMAILS = 'owner@example.com';
  const squatter = auth.registerWithPassword({ email: 'owner@example.com', password, ageConfirmed: true });
  const owner = auth.loginOrCreateWithGoogle({ googleId: 'g-owner', email: 'owner@example.com', name: 'owner' }, true);
  assert.equal(owner.user.role, 'ADMIN');
  assert.notEqual(owner.user.id, squatter.user.id);
  assert.deepEqual([find(squatter.user.id).email, find(squatter.user.id).role], ['', 'MEMBER']);
  assert.throws(() => auth.verifyEmailCode(squatter.user.id, squatter.verificationCode!));
  assert.throws(() => auth.loginWithPassword({ email: 'owner@example.com', password }));
  assert.equal(auth.verifySessionToken(owner.token)?.role, 'ADMIN');
});

test('変更先のアドレスは、確認が済むまで自分のものにならない。元のアドレスは確認済みのまま', () => {
  process.env.ADMIN_EMAILS = 'chief@example.com';
  const { user } = google('g-climber', 'climber@example.com');
  auth.changeUserEmail(user.id, 'chief@example.com');
  const again = google('g-climber', 'climber@example.com');
  assert.equal(again.user.id, user.id);
  assert.deepEqual([again.user.email, again.user.emailVerified, again.user.role], ['climber@example.com', true, 'MEMBER']);
  assert.equal(auth.verifySessionToken(again.token)?.pendingEmail, 'chief@example.com');

  // 本人が Google でログインすると、別の登録になる。先の人の登録は変わらない
  const chief = google('g-chief', 'chief@example.com');
  assert.equal(chief.user.role, 'ADMIN');
  assert.notEqual(chief.user.id, user.id);
  const climber = google('g-climber', 'climber@example.com').user;
  assert.deepEqual([climber.id, climber.email, climber.emailVerified, climber.role], [user.id, 'climber@example.com', true, 'MEMBER']);
});

test('アドレスを外された登録は、新しいアドレスを入れ直せる。空のアドレスには確認コードを作らない', () => {
  const early = auth.registerWithPassword({ email: 'taken@example.com', password, ageConfirmed: true });
  google('g-taken', 'taken@example.com');
  assert.throws(() => auth.resendVerificationCode(early.user.id), /登録されていません/);
  assert.throws(() => auth.loginWithPassword({ email: '', password }));
  assert.throws(() => auth.changeUserEmail(early.user.id, 'taken@example.com'), /既に使用されています/);

  const { verificationCode } = auth.changeUserEmail(early.user.id, 'mine@example.com');
  // 確認のメールを送れなかったときは、空のアドレスに戻る
  auth.cancelEmailChange(early.user.id, verificationCode);
  assert.equal(find(early.user.id).email, '');
  assert.throws(() => auth.verifyEmailCode(early.user.id, verificationCode));
  const retry = auth.changeUserEmail(early.user.id, 'mine@example.com');
  assert.equal(auth.verifyEmailCode(early.user.id, retry.verificationCode).emailVerified, true);
  assert.equal(auth.loginWithPassword({ email: 'mine@example.com', password }).user.id, early.user.id);
});

test('コードを作り直しても、別の登録から試しても、同じアドレスの確認の失敗は 20 回で止まる', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  process.env.ADMIN_EMAILS = 'target@example.com';
  const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
  const people = ['guess-a', 'guess-b'].map((id) => google(id, `${id}@example.com`).user);
  let compared = 0;
  let last = { id: '', code: '' };
  for (let round = 0; round < 10; round++) {
    const { id } = people[round % 2];
    if (compared === 20) {
      // 上限のあとは、コードを作らない（メールも送らない）
      assert.throws(() => auth.changeUserEmail(id, 'target@example.com'), /上限/);
      assert.throws(() => auth.registerWithPassword({ email: 'target@example.com', password, ageConfirmed: true }), /上限/);
      continue;
    }
    const { verificationCode } = auth.changeUserEmail(id, 'target@example.com');
    last = { id, code: verificationCode };
    for (let i = 0; i < 5; i++) {
      try { auth.verifyEmailCode(id, wrong(verificationCode)); } catch (error) {
        if (/一致しません/.test((error as Error).message)) compared++;
      }
    }
  }
  assert.equal(compared, 20);
  // 止まったあとは、正しいコードでも通らない
  assert.throws(() => auth.verifyEmailCode(last.id, last.code), /上限/);
  t.mock.timers.tick(60_001);
  assert.throws(() => auth.resendVerificationCode(last.id), /上限/);
  assert.equal(find(last.id).role, 'MEMBER');

  // 24 時間たてば、新しいコードで確認できる
  t.mock.timers.tick(24 * 3600 * 1000 + 1);
  const { verificationCode } = auth.changeUserEmail(last.id, 'target@example.com');
  assert.equal(auth.verifyEmailCode(last.id, verificationCode).emailVerified, true);
});

test('打ち間違えたアドレスへの変更は、元のアドレスに影響しない。入れ直せば、前のコードは使えない', () => {
  const { user } = google('g-back', 'back@example.com');
  const typo = auth.changeUserEmail(user.id, 'typo@example.com');
  assert.deepEqual([find(user.id).email, find(user.id).emailVerified, auth.verifiedEmailOf(user.id)], ['back@example.com', true, 'back@example.com']);
  assert.throws(() => auth.changeUserEmail(user.id, 'back@example.com'), /現在のメールアドレスと同じ/);
  const right = auth.changeUserEmail(user.id, 'right@example.com');
  // 先の変更のメールの失敗は、あとの変更を取り消さない
  auth.cancelEmailChange(user.id, typo.verificationCode);
  if (typo.verificationCode !== right.verificationCode) assert.throws(() => auth.verifyEmailCode(user.id, typo.verificationCode), /一致しません/);
  assert.equal(auth.verifyEmailCode(user.id, right.verificationCode).email, 'right@example.com');
});

test('コードを送ったあとに、ほかの人が同じアドレスで登録したら、変更しない', () => {
  const { user } = google('g-slow', 'slow@example.com');
  const { verificationCode } = auth.changeUserEmail(user.id, 'race@example.com');
  google('g-fast', 'race@example.com');
  assert.throws(() => auth.verifyEmailCode(user.id, verificationCode), /既に使用されています/);
  assert.equal(find(user.id).email, 'slow@example.com');
});

test('変更の確認待ちの間も、元のアドレスでログインでき、再送は変更先に送る', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const local = auth.registerWithPassword({ email: 'before@example.com', password, ageConfirmed: true });
  auth.verifyEmailCode(local.user.id, local.verificationCode!);
  auth.changeUserEmail(local.user.id, 'after@example.com');
  assert.equal(auth.loginWithPassword({ email: 'before@example.com', password }).user.id, local.user.id);
  assert.throws(() => auth.loginWithPassword({ email: 'after@example.com', password }));
  t.mock.timers.tick(60_001);
  const again = auth.resendVerificationCode(local.user.id);
  assert.equal(again.email, 'after@example.com');
  auth.verifyEmailCode(local.user.id, again.verificationCode);
  assert.equal(auth.loginWithPassword({ email: 'after@example.com', password }).user.id, local.user.id);
  assert.equal(auth.verifySessionToken(local.token)?.pendingEmail, undefined);
});

test('失敗の記録が上限からあふれても、会員のアドレスは止まったまま。知らないアドレスの古い記録は捨てる', () => {
  auth.registerWithPassword({ email: 'member@example.com', password, ageConfirmed: true });
  const fail = (email: string) => { try { auth.loginWithPassword({ email, password }); } catch (error) { return (error as Error).message; } };
  const wrong = () => { try { auth.loginWithPassword({ email: 'member@example.com', password: 'wrong-password' }); } catch (error) { return (error as Error).message; } };
  for (let i = 0; i < 5; i++) { fail('locked@example.com'); wrong(); }
  assert.match(fail('locked@example.com')!, /上限/);
  for (let i = 0; i < 10; i++) assert.doesNotMatch(fail(`${'a'.repeat(300)}@example.com`)!, /上限/);
  for (let i = 0; i < 9_000; i++) fail(`flood-${i}@example.com`);
  assert.match(fail('locked@example.com')!, /上限/);
  for (let i = 9_000; i < 10_001; i++) fail(`flood-${i}@example.com`);
  assert.doesNotMatch(fail('locked@example.com')!, /上限/);
  assert.match(wrong()!, /上限/);
});

test('変更先のコードは、いまのアドレスのコードと別に保存する。前の版が読む項目には入れない', () => {
  process.env.ADMIN_EMAILS = 'chair@example.com';
  const stored = (id: string) => JSON.parse(fs.readFileSync(path.join(root, '.data', 'auth', 'users.json'), 'utf8')).find((u: { id: string }) => u.id === id);
  const { user, verificationCode } = auth.registerWithPassword({ email: 'chair@example.com', password, ageConfirmed: true });
  assert.equal(stored(user.id).verificationCode, verificationCode);
  const change = auth.changeUserEmail(user.id, 'own@example.com');
  assert.equal(stored(user.id).verificationCode, undefined);
  assert.equal(stored(user.id).pendingChange.code, change.verificationCode);
  // 変更をやめたあとは、変更先のコードで、いまのアドレスを確認できない
  auth.withdrawEmailChange(user.id);
  assert.throws(() => auth.verifyEmailCode(user.id, change.verificationCode), /一致しません/);
  assert.deepEqual([find(user.id).email, find(user.id).emailVerified, find(user.id).role], ['chair@example.com', false, 'MEMBER']);
});

test('変更先をほかの人が登録したら、再送しない。変更はやめられる', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { user, token } = google('g-wait', 'wait@example.com');
  auth.changeUserEmail(user.id, 'gone@example.com');
  google('g-gone', 'gone@example.com');
  t.mock.timers.tick(60_001);
  assert.throws(() => auth.resendVerificationCode(user.id), /既に使用されています/);
  auth.withdrawEmailChange(user.id);
  const me = auth.verifySessionToken(token)!;
  assert.deepEqual([me.email, me.emailVerified, me.pendingEmail], ['wait@example.com', true, undefined]);
});

test('コードで確認した別のアドレスは、Google のログインのあとも確認済みのまま', () => {
  const { user } = google('g-moved', 'moved@example.com');
  const { verificationCode } = auth.changeUserEmail(user.id, 'moved-new@example.com');
  auth.verifyEmailCode(user.id, verificationCode);
  const again = google('g-moved', 'moved@example.com');
  assert.deepEqual([again.user.id, again.user.email, again.user.emailVerified], [user.id, 'moved-new@example.com', true]);
});

test('Google の ID の一致を、メールアドレスの一致より先に見る。一覧の並びでは決まらない', () => {
  // メールが一致する人が、一覧で先に来る並び
  const byEmail = auth.registerWithPassword({ email: 'order-b@example.com', password, ageConfirmed: true });
  auth.verifyEmailCode(byEmail.user.id, byEmail.verificationCode!);
  const byId = google('g-order', 'order-a@example.com');
  assert.equal(google('g-order', 'order-b@example.com').user.id, byId.user.id);
  assert.equal(find(byEmail.user.id).provider, 'LOCAL');
});

test('確認済みで別の Google とつながっている人には、つなぎ替えずに断る', () => {
  const linked = google('g-linked', 'linked@example.com');
  assert.throws(() => google('g-stranger', 'linked@example.com'), /別の Google アカウント/);
  assert.equal(google('g-linked', 'linked@example.com').user.id, linked.user.id);
});

test('確認済みのパスワードの登録には、Google をつなぎ、パスワードも残す', () => {
  const local = auth.registerWithPassword({ email: 'both@example.com', password, ageConfirmed: true });
  auth.verifyEmailCode(local.user.id, local.verificationCode!);
  assert.equal(google('g-both', 'both@example.com').user.id, local.user.id);
  assert.equal(auth.loginWithPassword({ email: 'both@example.com', password }).user.id, local.user.id);
});

test('壊れたユーザーの一覧では起動しない。ファイルも上書きしない', () => {
  const broken = fs.mkdtempSync(path.join(root, 'broken-'));
  const file = path.join(broken, '.data', 'auth', 'users.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '[{"email":"private@example.com"');
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, path.join(cwd, 'src', 'auth.ts')], { cwd: broken, encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /users\.json/);
  assert.doesNotMatch(run.stderr, /private@example\.com/);
  assert.equal(fs.readFileSync(file, 'utf8'), '[{"email":"private@example.com"');
});
