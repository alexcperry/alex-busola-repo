/** Fixed-host Firecrawl REST transport. Server-only; no browser credentials or sessions. */
import { isIP } from 'node:net';
import { getFirecrawlKey } from '@/lib/firecrawl-key';

const API = 'https://api.firecrawl.dev/v2';
const MAX_BYTES = 1_500_000;
export interface PublicPage {
  url: string; title: string; markdown: string; html: string; observedAt: string;
  scrapeId?: string; browserProvider?: 'browserbase'|'local-chrome';
}
export interface PublicSearchRow { url: string; title: string; description: string }
export type WebFailure = { ok: false; code: string; message: string };
export type PageOutcome = { ok: true; page: PublicPage } | WebFailure;
export type PublicSearchOutcome = { ok: true; results: PublicSearchRow[] } | WebFailure;
export interface PageOptions { signal: AbortSignal; timeoutMs?: number }

/** Reject nonpublic address syntax and auth/transaction URLs before provider dispatch.
 * Firecrawl resolves/fetches public hosts remotely; its network-level SSRF protections
 * remain necessary, including redirects/DNS rebinding, which this lexical check cannot prove.
 */
export function publicWebUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const u = new URL(value); const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || (u.port && !['80', '443'].includes(u.port))) return null;
    if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid)$/.test(host) || host.endsWith('.localdomain')) return null;
    if (!/^[a-z0-9.-]+$/.test(host) || /(?:^|\/)\.?\.?\/(?:login|signin|checkout)/i.test(u.pathname)) return null;
    if (/(?:^|\/)(?:login|log-in|signin|sign-in|checkout|payment|cart|account)(?:\/|$)/i.test(u.pathname)) return null;
    for (const key of u.searchParams.keys()) if (/^(?:token|access_token|api_key|apikey|password|session|sessionid|auth|authorization)$/i.test(key)) return null;
    u.hash = ''; return u.href;
  } catch { return null; }
}
const failure = (code: string, message: string): WebFailure => ({ ok: false, code, message });
const object = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

