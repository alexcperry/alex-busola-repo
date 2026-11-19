/**
 * Helicopter specialist agent. Mock inventory only (spec 15.2).
 * Supplier: Get Heli.
 * Rotor charters are quoted by the operator, so rows are on_request
 * plus quote_request.
 */
import type {
  AgentRunOptions,
  AgentRunResult,
  InventoryResult,
  SpecialistAgent,
  TravelerProfile,
  TripIntent,
} from '@/lib/contract';
import { appBaseUrl } from '../app-url';

const CATEGORY = 'helicopter' as const;
const SUPPLIER = 'Get Heli';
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

interface HeliRow {
  readonly aircraft: string;
  readonly tier: Tier;
  readonly seats: number;
  readonly flightMinutes: number;
  readonly hourlyRate: number;
  readonly operator: string;
  readonly departurePad: string;
  readonly arrivalPad: string;
  readonly twinEngine: boolean;
  readonly bagsPerSeat: number;
}

const POOL: readonly HeliRow[] = [
  { aircraft: 'Airbus H125', tier: 'value', seats: 5, flightMinutes: 18, hourlyRate: 2350, operator: 'Coastline Rotor', departurePad: 'City heliport', arrivalPad: 'Airport apron pad', twinEngine: false, bagsPerSeat: 1 },
  { aircraft: 'Airbus H130', tier: 'mid', seats: 6, flightMinutes: 22, hourlyRate: 2900, operator: 'Skyline Helicopters', departurePad: 'Downtown pad', arrivalPad: 'Resort pad', twinEngine: false, bagsPerSeat: 1 },
  { aircraft: 'Bell 429', tier: 'mid', seats: 7, flightMinutes: 25, hourlyRate: 3800, operator: 'Meridian Rotorwing', departurePad: 'City heliport', arrivalPad: 'Marina pad', twinEngine: true, bagsPerSeat: 2 },
  { aircraft: 'Leonardo AW109 GrandNew', tier: 'premium', seats: 6, flightMinutes: 20, hourlyRate: 4600, operator: 'Crestline Rotor', departurePad: 'Private terminal pad', arrivalPad: 'Hotel rooftop pad', twinEngine: true, bagsPerSeat: 2 },
  { aircraft: 'Airbus H145', tier: 'premium', seats: 8, flightMinutes: 28, hourlyRate: 5400, operator: 'Vantage Rotor Group', departurePad: 'Private terminal pad', arrivalPad: 'Estate pad', twinEngine: true, bagsPerSeat: 2 },
];

async function search(intent: TripIntent, options: AgentRunOptions): Promise<AgentRunResult> {
  const t0 = performance.now();
  const done = (partial: Omit<AgentRunResult, 'category' | 'elapsedMs' | 'mode'>): AgentRunResult => ({
    category: CATEGORY,
    mode: options.mode,
    elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
    ...partial,
  });

  if (options.signal.aborted) {
    return done({ results: [], error: { code: 'aborted', message: 'Helicopter search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No Get Heli operator contract or credential exists in this sandbox, so live rotor availability cannot be fetched and is never fabricated.',
      },
    });
  }

  const origin = intent.origin.trim() || 'Nice';
  const destination = intent.destination.trim() || 'Monaco';
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const day = dayOf(intent.startDate);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'EUR';
  const base = `${CATEGORY}|${origin}|${destination}|${day}|${travelers}`;

  const sized = POOL.filter((r) => r.seats >= travelers);
  const candidates = sized.length >= 3 ? sized : POOL;
  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['value', 'mid', 'premium'];
  const ranked = [...candidates].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const count = 3 + (hash(`${base}|count`) % 2);
  const offset = luxury ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${SUPPLIER}|${row.aircraft}`;
    const flightMinutes = row.flightMinutes + spread(`${seed}|dur`, -4, 9);
    // Operators bill a minimum of one rotor hour even on a short hop.
    const billableMinutes = Math.max(60, flightMinutes + 15);
    const landingFee = spread(`${seed}|fee`, 180, 620);
    const estimate = Math.round((row.hourlyRate * billableMinutes) / 60 + landingFee);
    const depart = `${day}T${String(spread(`${seed}|hour`, 8, 18)).padStart(2, '0')}:15:00.000Z`;
    const arrive = plusMinutes(depart, flightMinutes);
    const productId = `HEL-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: SUPPLIER,
      supplierProductId: productId,
      title: `${row.aircraft} transfer, ${origin} to ${destination}`,
      description: `${row.twinEngine ? 'Twin-engine' : 'Single-engine'} charter with ${row.operator}, up to ${row.seats} seats, about ${flightMinutes} minutes ${row.departurePad} to ${row.arrivalPad}. Whole-aircraft estimate pending operator confirmation.`,
      origin,
      destination,
      startDatetime: depart,
      endDatetime: arrive,
      travelerCount: travelers,
      priceAmount: estimate,
      currency,
      priceBasis: 'estimate',
      availabilityStatus: 'on_request',
      cancellationTerms:
        'Free cancellation to 24 hours before the slot. Inside 24 hours, 50 percent of the flight fee. Weather cancellation by the operator is fully refunded.',
      rating: Math.round((4.4 + (hash(`${seed}|rat`) % 6) / 10) * 10) / 10,
      reviewCount: spread(`${seed}|rev`, 8, 240),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(SUPPLIER)}/${productId}`,
      bookingActionType: 'quote_request',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        aircraftType: row.aircraft,
        operator: row.operator,
        seats: row.seats,
        passengersRequested: travelers,
        twinEngine: row.twinEngine,
        flightMinutes,
        billableMinutes,
        hourlyRate: row.hourlyRate,
        landingFee,
        departurePad: `${row.departurePad}, ${origin}`,
        arrivalPad: `${row.arrivalPad}, ${destination}`,
        bagsPerSeat: row.bagsPerSeat,
        baggageNote: 'Soft bags only, weight declared per passenger before the slot',
        weatherMinimumsApply: true,
        charterBasis: 'whole aircraft',
        quoteNote: 'Final price is set by the operator once the quote returns',
        charterTier: row.tier,
        ratingScale: '0-5',
      },
    };
  });

  return done({ results });
}

export const helicopterAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Helicopter agent',
  supplierNames: [...SUPPLIERS],
  search,
};
