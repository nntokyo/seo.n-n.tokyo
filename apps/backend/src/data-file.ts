import fs from 'node:fs';
import { DATA_FILE_MODE } from './data-permissions.js';
import { storedPath } from './stored-path.js';

/**
 * 保存データを書く。別名に書き終えてから入れ替えるので、途中で止まっても、元の内容か新しい内容のどちらかが必ず残る。
 * 書けなければ例外にし、元のファイルには触らない。
 */
export function writeDataFile(destination: string, text: string): void {
  const temporary = `${destination}.${process.pid}.tmp`;
  try {
    // flush は、電源が落ちたときに、入れ替えだけが残って中身が空になるのを防ぐ。
    // 文字列と utf8 の組では Node が flush を無視するので、Buffer で渡す
    fs.writeFileSync(temporary, Buffer.from(text, 'utf8'), { mode: DATA_FILE_MODE, flush: true });
    // umask に関わらず、決めた権限にする
    fs.chmodSync(temporary, DATA_FILE_MODE);
    fs.renameSync(temporary, destination);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw error;
  }
}

/** 書き込みの途中で強制終了したときに残った一時ファイルを消す。会員の情報や認証情報が入り得る。起動時だけに呼ぶ */
export function removeLeftoverTemporaries(root: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    try {
      const target = storedPath(root, entry.name);
      if (entry.isDirectory()) removeLeftoverTemporaries(target);
      else if (entry.isFile() && /\.json\.\d+\.tmp$/.test(entry.name)) fs.rmSync(target, { force: true });
    } catch {}
  }
}
