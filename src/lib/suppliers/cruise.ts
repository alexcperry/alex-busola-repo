/**
 * Cruise specialist agent. Mock inventory only (spec 15.2).
 * Suppliers: Traveltek, Widgety.
 * Cabin stock is held by the line, so rows are request_to_book.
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

const CATEGORY = 'cruise' as const;
const SUPPLIERS = ['Traveltek', 'Widgety'];
const HANDOFF_BASE = `${appBaseUrl()}/handoff`;
const SNAPSHOT_TS = '2026-10-23T00:00:00.000Z';
const FALLBACK_DAY = '2026-11-02';
const DEFAULT_NIGHTS = 7;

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

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${dayOf(day)}T00:00:00.000Z`) + n * 86400000).toISOString().slice(0, 10);
}

function nightsBetween(start: string, end: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return DEFAULT_NIGHTS;
  const diff = Math.round(
    (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86400000,
  );
  return diff >= 2 ? Math.min(diff, 21) : DEFAULT_NIGHTS;
}

function wantsLuxury(intent: TripIntent, profile: TravelerProfile): boolean {
  return intent.luxury || profile.luxuryPreference === 'premium' || profile.luxuryPreference === 'ultra_luxury';
}

interface CruiseRow {
  readonly ship: string;
  readonly line: string;
  readonly supplier: string;
  readonly tier: Tier;
  readonly cabin: string;
  readonly deck: string;
  readonly perPersonPerNight: number;
  readonly ports: string;
  readonly dining: string;
  readonly drinksIncluded: boolean;
  readonly gratuitiesIncluded: boolean;
}

const POOL: readonly CruiseRow[] = [
  { ship: 'MSC Grandiosa', line: 'MSC Cruises', supplier: 'Traveltek', tier: 'value', cabin: 'Interior stateroom', deck: 'Deck 9', perPersonPerNight: 119, ports: 'Genoa, Naples, Palermo, Valletta, Barcelona', dining: 'Main dining room, buffet', drinksIncluded: false, gratuitiesIncluded: false },
  { ship: 'Costa Smeralda', line: 'Costa Cruises', supplier: 'Widgety', tier: 'value', cabin: 'Ocean-view stateroom', deck: 'Deck 6', perPersonPerNight: 142, ports: 'Savona, Marseille, Barcelona, Palma, Civitavecchia', dining: 'Main dining room, buffet', drinksIncluded: false, gratuitiesIncluded: false },
  { ship: 'Celebrity Beyond', line: 'Celebrity Cruises', supplier: 'Traveltek', tier: 'mid', cabin: 'Infinite veranda', deck: 'Deck 10', perPersonPerNight: 268, ports: 'Barcelona, Palma, Marseille, Florence, Rome', dining: 'Four complimentary restaurants', drinksIncluded: true, gratuitiesIncluded: true },
  { ship: 'Norwegian Epic', line: 'Norwegian Cruise Line', supplier: 'Widgety', tier: 'mid', cabin: 'Balcony stateroom', deck: 'Deck 11', perPersonPerNight: 231, ports: 'Civitavecchia, Livorno, Cannes, Palma, Naples', dining: 'Freestyle dining, speciality extra', drinksIncluded: true, gratuitiesIncluded: false },
  { ship: 'Silver Moon', line: 'Silversea', supplier: 'Traveltek', tier: 'premium', cabin: 'Veranda suite, butler service', deck: 'Deck 7', perPersonPerNight: 695, ports: 'Athens, Mykonos, Kusadasi, Rhodes, Santorini', dining: 'All restaurants included, in-suite dining', drinksIncluded: true, gratuitiesIncluded: true },
  { ship: 'Seabourn Ovation', line: 'Seabourn', supplier: 'Widgety', tier: 'premium', cabin: 'Penthouse spa suite', deck: 'Deck 9', perPersonPerNight: 812, ports: 'Venice, Dubrovnik, Kotor, Corfu, Valletta', dining: 'All restaurants included, caviar service', drinksIncluded: true, gratuitiesIncluded: true },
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
    budgetFitNote: 'Mock fare trimmed to the stated budget ceiling so one in-budget option exists',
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
    return done({ results: [], error: { code: 'aborted', message: 'Cruise search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No Traveltek or Widgety supplier contract or credential exists in this sandbox, so live cruise inventory cannot be fetched and is never fabricated.',
      },
    });
  }

  const region = intent.destination.trim() || 'Western Mediterranean';
  const nights = nightsBetween(intent.startDate, intent.endDate);
  const embarkDay = dayOf(intent.startDate);
  const disembarkDay = addDays(embarkDay, nights);
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const cabins = Math.ceil(travelers / 2);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'USD';
  const base = `${CATEGORY}|${region}|${embarkDay}|${disembarkDay}|${travelers}`;

  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['mid', 'value', 'premium'];
  const ranked = [...POOL].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const count = 4 + (hash(`${base}|count`) % 2);
  const offset = luxury ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${row.supplier}|${row.ship}`;
    const perPerson = Math.round(row.perPersonPerNight * nights * (0.94 + unit(`${seed}|fare`) * 0.16));
    const portCount = row.ports.split(',').length;
    const availRoll = hash(`${seed}|avail`) % 10;
    const status: AvailabilityStatus = availRoll < 5 ? 'available' : 'limited';
    const departPort = row.ports.split(',')[0].trim();
    const productId = `CRS-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: row.supplier,
      supplierProductId: productId,
      title: `${row.line} ${row.ship}, ${nights}-night ${region}`,
      description: `${row.cabin} on ${row.deck}. ${portCount} ports: ${row.ports}. ${row.dining}. Fare shown for ${travelers} traveller${travelers > 1 ? 's' : ''} in ${cabins} cabin${cabins > 1 ? 's' : ''}, double occupancy.`,
      origin: departPort,
      destination: region,
      startDatetime: `${embarkDay}T16:00:00.000Z`,
      endDatetime: `${disembarkDay}T08:00:00.000Z`,
      travelerCount: travelers,
      priceAmount: perPerson * travelers,
      currency,
      priceBasis: 'total',
      availabilityStatus: status,
      cancellationTerms:
        row.tier === 'premium'
          ? 'Deposit refundable to 120 days. 50 percent penalty inside 90 days, full fare inside 60 days.'
          : 'Deposit refundable to 90 days. 25 percent penalty inside 60 days, full fare inside 30 days.',
      rating: Math.round((3.9 + (hash(`${seed}|rat`) % 11) / 10) * 10) / 10,
      reviewCount: spread(`${seed}|rev`, 240, 9800),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(row.supplier)}/${productId}`,
      bookingActionType: 'request_to_book',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        cruiseLine: row.line,
        ship: row.ship,
        nights,
        departurePort: departPort,
        portsOfCall: row.ports,
        portCount,
        cabinCategory: row.cabin,
        deck: row.deck,
        cabinsHeld: cabins,
        occupancy: 'double',
        perPersonFare: perPerson,
        dining: row.dining,
        drinksPackageIncluded: row.drinksIncluded,
        gratuitiesIncluded: row.gratuitiesIncluded,
        portTaxesIncluded: false,
        fareTier: row.tier,
        ratingScale: '0-5',
      },
    };
  });

  fitBudget(results, intent.budget);
  return done({ results });
}

export const cruiseAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Cruise agent',
  supplierNames: [...SUPPLIERS],
  search,
};
