import nodemailer, { type SendMailOptions } from 'nodemailer';
import fs from 'node:fs';
import { escapeHtml, toMailName, toSingleEmail, toSingleLine } from './mail-values.js';

const MAX_PROJECT_NAME_LENGTH = 100;

// nodemailer が、途中で暗号化に切り替えたときに記録係へ渡す文。文が変わると mail-log.test.ts が落ちる
const UPGRADED = 'Connection upgraded with STARTTLS';

const sendmailPath = () => process.env.SENDMAIL_PATH || '/usr/sbin/sendmail';

/** どの道で送るか。どちらも無ければ null */
export function mailRoute(): 'SMTP' | 'sendmail' | null {
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return 'SMTP';
  return fs.existsSync(sendmailPath()) ? 'sendmail' : null;
}

function transport() {
  const route = mailRoute();
  if (!route) throw new Error('SMTPまたはsendmailが設定されていません');
  if (route === 'sendmail') {
    return {
      mailer: nodemailer.createTransport({ sendmail: true, newline: 'unix', path: sendmailPath() }),
      summary: () => 'sendmail 暗号化=未確認',
    };
  }
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === 'true';
  let encrypted = secure;
  return {
    mailer: nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      // ほかの文には宛先や利用者名が入るので、見比べるだけで、どこにも残さない
      logger: { info: (...args: unknown[]) => { if (args.includes(UPGRADED)) encrypted = true; } },
    }),
    summary: () => `465=${port === 465 ? 'はい' : 'いいえ'} 暗号化=${encrypted ? 'はい' : 'いいえ'}`,
  };
}

/** 送れたときだけ、接続の種類を 1 行残す。記録の失敗で、送信を失敗にしない */
async function send(message: SendMailOptions): Promise<void> {
  const { mailer, summary } = transport();
  await mailer.sendMail(message);
  try {
    console.log(`${new Date().toISOString()} メールの接続: ${summary()}`);
  } catch {}
}

// 宛先は 1 件のアドレスとして渡す（文字列のままだと、区切りや表示名として解釈される）
function singleRecipient(email: string) {
  const address = toSingleEmail(email);
  if (!address) throw new Error('有効なメールアドレスを入力してください');
  return { name: '', address };
}

export async function sendVerificationEmail(email: string, code: string): Promise<void> {
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'SEO Analyzer <no-reply@seo.n-n.tokyo>';
  await send({
    from,
    to: singleRecipient(email),
    subject: 'SEO Analyzer メールアドレス確認コード',
    text: `SEO Analyzer の確認コードは ${code} です。\n\nこのコードの有効期限は24時間です。心当たりがない場合は、このメールを破棄してください。`,
    html: `<p>SEO Analyzer の確認コードです。</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p><p>有効期限は24時間です。心当たりがない場合は、このメールを破棄してください。</p>`,
  });
}

export async function sendTeamInvitationEmail(email: string, inviterName: string): Promise<void> {
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'SEO Analyzer <no-reply@seo.n-n.tokyo>';
  const inviter = toMailName(inviterName);
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://seo.n-n.tokyo';
  await send({
    from,
    to: singleRecipient(email),
    subject: 'SEO Analyzer チームへの招待',
    text: `${inviter}からSEO Analyzerのチームへ招待されました。\n${appUrl}/login からログインまたは登録してください。`,
    html: `<p>${escapeHtml(inviter)}からSEO Analyzerのチームへ招待されました。</p><p><a href="${escapeHtml(appUrl)}/login">SEO Analyzerを開く</a></p>`,
  });
}

export async function sendAlertEmail(email: string, projectName: string, score: number, url: string): Promise<void> {
  const project = toSingleLine(projectName, MAX_PROJECT_NAME_LENGTH);
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'SEO Analyzer <no-reply@seo.n-n.tokyo>';
  await send({
    from,
    to: singleRecipient(email),
    subject: `SEO Analyzer アラート: ${project}`,
    text: `${project} のSEO診断スコアが ${score} 点になりました。\n対象URL: ${url}`,
    html: `<p><strong>${escapeHtml(project)}</strong> のSEO診断スコアが <strong>${score}</strong> 点になりました。</p><p>${escapeHtml(url)}</p>`,
  });
}
