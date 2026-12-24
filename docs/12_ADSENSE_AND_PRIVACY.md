# 12. Google AdSense・プライバシー運用

## 1. 方針

2026-12-25に、Google AdSenseの広告を全ページから外しました。広告のスクリプトも広告枠も出力しません。アカウントの確認に使う`/ads.txt`だけを残しています。

## 2. 公開IDと環境変数

| 変数 | 形式 | 用途 |
|---|---|---|
| `GOOGLE_ADSENSE_PUBLISHER_ID` | `pub-...` | `/ads.txt`の認定販売者行を生成 |

パブリッシャーIDは`ads.txt`で一般公開される識別子であり、認証用の秘密情報ではありません。公開リポジトリでサイト固有設定を固定しないため、本番サーバーの`.env`で管理し、PM2設定がフロントエンドへ渡します。

`NEXT_PUBLIC_GOOGLE_ADSENSE_CLIENT_ID`、`NEXT_PUBLIC_GOOGLE_ADSENSE_SLOT_ID`、`GOOGLE_ADSENSE_CLIENT_ID`はもう使いません。`.env`に残っていても、広告は出ません。

## 3. 実装

- `/ads.txt`は`google.com, pub-..., DIRECT, f08c47fec0942fa0`を`text/plain`で返します。
- トップページから「このサイトについて」と「プライバシーポリシー」へ移動できます。
- サイトマップに運営情報とプライバシーポリシーを含めます。

## 4. 広告を再び出すとき

先に、プライバシーポリシーの説明と、EEA・英国・スイスの利用者向けの同意画面（Google認定CMP）をそろえます。

## 5. 公式資料

- [ads.txtガイド](https://support.google.com/adsense/answer/9785052?hl=ja)
- [Google認定CMP要件](https://support.google.com/adsense/answer/13554116?hl=ja)
