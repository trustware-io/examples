import type { Metadata } from 'next';
import './styles.css';

export const metadata: Metadata = {
  title: 'Trustware Earn · Widget',
  description: 'The Trustware swap widget with Earn vault deposits enabled.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
