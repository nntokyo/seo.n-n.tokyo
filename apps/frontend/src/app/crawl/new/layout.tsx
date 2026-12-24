import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'サイトクロール・内部リンク分析ツール',
  description: 'サイトを巡回して内部リンク、孤立ページ、リンク切れ、クリック深度を分析するSEOクロールツール。',
  alternates: { canonical: '/crawl/new' },
  // 親の layout は noindex。公開ツールのこのページだけ検索の対象に戻す
  robots: { index: true, follow: true },
};

export default function CrawlNewLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
