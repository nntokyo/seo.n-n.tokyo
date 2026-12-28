import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CONSENT_KEY, acceptAnalytics, declineAnalytics, loadAnalytics, readConsent, removeDiagnosedUrl, syncConsent,
} from '../apps/frontend/src/lib/analytics-consent.ts';

const ID = 'G-TEST123';

function browser({ consent, cookies = {}, storage = true } = {}) {
  const store = new Map(consent ? [[CONSENT_KEY, consent]] : []);
  const denied = () => { throw new Error('blocked'); };
  const sent = [];
  const bodies = [];
  const scripts = [];
  const deleted = [];
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  set('window', globalThis);
  set('dataLayer', undefined);
  set(`ga-disable-${ID}`, undefined);
  set('location', { hostname: 'seo.n-n.tokyo' });
  set('localStorage', storage
    ? { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }
    : { getItem: denied, setItem: denied, removeItem: denied });
  set('document', {
    getElementById: (id) => scripts.find((s) => s.id === id) ?? null,
    createElement: () => ({}),
    head: { appendChild: (s) => scripts.push(s) },
    get cookie() { return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '); },
    set cookie(v) { deleted.push(v); },
  });
  set('navigator', { sendBeacon: (url, data) => { sent.push(String(url)); bodies.push(data); return true; } });
  const images = [];
  for (const name of ['HTMLImageElement', 'HTMLScriptElement']) set(name, class { set src(value) { images.push(String(value)); } });
  set('fetch', async (url, init) => { sent.push(String(url)); bodies.push(init?.body); return new Response('ok'); });
  return { store, scripts, sent, bodies, images, deleted, calls: () => (globalThis.dataLayer ?? []).map((a) => [...a]) };
}

test('選ぶまでと、断ったあとは、計測を読み込まない', () => {
  const b = browser();
  assert.equal(readConsent(), null);
  syncConsent(ID);
  declineAnalytics(ID);
  assert.equal(readConsent(), 'denied');
  assert.deepEqual([b.scripts.length, b.calls().length, b.sent.length], [0, 0, 0]);
});

test('同意すると 1 回だけ読み込み、広告の保存は断り、Cookie をこのサイトだけに付ける', () => {
  const b = browser();
  acceptAnalytics(ID);
  loadAnalytics(ID);
  assert.equal(readConsent(), 'granted');
  assert.equal(b.scripts.length, 1);
  assert.equal(b.scripts[0].src, `https://www.googletagmanager.com/gtag/js?id=${ID}`);
  const [consent, , config] = b.calls();
  assert.deepEqual(consent.slice(0, 2), ['consent', 'default']);
  assert.deepEqual([consent[2].ad_storage, consent[2].ad_user_data, consent[2].ad_personalization], ['denied', 'denied', 'denied']);
  assert.deepEqual(config, ['config', ID, { cookie_domain: 'none' }]);
});

test('sendBeacon の無いブラウザーでも読み込める', () => {
  const b = browser();
  navigator.sendBeacon = undefined;
  acceptAnalytics(ID);
  assert.equal(b.scripts.length, 1);
  assert.equal(navigator.sendBeacon, undefined);
});

test('あとから断ると、送信を止め、親ドメインの分も含めて計測の Cookie を消す。同意し直すと戻る', async () => {
  const b = browser();
  const collect = 'https://region1.google-analytics.com/g/collect?v=2';
  acceptAnalytics(ID);
  await fetch(collect);
  assert.equal(b.sent.length, 1);

  declineAnalytics(ID);
  await fetch(collect);
  assert.equal(navigator.sendBeacon(collect), true);
  await fetch('/api/v1/audit/quick');
  assert.deepEqual(b.sent.slice(1), ['/api/v1/audit/quick']);
  assert.ok(b.deleted.includes('_ga=; path=/; max-age=0'));
  assert.ok(b.deleted.includes('_ga=; path=/; max-age=0; domain=.n-n.tokyo'));
  assert.ok(b.deleted.includes('_ga_TEST123=; path=/; max-age=0; domain=.n-n.tokyo'));
  assert.ok(b.deleted.every((c) => /^_ga(_TEST123)?=;/.test(c)));

  acceptAnalytics(ID);
  await fetch(collect);
  assert.equal(b.sent.at(-1), collect);
  assert.equal(b.scripts.length, 1);
});

test('別のタブで断ると、このタブの計測も止まる', async () => {
  const b = browser({ consent: 'granted' });
  loadAnalytics(ID);
  b.store.set(CONSENT_KEY, 'denied');
  syncConsent(ID);
  await fetch('https://www.google-analytics.com/g/collect');
  assert.equal(b.sent.length, 0);
});

test('選択を保存できないブラウザーでは、次に開いたときは読み込まない', () => {
  const b = browser({ storage: false });
  acceptAnalytics(ID);
  assert.equal(b.scripts.length, 1);
  assert.equal(readConsent(), null);
});

test('計測の送信から、診断した URL を外す。ほかの項目と、ほかの通信は変えない', async () => {
  const b = browser();
  acceptAnalytics(ID);
  const page = encodeURIComponent('https://seo.n-n.tokyo/audit/1?url=https%3A%2F%2Fdiag.example%2Fsecret&tab=links');
  const cleaned = encodeURIComponent('https://seo.n-n.tokyo/audit/id?tab=links');
  const collect = 'https://region1.google-analytics.com/g/collect?v=2';
  await fetch(`${collect}&dl=${page}&dt=t&dr=${page}`);
  navigator.sendBeacon(`${collect}&dl=${page}`);
  await fetch(`/api/v1/audit/results/1?dl=${page}`);
  assert.deepEqual(b.sent, [`${collect}&dl=${cleaned}&dt=t&dr=${cleaned}`, `${collect}&dl=${cleaned}`, `/api/v1/audit/results/1?dl=${page}`]);

  const body = `en=page_view&dl=${page}\r\nen=click&ep.link_url=https%3A%2F%2Fdiag.example%2Fsecret&ep.link_domain=diag.example&ep.outbound=true`;
  const cleanedBody = `en=page_view&dl=${cleaned}\r\nen=click&ep.link_url=&ep.link_domain=&ep.outbound=true`;
  await fetch(collect, { method: 'POST', body });
  navigator.sendBeacon(collect, body);
  await fetch('/api/x', { method: 'POST', body });
  assert.deepEqual(b.bodies.slice(3), [cleanedBody, cleanedBody, body]);
  assert.equal(
    removeDiagnosedUrl(`en=form_start&ep.form_destination=${page}&epn.form_length=1\r\nen=file_download&ep.link_text=diag.example%2Fa.pdf&ep.file_name=%2Fa.pdf&ep.file_extension=pdf`),
    'en=form_start&ep.form_destination=&epn.form_length=1\r\nen=file_download&ep.link_text=&ep.file_name=&ep.file_extension=pdf',
  );
  assert.equal(removeDiagnosedUrl('dl=%E0%A4%A&x=1'), 'dl=&x=1', '読めない URL は送らない');
});

test('計測の送信から、プロジェクト・診断・巡回の番号を外す。ページの種類は残す', () => {
  const sent = (path) => {
    const url = encodeURIComponent(`https://seo.n-n.tokyo${path}`);
    const [dl, dr] = removeDiagnosedUrl(`v=2&dl=${url}&dr=${url}`).split('&').slice(1).map((pair) => decodeURIComponent(pair.slice(3)).replace('https://seo.n-n.tokyo', ''));
    assert.equal(dl, dr);
    return dl;
  };
  for (const [path, expected] of [
    ['/projects/proj_1a2b', '/projects/id'], ['/projects/proj_1a2b/diff', '/projects/id/diff'], ['/audit/audit_x_1a2b/meta?url=a', '/audit/id/meta'],
    ['/reports/audit_x_1a2b', '/reports/id'], ['/crawl/crawl_1a2b/graph', '/crawl/id/graph'],
    ['/crawl/new', '/crawl/new'], ['/projects', '/projects'], ['/tools/llms-txt', '/tools/llms-txt'], ['/', '/'],
  ]) assert.equal(sent(path), expected);
  // 番号のある画面を足したら、外す対象にも足す
  const app = new URL('../apps/frontend/src/app/', import.meta.url);
  const dynamic = fs.readdirSync(app, { recursive: true }).filter((dir) => /^[^[]*\[[^\]]+\]$/.test(dir)).map((dir) => dir.split('/')[0]);
  assert.deepEqual([...new Set(dynamic)].sort(), ['audit', 'crawl', 'projects', 'reports']);
});

test('画像とスクリプトの読み込みで送る分からも番号を外し、止めたあとは送らない。ほかのものは変えない', () => {
  const b = browser();
  acceptAnalytics(ID);
  const open = (src) => { new HTMLImageElement().src = src; };
  open('https://www.googletagmanager.com/td?id=G-1&dl=seo.n-n.tokyo%2Fcrawl%2Fcrawl_1a2b&dt=t');
  open('https://img.example/a.png?dl=1');
  const load = (src) => { new HTMLScriptElement().src = src; };
  load('https://www.googletagmanager.com/gtag/js?id=G-1&is_td=1&dl=seo.n-n.tokyo/projects/proj_1a2b&z=0');
  declineAnalytics(ID);
  open('https://www.googletagmanager.com/td?id=G-1');
  load('https://www.googletagmanager.com/gtag/js?id=G-1&is_td=1');
  open('/logo.png');
  assert.deepEqual(b.images, ['https://www.googletagmanager.com/td?id=G-1&dl=&dt=t', 'https://img.example/a.png?dl=1', 'https://www.googletagmanager.com/gtag/js?id=G-1&is_td=1&dl=&z=0', '/logo.png']);
});

test('計測のタグを読み込む所は、同意の処理だけ', () => {
  const src = new URL('../apps/frontend/src/', import.meta.url);
  const files = fs.readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f));
  const found = files.filter((f) => /googletagmanager\.com|third-parties\/google/.test(fs.readFileSync(new URL(f, src), 'utf8')));
  assert.deepEqual(found, ['lib/analytics-consent.ts']);
});
