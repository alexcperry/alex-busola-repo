import type { Metadata, Viewport } from 'next';
import appPackage from '../../package.json';
import { SANDBOX_NOTICE } from '@/lib/contract';
import './globals.css';
import './sandbox.css';

export const metadata: Metadata = {
  title: 'Busola | Your travel team',
  description: SANDBOX_NOTICE,
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

/**
 * The sandbox banner is rendered here, outside every route and every client
 * boundary, so no interaction state can unmount it. Spec 15.2 requires the
 * notice to be visible at all times.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="bu-banner" role="region" aria-label="Sandbox status">
          <span className="bu-banner-mark" aria-hidden="true">
            S
          </span>
          <p className="bu-banner-text">
            <span aria-label="App version">v{appPackage.version}</span> · {SANDBOX_NOTICE}
            <br />
            <span className="bu-banner-sub">
              Your itinerary, preferences and supplier confirmations, together in one place.
            </span>
          </p>
        </div>
        <div className="bu-banner-offset">{children}</div>
      </body>
    </html>
  );
}
