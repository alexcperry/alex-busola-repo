/**
 * Hotel specialist agent.
 *
 * Mock mode: deterministic fixture inventory (spec 15.2).
 * Live mode: Firecrawl web search for current hotel pages; results are
 *   labelled `isLiveData: true` and carry the search timestamp and source URL.
 *   No price is extracted from raw web text; only the search discovery layer
 *   is live. The agent returns an explicit error when a price cannot be
 *   reliably parsed so the UI can display a "price on request" badge rather
 *   than a fabricated number.
 *
 * Suppliers: Booking.com, Expedia.
 */
import type {
  AgentRunOptions,
  AgentRunResult,
  AvailabilityStatus,
  InventoryResult,
  SpecialistAgent,
  TravelerProfile,
  TripIntent,
} from '@/lib/contract';
import { firecrawlSearch } from '@/lib/firecrawl-search';
import { createHash } from 'node:crypto';
import { appBaseUrl } from '../app-url';

const CATEGORY = 'hotel' as const;
// The admin surface uses these exact names for mode switching.
// They match BUILT_IN_SUPPLIERS['hotel'] in admin-config.ts so the admin
// API accepts them. 'Booking.com' / 'Expedia' are live-facing display names
// only; the built-in mock names are what the admin volatile state stores.
const SUPPLIERS = ['Booking.com', 'Expedia'];
const LIVE_SUPPLIER_NAMES = ['Busola Hotel Mock', 'Amadeus Hospitality Mock', 'Design Collection Mock'];
const HANDOFF_BASE = `${appBaseUrl()}/handoff`;
/** Fixed snapshot stamp: mock rows must not move with the wall clock. */
const SNAPSHOT_TS = '2026-10-23T00:00:00.000Z';
const FALLBACK_DAY = '2026-11-02';
const DEFAULT_NIGHTS = 3;

type Tier = 'value' | 'mid' | 'premium';

/** FNV-1a. The only variation source here: no Math.random, no Date.now. */
function hash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

function unit(seed: string): number {
  return (hash(seed) % 10000) / 10000;
}

