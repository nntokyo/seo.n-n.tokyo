import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AuthUser, AuthTokenResponse, RegisterRequest, LoginRequest } from '@seo/shared';
import { hashToken } from './security.js';
import { DATA_DIR_MODE } from './data-permissions.js';
import { writeDataFile } from './data-file.js';
import { MAX_NAME_LENGTH, assertNameLength, assertSingleEmail } from './mail-values.js';

const authDataDir = path.resolve(process.cwd(), '.data', 'auth');
try {
  fs.mkdirSync(authDataDir, { recursive: true, mode: DATA_DIR_MODE });
} catch {}

const USERS_FILE = path.join(authDataDir, 'users.json');
const SESSIONS_FILE = path.join(authDataDir, 'sessions.json');

interface StoredUser extends AuthUser {
  passwordSalt?: string;
  passwordHash?: string;
  passwordAlgorithm?: 'scrypt-v1';
  googleId?: string;
  verificationCode?: string;
  verificationExpires?: number;
  verificationAttempts?: number;
  verificationLastSentAt?: number;
}

interface StoredSession {
  token: string;
  userId: string;
  expiresAt: number;
  createdAt: string;
}

let usersMap = new Map<string, StoredUser>();
let sessionsMap = new Map<string, StoredSession>();

const loginAttempts = new Map<string, { failures: number; windowStartedAt: number; blockedUntil?: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_BLOCK_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 5;
const MAX_VERIFICATION_ATTEMPTS = 5;
// コードを作り直しても戻らない、アドレスごとの失敗の数。6 桁のコードの総当たりを止める
const verificationFailures = new Map<string, { count: number; startedAt: number }>();
const VERIFICATION_FAILURE_WINDOW_MS = 24 * 3600 * 1000;
const MAX_VERIFICATION_FAILURES_PER_EMAIL = 20;
const VERIFICATION_RESEND_COOLDOWN_MS = 60 * 1000;
const SCRYPT_KEY_LENGTH = 64;

function loadAuthData() {
  // 読めない一覧のまま動くと、次の保存で全員の登録を上書きしてしまう。起動を止めて気づけるようにする
  if (fs.existsSync(USERS_FILE)) {
    let list: StoredUser[];
    try {
      list = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
      if (!Array.isArray(list)) throw new Error('not a list');
    } catch {
      // 解析エラーの文には中身の一部が入り得るので、出さない
      throw new Error('ユーザーの一覧 (.data/auth/users.json) を読み込めません');
    }
    for (const u of list) {
      // デフォルトでemailVerifiedが存在しない既存ユーザーは互換性のためtrueまたはprovider===GOOGLEで判定
      if (u.emailVerified === undefined) {
        u.emailVerified = u.provider === 'GOOGLE' || u.role === 'ADMIN';
      }
      usersMap.set(u.id, u);
    }
  }

  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      const list: StoredSession[] = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
      const now = Date.now();
      for (const s of list) {
        if (s.expiresAt > now) {
          const storedToken = s.token.startsWith('seo_token_') ? hashToken(s.token) : s.token;
          s.token = storedToken;
          sessionsMap.set(storedToken, s);
        }
      }
    }
  } catch {}
}

function saveUsers() {
  try {
    writeDataFile(USERS_FILE, JSON.stringify(Array.from(usersMap.values()), null, 2));
  } catch (error) {
    console.error('ユーザーの一覧を保存できませんでした', (error as NodeJS.ErrnoException).code);
  }
}

function saveSessions() {
  try {
    writeDataFile(SESSIONS_FILE, JSON.stringify(Array.from(sessionsMap.values()), null, 2));
  } catch (error) {
    console.error('ログインの記録を保存できませんでした', (error as NodeJS.ErrnoException).code);
  }
}

loadAuthData();

function hashLegacyPassword(password: string, salt: string): string {
  return crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, SCRYPT_KEY_LENGTH, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  }).toString('hex');
}

function safeHashEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyStoredPassword(user: StoredUser, password: string): boolean {
  if (!user.passwordSalt || !user.passwordHash) return false;
  const candidate = user.passwordAlgorithm === 'scrypt-v1'
    ? hashPassword(password, user.passwordSalt)
    : hashLegacyPassword(password, user.passwordSalt);
  return safeHashEqual(candidate, user.passwordHash);
}

function migratePasswordHashIfNeeded(user: StoredUser, password: string) {
  if (user.passwordAlgorithm === 'scrypt-v1') return;
  const salt = crypto.randomBytes(16).toString('hex');
  user.passwordSalt = salt;
  user.passwordHash = hashPassword(password, salt);
  user.passwordAlgorithm = 'scrypt-v1';
  saveUsers();
}

export function generateVerificationCode(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

function assertVerificationAllowed(email: string) {
  const state = verificationFailures.get(email);
  if (!state) return;
  if (Date.now() - state.startedAt > VERIFICATION_FAILURE_WINDOW_MS) verificationFailures.delete(email);
  else if (state.count >= MAX_VERIFICATION_FAILURES_PER_EMAIL) {
    throw new Error('このメールアドレスの認証コードの試行回数が上限に達しました。24時間後に再試行してください');
  }
}

function recordVerificationFailure(email: string) {
  const state = verificationFailures.get(email) ?? { count: 0, startedAt: Date.now() };
  state.count += 1;
  verificationFailures.set(email, state);
}

function assertLoginAllowed(email: string) {
  const state = loginAttempts.get(email);
  if (!state) return;
  const now = Date.now();
  if (state.blockedUntil && state.blockedUntil > now) {
    throw new Error('ログイン試行回数が上限に達しました。しばらくしてから再試行してください');
  }
  if (now - state.windowStartedAt > LOGIN_WINDOW_MS) {
    loginAttempts.delete(email);
  }
}

function recordLoginFailure(email: string) {
  const now = Date.now();
  const current = loginAttempts.get(email);
  const state: { failures: number; windowStartedAt: number; blockedUntil?: number } =
    !current || now - current.windowStartedAt > LOGIN_WINDOW_MS
      ? { failures: 0, windowStartedAt: now }
      : current;
  state.failures += 1;
  if (state.failures >= MAX_LOGIN_FAILURES) state.blockedUntil = now + LOGIN_BLOCK_MS;
  loginAttempts.set(email, state);
}

function clearLoginFailures(email: string) {
  loginAttempts.delete(email);
}

// 管理者は、保存済みの権限か、ADMIN_EMAILS に書いた確認済みのメールアドレスだけで決める。
// 登録の順番では決めない（一覧が空のときに、誰でも管理者になれてしまうため）。
function promoteConfiguredAdmin(user: StoredUser) {
  if (!user.emailVerified || user.role === 'ADMIN') return;
  const admins = (process.env.ADMIN_EMAILS || '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
  if (!admins.includes(user.email.toLowerCase())) return;
  user.role = 'ADMIN';
  saveUsers();
}

function createSessionForUser(user: StoredUser): AuthTokenResponse {
  promoteConfiguredAdmin(user);
  const token = `seo_token_${crypto.randomBytes(32).toString('hex')}`;
  const expiresAt = Date.now() + 30 * 24 * 3600 * 1000; // 30日有効

  const session: StoredSession = {
    token: hashToken(token),
    userId: user.id,
    expiresAt,
    createdAt: new Date().toISOString(),
  };

  sessionsMap.set(session.token, session);
  saveSessions();

  return {
    token,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      provider: user.provider,
      role: user.role,
      avatarUrl: user.avatarUrl,
      emailVerified: Boolean(user.emailVerified),
      createdAt: user.createdAt,
    },
  };
}

// 1. メールアドレス＋パスワードによる新規登録 (6桁認証コード発行)
export function registerWithPassword(req: RegisterRequest): AuthTokenResponse & { verificationCode?: string } {
  const email = req.email.trim().toLowerCase();
  if (!email || !req.password) {
    throw new Error('メールアドレスとパスワードは必須です');
  }
  assertSingleEmail(email);
  if (req.password.length < 10) {
    throw new Error('パスワードは10文字以上で指定してください');
  }
  const requestedName = req.name?.trim();
  if (requestedName) assertNameLength(requestedName);

  // 重複チェック
  for (const u of usersMap.values()) {
    if (u.email.toLowerCase() === email) {
      throw new Error('このメールアドレスは既に登録されています');
    }
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(req.password, salt);
  const userId = `usr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const defaultName = requestedName || email.split('@')[0].slice(0, MAX_NAME_LENGTH);

  const verificationCode = generateVerificationCode();
  const verificationExpires = Date.now() + 24 * 3600 * 1000; // 24時間

  const newUser: StoredUser = {
    id: userId,
    email,
    name: defaultName,
    provider: 'LOCAL',
    role: 'MEMBER',
    emailVerified: false,
    verificationCode,
    verificationExpires,
    passwordSalt: salt,
    passwordHash,
    passwordAlgorithm: 'scrypt-v1',
    verificationAttempts: 0,
    verificationLastSentAt: Date.now(),
    createdAt: new Date().toISOString(),
  };

  usersMap.set(userId, newUser);
  saveUsers();

  const sessionRes = createSessionForUser(newUser);
  return { ...sessionRes, verificationCode };
}

// 2. メールアドレス＋パスワードによるログイン
export function loginWithPassword(req: LoginRequest): AuthTokenResponse {
  const email = req.email.trim().toLowerCase();
  if (!email || !req.password) {
    throw new Error('メールアドレスとパスワードを入力してください');
  }
  assertLoginAllowed(email);

  let found: StoredUser | null = null;
  for (const u of usersMap.values()) {
    if (u.email.toLowerCase() === email) {
      found = u;
      break;
    }
  }

  if (!found || !found.passwordHash || !found.passwordSalt) {
    recordLoginFailure(email);
    throw new Error('メールアドレスまたはパスワードが正しくありません');
  }

  if (!verifyStoredPassword(found, req.password)) {
    recordLoginFailure(email);
    throw new Error('メールアドレスまたはパスワードが正しくありません');
  }

  clearLoginFailures(email);
  migratePasswordHashIfNeeded(found, req.password);
  return createSessionForUser(found);
}

// 3. Google OAuth ログイン / アカウント作成 (OAuth IDトークンまたはプロファイルから)
export function loginOrCreateWithGoogle(googleUser: {
  googleId: string;
  email: string;
  name: string;
  picture?: string;
}): AuthTokenResponse {
  const email = googleUser.email.trim().toLowerCase();
  // Google の ID の一致を先に見る。一覧の並びで相手が変わらないように、2 回に分けて探す
  const users = [...usersMap.values()];
  let found = users.find((u) => u.googleId === googleUser.googleId);
  if (!found) {
    found = users.find((u) => u.email.toLowerCase() === email);
    if (found && !found.emailVerified) {
      // 未確認のアドレスは、本人でない人が先に使った可能性がある。その登録を引き継ぐと、先の人のログイン・
      // API キー・プロジェクトを共有してしまう。アドレスだけを外し、本人には新しい登録を作る
      found.email = '';
      found.verificationCode = undefined;
      found.verificationExpires = undefined;
      found = undefined;
    } else if (found?.googleId) {
      throw new Error('このメールアドレスは、別の Google アカウントとつながっています');
    }
  }

  if (found) {
    found.googleId = googleUser.googleId;
    // Google が確認したのは Google 側のアドレスだけ。画面で変えたアドレスは、コードで確認するまで未確認のままにする
    if (found.email.toLowerCase() === email) {
      found.emailVerified = true;
      found.verificationCode = undefined;
      found.verificationExpires = undefined;
    }
    if (googleUser.picture) found.avatarUrl = googleUser.picture;
    if (googleUser.name && !found.name) found.name = googleUser.name;
    usersMap.set(found.id, found);
    saveUsers();
    return createSessionForUser(found);
  }

  // 新規Googleユーザー作成 (Googleは自動的に認証済み)
  const userId = `usr_goog_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const newUser: StoredUser = {
    id: userId,
    email,
    name: googleUser.name || email.split('@')[0],
    provider: 'GOOGLE',
    googleId: googleUser.googleId,
    avatarUrl: googleUser.picture,
    emailVerified: true,
    role: 'MEMBER',
    createdAt: new Date().toISOString(),
  };

  usersMap.set(userId, newUser);
  saveUsers();

  return createSessionForUser(newUser);
}

// 4. トークンによるユーザー検証
export function verifySessionToken(token?: string): AuthUser | null {
  if (!token) return null;
  const cleanToken = token.replace(/^Bearer\s+/i, '').trim();
  const storedToken = hashToken(cleanToken);
  const session = sessionsMap.get(storedToken);
  if (!session) return null;

  if (session.expiresAt < Date.now()) {
    sessionsMap.delete(storedToken);
    saveSessions();
    return null;
  }

  const user = usersMap.get(session.userId);
  if (!user) return null;

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    provider: user.provider,
    role: user.role,
    avatarUrl: user.avatarUrl,
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt,
  };
}

// 5. ログアウト
export function logoutSession(token?: string): boolean {
  if (!token) return false;
  const cleanToken = token.replace(/^Bearer\s+/i, '').trim();
  const deleted = sessionsMap.delete(hashToken(cleanToken));
  if (deleted) saveSessions();
  return deleted;
}

export function rollbackRegistration(userId: string, token: string): void {
  usersMap.delete(userId);
  sessionsMap.delete(hashToken(token));
  saveUsers();
  saveSessions();
}

export function restoreUserEmail(userId: string, email: string, wasVerified: boolean): void {
  const user = usersMap.get(userId);
  if (!user) return;
  user.email = email;
  user.emailVerified = wasVerified;
  user.verificationCode = undefined;
  user.verificationExpires = undefined;
  user.verificationAttempts = 0;
  saveUsers();
}

// 6. ユーザープロファイル更新 (名前変更)
export function updateUserProfile(userId: string, updates: { name?: string }): AuthUser {
  const user = usersMap.get(userId);
  if (!user) {
    throw new Error('ユーザーが見つかりません');
  }

  if (updates.name && updates.name.trim()) {
    const name = updates.name.trim();
    assertNameLength(name);
    user.name = name;
  }

  usersMap.set(userId, user);
  saveUsers();

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    provider: user.provider,
    role: user.role,
    avatarUrl: user.avatarUrl,
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt,
  };
}

