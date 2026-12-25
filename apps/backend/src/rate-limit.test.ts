import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { clientKey, createRateLimiter } from './rate-limit.js';

test('上限までは通し、超えたら待つ秒数を返し、時間が過ぎれば戻る', () => {
  const take = createRateLimiter({ limit: 2, windowMs: 60_000 });
  assert.equal(take('a', 0), 0);
  assert.equal(take('a', 10_000), 0);
  assert.equal(take('a', 20_000), 40);
  assert.equal(take('b', 20_000), 0, 'ほかの接続元には影響しない');
  assert.equal(take('a', 60_000), 0);
});

test('覚える数に上限があり、あふれたら古いものから忘れる', () => {
  const take = createRateLimiter({ limit: 1, windowMs: 60_000 }, 2);
  take('a', 0);
  take('b', 1);
  assert.equal(take('c', 2), 0, '新しい接続元を断らない');
  assert.ok(take('b', 3) > 0);
  assert.equal(take('a', 4), 0);
});

test('接続元の単位: IPv4 はそのまま、IPv6 は /64', () => {
  assert.equal(clientKey('203.0.113.5'), '203.0.113.5');
  assert.equal(clientKey('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(clientKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:0DB8:1:2::9'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(clientKey('::1'), '0:0:0:0::/64');
});

test('接続元は、Caddy（127.0.0.1）が付けたものだけを信じる', async () => {
  const app = Fastify({ trustProxy: '127.0.0.1' });
  app.get('/', async (request) => request.ip);
  const ip = async (remoteAddress: string) =>
    (await app.inject({ url: '/', remoteAddress, headers: { 'x-forwarded-for': '203.0.113.5' } })).body;
  assert.equal(await ip('127.0.0.1'), '203.0.113.5');
  assert.equal(await ip('198.51.100.7'), '198.51.100.7');
  await app.close();
});
