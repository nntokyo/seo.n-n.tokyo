/** 回数の上限（429）のときは、待つ時間の入ったサーバーの説明を出す。ほかの失敗は画面ごとの文にする */
export async function apiErrorMessage(res: Response, fallback: string): Promise<string> {
  if (res.status !== 429) return fallback;
  const body = await res.json().catch(() => null);
  return typeof body?.message === 'string' ? body.message : fallback;
}
