import path from 'node:path';

// 保存するファイルの名前。パスの区切りを含まず、"." だけの名前や隠しファイルにもならない形
const FILE_NAME_PATTERN = /^[0-9A-Za-z_-][0-9A-Za-z._-]{0,199}$/;

/**
 * 保存データのファイルの場所を作る。値から場所を作る所は、必ずこの関数を通す。
 * 各機能の ID の確認とは別の、二重の守り。決めたフォルダーの直下にならない名前は、例外にする。
 */
export function storedPath(dir: string, name: string): string {
  const base = path.resolve(dir);
  const target = path.join(base, name);
  if (!FILE_NAME_PATTERN.test(name) || path.dirname(target) !== base) {
    // 値はログに出さない
    throw new Error('保存データの名前の形が不正です');
  }
  return target;
}
