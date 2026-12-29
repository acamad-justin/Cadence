import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import type { ReactNode } from 'react';

import { AppShell } from '@/components/shell/AppShell';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-cadence',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Cadence | Team Operations',
  description:
    'Private team operations workspace for project ownership, phases, blockers, dependencies, review queues, and capacity.',
};

const themeInitScript = `
(function () {
  try {
    var stored = localStorage.getItem('cadence_theme');
    if (stored === 'dark' || stored === 'light') {
      document.documentElement.setAttribute('data-theme', stored);
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.setAttribute('data-theme', 'light');
    }
  } catch (e) {}
  try {
    if (localStorage.getItem('cadence_sidebar') === 'collapsed') {
      document.documentElement.setAttribute('data-sidebar', 'collapsed');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${inter.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
