/**
 * webhook から起動した配備（infra/deploy.sh）の結果を 1 行にまとめる（#90）。
 *
 * deploy.sh はロックで飛ばした回も「already at latest」の回も終了コード 0 で終わるので、
 * 終了コードだけでは配備できたか分からない。この回の deploy.sh の出力の行（頭に合わせて探す）と、
 * 終わったあとの .state/deployed.sha・git HEAD を、push された SHA と比べて判定する。
 * 今の本番では、DEPLOY_SCRIPT（deploy-trigger）が依頼ファイルを置いてすぐ戻り、systemd が ryo として deploy.sh を動かす。
 * そのときは webhook.mjs が deployed.sha と HEAD を 1 秒ごとに見て、配備が終わってから判定する。
 */

export const STATUS_SKIPPED_LOCK = 'SKIPPED_LOCK';
export const STATUS_ALREADY_LATEST = 'ALREADY_LATEST';
export const STATUS_STARTED = 'STARTED';

// deploy.sh の log() が出す行（"[<時刻>] <文>"）の頭に合わせて探す。コミットの件名は
// "===== rolling deploy start: ... — <件名> =====" の行の途中に出るので、ここには当たらない。
const LINE_LOCK = /^\[[^\]\n]+\] another deploy instance running, skipping$/m;
const LINE_LATEST = /^\[[^\]\n]+\] already at latest commit: [0-9a-f]{7}, nothing to deploy$/m;
const LINE_START = /^\[[^\]\n]+\] ===== rolling deploy start: /m;

/** この回の deploy.sh の出力から、目印（SKIPPED_LOCK / ALREADY_LATEST / STARTED / ''）を取り出す */
export function markFromOutput(text = '') {
  const t = String(text);
  if (LINE_START.test(t)) return STATUS_STARTED;
  if (LINE_LOCK.test(t)) return STATUS_SKIPPED_LOCK;
  if (LINE_LATEST.test(t)) return STATUS_ALREADY_LATEST;
  return '';
}

// deploy-trigger（依頼ファイルを置いて systemd に配備させる）が出す行
const LINE_ASYNC_TRIGGER = /^\[deploy-trigger\] [a-z0-9-]+: /m;

/** DEPLOY_SCRIPT が配備を systemd に依頼してすぐ戻る型か（出力の行の頭で見分ける） */
export function isAsyncTrigger(text = '') {
  return LINE_ASYNC_TRIGGER.test(String(text));
}

const short = (sha) => (sha ? String(sha).trim().slice(0, 7) : 'none');

/**
 * @param {object} r
 * @param {number|null} r.code             deploy.sh の終了コード
 * @param {string|null} [r.signal]         終了させたシグナル
 * @param {string} [r.runStatus]           markFromOutput() の結果
 * @param {string} r.targetSha             push された SHA（payload.after）
 * @param {string} r.deployedSha           終わったあとの .state/deployed.sha
 * @param {string} r.headSha               終わったあとの git HEAD
 * @param {boolean} [r.targetIsAncestor]   push された SHA が deployed.sha の祖先か（続けて push されて新しい方まで出た場合）
 * @param {string} [r.error]               spawn の失敗など
 * @returns {{status: 'OK'|'FAIL'|'SKIPPED_LOCK'|'ALREADY_LATEST', line: string}}
 */
export function classifyDeploy({ code, signal = null, runStatus = '', targetSha = '', deployedSha = '', headSha = '', targetIsAncestor = false, error = '' }) {
  const target = String(targetSha || '').trim();
  const deployed = String(deployedSha || '').trim();
  const head = String(headSha || '').trim();
  const mark = String(runStatus || '').trim();
  const cleanExit = code === 0 && !signal && !error;
  const shasMatch = Boolean(target && deployed && deployed === head && (deployed === target || targetIsAncestor));

  let status = 'FAIL';
  let note = '';
  if (cleanExit && mark === STATUS_SKIPPED_LOCK) {
    // 別の配備がロックを持っていた回。この回は何もしていないので、SHA の照合は結果の行に並べるだけ
    status = STATUS_SKIPPED_LOCK;
  } else if (cleanExit && mark === STATUS_ALREADY_LATEST && shasMatch) {
    status = STATUS_ALREADY_LATEST;
  } else if (cleanExit && mark !== STATUS_ALREADY_LATEST && shasMatch) {
    status = 'OK';
  }
  if (status !== 'FAIL' && shasMatch && deployed !== target) note = ' (a newer push was deployed)';

  const detail = `target=${short(target)} deployed=${short(deployed)} head=${short(head)} code=${code ?? 'null'}`
    + `${signal ? ` signal=${signal}` : ''}${mark ? ` mark=${mark}` : ''}${error ? ` error=${String(error).replace(/\s+/g, ' ').slice(0, 200)}` : ''}`;
  return { status, line: `[seo-webhook] deploy ${status} ${detail}${note}` };
}