// 7. パスワード変更
export function changeUserPassword(userId: string, currentPass: string, newPass: string): boolean {
  const user = usersMap.get(userId);
  if (!user) {
    throw new Error('ユーザーが見つかりません');
  }

  if (user.provider !== 'LOCAL') {
    throw new Error('Google連携アカウントのパスワードは変更できません');
  }

  if (!user.passwordSalt || !user.passwordHash) {
    throw new Error('パスワード情報が設定されていません');
  }

  if (!newPass || newPass.length < 10) {
    throw new Error('新しいパスワードは10文字以上で指定してください');
  }

  if (!verifyStoredPassword(user, currentPass)) {
    throw new Error('現在のパスワードが正しくありません');
  }

  const newSalt = crypto.randomBytes(16).toString('hex');
  const newHash = hashPassword(newPass, newSalt);

  user.passwordSalt = newSalt;
  user.passwordHash = newHash;
  user.passwordAlgorithm = 'scrypt-v1';
  usersMap.set(userId, user);
  saveUsers();

  return true;
}

// 8. メールアドレス変更申請 (新コード発行 & 未認証化)
export function changeUserEmail(userId: string, newEmail: string): { user: AuthUser; verificationCode: string } {
  const normEmail = newEmail.trim().toLowerCase();
  assertSingleEmail(normEmail);

  const user = usersMap.get(userId);
  if (!user) {
    throw new Error('ユーザーが見つかりません');
  }

  // 他ユーザーとの重複チェック
  for (const [id, u] of usersMap.entries()) {
    if (id !== userId && u.email.toLowerCase() === normEmail) {
      throw new Error('このメールアドレスは既に使用されています');
    }
  }

  const code = generateVerificationCode();
  const expires = Date.now() + 24 * 3600 * 1000;

  user.email = normEmail;
  user.emailVerified = false; // 未認証へ戻す
  user.verificationCode = code;
  user.verificationExpires = expires;
  user.verificationAttempts = 0;
  user.verificationLastSentAt = Date.now();

  usersMap.set(userId, user);
  saveUsers();

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      provider: user.provider,
      role: user.role,
      avatarUrl: user.avatarUrl,
      emailVerified: false,
      createdAt: user.createdAt,
    },
    verificationCode: code,
  };
}

