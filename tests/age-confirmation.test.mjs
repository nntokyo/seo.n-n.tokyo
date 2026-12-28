import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../apps/frontend/src/${path}`, import.meta.url), 'utf8');

test('18歳以上の確認は、会員の画面のlayoutだけに出す', () => {
  for (const dir of ['account', 'admin', 'google', 'projects', 'settings']) {
    assert.match(read(`app/${dir}/layout.tsx`), /<AgeConfirmGate[ >]/, dir);
  }
  for (const path of ['app/layout.tsx', 'app/login/page.tsx', 'app/privacy/page.tsx']) {
    assert.doesNotMatch(read(path), /AgeConfirmGate/, path);
  }
});

test('確認の画面から別の画面へ移すのは、ログアウトの1か所だけ', () => {
  const gate = read('components/AgeConfirmGate.tsx');
  assert.deepEqual(gate.match(/router\.\w+\([^)]*\)|redirect\(|location\s*[.=]/g), ["router.push('/login')"]);
});

test('Google連携の解除は、確認の前でもできる', () => {
  assert.match(read('components/AgeConfirmGate.tsx'), /OPEN_PATHS = \['\/settings\/integrations'\]/);
});
