import type { Metadata } from 'next';
import { AgeConfirmGate } from '../../components/AgeConfirmGate';

export const metadata: Metadata = {
  title: 'システム設定',
  robots: {
    index: false,
    follow: false,
  },
};

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <AgeConfirmGate>{children}</AgeConfirmGate>;
}
