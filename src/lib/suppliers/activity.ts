/**
 * Activity and experience specialist agent. Mock inventory only (spec 15.2).
 * Supplier: GetYourGuide.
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
import { appBaseUrl } from '../app-url';

const CATEGORY = 'activity' as const;
const SUPPLIER = 'GetYourGuide';
const SUPPLIERS = [SUPPLIER];
const HANDOFF_BASE = `${appBaseUrl()}/handoff`;
const SNAPSHOT_TS = '2026-10-23T00:00:00.000Z';
const FALLBACK_DAY = '2026-11-02';

type Tier = 'value' | 'mid' | 'premium';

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

function plusMinutes(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60000).toISOString();
}

function wantsLuxury(intent: TripIntent, profile: TravelerProfile): boolean {
  return intent.luxury || profile.luxuryPreference === 'premium' || profile.luxuryPreference === 'ultra_luxury';
}

interface ActivityRow {
  readonly name: string;
  readonly tier: Tier;
  readonly durationHours: number;
  readonly pricePerPerson: number;
  readonly inclusions: string;
  readonly languages: string;
  readonly groupSizeMax: number;
  readonly startHour: number;
  readonly meetingPoint: string;
  readonly instant: boolean;
  readonly accessible: boolean;
  readonly tags: readonly string[];
}

const POOL: readonly ActivityRow[] = [
  { name: 'Old town walking tour with local historian', tier: 'value', durationHours: 2.5, pricePerPerson: 29, inclusions: 'Licensed guide, headsets, pastry stop', languages: 'English, Spanish, German', groupSizeMax: 18, startHour: 10, meetingPoint: 'Cathedral square fountain', instant: true, accessible: true, tags: ['history', 'culture', 'walking'] },
  { name: 'Market visit and cooking class', tier: 'mid', durationHours: 4, pricePerPerson: 95, inclusions: 'Market tour, all ingredients, three-course lunch, wine', languages: 'English, Spanish', groupSizeMax: 12, startHour: 9, meetingPoint: 'Mercado central, side entrance', instant: true, accessible: false, tags: ['food', 'cooking', 'wine', 'culture'] },
  { name: 'Sunset catamaran cruise with tapas', tier: 'mid', durationHours: 3, pricePerPerson: 72, inclusions: 'Skipper and crew, tapas platter, open bar, snorkel gear', languages: 'English, Spanish, French', groupSizeMax: 30, startHour: 18, meetingPoint: 'Marina pier 4', instant: true, accessible: false, tags: ['sailing', 'sea', 'sunset', 'food'] },
  { name: 'Skip-the-line museum entry with art guide', tier: 'value', durationHours: 2, pricePerPerson: 46, inclusions: 'Timed entry ticket, art historian guide, audio headsets', languages: 'English, Spanish, Italian', groupSizeMax: 20, startHour: 11, meetingPoint: 'Museum west gate', instant: true, accessible: true, tags: ['art', 'museum', 'culture', 'history'] },
  { name: 'E-bike coastal ride with picnic', tier: 'mid', durationHours: 5, pricePerPerson: 88, inclusions: 'E-bike, helmet, guide, picnic lunch, support van', languages: 'English, Spanish', groupSizeMax: 10, startHour: 9, meetingPoint: 'Seafront bike depot', instant: false, accessible: false, tags: ['cycling', 'outdoors', 'nature', 'active'] },
  { name: 'Private vineyard day with estate lunch', tier: 'premium', durationHours: 8, pricePerPerson: 310, inclusions: 'Private driver, three estate tastings, sommelier, seated lunch', languages: 'English, Spanish', groupSizeMax: 6, startHour: 9, meetingPoint: 'Hotel lobby pickup', instant: false, accessible: true, tags: ['wine', 'food', 'private', 'luxury'] },
  { name: 'Helicopter coastline flight and chef dinner', tier: 'premium', durationHours: 6, pricePerPerson: 585, inclusions: 'Rotor flight, chauffeur, tasting menu with pairings', languages: 'English', groupSizeMax: 4, startHour: 16, meetingPoint: 'Private terminal reception', instant: false, accessible: false, tags: ['luxury', 'private', 'scenic', 'food'] },
  { name: 'Guided sea kayak and cave swim', tier: 'value', durationHours: 3.5, pricePerPerson: 54, inclusions: 'Kayak, dry bag, guide, fruit and water', languages: 'English, Spanish', groupSizeMax: 14, startHour: 8, meetingPoint: 'Cala beach kiosk', instant: true, accessible: false, tags: ['outdoors', 'active', 'sea', 'nature'] },
];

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
    budgetFitNote: 'Mock price trimmed to the stated budget ceiling so one in-budget option exists',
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
    return done({ results: [], error: { code: 'aborted', message: 'Activity search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No GetYourGuide supplier contract or credential exists in this sandbox, so live activity availability cannot be fetched and is never fabricated.',
      },
    });
  }

  const city = intent.destination.trim() || 'Lisbon';
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const day = dayOf(intent.startDate);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'EUR';
  const base = `${CATEGORY}|${city}|${day}|${travelers}`;

  // Stated interests outrank tier; profile interests count a little less.
  const wanted = new Set(
    [...intent.interests, ...options.profile.interests].map((i) => i.trim().toLowerCase()).filter((i) => i !== ''),
  );
  const strongWanted = new Set(intent.interests.map((i) => i.trim().toLowerCase()).filter((i) => i !== ''));
  const matchScore = (row: ActivityRow): number =>
    row.tags.reduce((n, tag) => n + (strongWanted.has(tag) ? 2 : wanted.has(tag) ? 1 : 0), 0);
  // Tier weight is large enough to change the shortlist, not only its order,
  // so a luxury request genuinely drops value stock for premium stock.
  const tierWeight: Record<Tier, number> = luxury
    ? { premium: 6, mid: 2, value: 0 }
    : { premium: 0, mid: 3, value: 2 };
  const rank = (row: ActivityRow): number => matchScore(row) + tierWeight[row.tier];
  const sized = POOL.filter((r) => r.groupSizeMax >= travelers);
  const candidates = sized.length >= 3 ? sized : POOL;
  const ranked = [...candidates].sort((a, b) => rank(b) - rank(a));
  const count = 5 + (hash(`${base}|count`) % 2);
  // Rotate only when nothing is pinned by interest or luxury, so honoured
  // filters are never rotated out of the shortlist.
  const offset = luxury || wanted.size > 0 ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${SUPPLIER}|${row.name}`;
    const perPerson = Math.round(row.pricePerPerson * (0.95 + unit(`${seed}|price`) * 0.14));
    const minutes = Math.round(row.durationHours * 60);
    const start = `${day}T${String(row.startHour).padStart(2, '0')}:${hash(`${seed}|min`) % 2 === 0 ? '00' : '30'}:00.000Z`;
    const availRoll = hash(`${seed}|avail`) % 10;
    const status: AvailabilityStatus = availRoll < 7 ? 'available' : 'limited';
    const freeCancelHours = row.tier === 'premium' ? 72 : 24;
    const productId = `ACT-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: SUPPLIER,
      supplierProductId: productId,
      title: `${row.name}, ${city}`,
      description: `${row.durationHours} hour experience, maximum ${row.groupSizeMax} guests. Includes ${row.inclusions.toLowerCase()}. Meets at ${row.meetingPoint}. Price shown for ${travelers} traveller${travelers > 1 ? 's' : ''}.`,
      origin: city,
      destination: city,
      startDatetime: start,
      endDatetime: plusMinutes(start, minutes),
      travelerCount: travelers,
      priceAmount: perPerson * travelers,
      currency,
      priceBasis: 'total',
      availabilityStatus: status,
      cancellationTerms: `Free cancellation up to ${freeCancelHours} hours before the start time. No refund after that.`,
      rating: Math.round((4.2 + (hash(`${seed}|rat`) % 8) / 10) * 10) / 10,
      reviewCount: spread(`${seed}|rev`, 40, 6800),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(SUPPLIER)}/${productId}`,
      bookingActionType: 'deep_link',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        durationHours: row.durationHours,
        durationMinutes: minutes,
        inclusions: row.inclusions,
        languages: row.languages,
        groupSizeMax: row.groupSizeMax,
        meetingPoint: row.meetingPoint,
        startTime: `${String(row.startHour).padStart(2, '0')}:00 local`,
        instantConfirmation: row.instant,
        freeCancellationHours: freeCancelHours,
        mobileTicket: true,
        wheelchairAccessible: row.accessible,
        pricePerPerson: perPerson,
        interestTags: row.tags.join(', '),
        interestMatches: matchScore(row),
        experienceTier: row.tier,
        ratingScale: '0-5',
      },
    };
  });

  fitBudget(results, intent.budget);
  return done({ results });
}

export const activityAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Activity agent',
  supplierNames: [...SUPPLIERS],
  search,
};
