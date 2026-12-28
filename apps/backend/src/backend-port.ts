/** バックエンドが待ち受けるポート。運用のコマンドも、動いているかをこの値で見る */
export function backendPort(): number {
  return Number(process.env.BACKEND_PORT || (process.env.PORT && process.env.PORT !== '5600' ? process.env.PORT : 5601));
}
