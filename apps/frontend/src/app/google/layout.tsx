import type { Metadata } from 'next';
import { AgeConfirmGate } from '../../components/AgeConfirmGate';

export const metadata: Metadata = {
  title: 'Google API 連携ハブ',
  robots: {
    index: false,
    follow: true,
  },
};

export default function GoogleLayout({ children }: { children: React.ReactNode }) {
  return <AgeConfirmGate publicPage>{children}</AgeConfirmGate>;
}
