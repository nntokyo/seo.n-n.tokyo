import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'プライバシーポリシー',
  description: 'SEO Analyzerにおけるアクセス解析、Googleアカウント連携、入力データの取り扱いを説明します。',
  alternates: {
    canonical: '/privacy',
  },
};

export default function PrivacyPage() {
  return (
    <main className="min-h-screen px-4 py-16 sm:px-6">
      <article className="mx-auto max-w-3xl rounded-2xl border border-white/10 bg-[#0F1623]/90 p-6 shadow-2xl sm:p-10">
        <Link href="/" className="text-sm text-cyan-400 hover:text-cyan-300">← SEO Analyzer 総合診断へ戻る</Link>
        <h1 className="mt-8 text-3xl font-bold text-white">プライバシーポリシー</h1>
        <p className="mt-3 text-xs text-slate-500">制定日: 2026年9月15日 / 改定日: 2026年12月29日</p>
        <div className="mt-8 space-y-8 text-sm leading-7 text-slate-300">
          <section>
            <h2 className="text-xl font-semibold text-white">取得する情報</h2>
            <p className="mt-3">
              本サイトは、サービス提供と改善のため、診断対象として入力されたURL、アクセス日時、閲覧ページ、端末・ブラウザ情報、IPアドレス等を取得することがあります。パスワードや決済情報を診断欄へ入力しないでください。
            </p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-white">Google Analytics</h2>
            <p className="mt-3">
              利用状況の把握にGoogle Analyticsを使用します。「同意」を選ぶまで計測は行わず、Googleへの送信もCookieの保存もしません。選択は、各ページの下部にある「Cookie の設定」からいつでも変更できます。同意した場合、GoogleはCookie等を用いて利用情報を収集します。診断したURLは、送信する情報から外します。データの取り扱いはGoogleのポリシーに基づきます。
            </p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-white">広告</h2>
            <p className="mt-3">
              本サイトは、現在、広告を表示していません。
            </p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-white">会員登録</h2>
            <p className="mt-3">
              メールアドレスで会員登録すると、メールアドレス、名前またはニックネーム（任意）、パスワード（元に戻せない形に変換して保存します）を受け取り、会員登録、本人の確認、ログインに使用します。登録とメールアドレスの確認のため、確認のコードをメールで送ります。
            </p>
            <p className="mt-3">
              会員登録や利用の際に、18歳以上であることを確認した日時と、確認の文の版を記録します。年齢や生年月日はお聞きしません。
            </p>
            <p className="mt-3">
              退会をご希望の方は、<a className="text-cyan-400 hover:text-cyan-300" href="https://n-n.tokyo/contact" target="_blank" rel="noopener noreferrer">お問い合わせフォーム</a>からご連絡ください。ご本人であることを確かめたうえで、会員登録の情報と、登録したプロジェクトの情報（プロジェクトの診断の履歴と、ログインして実行した診断・巡回の結果を含みます）を削除します。ログインせずに実行した結果と、どなたが実行したか記録の無い結果は、退会だけでは削除されません。ほかの会員がチームに登録した、ご本人のお名前とメールアドレスも、退会だけでは削除されません。削除をご希望の場合は、その旨を（結果については、結果のURLもあわせて）お知らせください。障害に備えたバックアップには、削除したあとも一定の期間、情報が残ることがあります。
            </p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-white">Googleアカウントでのログインと連携</h2>
            <p className="mt-3">
              Googleアカウントでログインすると、GoogleアカウントのID、メールアドレス、名前、プロフィール画像のURLを受け取り、会員登録とログインに使用します。ログインでは、Search ConsoleやGoogle Analyticsを読み取る許可は求めません。ログインの際にGoogleから受け取る認証情報は、暗号化して一時的に保存し、ログインの処理の中で削除します。
            </p>
            <p className="mt-3">
              Googleアカウントを連携すると、ログインのときと同じ情報に加えて、許可された範囲で、そのアカウントで利用しているSearch ConsoleとGoogle Analyticsのデータを読み取り、画面に表示します。読み取ったデータは、本サイトのサーバーに保存しません。連携中にデータの取得やURLの検査をした場合と、URLの更新や削除をGoogleへ知らせる操作をした場合は、そのURLをGoogleへ送信します。
            </p>
            <p className="mt-3">
              プロジェクトにGemini APIキーを設定している場合は、Google連携の画面でデータを取得するたびに、改善案を作るため、診断するURLと表示速度の測定値をGoogleのGemini APIへ送信します。Googleアカウントを連携しているときは、Search Consoleの合計クリック数と上位の検索語（最大5件）も送信します。Google Analyticsのデータは送信しません。
            </p>
            <p className="mt-3">
              連携で受け取った認証情報とアカウントの情報は暗号化して保存し、連携を解除したとき、または連携から7日が過ぎたとき（その後1時間以内）に、稼働中のサーバーから削除します。障害に備えたバックアップには、削除したあとも一定の期間、情報が残ることがあります。会員登録の情報は、連携を解除しても削除されません。
            </p>
            <p className="mt-3">
              連携は、連携したブラウザの<Link className="text-cyan-400 hover:text-cyan-300" href="/settings/integrations">連携の設定</Link>からいつでも解除できます。解除すると、Googleにも許可の取り消しを依頼し、同じGoogleアカウントで連携したほかのブラウザの連携も解除します。7日が過ぎて削除された場合や、取り消しを確認できなかった場合は、Google側の許可が残っていることがあります。残った許可は、
              <a className="text-cyan-400 hover:text-cyan-300" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Googleアカウントの設定</a>
              で取り消せます。
            </p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-white">第三者への送信と外部サービス</h2>
            <p className="mt-3">
              診断機能の提供に必要な範囲で、入力URLや解析結果の一部をGoogleの各種APIへ送信することがあります。また、TypeSafe AI Jevの試験機能を有効にしている場合、HTML全文ではなく、URL、メタ情報、診断ルールの結果など必要最小限の抽出済みSEO情報をTypeSafe AIへ送信し、改善優先度等の参考判定を取得することがあります。パスワード、Cookie、認証トークン、APIキー、フォーム入力値はJevの評価対象へ含めません。法令に基づく場合を除き、取得情報を目的外で販売しません。
            </p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-white">Cookieの管理</h2>
            <p className="mt-3">
              アクセス解析のCookieは、各ページの下部にある「Cookie の設定」で拒否できます。Cookieはブラウザの設定で削除または拒否することもできます。拒否した場合、一部の機能が正常に動作しないことがあります。
            </p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-white">保管・安全管理・問い合わせ</h2>
            <p className="mt-3">
              取得情報は利用目的に必要な期間だけ保管し、合理的な安全管理措置を講じます。開示、訂正、削除、退会などのご相談や、本ポリシーへのお問い合わせは、<a className="text-cyan-400 hover:text-cyan-300" href="https://n-n.tokyo/contact" target="_blank" rel="noopener noreferrer">お問い合わせフォーム</a>からご連絡ください。フォームは合同会社N.N. のサイトにあります。
            </p>
          </section>
          <section className="border-t border-white/10 pt-6 text-xs text-slate-500">
            運営者: RYO MIURA / SEO Analyzer
          </section>
        </div>
      </article>
    </main>
  );
}
