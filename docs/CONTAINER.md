# コンテナで動かす

画面（frontend）と API（backend）を、`Dockerfile` と `compose.yaml` で動かします。
本番は今のところ PM2 です（[運用の資料](./08_OPERATIONS_AND_SECURITY.md)）。この資料は手元で動かすためのものです。

## 動かす

同じフォルダーの `.env`（ひな型は `.env.example`）に、次を足します。

| 名前 | 中身 |
|---|---|
| `SEO_RUN_AS` | データのフォルダーの持ち主。`UID:GID`（必須） |
| `SEO_DATA_DIR` | データのフォルダーの絶対パス（必須。先に作っておく）。PM2 での場所は `apps/backend/.data` |
| `SEO_BACKEND_PORT`、`SEO_FRONTEND_PORT` | 待ち受けるポート。既定は 5601 と 5600 |
| `SEO_SUBNET`、`SEO_GATEWAY` | コンテナの網と、その入り口の住所。ほかの網と重なるときだけ変える |
| `SEO_IMAGE_TAG` | イメージの版。既定は `local` |

```bash
docker compose build
docker compose up -d --wait
docker compose logs backend | grep 'メールの送り方'
docker compose down
```

## 知っておくこと

- **設定**：コンテナには、`compose.yaml` に名前を書いたものだけが渡ります。バックエンドの設定を足したら、`ecosystem.config.cjs` と `compose.yaml` の両方に書きます（`tests/ecosystem-env.test.mjs` が見比べます）。
- **接続元**：バックエンドは、`SEO_GATEWAY` から来た要求の `X-Forwarded-For` だけを信じます。
- **画面の設定**：`NEXT_PUBLIC_*`、`GOOGLE_SITE_VERIFICATION`、`/api` の送り先は、イメージを作るときに決まります。変えたら作り直します。
- **メール**：SMTP だけです。サーバーの sendmail は使えません。設定が無ければ、起動のログに「設定がありません」と出ます。

## 会員と結果の削除

必ずバックエンドを止めてから動かします。コマンドは別のコンテナで動くので、`BACKEND_HOST=127.0.0.1` は、止めたことを確かめた印です。付けないと、コマンドは消さずに終わります。

```bash
docker compose stop backend &&
  docker compose run --rm --no-deps -T -e BACKEND_HOST=127.0.0.1 backend node dist/withdraw-member.js --delete < アドレスの1行のファイル
docker compose start backend
```

`--delete` を付けなければ、件数を出すだけです。診断か巡回の結果 1 件は、`dist/delete-result.js` で同じように消します。
