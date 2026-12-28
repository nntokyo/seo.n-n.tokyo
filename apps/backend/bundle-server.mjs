// tsc の後に動かす。dist/server.js を、使う部品ごと 1 つのファイルにまとめて置き換える。
// 起動で読むファイルが減り、入れ替えの時に API が応答しない時間が短くなる。
// コマンド（withdraw-member.js、delete-result.js）は tsc が出したまま使う。
import { writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const { metafile, outputFiles } = await build({
  entryPoints: ['src/server.ts'],
  outfile: 'dist/server.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // 字体のファイルを自分のフォルダーから読むので、まとめない
  external: ['pdfkit'],
  // 下で調べてから書く
  write: false,
  metafile: true,
  logLevel: 'warning',
});

// この 2 つは「自分が直接起動されたか」をファイル名で見る。まとめると、サーバーの起動で動いてしまう
const commands = Object.keys(metafile.inputs).filter((file) => /src\/(withdraw-member|delete-result)\.ts$/.test(file));
if (commands.length > 0) throw new Error(`サーバーから読み込めないコマンドが入っています: ${commands.join(', ')}`);

writeFileSync('dist/server.js', outputFiles[0].contents);