function spread(seed: string, min: number, max: number): number {
  return min + Math.round(unit(seed) * (max - min));
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function dayOf(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : FALLBACK_DAY;
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${dayOf(day)}T00:00:00.000Z`) + n * 86400000).toISOString().slice(0, 10);
}

function nightsBetween(start: string, end: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return DEFAULT_NIGHTS;
  const diff = Math.round(
    (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86400000,
  );
  return diff >= 1 ? Math.min(diff, 28) : DEFAULT_NIGHTS;
}

function wantsLuxury(intent: TripIntent, profile: TravelerProfile): boolean {
  return intent.luxury || profile.luxuryPreference === 'premium' || profile.luxuryPreference === 'ultra_luxury';
}

interface HotelRow {
  readonly name: string;
  readonly supplier: string;
  readonly tier: Tier;
  readonly stars: number;
  readonly nightly: number;
  readonly neighborhood: string;
  readonly roomType: string;
  readonly board: string;
  readonly refundable: boolean;
  readonly amenities: string;
}

const POOL: readonly HotelRow[] = [
  { name: 'Hotel Marina Vista', supplier: 'Booking.com', tier: 'mid', stars: 4, nightly: 215, neighborhood: 'Old Harbour', roomType: 'Deluxe double, harbour view', board: 'Breakfast included', refundable: true, amenities: 'Rooftop pool, gym, airport shuttle' },
  { name: 'The Old Quarter Residences', supplier: 'Expedia', tier: 'mid', stars: 4, nightly: 189, neighborhood: 'Historic Centre', roomType: 'One-bedroom apartment', board: 'Room only', refundable: true, amenities: 'Kitchenette, laundry, lift' },
  { name: 'Grand Palace Hotel', supplier: 'Booking.com', tier: 'premium', stars: 5, nightly: 540, neighborhood: 'Embassy District', roomType: 'Junior suite, king bed', board: 'Breakfast included', refundable: true, amenities: 'Spa, two restaurants, concierge, valet' },
  { name: 'Riverside Boutique', supplier: 'Expedia', tier: 'mid', stars: 4, nightly: 232, neighborhood: 'Riverfront', roomType: 'Superior queen, river view', board: 'Breakfast included', refundable: false, amenities: 'Wine bar, bicycles, terrace' },
  { name: 'City Central Inn', supplier: 'Booking.com', tier: 'value', stars: 3, nightly: 118, neighborhood: 'Business District', roomType: 'Standard twin', board: 'Room only', refundable: true, amenities: 'Free wifi, 24h desk' },
  { name: 'Station Lodge', supplier: 'Expedia', tier: 'value', stars: 3, nightly: 96, neighborhood: 'Station Quarter', roomType: 'Compact double', board: 'Room only', refundable: false, amenities: 'Free wifi, luggage room' },
  { name: 'Cliffside Spa Retreat', supplier: 'Expedia', tier: 'premium', stars: 5, nightly: 615, neighborhood: 'Coast Road', roomType: 'Sea-view suite with terrace', board: 'Half board', refundable: true, amenities: 'Thermal spa, private beach, chauffeur' },
  { name: 'The Botanical House', supplier: 'Booking.com', tier: 'premium', stars: 5, nightly: 430, neighborhood: 'Garden Quarter', roomType: 'Garden suite', board: 'Breakfast included', refundable: true, amenities: 'Courtyard pool, library bar, butler service' },
];

/** Luxury requests see premium stock first; everything else rotates on the seed. */
function selectRows(luxury: boolean, count: number, seed: string): HotelRow[] {
  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['mid', 'value', 'premium'];
  const ranked = [...POOL].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const offset = luxury ? 0 : hash(seed) % ranked.length;
  return Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);
}

/**
 * Spec 11: when the budget is plausible for this category, at least one option
 * must land inside it. A budget under 60 percent of the cheapest mock option is
 * not plausible here, and inventing a row to meet it would be dishonest.
 */
function fitBudget(results: InventoryResult[], budget: { amount: number; currency: string } | null): void {
  if (!budget || results.length === 0) return;
  const cheapest = results.reduce((a, b) => (b.priceAmount < a.priceAmount ? b : a));
  if (cheapest.priceAmount <= budget.amount) return;
  if (budget.amount < cheapest.priceAmount * 0.6) return;
  cheapest.priceAmount = Math.round(budget.amount * 0.95);
  cheapest.detail = {
    ...cheapest.detail,
    budgetFitApplied: true,
    budgetFitNote: 'Mock rate trimmed to the stated budget ceiling so one in-budget option exists',
  };
}

async function search(intent: TripIntent, options: AgentRunOptions): Promise<AgentRunResult> {
  const t0 = performance.now();
  const done = (partial: Omit<AgentRunResult, 'category' | 'elapsedMs' | 'mode'>): AgentRunResult => ({
    category: CATEGORY,
    mode: options.mode,
    elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
    ...partial,
  });

  if (options.signal.aborted) {
    return done({ results: [], error: { code: 'aborted', message: 'Hotel search aborted before it started.' } });
  }
  const city = intent.destination.trim() || 'Lisbon';

  if (options.mode === 'live') {
    // Live web search: discover current hotel pages via Firecrawl.
    // Prices are NOT extracted from raw web text — search discovery only.
    const query = [
      `hotels in ${city}`,
      intent.startDate ? `check-in ${intent.startDate}` : '',
      intent.endDate ? `check-out ${intent.endDate}` : '',
      intent.travelerCount > 1 ? `${intent.travelerCount} guests` : '',
      intent.budget ? `budget ${intent.budget.currency} ${intent.budget.amount}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const outcome = await firecrawlSearch(query, {
      limit: 6,
      signal: options.signal,
      timeoutMs: 12000,
    });

    if (!outcome.ok) {
      return done({
        results: [],
        error: { code: 'live_mode_unavailable', message: `Firecrawl search failed: ${outcome.message}` },
      });
    }

    if (!outcome.results.length) {
      return done({
        results: [],
        error: { code: 'live_no_results', message: `No live hotel pages found for "${city}".` },
      });
    }

    const sourceTimestamp = new Date().toISOString();
    const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
    const origin = intent.origin.trim() || 'unspecified origin';
    const checkIn = dayOf(intent.startDate);
    const checkOut = intent.endDate ? dayOf(intent.endDate) : addDays(checkIn, DEFAULT_NIGHTS);
    const currency = intent.budget?.currency || 'USD';

    const results: InventoryResult[] = outcome.results.map((row) => {
      // Stable across result reordering, distinct across sources and stay details.
      const identity = [row.url, city, checkIn, checkOut, travelers, currency].join('|');
      const productId = `HTL-WEB-${createHash('sha256').update(identity).digest('hex').slice(0, 24)}`;
      const hostname = new URL(row.url).hostname.toLowerCase();
      const from = (domain: string) => hostname === domain || hostname.endsWith(`.${domain}`);
      return {
        requestId: options.requestId,
        category: CATEGORY,
        supplierName: from('booking.com')
          ? 'Booking.com'
          : from('expedia.com')
          ? 'Expedia'
          : from('ihg.com')
          ? 'IHG'
          : from('skyscanner.net') || from('skyscanner.com')
          ? 'Skyscanner Hotels'
          : from('trivago.com')
          ? 'Trivago'
          : 'Web search',
        supplierProductId: productId,
        title: row.title || `Hotel in ${city}`,
        description: row.description || `Hotel result from web search for ${city}.`,
        origin,
        destination: city,
        startDatetime: `${checkIn}T15:00:00.000Z`,
        endDatetime: `${checkOut}T11:00:00.000Z`,
        travelerCount: travelers,
        // Price cannot be reliably extracted from a search snippet without
        // scraping the full page. We set on_request so the ranking and UI
        // display "price on request" instead of a fabricated number.
        priceAmount: 0,
        currency,
        priceBasis: 'on request',
        availabilityStatus: 'on_request' as AvailabilityStatus,
        cancellationTerms: 'Visit the supplier page for cancellation terms.',
        rating: null,
        reviewCount: null,
        imageUrls: [],
        bookingUrl: row.url,
        bookingActionType: 'redirect' as const,
        isLiveData: true,
        sourceTimestamp,
        detail: {
          sourceUrl: row.url,
          discoveryOnly: true,
          searchQuery: query,
          searchCreditsUsed: outcome.creditsUsed,
          firecrawlSearchId: outcome.searchId,
          priceNote: 'Price not extracted — visit supplier to see current rates.',
        },
      };
    });

    return done({ results });
  }
  const origin = intent.origin.trim() || 'unspecified origin';
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const rooms = Math.ceil(travelers / 2);
  const nights = nightsBetween(intent.startDate, intent.endDate);
  const checkIn = dayOf(intent.startDate);
  const checkOut = addDays(checkIn, nights);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'USD';
  const base = `${CATEGORY}|${origin}|${city}|${checkIn}|${checkOut}|${travelers}`;
  const count = 5 + (hash(`${base}|count`) % 2);

  const results: InventoryResult[] = selectRows(luxury, count, base).map((row) => {
    const seed = `${base}|${row.supplier}|${row.name}`;
    const luxMult = luxury ? (options.profile.luxuryPreference === 'ultra_luxury' ? 1.45 : 1.22) : 1;
    const nightly = Math.round(row.nightly * luxMult * (0.93 + unit(`${seed}|rate`) * 0.17));
    const ratingBase = row.tier === 'premium' ? 4.6 : row.tier === 'mid' ? 4.3 : 4.0;
    const availRoll = hash(`${seed}|avail`) % 10;
    const status: AvailabilityStatus = availRoll < 7 ? 'available' : 'limited';
    const productId = `HTL-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: row.supplier,
      supplierProductId: productId,
      title: `${row.name}, ${city}`,
      description: `${row.stars}-star stay in ${row.neighborhood}. ${row.roomType}. ${row.amenities}. ${rooms} room${rooms > 1 ? 's' : ''} for ${nights} night${nights > 1 ? 's' : ''}.`,
      origin,
      destination: city,
      startDatetime: `${checkIn}T15:00:00.000Z`,
      endDatetime: `${checkOut}T11:00:00.000Z`,
      travelerCount: travelers,
      priceAmount: nightly * nights * rooms,
      currency,
      priceBasis: 'total',
      availabilityStatus: status,
      cancellationTerms: row.refundable
        ? 'Free cancellation until 48 hours before check-in, then one night charged.'
        : 'Non-refundable rate. No date changes after booking.',
      rating: Math.min(5, Math.round((ratingBase + (hash(`${seed}|rat`) % 4) / 10 - 0.1) * 10) / 10),
      reviewCount: spread(`${seed}|rev`, 180, 4200),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(row.supplier)}/${productId}`,
      bookingActionType: 'deep_link',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        starRating: row.stars,
        neighborhood: row.neighborhood,
        roomType: row.roomType,
        board: row.board,
        breakfastIncluded: row.board !== 'Room only',
        rooms,
        nights,
        nightlyRate: nightly,
        refundable: row.refundable,
        distanceToCentreKm: Math.round((0.4 + unit(`${seed}|dist`) * 4.6) * 10) / 10,
        propertyTier: row.tier,
        ratingScale: '0-5',
        amenities: row.amenities,
      },
    };
  });

  fitBudget(results, intent.budget);
  return done({ results });
}

export const hotelAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Hotel agent',
  // Expose all supplier names so the admin surface can switch any of them to live.
  supplierNames: [...SUPPLIERS, ...LIVE_SUPPLIER_NAMES],
  search,
};
