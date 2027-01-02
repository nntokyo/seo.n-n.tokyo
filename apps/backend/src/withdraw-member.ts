/**
 * 退会した会員 1 人のデータを消す。
 *
 *   cd apps/backend && node dist/withdraw-member.js            # 件数を出すだけ
 *   cd apps/backend && node dist/withdraw-member.js --delete   # 消す（バックエンドを止めてから）
 *
 * 登録のメールアドレスは、引数ではなく標準入力の 1 行目で渡す。出すのは件数だけ。
 * 終わりの値は、0 が正常、2 が該当なし、1 が失敗。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { backendHost, backendPort } from './backend-port.js';
import { writeDataFile } from './data-file.js';
import { storedPath } from './stored-path.js';

export interface WithdrawalCounts {
  members: number;
  sessions: number;
  settings: number;
  apiKeys: number;
  projects: number;
  histories: number;
  audits: number;
  crawls: number;
  /** ほかの会員のチームの一覧に、このアドレスが入っている数。ほかの会員のデータなので消さない */
  othersTeams: number;
  /** ほかの会員の通知の宛先が、このアドレスの数。消さない */
  othersAlerts: number;
  /** ほかの会員が、このアドレスへの変更を確かめている途中の数。消さない */
  othersPending: number;
  /** アドレスの無い登録の数。誰の物か決められないので消さない */
  withoutEmail: number;
}

export interface WithdrawalResult {
  before: WithdrawalCounts;
  /** 消した後に数え直したもの。消していなければ undefined */
  after?: WithdrawalCounts;
}

interface Row { [key: string]: unknown }

const readRows = (file: string): Row[] => {
  if (!fs.existsSync(file)) return [];
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(rows)) throw new Error('一覧の形が不正です');
  return rows;
};
const jsonFiles = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')) : []);

function survey(dataDir: string, auditsDir: string, id: string | undefined, email: string) {
  const settingsDir = path.join(dataDir, 'settings');
  const projectsDir = path.join(dataDir, 'projects');
  const historyDir = path.join(dataDir, 'project-history');
  const usersFile = path.join(dataDir, 'auth', 'users.json');
  const sessionsFile = path.join(dataDir, 'auth', 'sessions.json');
  const users = readRows(usersFile);
  const sessions = readRows(sessionsFile);

  const settingsPrefix = id ? `${crypto.createHash('sha256').update(id).digest('hex')}-` : undefined;
  const settingsFiles: string[] = [];
  let apiKeys = 0;
  let othersTeams = 0;
  let othersAlerts = 0;
  const isEmail = (value: unknown) => String(value ?? '').toLowerCase() === email;
  for (const name of jsonFiles(settingsDir)) {
    const file = storedPath(settingsDir, name);
    if (settingsPrefix && name.startsWith(settingsPrefix)) {
      settingsFiles.push(file);
      if (name.endsWith('-api-keys.json')) apiKeys += readRows(file).length;
    } else if (name.endsWith('-team.json') && readRows(file).some((m) => isEmail(m.email))) {
      othersTeams += 1;
    } else if (name.endsWith('-alerts.json') && isEmail(JSON.parse(fs.readFileSync(file, 'utf8')).notificationEmail)) {
      othersAlerts += 1;
    }
  }

  const projectFiles: string[] = [];
  const historyFiles: string[] = [];
  const ownAudits = new Set<string>();
  const othersAudits = new Set<string>();
  for (const name of jsonFiles(projectsDir)) {
    const file = storedPath(projectsDir, name);
    const own = id !== undefined && JSON.parse(fs.readFileSync(file, 'utf8')).userId === id;
    const historyFile = storedPath(historyDir, name);
    if (own) projectFiles.push(file);
    if (own && fs.existsSync(historyFile)) historyFiles.push(historyFile);
    for (const item of readRows(historyFile)) (own ? ownAudits : othersAudits).add(String(item.auditId));
  }

  // 場所の指定が違うと、結果を残したまま「0 件」と数えてしまう
  for (const dir of [auditsDir, path.join(dataDir, 'crawls')]) if (!fs.existsSync(dir)) throw new Error('診断か巡回の結果のフォルダーがありません。場所の指定を確かめてください');
  const auditFiles: string[] = [];
  for (const name of jsonFiles(auditsDir)) {
    const file = storedPath(auditsDir, name);
    const audit = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 所有者を保存していない前の形式は、本人のプロジェクトの履歴だけにあるときに、本人のものとする
    const own = audit._ownerId ? audit._ownerId === id : ownAudits.has(audit.id) && !othersAudits.has(audit.id);
    if (id !== undefined && own) auditFiles.push(file);
  }

  const crawlsDir = path.join(dataDir, 'crawls');
  const crawlFiles = id === undefined ? [] : jsonFiles(crawlsDir)
    .map((name) => storedPath(crawlsDir, name))
    .filter((file) => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8')).ownerId === id;
      } catch {
        throw new Error('巡回の結果に、読めないファイルがあります');
      }
    });

  const counts: WithdrawalCounts = {
    members: id === undefined ? 0 : users.filter((u) => u.id === id).length,
    sessions: id === undefined ? 0 : sessions.filter((s) => s.userId === id).length,
    settings: settingsFiles.length,
    apiKeys,
    projects: projectFiles.length,
    histories: historyFiles.length,
    audits: auditFiles.length,
    crawls: crawlFiles.length,
    othersTeams,
    othersAlerts,
    othersPending: users.filter((u) => u.id !== id && isEmail((u.pendingChange as Row | undefined)?.email)).length,
    withoutEmail: users.filter((u) => u.id !== id && !u.email).length,
  };
  return { counts, users, sessions, usersFile, sessionsFile, settingsFiles, projectFiles, historyFiles, auditFiles, crawlFiles };
}

