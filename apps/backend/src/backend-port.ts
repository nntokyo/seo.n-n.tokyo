/** バックエンドが待ち受けるポート。運用のコマンドも、動いているかをこの値で見る */
export function backendPort(): number {
  return Number(process.env.BACKEND_PORT || (process.env.PORT && process.env.PORT !== '5600' ? process.env.PORT : 5601));
}

/**
 * 運用のコマンドが、バックエンドが動いているかを見る相手。
 * コンテナでは、コマンドとバックエンドの 127.0.0.1 が別なので、イメージが BACKEND_HOST を決める。
 */
export function backendHost(): string {
  return process.env.BACKEND_HOST || '127.0.0.1';
}
