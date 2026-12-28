import type { Metadata } from 'next';
import { AgeConfirmGate } from '../../components/AgeConfirmGate';

export const metadata: Metadata = {
  title: 'アカウント設定',
  robots: {
    index: false,
    follow: false,
  },
};

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return <AgeConfirmGate>{children}</AgeConfirmGate>;
}
