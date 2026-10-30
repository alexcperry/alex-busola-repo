/** Broad public-web fallback for every demo travel category. No fixture inventory. */
import { createHash } from 'node:crypto';
import type { AgentRunOptions, AgentRunResult, Category, InventoryResult, TripIntent } from '@/lib/contract';
import { publicWebUrl, readPublicBrowserPage, scrapePublicPage, searchPublicPages } from '@/lib/firecrawl-page';
import { extractWebPrices } from '@/lib/web-price-evidence';

const terms: Record<Category, string> = { hotel: 'hotel official rooms rates', flight: 'airline flights published fares', yacht: 'yacht charter official rates', cruise: 'cruise official cabin fares', private_jet: 'private jet charter rates', helicopter: 'helicopter flight tour fares', transfer: 'airport transfer official fares', car_rental: 'car rental official daily rates', ground_transport: 'train bus official ticket fares', activity: 'tour activity official ticket prices' };
export function buildWebTravelQuery(category: Category, intent: TripIntent): string {
  const clean = (text: string) => text.replace(/(?:-?site|inurl|allinurl|intitle|allintitle|filetype)\s*:\s*\S+/gi, '').replace(/[\r\n]/g, ' ');
  const route = ['flight', 'transfer', 'ground_transport', 'private_jet'].includes(category) && intent.origin ? `${clean(intent.origin).slice(0, 80)} to ${clean(intent.destination).slice(0, 80)}` : clean(intent.destination).slice(0, 100);
  const base = `${route} ${terms[category]}`.trim();
  const seen = new Set(base.toLowerCase().split(/\s+/));
  const boilerplate = new Set('i me my we us our want need would like please find show search looking for a an the in at on with and or hotel hotels room rooms rate rates price prices pricing published public per night accommodation booking online real available'.split(' '));
  const constraints = clean(intent.rawText).slice(0, 600).split(/\s+/).filter(word => {
    const value = word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (!value || seen.has(value) || boilerplate.has(value)) return false;
    seen.add(value); return true;
  }).slice(0, 14);
  return `${base}${constraints.length ? ` ${constraints.join(' ')}` : ''}`.slice(0, 500);
}

