import type { AgentRunOptions, AgentRunResult, Category, TripIntent } from './contract';
import { supplierApisFor, type SupplierApiAdapter } from './supplier-api-registry';
import { searchWebTravel } from './web-travel-search';
import { hasQuotedPrice, validatedPriceEvidence } from './price-display';
import { explicitTravelerCount } from './intent';
import { publicWebUrl } from './firecrawl-page';

function dateMatches(value: unknown, date: string): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  return day === date && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;
}

type Search = (category: Category, intent: TripIntent, options: AgentRunOptions) => Promise<AgentRunResult>;

/** API-first, web second. Demo fixtures are deliberately absent from this path. */
export async function searchRealTravel(
  category: Category,
  intent: TripIntent,
  options: AgentRunOptions,
  dependencies: { apis?: readonly SupplierApiAdapter[]; web?: Search; apiTimeoutMs?: number } = {},
): Promise<AgentRunResult> {
  const started = Date.now();
  options.signal.throwIfAborted();
  for (const adapter of (dependencies.apis ?? supplierApisFor(category)).slice(0, 2)) {
    const controller = new AbortController();
    const signal = AbortSignal.any([options.signal, controller.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      const response = await Promise.race([
        adapter.search(intent, { ...options, signal, mode: 'live' }),
        new Promise<null>(resolve => {
          timer = setTimeout(() => { controller.abort(); resolve(null); }, dependencies.apiTimeoutMs ?? 4500);
        }),
        new Promise<never>((_resolve, reject) => {
          abort = () => reject(options.signal.reason ?? new Error('Search aborted'));
          options.signal.addEventListener('abort', abort, { once: true });
          if (options.signal.aborted) abort();
        }),
      ]);
      options.signal.throwIfAborted();
      // Adapter failures and a missing connection lead to public-web fallback.
      // Misconfigured fixture adapters cannot impersonate real inventory.
      if (response && response.mode === 'live' && !response.error && Array.isArray(response.results)
          && response.results.length > 0 && response.results.length <= 100
          && response.results.every(row => row && row.isLiveData && row.category === category
            && row.requestId === options.requestId
            && [row.title, row.supplierName, row.supplierProductId, row.bookingUrl].every(value => typeof value === 'string' && value.trim())
            && [row.description, row.origin, row.destination, row.cancellationTerms].every(value => typeof value === 'string')
            && Array.isArray(row.imageUrls) && row.imageUrls.length <= 20 && row.imageUrls.every(url => publicWebUrl(url))
            && typeof row.sourceTimestamp === 'string' && Number.isFinite(Date.parse(row.sourceTimestamp))
            && (row.rating === null || (Number.isFinite(row.rating) && row.rating >= 0))
            && (row.reviewCount === null || (Number.isInteger(row.reviewCount) && row.reviewCount >= 0))
            && ['deep_link', 'redirect', 'request_to_book', 'quote_request'].includes(row.bookingActionType)
            && ['available', 'limited', 'on_request', 'unavailable'].includes(row.availabilityStatus)
            && publicWebUrl(row.bookingUrl) && publicWebUrl(row.priceEvidence?.sourceUrl)
            && validatedPriceEvidence(row)?.kind === 'supplier_quote' && hasQuotedPrice(row)
            && intent.travelerCount > 0 && row.travelerCount === intent.travelerCount
            && /^\d{4}-\d{2}-\d{2}$/.test(intent.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(intent.endDate)
            && dateMatches(row.startDatetime, intent.startDate) && dateMatches(row.endDatetime, intent.endDate)
            && row.destination?.trim().toLowerCase() === intent.destination.trim().toLowerCase()
            && (!intent.origin || row.origin?.trim().toLowerCase() === intent.origin.trim().toLowerCase()))) {
        return { ...response, results: response.results.slice(0, 12), category, mode: 'live', elapsedMs: Date.now() - started };
      }
    } catch {
      options.signal.throwIfAborted();
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) options.signal.removeEventListener('abort', abort);
    }
  }
  options.signal.throwIfAborted();
  const result = await (dependencies.web ?? searchWebTravel)(category, intent, { ...options, mode: 'live' });
  options.signal.throwIfAborted();
  return { ...result, category, mode: 'live', elapsedMs: Date.now() - started };
}

/** Parser defaults are useful for the fixture demo, not evidence for web rates.
 * Keep the user's original words searchable; attach normalized dates/party only
 * when explicitly supplied. Web results remain unmatched published prices.
 */
export function publicSearchIntent(intent: TripIntent, userTexts: readonly string[]): TripIntent {
  const rawText = (userTexts.at(-1) ?? intent.rawText).slice(-1000);
  const dates: string[] = userTexts.join('. ').match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  const explicitDate = (date: string) => dates.includes(date) ? date : '';
  const party = userTexts.some(text => explicitTravelerCount(text) !== null);
  return { ...intent, rawText, startDate: explicitDate(intent.startDate), endDate: explicitDate(intent.endDate),
    travelerCount: party ? intent.travelerCount : 0 };
}
