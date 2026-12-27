import nodemailer from 'nodemailer';
import fs from 'node:fs';
import { MAX_NAME_LENGTH, escapeHtml, toSingleEmail, toSingleLine } from './mail-values.js';

const MAX_PROJECT_NAME_LENGTH = 100;

function transport() {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) {
    const sendmailPath = process.env.SENDMAIL_PATH || '/usr/sbin/sendmail';
    if (fs.existsSync(sendmailPath)) {
      return nodemailer.createTransport({ sendmail: true, newline: 'unix', path: sendmailPath });
    }
    throw new Error('SMTPまたはsendmailが設定されていません');
  }
  return nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user, pass },
  });
}

// 宛先は 1 件のアドレスとして渡す（文字列のままだと、区切りや表示名として解釈される）
function singleRecipient(email: string) {
  const address = toSingleEmail(email);
  if (!address) throw new Error('有効なメールアドレスを入力してください');
  return { name: '', address };
}

export async function sendVerificationEmail(email: string, code: string): Promise<void> {
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'SEO Analyzer <no-reply@seo.n-n.tokyo>';
  await transport().sendMail({
    from,
    to: singleRecipient(email),
    subject: 'SEO Analyzer メールアドレス確認コード',
    text: `SEO Analyzer の確認コードは ${code} です。\n\nこのコードの有効期限は24時間です。心当たりがない場合は、このメールを破棄してください。`,
    html: `<p>SEO Analyzer の確認コードです。</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p><p>有効期限は24時間です。心当たりがない場合は、このメールを破棄してください。</p>`,
  });
}

export async function sendTeamInvitationEmail(email: string, inviterName: string): Promise<void> {
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'SEO Analyzer <no-reply@seo.n-n.tokyo>';
  const inviter = toSingleLine(inviterName, MAX_NAME_LENGTH);
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://seo.n-n.tokyo';
  await transport().sendMail({
    from,
    to: singleRecipient(email),
    subject: 'SEO Analyzer チームへの招待',
    text: `${inviter} さんからSEO Analyzerのチームへ招待されました。\n${appUrl}/login からログインまたは登録してください。`,
    html: `<p>${escapeHtml(inviter)} さんからSEO Analyzerのチームへ招待されました。</p><p><a href="${escapeHtml(appUrl)}/login">SEO Analyzerを開く</a></p>`,
  });
}

export async function sendAlertEmail(email: string, projectName: string, score: number, url: string): Promise<void> {
  const project = toSingleLine(projectName, MAX_PROJECT_NAME_LENGTH);
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER || 'SEO Analyzer <no-reply@seo.n-n.tokyo>';
  await transport().sendMail({
    from,
    to: singleRecipient(email),
    subject: `SEO Analyzer アラート: ${project}`,
    text: `${project} のSEO診断スコアが ${score} 点になりました。\n対象URL: ${url}`,
    html: `<p><strong>${escapeHtml(project)}</strong> のSEO診断スコアが <strong>${score}</strong> 点になりました。</p><p>${escapeHtml(url)}</p>`,
  });
}
