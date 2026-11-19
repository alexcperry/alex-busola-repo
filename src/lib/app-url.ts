// Base URL of this app, used to build mock supplier handoff links.
// Kept dependency-free (no node:fs) so supplier modules stay loadable anywhere.
// Must match SERVICES.app in runtime-config.mjs.
export const APP_URL_ENV = 'BUSOLA_APP_URL';
export const APP_URL_DEFAULT = 'http://127.0.0.1:3221';

const runtimeEnv = (): Record<string, string | undefined> =>
  typeof process === 'undefined' ? {} : process.env;

export function appBaseUrl(env: Record<string, string | undefined> = runtimeEnv()): string {
  return (env[APP_URL_ENV] || APP_URL_DEFAULT).trim().replace(/\/+$/, '');
}
