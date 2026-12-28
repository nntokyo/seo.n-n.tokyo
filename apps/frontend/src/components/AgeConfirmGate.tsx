'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AuthUser } from '@seo/shared';
import { AgeConfirmField } from './AgeConfirmField';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || '';
/** 確認の前でも開ける会員の画面。Google連携の解除は、いつでもできるようにする */
const OPEN_PATHS = ['/settings/integrations'];
const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('seo_auth_token') || ''}` });

/**
 * 18歳以上の確認がまだの会員に、画面の中身の代わりに確認を出す。会員の画面の layout だけで使う。
 * 別の画面へ移さないので、行き来を繰り返すことはない。ほかの公開の画面 (プライバシーポリシーなど) はそのまま開ける。
 * publicPage: ログインなしでも使える画面。ログインした事のないブラウザーでは照会しない。
 */
export function AgeConfirmGate({ children, publicPage = false }: { children: React.ReactNode; publicPage?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const heading = useRef<HTMLHeadingElement>(null);
  const [needed, setNeeded] = useState(false);
  const [checked, setChecked] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (publicPage && !localStorage.getItem('seo_auth_user')) return;
    let cancelled = false;
    fetch(`${API_BASE}/api/v1/auth/me`, { headers: authHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { user: AuthUser } | null) => {
        if (!cancelled && data?.user.ageConfirmed === false) setNeeded(true);
      })
      // 通信の失敗で、画面を使えなくしない
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [publicPage]);

  const blocked = needed && !OPEN_PATHS.includes(pathname);
  // 画面が替わった事を、読み上げとキーボードの人にも伝える
  useEffect(() => {
    if (blocked) heading.current?.focus();
  }, [blocked]);

  if (!blocked) return <>{children}</>;

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/confirm-age`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ageConfirmed: checked }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '保存できませんでした。もう一度お試しください');
      setNeeded(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存できませんでした。もう一度お試しください');
    } finally {
      setSending(false);
    }
  };

  const logout = async () => {
    await fetch(`${API_BASE}/api/v1/auth/logout`, { method: 'POST', headers: authHeaders() }).catch(() => {});
    localStorage.removeItem('seo_auth_token');
    localStorage.removeItem('seo_auth_user');
    router.push('/login');
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#080B11] px-4 py-12 text-slate-100">
      <form onSubmit={confirm} className="w-full max-w-md space-y-5 rounded-2xl border border-white/10 bg-slate-900/60 p-6">
        <h1 ref={heading} tabIndex={-1} className="text-lg font-bold text-white focus:outline-none">続けて利用するには、確認が必要です</h1>
        <AgeConfirmField checked={checked} onChange={setChecked} />
        {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
        <button
          type="submit"
          disabled={sending}
          className="min-h-11 w-full cursor-pointer rounded-xl bg-cyan-500 px-4 text-sm font-semibold text-black hover:bg-cyan-400 disabled:opacity-50"
        >
          確認して続ける
        </button>
        <p className="text-sm leading-6 text-slate-400">
          確認しない場合も、データが自動で消えることはありません。退会とご質問は、
          <a href="https://n-n.tokyo/contact" target="_blank" rel="noopener noreferrer" className="text-cyan-400 underline hover:text-cyan-300">お問い合わせ</a>
          で受け付けます。退会の場合は、お問い合わせ内容に「SEO Analyzer の退会」と書いてください（サービスの欄は、どれを選んでも構いません）。
        </p>
        <div className="flex flex-wrap gap-x-6">
          <button type="button" onClick={logout} className="min-h-11 cursor-pointer text-sm text-slate-300 underline hover:text-white">
            ログアウト
          </button>
          <Link href="/settings/integrations" className="inline-flex min-h-11 items-center text-sm text-slate-300 underline hover:text-white">
            Google連携の設定
          </Link>
        </div>
      </form>
    </main>
  );
}
