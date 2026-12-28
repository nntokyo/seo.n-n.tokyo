import crypto from 'node:crypto';
import { hashToken } from './security.js';

export interface GoogleProfile {
  googleId: string;
  email: string;
  name: string;
  picture?: string;
}

/** Google の確認を終えてから、18歳以上の確認をして登録するまでの時間 */
export const GOOGLE_SIGNUP_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 1000;

// 登録が済むまでは会員の一覧に入れない。再起動で消えてよい（もう一度 Google でログインすればよい）
const pending = new Map<string, { profile: GoogleProfile; expiresAt: number }>();

export function holdGoogleSignup(profile: GoogleProfile, now = Date.now()): string {
  for (const [key, entry] of pending) {
    // 古い順に並んでいる
    if (entry.expiresAt > now && pending.size < MAX_PENDING) break;
    pending.delete(key);
  }
  const token = crypto.randomBytes(32).toString('hex');
  pending.set(hashToken(token), { profile, expiresAt: now + GOOGLE_SIGNUP_TTL_MS });
  return token;
}

/** 登録の画面に出すアドレス。預かった情報はそのまま残す */
export function googleSignupEmail(token: string | undefined, now = Date.now()): string | null {
  const entry = token ? pending.get(hashToken(token)) : undefined;
  return entry && entry.expiresAt > now ? entry.profile.email : null;
}

/** 使えるのは 1 回だけ */
export function takeGoogleSignup(token: string | undefined, now = Date.now()): GoogleProfile | null {
  if (!token) return null;
  const key = hashToken(token);
  const entry = pending.get(key);
  pending.delete(key);
  return entry && entry.expiresAt > now ? entry.profile : null;
}
