import type { Metadata } from 'next';
import './styles.css';

export const metadata: Metadata = {
  title: 'Trustware Earn · Headless',
  description: 'Find a vault, deposit, show positions and withdraw with the Trustware headless core.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
