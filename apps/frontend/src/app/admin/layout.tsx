import type { Metadata } from 'next';
import { AgeConfirmGate } from '../../components/AgeConfirmGate';

export const metadata: Metadata = {
  title: '管理者コンソール',
  robots: {
    index: false,
    follow: false,
  },
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AgeConfirmGate>{children}</AgeConfirmGate>;
}
