/**
 * Airport transfer specialist agent. Mock inventory only (spec 15.2).
 * Supplier: Mozio.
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

const CATEGORY = 'transfer' as const;
const SUPPLIER = 'Mozio';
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

interface TransferRow {
  readonly vehicleClass: string;
  readonly tier: Tier;
  readonly maxPassengers: number;
  readonly maxBags: number;
  readonly basePrice: number;
  readonly provider: string;
  readonly meetAndGreet: boolean;
  readonly shared: boolean;
  readonly waitMinutes: number;
}

const POOL: readonly TransferRow[] = [
  { vehicleClass: 'Shared shuttle', tier: 'value', maxPassengers: 8, maxBags: 8, basePrice: 26, provider: 'CityLink Shuttle', meetAndGreet: false, shared: true, waitMinutes: 20 },
  { vehicleClass: 'Economy sedan', tier: 'value', maxPassengers: 3, maxBags: 2, basePrice: 48, provider: 'Urbano Cars', meetAndGreet: false, shared: false, waitMinutes: 45 },
  { vehicleClass: 'Business sedan', tier: 'mid', maxPassengers: 3, maxBags: 3, basePrice: 82, provider: 'Prime Chauffeur', meetAndGreet: true, shared: false, waitMinutes: 60 },
  { vehicleClass: 'Standard minivan', tier: 'mid', maxPassengers: 6, maxBags: 6, basePrice: 96, provider: 'Vialta Transfers', meetAndGreet: true, shared: false, waitMinutes: 60 },
  { vehicleClass: 'Executive SUV', tier: 'premium', maxPassengers: 5, maxBags: 5, basePrice: 148, provider: 'Noir Executive', meetAndGreet: true, shared: false, waitMinutes: 90 },
  { vehicleClass: 'Luxury sedan, Mercedes S-Class', tier: 'premium', maxPassengers: 3, maxBags: 3, basePrice: 195, provider: 'Noir Executive', meetAndGreet: true, shared: false, waitMinutes: 90 },
  { vehicleClass: 'Minibus with driver', tier: 'mid', maxPassengers: 14, maxBags: 14, basePrice: 180, provider: 'Vialta Transfers', meetAndGreet: true, shared: false, waitMinutes: 60 },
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
    return done({ results: [], error: { code: 'aborted', message: 'Transfer search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No Mozio supplier contract or credential exists in this sandbox, so live transfer availability cannot be fetched and is never fabricated.',
      },
    });
  }

  const city = intent.destination.trim() || 'Lisbon';
  const pickup = `${city} airport, arrivals hall`;
  const dropoff = `${city} city centre hotel`;
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const day = dayOf(intent.startDate);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'EUR';
  const base = `${CATEGORY}|${city}|${day}|${travelers}`;
  const rideMinutes = spread(`${base}|ride`, 18, 55);

  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['mid', 'value', 'premium'];
  const ranked = [...POOL].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const count = 4 + (hash(`${base}|count`) % 2);
  const offset = luxury ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${SUPPLIER}|${row.vehicleClass}`;
    // Shared shuttles are sold per seat; private vehicles per vehicle, so a
    // large party needs more than one car.
    const vehicles = row.shared ? 1 : Math.ceil(travelers / row.maxPassengers);
    const units = row.shared ? travelers : vehicles;
    const unitPrice = Math.round(row.basePrice * (0.94 + unit(`${seed}|price`) * 0.18) * (1 + rideMinutes / 240));
    const availRoll = hash(`${seed}|avail`) % 10;
    const status: AvailabilityStatus = availRoll < 8 ? 'available' : 'limited';
    const pickupTime = `${day}T${String(spread(`${seed}|hour`, 9, 20)).padStart(2, '0')}:40:00.000Z`;
    const productId = `TRF-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: SUPPLIER,
      supplierProductId: productId,
      title: `${row.vehicleClass}, ${city} airport to city centre`,
      description: `${row.shared ? 'Shared ride' : 'Private vehicle'} by ${row.provider}. Up to ${row.maxPassengers} passengers and ${row.maxBags} bags per vehicle. About ${rideMinutes} minutes. ${row.meetAndGreet ? 'Driver meets you with a name board.' : 'Meet at the marked pickup bay.'}`,
      origin: pickup,
      destination: dropoff,
      startDatetime: pickupTime,
      endDatetime: plusMinutes(pickupTime, rideMinutes + (row.shared ? 25 : 0)),
      travelerCount: travelers,
      priceAmount: unitPrice * units,
      currency,
      priceBasis: 'total',
      availabilityStatus: status,
      cancellationTerms: row.shared
        ? 'Free cancellation up to 24 hours before pickup. No refund inside 24 hours.'
        : 'Free cancellation up to 4 hours before pickup. No refund inside 4 hours or on no-show.',
      rating: Math.round((4.0 + (hash(`${seed}|rat`) % 9) / 10) * 10) / 10,
      reviewCount: spread(`${seed}|rev`, 60, 5200),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(SUPPLIER)}/${productId}`,
      bookingActionType: 'deep_link',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        vehicleClass: row.vehicleClass,
        localProvider: row.provider,
        sharedRide: row.shared,
        maxPassengersPerVehicle: row.maxPassengers,
        maxBagsPerVehicle: row.maxBags,
        vehiclesBooked: vehicles,
        pricedPer: row.shared ? 'seat' : 'vehicle',
        unitPrice,
        durationMinutes: rideMinutes + (row.shared ? 25 : 0),
        meetAndGreet: row.meetAndGreet,
        flightTracking: !row.shared,
        freeWaitMinutes: row.waitMinutes,
        pickupPoint: pickup,
        dropoffPoint: dropoff,
        childSeatOnRequest: !row.shared,
        tollsAndTaxesIncluded: true,
        serviceTier: row.tier,
        ratingScale: '0-5',
      },
    };
  });

  fitBudget(results, intent.budget);
  return done({ results });
}

export const transferAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Transfer agent',
  supplierNames: [...SUPPLIERS],
  search,
};