// 9. メール認証コードの検証
export function verifyEmailCode(userId: string, code: string): AuthUser {
  const user = usersMap.get(userId);
  if (!user) {
    throw new Error('ユーザーが見つかりません');
  }

  if (user.emailVerified) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      provider: user.provider,
      role: user.role,
      avatarUrl: user.avatarUrl,
      emailVerified: true,
      createdAt: user.createdAt,
    };
  }

  assertVerificationAllowed(user.email);
  if (user.verificationExpires && user.verificationExpires < Date.now()) {
    throw new Error('認証コードの有効期限が切れています。再送信してください');
  }

  if ((user.verificationAttempts || 0) >= MAX_VERIFICATION_ATTEMPTS) {
    throw new Error('認証コードの試行回数が上限に達しました。コードを再送信してください');
  }

  if (!user.verificationCode || !safeHashEqual(
    Buffer.from(user.verificationCode).toString('hex'),
    Buffer.from(code.trim()).toString('hex'),
  )) {
    user.verificationAttempts = (user.verificationAttempts || 0) + 1;
    recordVerificationFailure(user.email);
    saveUsers();
    throw new Error('認証コードが一致しません');
  }

  user.emailVerified = true;
  user.verificationCode = undefined;
  user.verificationExpires = undefined;
  promoteConfiguredAdmin(user);

  usersMap.set(userId, user);
  saveUsers();

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    provider: user.provider,
    role: user.role,
    avatarUrl: user.avatarUrl,
    emailVerified: true,
    createdAt: user.createdAt,
  };
}

