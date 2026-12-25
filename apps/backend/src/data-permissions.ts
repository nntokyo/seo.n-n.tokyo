import fs from 'node:fs';
import { storedPath } from './stored-path.js';

/**
 * 保存データの権限。アプリの実行ユーザーと、控えを取るユーザー（どちらも ACL で許可）だけが読み書きし、ほかのユーザーには何も許さない。
 * 600 にしないのは、ACL のマスクが空になり、所有者でないほうのユーザーが読めなくなるため。
 */
export const DATA_FILE_MODE = 0o660;
export const DATA_DIR_MODE = 0o770;

/**
 * 以前の版が作った、ほかのユーザーも読めるファイル（664）と、控えのユーザーが読めないファイル（600）を、決めた権限にそろえる。権限を変えられるのは所有者だけなので、自分のものだけを見る。
 * 直せなくても起動は止めない。
 * 渡されたフォルダー自身（.data）の権限は直さない。サーバーの設定で閉じておくこと。
 */
export function alignDataPermissions(root: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    // リンクの先は触らない
    if (!entry.isDirectory() && !entry.isFile()) continue;
    try {
      // アプリが作らない名前は例外になり、飛ばす
      const target = storedPath(root, entry.name);
      if (entry.isDirectory()) alignDataPermissions(target);
      const wanted = entry.isDirectory() ? DATA_DIR_MODE : DATA_FILE_MODE;
      const stat = fs.statSync(target);
      if (stat.uid === process.getuid?.() && (stat.mode & 0o777) !== wanted) fs.chmodSync(target, wanted);
    } catch {}
  }
}
