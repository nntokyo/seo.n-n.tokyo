/**
 * 診断か巡回の結果を 1 件だけ消す。
 *
 *   cd apps/backend && node dist/delete-result.js            # 何の結果かを出すだけ
 *   cd apps/backend && node dist/delete-result.js --delete   # 消す（バックエンドを止めてから）
 *
 * 結果の番号（audit_… か crawl_…）を、標準入力の 1 行で渡す。会員の結果は消さない。中身と会員の番号は出さない。
 * 終わりの値は、0 が正常、2 が該当なし、1 が失敗。
 */
import fs from 'node:fs';
import path from 'node:path';
import { isValidAuditId } from './audit-store.js';
import { backendHost, backendPort } from './backend-port.js';
import { storedPath } from './stored-path.js';
import { isListening } from './withdraw-member.js';

export interface StoredResult {
  kind: '診断' | '巡回';
  createdOn: string;
  owner: '会員' | 'なし' | '記録なし';
  deleted: boolean;
}

const CRAWL_ID_PATTERN = /^crawl_[0-9A-Za-z_-]{1,64}$/;
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** 会員のプロジェクトの履歴にある診断は、会員のもの。プロジェクトを読めない時は、消さない側に倒す */
function inProjectHistory(dataDir: string, id: string): boolean {
  const dir = path.join(dataDir, 'project-history');
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json')).some((name) => {
    if (!readJson(storedPath(dir, name)).some((item: { auditId?: string }) => item.auditId === id)) return false;
    const project = storedPath(path.join(dataDir, 'projects'), name);
    return !fs.existsSync(project) || Boolean(readJson(project).userId);
  });
}

/** 該当が無ければ null */
export function deleteResult(options: { dataDir: string; auditsDir: string; id: string; apply: boolean }): StoredResult | null {
  const { dataDir, auditsDir, id, apply } = options;
  const isAudit = isValidAuditId(id);
  if (!isAudit && !CRAWL_ID_PATTERN.test(id)) throw new Error('結果の番号の形が違います');
  const dir = isAudit ? auditsDir : path.join(dataDir, 'crawls');
  if (!fs.existsSync(dir)) throw new Error('結果のフォルダーがありません。場所の指定を確かめてください');
  const file = storedPath(dir, `${id}.json`);
  if (!fs.existsSync(file)) return null;
  const stored = readJson(file);
  // 大文字と小文字だけが違う、別の結果を消さない
  if ((isAudit ? stored.id : stored.session?.id) !== id) return null;

  const ownerId = isAudit ? stored._ownerId : stored.ownerId;
  const owner = ownerId || (isAudit && inProjectHistory(dataDir, id)) ? '会員' : ownerId === null ? 'なし' : '記録なし';
  const created = new Date(isAudit ? stored.timestamp : stored.session.startedAt);
  const result: StoredResult = {
    kind: isAudit ? '診断' : '巡回',
    createdOn: Number.isNaN(created.getTime()) ? '不明' : created.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }),
    owner,
    deleted: false,
  };
  if (!apply) return result;
  if (owner === '会員') throw new Error('会員の結果は、このコマンドでは消せません');
  fs.rmSync(file);
  return { ...result, deleted: true };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--delete')) throw new Error('使える指定は --delete だけです');
  const apply = args.includes('--delete');
  if (apply && (await isListening(backendPort(), backendHost()))) throw new Error('バックエンドが動いています。止めてから動かしてください');
  const dataDir = path.resolve(process.cwd(), '.data');
  const result = deleteResult({
    dataDir,
    auditsDir: process.env.DATA_DIR || path.join(dataDir, 'audits'),
    id: fs.readFileSync(0, 'utf8').trim(),
    apply,
  });
  console.log(result ? JSON.stringify(result) : '該当なし');
  if (!result) process.exitCode = 2;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === __filename) {
  main().catch((error: NodeJS.ErrnoException) => {
    // 解析やファイルのエラーの文には、中身や場所が入り得る。自分で書いた文だけを出す
    console.error('失敗:', error.code || error instanceof SyntaxError || error instanceof TypeError ? (error.code ?? 'データを読めません') : error.message);
    process.exit(1);
  });
}
