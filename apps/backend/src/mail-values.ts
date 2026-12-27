import { domainToASCII } from 'node:url';

export const MAX_NAME_LENGTH = 50;
const MAX_EMAIL_LENGTH = 254;
const SINGLE_EMAIL = /^[^\s\p{Cc}@,;:<>"()[\]\\]+@[^\s\p{Cc}@,;:<>"()[\]\\/?#%]+$/u;
const ASCII_DOMAIN = /^[a-z0-9.-]+$/;

/** メールアドレス 1 件なら、送る形（ドメインは ASCII）にして返す。そうでなければ null */
export function toSingleEmail(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_EMAIL_LENGTH || !SINGLE_EMAIL.test(value)) return null;
  const at = value.lastIndexOf('@');
  const domain = domainToASCII(value.slice(at + 1));
  return ASCII_DOMAIN.test(domain) ? `${value.slice(0, at)}@${domain}` : null;
}

export function isSingleEmail(value: unknown): value is string {
  return toSingleEmail(value) !== null;
}

export function assertSingleEmail(value: unknown): asserts value is string {
  if (!isSingleEmail(value)) throw new Error('有効なメールアドレスを入力してください');
}

export function assertNameLength(name: unknown): asserts name is string {
  if (typeof name !== 'string' || Array.from(name).length > MAX_NAME_LENGTH) throw new Error(`名前は${MAX_NAME_LENGTH}文字以内で入力してください`);
}

/** 件名や本文に入れる値を 1 行にし、長すぎる分を切る */
export function toSingleLine(value: string, maxLength: number): string {
  const line = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const chars = Array.from(line);
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join('')}…` : line;
}

const LINK_LIKE = /:\/\/|www\.|[.。](?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\p{L}{2,}|\d+\.\d+\.\d+\.\d+/iu;

/** メールに出す会員の呼び名。リンクになり得る形なら、名前の代わりの言葉にする */
export function toMailName(name: string): string {
  const line = toSingleLine(name.replace(/\p{Default_Ignorable_Code_Point}/gu, ''), MAX_NAME_LENGTH);
  return !line || LINK_LIKE.test(line.normalize('NFKC')) ? 'チームの方' : `${line} さん`;
}

const HTML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char]);
}
