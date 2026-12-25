'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  CONSENT_KEY,
  acceptAnalytics,
  declineAnalytics,
  loadAnalytics,
  readConsent,
  syncConsent,
} from '../../lib/analytics-consent';

export function AnalyticsConsent({ gaId }: { gaId: string }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const openedByButton = useRef(false);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const consent = readConsent();
      if (consent === null) setOpen(true);
      if (consent === 'granted') loadAnalytics(gaId);
    });
    const sync = () => {
      syncConsent(gaId);
      if (readConsent() !== null) setOpen(false);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === CONSENT_KEY || event.key === null) sync();
    };
    // 「戻る」で復元されたページには、別のタブでの変更が届いていない
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      cancelled = true;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [gaId]);

  const show = () => {
    openedByButton.current = true;
    flushSync(() => setOpen(true));
    panel.current?.focus();
  };

  const choose = (apply: (id: string) => void) => {
    apply(gaId);
    setOpen(false);
    // 自動で出た画面で選んだ人を、ページの最下部へ移さない
    if (openedByButton.current) opener.current?.focus({ preventScroll: true });
    openedByButton.current = false;
  };

  const button = 'min-h-11 flex-1 sm:flex-none px-6 rounded-xl border border-white/20 bg-white/5 hover:bg-white/10 text-sm font-semibold text-white cursor-pointer';

  return (
    <>
      <div className={`px-4 py-4 text-center print:hidden ${open ? 'pb-56 sm:pb-32' : ''}`}>
        <button
          ref={opener}
          type="button"
          onClick={show}
          className="min-h-11 px-3 text-xs text-slate-400 underline hover:text-white cursor-pointer"
        >
          Cookie の設定
        </button>
      </div>
      {open && createPortal(
        <div
          ref={panel}
          data-consent-panel
          tabIndex={-1}
          role="region"
          aria-label="Cookie の設定"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-[#0F1623] p-4 shadow-2xl print:hidden"
        >
          <div className="mx-auto flex max-w-5xl flex-col items-center gap-4 sm:flex-row sm:justify-between">
            <p className="text-xs leading-6 text-slate-300 sm:text-sm">
              アクセスの計測（Google アナリティクス）に Cookie を使用します。「同意」を押すまで計測しません。詳しくは
              <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-cyan-400 underline">
                プライバシーポリシー
              </a>
              をご覧ください。
            </p>
            <div className="flex w-full shrink-0 gap-3 sm:w-auto">
              <button type="button" onClick={() => choose(acceptAnalytics)} className={button}>同意</button>
              <button type="button" onClick={() => choose(declineAnalytics)} className={button}>拒否</button>
            </div>
          </div>
        </div>,
        document.getElementById('consent-slot')!,
      )}
    </>
  );
}