async function request(path: string, body: unknown, options: PageOptions, method = 'POST'): Promise<Record<string, unknown>> {
  if (options.signal.aborted) throw new Error('aborted');
  const key = getFirecrawlKey(); if (!key) throw new Error('no_key');
  const controller = new AbortController();
  const signal = AbortSignal.any([options.signal, controller.signal]);
  const timeout = Math.max(1, Math.min(15000, options.timeoutMs ?? 10000));
  const timer = setTimeout(() => controller.abort(), timeout);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const res = await fetch(`${API}${path}`, { method, signal, redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!res.ok) throw new Error(res.status === 402 ? 'credits_unavailable' : res.status === 401 || res.status === 403 ? 'provider_auth' : res.status === 429 ? 'provider_rate_limit' : 'provider_http');
    if (!res.body || Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('response_size');
    reader = res.body.getReader(); let bytes = 0; const chunks: Uint8Array[] = [];
    while (true) {
      if (signal.aborted) throw new Error('aborted');
      const next = await reader.read(); if (next.done) break;
      bytes += next.value.byteLength; if (bytes > MAX_BYTES) throw new Error('response_size'); chunks.push(next.value);
    }
    const joined = new Uint8Array(bytes); let offset = 0;
    for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
    let parsed: unknown; try { parsed = JSON.parse(new TextDecoder().decode(joined)); } catch { throw new Error('provider_schema'); }
    const result = object(parsed); if (!result || result.success !== true) throw new Error('provider_schema');
    return result;
  } finally {
    clearTimeout(timer); if (reader) { try { await reader.cancel(); } catch { /* already closed */ } }
  }
}
function safeError(error: unknown, signal: AbortSignal): WebFailure {
  const code = error instanceof Error ? error.message : '';
  if (signal.aborted || code === 'aborted' || code === 'This operation was aborted') return failure('web_cancelled', 'Public web lookup was cancelled or its time limit was reached.');
  const known: Record<string, string> = {
    no_key: 'Public web lookup is not configured. The administrator must configure Firecrawl.',
    credits_unavailable: 'The public web provider has no available credits. No alternative provider was charged.',
    provider_auth: 'Public web provider authorization failed. The administrator must check the existing configuration.',
    provider_rate_limit: 'Public web lookup reached the provider rate limit. Try again later.',
    response_size: 'The public page response exceeded the safe size limit.',
    provider_schema: 'The public web provider returned an unsupported response.',
  };
  return failure(`web_${known[code] ? code : 'unavailable'}`, known[code] ?? 'The public web lookup could not complete. Open the source website or try again later.');
}
export async function searchPublicPages(query: string, options: PageOptions & { limit?: number }): Promise<PublicSearchOutcome> {
  try {
    const limit = Math.max(1, Math.min(6, Math.trunc(options.limit ?? 6)));
    const raw = await request('/search', { query: query.slice(0, 500), limit, sources: [{ type: 'web' }], ignoreInvalidURLs: true, timeout: Math.min(10000, options.timeoutMs ?? 10000) }, options);
    const data = object(raw.data); if (!data || !Array.isArray(data.web)) throw new Error('provider_schema');
    const seen = new Set<string>(); const results: PublicSearchRow[] = [];
    for (const entry of data.web.slice(0, 30)) {
      const row = object(entry); const url = publicWebUrl(row?.url); if (!row || !url || seen.has(url)) continue;
      seen.add(url); results.push({ url, title: typeof row.title === 'string' ? row.title.slice(0, 250) : '', description: typeof row.description === 'string' ? row.description.slice(0, 700) : '' });
      if (results.length === limit) break;
    }
    return { ok: true, results };
  } catch (e) { return safeError(e, options.signal); }
}
function pageFrom(data: Record<string, unknown>, fallbackUrl: string): PublicPage | null {
  const meta = object(data.metadata) ?? {};
  // maxAge:0 requests fresh content; reject a provider-declared cached response.
  if (meta.cacheState === 'cached' || meta.cacheState === 'hit' || meta.cachedAt) return null;
  for (const key of ['url', 'sourceURL']) if (meta[key] !== undefined && !publicWebUrl(meta[key])) return null;
  const url = publicWebUrl(meta.url ?? meta.sourceURL ?? fallbackUrl); if (!url) return null;
  if (typeof meta.statusCode === 'number' && (meta.statusCode < 200 || meta.statusCode >= 400)) return null;
  const markdown = typeof data.markdown === 'string' ? data.markdown.slice(0, 150000) : '';
  if (/\b(?:verify (?:that )?you are human|captcha|access denied|sign in to (?:view|continue)|log in to (?:view|continue))\b/i.test(markdown.slice(0, 6000))) return null;
  return { url, title: typeof meta.title === 'string' ? meta.title.slice(0, 250) : '', markdown,
    html: typeof data.rawHtml === 'string' ? data.rawHtml.slice(0, 600000) : '', observedAt: new Date().toISOString(),
    ...(typeof meta.scrapeId === 'string' && /^[a-f\d-]{36}$/i.test(meta.scrapeId) ? { scrapeId: meta.scrapeId } : {}) };
}
export async function scrapePublicPage(url: string, options: PageOptions): Promise<PageOutcome> {
  const admitted = publicWebUrl(url); if (!admitted) return failure('web_url_refused', 'This source is not an ordinary public page.');
  try {
    const raw = await request('/scrape', { url: admitted, formats: ['markdown', 'rawHtml'], onlyMainContent: true,
      maxAge: 0, storeInCache: false, parsers: [], waitFor: 800, timeout: Math.min(10000, options.timeoutMs ?? 10000), proxy: 'basic' }, options);
    const data = object(raw.data); if (!data) throw new Error('provider_schema');
    const page = pageFrom(data, admitted);
    return page ? { ok: true, page } : failure('web_page_restricted', 'The source requires access or could not be read publicly. Open its website to continue.');
  } catch (e) { return safeError(e, options.signal); }
}
/** One read of an already-loaded browser DOM; no click/type/navigation or model prompt. */
export async function readPublicBrowserPage(page: PublicPage, options: PageOptions): Promise<PageOutcome> {
  if (!page.scrapeId || !/^[a-f\d-]{36}$/i.test(page.scrapeId) || !publicWebUrl(page.url)) return failure('web_browser_unavailable', 'This public page has no reusable browser session.');
  const endpoint = `/scrape/${page.scrapeId}/interact`;
  let started = false; let result: PageOutcome; let cleanupFailed = false;
  try {
    if (options.signal.aborted) return failure('web_cancelled', 'Public web lookup was cancelled.');
    started = true;
    const code = 'console.log(JSON.stringify({url:page.url(),title:await page.title(),text:(await page.locator("body").innerText()).slice(0,150000),structured:await page.locator("script[type=\\"application/ld+json\\"]").allTextContents()}));';
    const raw = await request(endpoint, { code, language: 'node', timeout: 4 }, { ...options, timeoutMs: Math.min(5000, options.timeoutMs ?? 5000) });
    if (raw.exitCode !== 0 || raw.killed === true || typeof raw.stdout !== 'string') throw new Error('provider_schema');
    let content: Record<string, unknown> | null; try { content = object(JSON.parse(raw.stdout)); } catch { throw new Error('provider_schema'); }
    if (!content || typeof content.url !== 'string' || publicWebUrl(content.url) !== page.url || typeof content.text !== 'string') throw new Error('provider_schema');
    const structured = Array.isArray(content.structured) ? content.structured.filter((v): v is string => typeof v === 'string').slice(0, 20) : [];
    const parsed = pageFrom({ markdown: content.text, rawHtml: structured.map(v => `<script type="application/ld+json">${v.replace(/<\/script/gi, '<\\/script')}</script>`).join(''), metadata: { url: content.url, title: content.title } }, page.url);
    result = parsed ? { ok: true, page: parsed } : failure('web_page_restricted', 'The source requires access or could not be read publicly.');
  } catch (e) { result = safeError(e, options.signal); }
  finally {
    if (started) {
      try { await request(endpoint, undefined, { signal: new AbortController().signal, timeoutMs: 2000 }, 'DELETE'); }
      catch { cleanupFailed = true; }
    }
  }
  return cleanupFailed ? failure('web_browser_cleanup_unconfirmed', 'The public browser session could not confirm cleanup. No further browser session will be started for this lookup.') : result!;
}