export interface WebTravelOptions extends AgentRunOptions { timeoutMs?: number; maxResults?: number; maxPages?: number; allowBrowserRead?: boolean }
export async function searchWebTravel(category: Category, intent: TripIntent, options: WebTravelOptions): Promise<AgentRunResult> {
  const began = performance.now();
  const done = (results: InventoryResult[], error?: AgentRunResult['error']): AgentRunResult => ({ category, results, ...(error ? { error } : {}), elapsedMs: Math.round(performance.now() - began), mode: 'live' });
  if (options.signal.aborted) return done([], { code: 'aborted', message: 'Public web search was cancelled.' });
  const requestedTime = Number.isFinite(options.timeoutMs) ? options.timeoutMs! : 25000;
  const timeout = Math.max(1, Math.min(30000, requestedTime));
  const controller = new AbortController(); const signal = AbortSignal.any([options.signal, controller.signal]);
  const timer = setTimeout(() => controller.abort(), timeout); const deadline = Date.now() + timeout;
  const remaining = () => Math.max(1, deadline - Date.now());
  const query = buildWebTravelQuery(category, intent);
  const maxResults = Math.max(1, Math.min(6, Math.trunc(options.maxResults ?? 6)));
  const maxPages = Math.max(0, Math.min(3, Math.trunc(options.maxPages ?? 2)));
  const budget = options.webBudget ?? { searches: 1, pages: maxPages, browserReads: 1 };
  const consume = (kind: keyof typeof budget): boolean => {
    if (!Number.isFinite(budget[kind]) || budget[kind] < 1) return false;
    budget[kind] -= 1; return true; // Synchronous reservation before dispatch across concurrent category tasks.
  };
  try {
    if (!consume('searches')) return done([], { code: 'web_request_budget', message: 'The public web lookup budget for this request has been used.' });
    const discovery = await searchPublicPages(query, { signal, limit: maxResults, timeoutMs: Math.min(8000, remaining()) });
    if (!discovery.ok) return done([], { code: discovery.code, message: discovery.message });
    if (signal.aborted) return done([], { code: 'aborted', message: 'Public web search was cancelled.' });
    // Snippet/path signals select pages to READ; they never supply a displayed price.
    const ranked = discovery.results.map((row, index) => ({ row, index, score: (/(?:€|£|US\$|\b(?:USD|EUR|GBP)\s*\d)/i.test(`${row.title} ${row.description}`) ? 2 : 0) + (/\/(?:rooms?|rates?|tickets?|accommodations?|offers?)(?:\/|$)/i.test(new URL(row.url).pathname) ? 3 : 0) })).sort((a, b) => b.score - a.score || a.index - b.index);
    const selected: typeof discovery.results = []; const domains = new Set<string>();
    for (const item of ranked) { const host = new URL(item.row.url).hostname; if (selected.length < maxPages && !domains.has(host)) { selected.push(item.row); domains.add(host); } }
    for (const item of ranked) if (selected.length < maxPages && !selected.includes(item.row)) selected.push(item.row);
    const ordered = [...selected, ...discovery.results.filter(row => !selected.includes(row))];
    const results: InventoryResult[] = []; let pageCount = 0; let browserUsed = false; const warnings: string[] = [];
    for (const row of ordered) {
      if (signal.aborted) break;
      const url = publicWebUrl(row.url); if (!url) continue;
      let observedProducts: ReturnType<typeof extractWebPrices> = []; let sourceUrl = url; let sourceTitle = row.title;
      let observedAt = new Date().toISOString(); let publicPageRead = false; let readState = 'Search discovery only; page price was not read.';
      if (pageCount < maxPages && remaining() > 1500 && consume('pages')) {
        pageCount += 1;
        const outcome = await scrapePublicPage(url, { signal, timeoutMs: Math.min(7000, remaining()) });
        if (outcome.ok) {
          publicPageRead = true;
          const page = outcome.page; observedProducts = extractWebPrices(page, category); sourceUrl = page.url; sourceTitle = page.title || row.title; observedAt = page.observedAt;
          readState = 'Public page read; no unambiguous product price was found.';
          if (!observedProducts.length && !browserUsed && options.allowBrowserRead !== false && page.scrapeId && remaining() > 7500 && consume('browserReads')) {
            browserUsed = true;
            const browser = await readPublicBrowserPage(page, { signal, timeoutMs: Math.min(5000, remaining() - 2000) });
            if (browser.ok) { observedProducts = extractWebPrices(browser.page, category); observedAt = browser.page.observedAt; }
            else { warnings.push(browser.code); readState = browser.message; }
          }
        } else { warnings.push(outcome.code); readState = outcome.message; }
      }
      if (signal.aborted) break;
      for (const observed of observedProducts.length ? observedProducts : [null]) {
      const result: InventoryResult = {
        requestId: options.requestId, category, supplierName: new URL(sourceUrl).hostname.replace(/^www\./, ''),
        supplierProductId: `WEB-${createHash('sha256').update(`${category}|${sourceUrl}|${observed?.title ?? sourceTitle}`).digest('hex').slice(0, 24)}`,
        title: observed?.title || sourceTitle || 'Public travel source',
        description: observed ? 'Price observed on a public page. Confirm dates, party size, availability and the final total with the supplier.' : row.description || readState,
        origin: intent.origin, destination: intent.destination, startDatetime: '', endDatetime: '', travelerCount: Math.max(0, Math.trunc(intent.travelerCount) || 0),
        priceAmount: observed?.evidence.amount ?? 0, currency: observed?.evidence.currency ?? '', priceBasis: observed?.evidence.basis ?? 'on request',
        availabilityStatus: 'on_request', cancellationTerms: 'Check the supplier page for the applicable terms.', rating: null, reviewCount: null,
        imageUrls: [], bookingUrl: sourceUrl, bookingActionType: 'redirect', isLiveData: true, sourceTimestamp: observedAt,
        ...(observed ? { priceEvidence: observed.evidence } : {}),
        detail: { sourceUrl, discoveryOnly: !observed, webObservedPrice: Boolean(observed), requestMatched: false,
          priceNote: observed ? 'Public advertised price; not a confirmed quote for your trip.' : readState,
          publicPageRead, supplierAvailabilityVerified: false },
      };
      results.push(result);
      if (results.length >= maxResults) break;
      }
      if (results.length >= maxResults) break;
    }
    if (options.signal.aborted) return done([], { code: 'aborted', message: 'Public web search was cancelled.' });
    if (signal.aborted && results.length) return done(results, { code: 'web_deadline_partial', message: 'The lookup time limit was reached. Completed public results are retained; remaining pages were not checked.' });
    if (!results.length) return done([], { code: 'web_no_results', message: 'No public travel sources could be read for this request. Try a clearer destination or route.' });
    const warning = warnings.includes('web_browser_cleanup_unconfirmed') ? 'web_browser_cleanup_unconfirmed' : warnings.find(v => /credits|auth|rate_limit/.test(v)) ?? (warnings.length && !results.some(r => r.priceEvidence) ? warnings[0] : undefined);
    return done(results, warning ? { code: warning, message: warning === 'web_browser_cleanup_unconfirmed' ? 'A public browser cleanup could not be confirmed. No further browser session was opened.' : 'Some public pages could not be read. Discovery links remain available; unverified prices are not shown.' } : undefined);
  } finally { clearTimeout(timer); }
}
