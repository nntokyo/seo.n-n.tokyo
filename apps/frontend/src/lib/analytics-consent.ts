// アクセス計測（Google アナリティクス）の同意。
// 同意するまで計測のスクリプトを読み込まない。未選択と拒否では、Google へ通信せず、新しい Cookie も付けない。
// 選択はこのサイトの localStorage に保存するので、n-n.tokyo など、ほかのサイトでの選択とは別になる。

export const CONSENT_KEY = 'seo-analytics-consent';
const SCRIPT_ID = 'ga-script';

export type Consent = 'granted' | 'denied' | null;

/** 保存された選択。読めないブラウザーでは null（読み込まない側に倒す） */
export function readConsent(): Consent {
  try {
    const value = localStorage.getItem(CONSENT_KEY);
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    return null;
  }
}

function saveConsent(value: 'granted' | 'denied') {
  try {
    localStorage.setItem(CONSENT_KEY, value);
  } catch {
    // 保存できなくても、この画面での選択には従う。書けないときに、古い「同意」を残さない
    try {
      localStorage.removeItem(CONSENT_KEY);
    } catch {}
  }
}

// gtag.js は arguments オブジェクトだけを命令として読む。配列を積むと無視される
const gtag: (...args: unknown[]) => void = function () {
  const w = window as unknown as { dataLayer?: unknown[] };
  w.dataLayer = w.dataLayer || [];
  w.dataLayer.push(arguments);
};

const disableKey = (id: string) => `ga-disable-${id}`;
const flags = () => window as unknown as Record<string, unknown>;
const GA_HOST = /^https:\/\/([\w-]+\.)*(google-analytics\.com|analytics\.google\.com|googletagmanager\.com)\//;

const SAFE_EVENT_PARAMS = new Set(['ep.outbound', 'ep.file_extension']);

/**
 * 計測の送信から、利用者が診断した URL と、プロジェクト・診断・巡回の番号を外す。
 * 番号はページの場所（/audit/番号 など）に入る。診断した URL は ?url= でページの URL に入り、
 * 開いたページ（dl）と直前のページ（dr）として送られる。追加の項目（ep.*）にも、リンク先・リンクの文字・フォームの送信先として入り、
 * 種類は Google の管理画面の設定で増えるので、URL の入らないものだけを残す。
 * gtag は URL も本文も文字列で渡すので、Request の中の本文や Blob は見ない
 */
export function removeDiagnosedUrl(text: string): string {
  return text.replace(/(^|[?&\n])(dl|dr|ep\.[^=&\r\n]*)=([^&\r\n]*)/g, (all, before: string, key: string, value: string) => {
    if (key.startsWith('ep.')) return SAFE_EVENT_PARAMS.has(key) ? all : `${before}${key}=`;
    try {
      const page = new URL(decodeURIComponent(value));
      page.searchParams.delete('url');
      page.pathname = page.pathname.replace(/^\/(projects|audit|reports|crawl)\/(?!new(?:\/|$))[^/]+/, '/$1/id');
      return `${before}${key}=${encodeURIComponent(page.href)}`;
    } catch {
      return `${before}${key}=`;
    }
  });
}

/**
 * 止めたあとは、計測の送信だけを通さない。gtag は操作を数秒ためてから送り、
 * 止める前にたまった分は ga-disable の印では止まらないため。ほかの通信はそのまま通す
 */
function guardRequests(id: string) {
  const blocked = (url: string) => flags()[disableKey(id)] === true && GA_HOST.test(url);
  const send = window.fetch;
  const clean = <T,>(body: T) => (typeof body === 'string' ? removeDiagnosedUrl(body) : body);
  window.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (blocked(url)) return Promise.resolve(new Response(null, { status: 204 }));
    if (!GA_HOST.test(url)) return send(input, init);
    const cleanUrl = removeDiagnosedUrl(url);
    return send(input instanceof Request ? new Request(cleanUrl, input) : cleanUrl, init && { ...init, body: clean(init.body) });
  };
  // sendBeacon を切ってあるブラウザーもある
  const beacon = navigator.sendBeacon?.bind(navigator);
  if (beacon) navigator.sendBeacon = (url, data) => {
    if (blocked(String(url))) return true;
    return GA_HOST.test(String(url)) ? beacon(removeDiagnosedUrl(String(url)), clean(data)) : beacon(url, data);
  };
  // gtag は、一部の送信に画像とスクリプトの読み込みを使う
  for (const element of [globalThis.HTMLImageElement, globalThis.HTMLScriptElement]) {
    const src = element && Object.getOwnPropertyDescriptor(element.prototype, 'src');
    if (!src?.set) continue;
    const setSrc = src.set;
    Object.defineProperty(element.prototype, 'src', {
      ...src,
      set(this: HTMLElement, value: string) {
        const url = String(value);
        if (blocked(url)) return;
        setSrc.call(this, GA_HOST.test(url) ? removeDiagnosedUrl(url) : value);
      },
    });
  }
}

/** 計測を読み込む。何度呼んでも 1 回だけ */
export function loadAnalytics(id: string) {
  if (document.getElementById(SCRIPT_ID)) return;
  guardRequests(id);
  gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  gtag('js', new Date());
  // Cookie をこのサイトだけに付ける。親のドメインに付けると、n-n.tokyo など、ほかのサイトにも届く
  gtag('config', id, { cookie_domain: 'none' });
  const script = document.createElement('script');
  script.id = SCRIPT_ID;
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(script);
}

/**
 * このサイトの計測の Cookie を消す。以前の版は親のドメインに付けていたので、上の階層でも消す。
 * 親のドメインの _ga は n-n.tokyo などと共有で、見分けられないので一緒に消える（あちらでは新しい訪問者になる）。
 * _ga_ のあとの ID が違うものには触らない
 */
export function deleteAnalyticsCookies(id: string) {
  const parts = location.hostname.split('.');
  const domains = ['', ...parts.slice(0, -1).map((_, i) => `; domain=.${parts.slice(i).join('.')}`)];
  for (const name of ['_ga', `_ga_${id.replace(/^G-/, '')}`]) {
    for (const domain of domains) document.cookie = `${name}=; path=/; max-age=0${domain}`;
  }
}

export function acceptAnalytics(id: string) {
  saveConsent('granted');
  flags()[disableKey(id)] = false;
  loadAnalytics(id);
}

// 止めるときに画面を読み込み直さない。入力中の内容が消えるため
export function declineAnalytics(id: string) {
  saveConsent('denied');
  stopAnalytics(id);
}

function stopAnalytics(id: string) {
  flags()[disableKey(id)] = true;
  deleteAnalyticsCookies(id);
}

/** 別のタブでの選択に合わせて、読み込み済みの計測を止める・戻す */
export function syncConsent(id: string) {
  if (!document.getElementById(SCRIPT_ID)) return;
  if (readConsent() === 'granted') flags()[disableKey(id)] = false;
  else stopAnalytics(id);
}
