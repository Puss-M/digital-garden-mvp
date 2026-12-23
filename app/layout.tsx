import type { Metadata, Viewport } from 'next';
import './globals.css';
import { SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE } from '@/src/ui/constants';

/**
 * Metadata is centralised here so every page inherits a consistent title
 * pattern and a real shareable card. `title.template` is what makes `/graph`
 * render as "知识图谱 · 数字花园" without repeating the brand in each page.
 */
export const metadata: Metadata = {
  metadataBase: new URL('https://digital-garden.local'),
  title: {
    default: `${SITE_NAME} · ${SITE_TAGLINE}`,
    template: `%s · ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    title: `${SITE_NAME} · ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
    locale: 'zh_CN',
  },
  twitter: {
    card: 'summary',
    title: `${SITE_NAME} · ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f6f7f3' },
    { media: '(prefers-color-scheme: dark)', color: '#0d100e' },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" className="scheme-light dark:scheme-dark">
      <body className="min-h-dvh antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:text-[0.8125rem] focus:text-ink focus:shadow-panel"
        >
          跳到主要内容
        </a>
        {children}
      </body>
    </html>
  );
}