/** 会員 1 人のデータを数え、apply なら消す。会員の行は最後に消すので、途中で止まっても、もう一度動かせば続きから消える */
export function withdrawMember(options: { dataDir: string; auditsDir: string; email: string; apply: boolean }): WithdrawalResult {
  const { dataDir, auditsDir, apply } = options;
  const email = options.email.trim().toLowerCase();
  if (!email) throw new Error('メールアドレスがありません');
  const matches = readRows(path.join(dataDir, 'auth', 'users.json')).filter((u) => String(u.email).toLowerCase() === email);
  if (matches.length > 1) throw new Error('同じアドレスの会員が 2 人以上います');
  const member = matches[0];
  if (member?.role === 'ADMIN') throw new Error('管理者は対象にできません。先に管理者をやめてください');
  const id = member ? String(member.id) : undefined;

  const found = survey(dataDir, auditsDir, id, email);
  if (!apply || id === undefined) return { before: found.counts };

  // 診断の結果は履歴から引くことがあるので、履歴より先に消す
  for (const file of [...found.settingsFiles, ...found.auditFiles, ...found.crawlFiles, ...found.historyFiles, ...found.projectFiles]) fs.rmSync(file, { force: true });
  if (found.counts.sessions > 0) writeDataFile(found.sessionsFile, JSON.stringify(found.sessions.filter((s) => s.userId !== id), null, 2));
  writeDataFile(found.usersFile, JSON.stringify(found.users.filter((u) => u.id !== id), null, 2));
  return { before: found.counts, after: survey(dataDir, auditsDir, id, email).counts };
}

/** バックエンドは会員の一覧をメモリーに持ち、次の保存で書き戻す。動いている間は消さない */
export function isListening(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host, timeout: 3000 });
    const done = (value: boolean) => { socket.destroy(); resolve(value); };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(true));
    // 断られた時だけ「動いていない」とする。ほかの失敗では分からないので、動いているとみなす
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code !== 'ECONNREFUSED'));
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--delete')) throw new Error('使える指定は --delete だけです');
  const apply = args.includes('--delete');
  if (apply && (await isListening(backendPort(), backendHost()))) throw new Error('バックエンドが動いています。止めてから動かしてください');
  const dataDir = path.resolve(process.cwd(), '.data');
  const result = withdrawMember({
    dataDir,
    auditsDir: process.env.DATA_DIR || path.join(dataDir, 'audits'),
    email: fs.readFileSync(0, 'utf8').split('\n')[0],
    apply,
  });
  console.log(apply ? '削除' : '件数だけ', JSON.stringify(result));
  if (result.before.members === 0) process.exitCode = 2;
  if (result.after) {
    const { othersTeams, othersAlerts, othersPending, withoutEmail, ...left } = result.after;
    if (Object.values(left).some((count) => count > 0)) throw new Error('消し残りがあります。もう一度動かしてください');
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === __filename) {
  main().catch((error: NodeJS.ErrnoException) => {
    // JSON の解析やファイルのエラーの文には、中身や会員の番号が入り得る。自分で書いた文だけを出す
    console.error('失敗:', error.code || error instanceof SyntaxError ? (error.code ?? 'データを読めません') : error.message);
    process.exit(1);
  });
}