// 10. 認証コード再送信
export function assertResendAllowed(userId: string): StoredUser {
  const user = usersMap.get(userId);
  if (!user) {
    throw new Error('ユーザーが見つかりません');
  }

  if (user.emailVerified) {
    throw new Error('このメールアドレスは既に認証済みです');
  }

  if (!user.email) {
    throw new Error('メールアドレスが登録されていません。新しいメールアドレスを登録してください');
  }

  if (user.verificationLastSentAt && Date.now() - user.verificationLastSentAt < VERIFICATION_RESEND_COOLDOWN_MS) {
    throw new Error('認証コードは1分後に再送信できます');
  }
  return user;
}

export function resendVerificationCode(userId: string): { verificationCode: string } {
  const user = assertResendAllowed(userId);
  const now = Date.now();
  const code = generateVerificationCode();
  user.verificationCode = code;
  user.verificationExpires = now + 24 * 3600 * 1000;
  user.verificationAttempts = 0;
  user.verificationLastSentAt = now;

  usersMap.set(userId, user);
  saveUsers();

  return { verificationCode: code };
}

/** 確認を済ませた会員のメールアドレス。済んでいなければ undefined */
export function verifiedEmailOf(userId: string): string | undefined {
  const user = usersMap.get(userId);
  return user?.emailVerified && user.email ? user.email : undefined;
}

// 11. 全ユーザー一覧 (ADMIN専用)
export function listAllUsers(): AuthUser[] {
  return Array.from(usersMap.values()).map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    provider: u.provider,
    role: u.role,
    avatarUrl: u.avatarUrl,
    emailVerified: Boolean(u.emailVerified),
    createdAt: u.createdAt,
  }));
}

// 12. ユーザー権限変更 (ADMIN専用)
export function updateUserRole(userId: string, role: 'ADMIN' | 'MEMBER'): AuthUser {
  const user = usersMap.get(userId);
  if (!user) {
    throw new Error('ユーザーが見つかりません');
  }

  user.role = role;
  usersMap.set(userId, user);
  saveUsers();

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    provider: user.provider,
    role: user.role,
    avatarUrl: user.avatarUrl,
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt,
  };
}
