'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';

/** 5 つの画面のどれでも、結果を読めると分かってから中身を出す。読めないときは案内を出す */
export default function CrawlResultLayout({ children }: { children: React.ReactNode }) {
  const { sessionId } = useParams<{ sessionId: string }>();
  const [state, setState] = useState<'checking' | 'open' | 'unavailable'>('checking');

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/crawl/${sessionId}/status`)
      .then((res) => {
        if (!cancelled) setState(res.status === 404 ? 'unavailable' : 'open');
      })
      .catch(() => {
        if (!cancelled) setState('open');
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  if (state === 'open') return <>{children}</>;
  if (state === 'checking') return <main className="min-h-screen bg-[#080B11]" aria-busy="true" />;

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#080B11] px-4 py-12 text-slate-100">
      <div role="alert" className="w-full max-w-md space-y-5 rounded-2xl border border-white/10 bg-slate-900/60 p-6">
        <h1 className="text-lg font-bold text-white">この結果は表示できません</h1>
        <p className="text-sm leading-6 text-slate-300">もう一度お試しください。ログインして始めたクロールの結果は、ログインした状態で開いてください。</p>
        <Link href="/crawl/new" className="inline-flex min-h-11 items-center rounded-xl bg-cyan-500 px-4 text-sm font-semibold text-black hover:bg-cyan-400">
          クロールを始める
        </Link>
      </div>
    </main>
  );
}
