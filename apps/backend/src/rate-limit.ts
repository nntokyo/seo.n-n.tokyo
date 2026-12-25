import { isIPv6 } from 'node:net';

/** 接続元を数える単位。IPv6 は 1 契約に /64 以上が割り当てられるので、前半の 64 ビットでまとめる */
export function clientKey(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

export interface RateLimit {
  limit: number;
  windowMs: number;
}

/** 固定の時間ごとに数える。通れば 0、超えていれば、次に通るまでの秒数を返す */
export function createRateLimiter({ limit, windowMs }: RateLimit, maxKeys = 50_000) {
  const entries = new Map<string, { count: number; resetAt: number }>();
  return (key: string, now = Date.now()): number => {
    const current = entries.get(key);
    if (current && current.resetAt > now) {
      if (current.count >= limit) return Math.ceil((current.resetAt - now) / 1000);
      current.count += 1;
      return 0;
    }
    // 入れ直して、期限の順に並べる。先頭から、期限の切れたものと、上限からあふれるものを捨てる
    entries.delete(key);
    for (const [oldKey, entry] of entries) {
      if (entry.resetAt > now && entries.size < maxKeys) break;
      entries.delete(oldKey);
    }
    entries.set(key, { count: 1, resetAt: now + windowMs });
    return 0;
  };
}
