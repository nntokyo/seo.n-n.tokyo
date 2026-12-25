import net from 'node:net';

/**
 * webhook に届いた POST の記録。残すのは時刻、接続元、結果だけ（署名・本文・ヘッダーの値は残さない）。
 * 前に Caddy がいるので、接続元は X-Forwarded-For の最後の値（Caddy が足したもの）を使う。それより前の値は、送り手が自由に書ける。
 */
export function requestLogLine({ at = new Date(), status, peer = '', forwardedFor = '' }) {
  const local = /^(::1|(::ffff:)?127\.)/.test(peer);
  const last = String(forwardedFor).split(',').pop().trim();
  const candidate = local && last ? last : peer;
  const source = net.isIP(candidate) ? candidate : 'unknown';
  return `[seo-webhook] request at=${at.toISOString()} from=${source} status=${status || 'aborted'}`;
}
