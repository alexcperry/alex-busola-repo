/**
 * Private jet specialist agent. Mock inventory only (spec 15.2).
 * Suppliers: Jettly, Avinode.
 * Charter pricing is always an operator quote, so every row is
 * on_request plus quote_request and the price basis is an estimate.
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

const CATEGORY = 'private_jet' as const;
const SUPPLIERS = ['Jettly', 'Avinode'];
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

interface JetRow {
  readonly aircraft: string;
  readonly aircraftCategory: string;
  readonly supplier: string;
  readonly tier: Tier;
  readonly maxPassengers: number;
  readonly hourlyRate: number;
  readonly operator: string;
  readonly certificate: string;
  readonly attendant: boolean;
  readonly bags: number;
  readonly wifi: boolean;
  readonly refurbished: number;
  readonly rated: boolean;
}

const POOL: readonly JetRow[] = [
  { aircraft: 'Cessna Citation CJ3+', aircraftCategory: 'Light jet', supplier: 'Jettly', tier: 'value', maxPassengers: 7, hourlyRate: 3900, operator: 'Northpoint Aviation', certificate: 'FAA Part 135', attendant: false, bags: 5, wifi: false, refurbished: 2022, rated: true },
  { aircraft: 'Embraer Phenom 300E', aircraftCategory: 'Light jet', supplier: 'Avinode', tier: 'value', maxPassengers: 8, hourlyRate: 4400, operator: 'Harbour Jet Partners', certificate: 'FAA Part 135', attendant: false, bags: 6, wifi: true, refurbished: 2023, rated: false },
  { aircraft: 'Bombardier Challenger 350', aircraftCategory: 'Super-midsize jet', supplier: 'Jettly', tier: 'mid', maxPassengers: 9, hourlyRate: 7600, operator: 'Meridian Charter Group', certificate: 'FAA Part 135', attendant: true, bags: 8, wifi: true, refurbished: 2021, rated: true },
  { aircraft: 'Cessna Citation Latitude', aircraftCategory: 'Midsize jet', supplier: 'Avinode', tier: 'mid', maxPassengers: 9, hourlyRate: 6300, operator: 'Atlas Wing Aviation', certificate: 'EASA AOC', attendant: true, bags: 7, wifi: true, refurbished: 2020, rated: false },
  { aircraft: 'Gulfstream G550', aircraftCategory: 'Heavy jet', supplier: 'Jettly', tier: 'premium', maxPassengers: 14, hourlyRate: 12800, operator: 'Crestline Global Jets', certificate: 'FAA Part 135', attendant: true, bags: 12, wifi: true, refurbished: 2022, rated: true },
  { aircraft: 'Bombardier Global 6000', aircraftCategory: 'Ultra-long-range jet', supplier: 'Avinode', tier: 'premium', maxPassengers: 13, hourlyRate: 14500, operator: 'Vantage Air Charter', certificate: 'EASA AOC', attendant: true, bags: 12, wifi: true, refurbished: 2023, rated: false },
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
    return done({ results: [], error: { code: 'aborted', message: 'Private jet search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No Jettly or Avinode operator contract or credential exists in this sandbox, so live charter quotes cannot be requested and are never fabricated.',
      },
    });
  }

  const origin = intent.origin.trim() || 'Boston (KBED)';
  const destination = intent.destination.trim() || 'Nice (LFMN)';
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const outDay = dayOf(intent.startDate);
  const backDay = /^\d{4}-\d{2}-\d{2}$/.test(intent.endDate) && intent.endDate > outDay ? intent.endDate : '';
  const legs = backDay === '' ? 1 : 2;
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'USD';
  const base = `${CATEGORY}|${origin}|${destination}|${outDay}|${backDay}|${travelers}`;
  // Block time stands in for a routing engine: stable per origin and destination pair.
  const blockHours = Math.round((1.4 + unit(`${base}|block`) * 6.1) * 10) / 10;

  const sized = POOL.filter((r) => r.maxPassengers >= travelers);
  const candidates = sized.length >= 3 ? sized : POOL;
  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['value', 'mid', 'premium'];
  const ranked = [...candidates].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const count = 3 + (hash(`${base}|count`) % 2);
  const offset = luxury ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${row.supplier}|${row.aircraft}`;
    const repositioningHours = Math.round(unit(`${seed}|repo`) * 2 * 10) / 10;
    const flightHours = Math.round((blockHours * legs + repositioningHours) * 10) / 10;
    const landingFees = spread(`${seed}|fees`, 1400, 5200) * legs;
    const estimate = Math.round(row.hourlyRate * flightHours + landingFees);
    const depart = `${outDay}T${String(spread(`${seed}|hour`, 7, 17)).padStart(2, '0')}:30:00.000Z`;
    const arrive = plusMinutes(depart, Math.round(blockHours * 60));
    const endDatetime = backDay === ''
      ? arrive
      : plusMinutes(`${backDay}T15:30:00.000Z`, Math.round(blockHours * 60));
    const productId = `JET-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: row.supplier,
      supplierProductId: productId,
      title: `${row.aircraft} charter, ${origin} to ${destination}`,
      description: `${row.aircraftCategory} seating up to ${row.maxPassengers}, operated by ${row.operator}. ${legs === 2 ? 'Round trip' : 'One way'}, ${flightHours} block hours including ${repositioningHours} h repositioning. Estimate pending operator quote.`,
      origin,
      destination,
      startDatetime: depart,
      endDatetime,
      travelerCount: travelers,
      priceAmount: estimate,
      currency,
      priceBasis: 'estimate',
      availabilityStatus: 'on_request',
      cancellationTerms:
        row.tier === 'premium'
          ? 'Operator quote valid 24 hours. Free cancellation to 72 hours before departure, then 50 percent of the flight fee.'
          : 'Operator quote valid 24 hours. Free cancellation to 48 hours before departure, then 25 percent of the flight fee.',
      rating: row.rated ? Math.round((4.5 + (hash(`${seed}|rat`) % 5) / 10) * 10) / 10 : null,
      reviewCount: row.rated ? spread(`${seed}|rev`, 12, 310) : null,
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(row.supplier)}/${productId}`,
      bookingActionType: 'quote_request',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        aircraftType: row.aircraft,
        aircraftCategory: row.aircraftCategory,
        maxPassengers: row.maxPassengers,
        passengersRequested: travelers,
        operator: row.operator,
        operatorCertificate: row.certificate,
        legs,
        blockTimeHours: blockHours,
        repositioningHours,
        billableFlightHours: flightHours,
        hourlyRate: row.hourlyRate,
        landingAndHandlingFees: landingFees,
        cabinAttendant: row.attendant,
        luggageCapacityBags: row.bags,
        wifi: row.wifi,
        cabinRefurbishedYear: row.refurbished,
        petsAllowed: hash(`${seed}|pets`) % 2 === 0,
        quoteNote: 'Final price is set by the operator once the quote returns',
        charterTier: row.tier,
        ratingScale: row.rated ? '0-5' : 'not rated by supplier',
      },
    };
  });

  return done({ results });
}

export const privateJetAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Private jet agent',
  supplierNames: [...SUPPLIERS],
  search,
};
