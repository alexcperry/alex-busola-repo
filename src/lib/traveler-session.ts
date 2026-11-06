import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { TravelerRepository, RepositoryError } from './traveler-repository.mjs';

export type TravelerScope = { tenantId: string; travelerId: string };
export type TravelerContext = { scope: TravelerScope; repository: TravelerRepository };
const contexts = new AsyncLocalStorage<TravelerContext>();
let defaultRepository: TravelerRepository | undefined;
export const SESSION_COOKIE = 'busola_session';
export function travelerContext(): TravelerContext | undefined { return contexts.getStore(); }
export function requireTravelerContext(): TravelerContext {
  const current = travelerContext();
  if (!current) throw new RepositoryError('A server-derived traveler session is required.', 403, 'scope_required');
  return current;
}
export function travelerRepository(): TravelerRepository {
  return defaultRepository ??= new TravelerRepository(process.env.BUSOLA_STATE_DB_PATH || join(process.cwd(), '.busola-state', 'living-trip.sqlite'));
}
export function serverTenantId(): string { return process.env.BUSOLA_TENANT_ID || 'busola-sandbox'; }
export function sessionCookie(request: Request): string | null {
  const matches = (request.headers.get('cookie') || '').split(';').map(x => x.trim()).filter(x => x.startsWith(`${SESSION_COOKIE}=`));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(SESSION_COOKIE.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}
export async function withTravelerSession(request: Request, handler: () => Promise<Response> | Response,
  options: { repository?: TravelerRepository; tenantId?: string } = {}): Promise<Response> {
  const repository = options.repository ?? travelerRepository();
  const session = repository.session(sessionCookie(request), options.tenantId ?? serverTenantId());
  const response = await contexts.run({ scope: session.scope, repository }, handler);
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', response.headers.get('Content-Type')?.startsWith('text/event-stream') ? 'no-store, no-transform' : 'no-store');
  if (session.created) {
    const secure = new URL(request.url).protocol === 'https:' || process.env.NODE_ENV === 'production';
    headers.append('Set-Cookie', `${SESSION_COOKIE}=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure ? '; Secure' : ''}`);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
