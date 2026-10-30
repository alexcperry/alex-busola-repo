/**
 * Busola sandbox live web search via Firecrawl v2.
 *
 * Design decisions:
 *  - Key is read from the vault server-side at call time, never cached in module
 *    state, never written to any config file (RULE 0b).
 *  - Returns raw SearchResult rows; callers are responsible for never presenting
 *    these as confirmed prices or live availability — that is a sandbox labeling
 *    decision, not this module's job.
 *  - Falls back to an empty array and a structured error rather than throwing
 *    so callers can degrade gracefully to mock inventory.
 *  - Search consumes provider credits independently of the model gateway.
 *    Result limits bound work; live search requires separate activation.
 *  - No pagination, no follow-up scrapes. Discovery only: title + description +
 *    URL + a snippet. Callers that want full page text call scrape themselves.
 */

import { getFirecrawlKey } from '@/lib/firecrawl-key';

const FIRECRAWL_API = 'https://api.firecrawl.dev/v2';

export interface SearchResult {
  title: string;
  url: string;
  description: string;
  /** Present only when scrapeOptions.formats includes 'markdown'. Omitted for
   *  discovery-only queries to keep credit cost low. */
  markdown?: string;
}

export interface SearchSuccess {
  ok: true;
  results: SearchResult[];
  creditsUsed: number;
  searchId: string;
}

export interface SearchFailure {
  ok: false;
  code: 'no_key' | 'fetch_error' | 'api_error' | 'parse_error';
  message: string;
}

export type SearchOutcome = SearchSuccess | SearchFailure;

export interface FirecrawlSearchOptions {
  /** Maximum number of results (1–20, default 5). */
  limit?: number;
  /** Pass 'markdown' to hydrate result content. Costs more. Default: none. */
  formats?: ('markdown' | 'links')[];
  /** AbortSignal forwarded to fetch. */
  signal?: AbortSignal;
  /** Maximum milliseconds before the fetch is aborted. Default 20000. */
  timeoutMs?: number;
}

/**
 * Execute a live web search and return structured results.
 * Safe to call from Next.js server components and API routes.
 */
export async function firecrawlSearch(
  query: string,
  options: FirecrawlSearchOptions = {},
): Promise<SearchOutcome> {
  const key = getFirecrawlKey();
  if (!key) {
    return { ok: false, code: 'no_key', message: 'Firecrawl API key is not available in the vault.' };
  }

  const limit = Math.min(20, Math.max(1, options.limit ?? 5));
  const body: Record<string, unknown> = { query, limit };
  if (options.formats?.length) {
    body.scrapeOptions = { formats: options.formats };
  }

  const timeoutMs = options.timeoutMs ?? 20000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;

  try {
    const res = await fetch(`${FIRECRAWL_API}/search`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
    });

    let json: unknown;
    try {
      // Keep the deadline active until the body has been consumed too.
      json = await res.json();
    } catch (err) {
      if (signal.aborted) throw err;
      return { ok: false, code: 'parse_error', message: `Firecrawl returned non-JSON (HTTP ${res.status}).` };
    }

    const raw = json !== null && typeof json === 'object' && !Array.isArray(json)
      ? json as Record<string, unknown>
      : null;
    if (!res.ok || raw?.success === false) {
      const message = typeof raw?.error === 'string' ? raw.error : `HTTP ${res.status}`;
      return { ok: false, code: 'api_error', message: `Firecrawl API error: ${message}` };
    }
    const data = raw?.data;
    if (raw?.success !== true || !data || typeof data !== 'object' || Array.isArray(data)
      || !Array.isArray((data as Record<string, unknown>).web)) {
      return { ok: false, code: 'parse_error', message: 'Firecrawl returned an invalid web-search response.' };
    }

    const webRows = (data as { web: unknown[] }).web;
    const results: SearchResult[] = webRows
      .filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object' && !Array.isArray(row))
      .flatMap((row): SearchResult[] => {
        if (typeof row.url !== 'string') return [];
        let url: URL;
        try { url = new URL(row.url); } catch { return []; }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return [];
        return [{
          title: typeof row.title === 'string' ? row.title : '',
          url: url.href,
          description: typeof row.description === 'string' ? row.description : '',
          ...(typeof row.markdown === 'string' ? { markdown: row.markdown } : {}),
        }];
      });

    return {
      ok: true,
      results,
      creditsUsed: typeof raw.creditsUsed === 'number' ? raw.creditsUsed : 0,
      searchId: typeof raw.id === 'string' ? raw.id : '',
    };
  } catch (err) {
    return {
      ok: false,
      code: 'fetch_error',
      message: signal.aborted ? 'Firecrawl search timed out or was cancelled.' : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
