/**
 * Ground transport specialist agent, rail, coach and ferry.
 * Mock inventory only (spec 15.2). Suppliers: Omio, FlixBus.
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

const CATEGORY = 'ground_transport' as const;
const SUPPLIERS = ['Omio', 'FlixBus'];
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

interface GroundRow {
  readonly mode: 'train' | 'bus' | 'ferry';
  readonly operator: string;
  readonly supplier: string;
  readonly tier: Tier;
  readonly travelClass: string;
  readonly durationMinutes: number;
  readonly transfers: number;
  readonly farePerPerson: number;
  readonly departHour: number;
  readonly seatReservation: string;
  readonly wifi: boolean;
  readonly luggage: string;
  readonly fromStation: string;
  readonly toStation: string;
}

const POOL: readonly GroundRow[] = [
  { mode: 'bus', operator: 'FlixBus', supplier: 'FlixBus', tier: 'value', travelClass: 'Standard coach', durationMinutes: 325, transfers: 0, farePerPerson: 19, departHour: 7, seatReservation: 'Optional, 3 extra', wifi: true, luggage: '1 hold bag plus 1 cabin bag', fromStation: 'Central bus terminal', toStation: 'Main bus station' },
  { mode: 'bus', operator: 'FlixBus', supplier: 'Omio', tier: 'value', travelClass: 'Standard coach, night service', durationMinutes: 390, transfers: 1, farePerPerson: 15, departHour: 22, seatReservation: 'Optional, 3 extra', wifi: true, luggage: '1 hold bag plus 1 cabin bag', fromStation: 'Central bus terminal', toStation: 'Main bus station' },
  { mode: 'train', operator: 'Renfe AVE', supplier: 'Omio', tier: 'mid', travelClass: 'Turista standard', durationMinutes: 165, transfers: 0, farePerPerson: 48, departHour: 9, seatReservation: 'Included', wifi: true, luggage: '3 items, no weight limit', fromStation: 'Central station', toStation: 'City main station' },
  { mode: 'train', operator: 'Trenitalia Frecciarossa', supplier: 'Omio', tier: 'mid', travelClass: 'Standard, airline seat', durationMinutes: 190, transfers: 1, farePerPerson: 42, departHour: 13, seatReservation: 'Included', wifi: true, luggage: 'Unlimited hand luggage', fromStation: 'Central station', toStation: 'City main station' },
  { mode: 'train', operator: 'Renfe AVE', supplier: 'Omio', tier: 'premium', travelClass: 'Preferente, meal included', durationMinutes: 160, transfers: 0, farePerPerson: 96, departHour: 11, seatReservation: 'Included, lounge access', wifi: true, luggage: '3 items plus porter service', fromStation: 'Central station', toStation: 'City main station' },
  { mode: 'ferry', operator: 'Balearia', supplier: 'Omio', tier: 'mid', travelClass: 'Reclining seat', durationMinutes: 285, transfers: 0, farePerPerson: 58, departHour: 8, seatReservation: 'Included', wifi: false, luggage: '2 bags, vehicles extra', fromStation: 'Ferry terminal 2', toStation: 'Island port' },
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
    return done({ results: [], error: { code: 'aborted', message: 'Ground transport search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No Omio or FlixBus supplier contract or credential exists in this sandbox, so live rail, coach and ferry fares cannot be fetched and are never fabricated.',
      },
    });
  }

  const origin = intent.origin.trim() || 'Madrid';
  const destination = intent.destination.trim() || 'Seville';
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const day = dayOf(intent.startDate);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'EUR';
  const base = `${CATEGORY}|${origin}|${destination}|${day}|${travelers}`;

  // directOnly is a flight-shaped flag, but a zero-transfer journey is the
  // honest ground equivalent, so honour it when enough stock remains.
  const direct = POOL.filter((r) => r.transfers === 0);
  const candidates = intent.directOnly && direct.length >= 3 ? direct : POOL;
  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['mid', 'value', 'premium'];
  const ranked = [...candidates].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const count = 4 + (hash(`${base}|count`) % 2);
  const offset = luxury ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${row.supplier}|${row.operator}|${row.travelClass}`;
    const duration = row.durationMinutes + spread(`${seed}|dur`, -12, 25);
    const fare = Math.round(row.farePerPerson * (0.92 + unit(`${seed}|fare`) * 0.22));
    const depart = `${day}T${String(row.departHour).padStart(2, '0')}:${hash(`${seed}|min`) % 2 === 0 ? '05' : '35'}:00.000Z`;
    const availRoll = hash(`${seed}|avail`) % 10;
    const status: AvailabilityStatus = availRoll < 7 ? 'available' : 'limited';
    const productId = `GRD-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;
    const modeLabel = row.mode === 'train' ? 'Train' : row.mode === 'bus' ? 'Coach' : 'Ferry';

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: row.supplier,
      supplierProductId: productId,
      title: `${modeLabel}, ${row.operator}, ${origin} to ${destination}`,
      description: `${row.travelClass} on ${row.operator}. ${Math.floor(duration / 60)}h ${duration % 60}m, ${row.transfers === 0 ? 'direct' : `${row.transfers} transfer`}. Departs ${row.fromStation}, arrives ${row.toStation}. Fare shown for ${travelers} traveller${travelers > 1 ? 's' : ''}.`,
      origin: `${origin}, ${row.fromStation}`,
      destination: `${destination}, ${row.toStation}`,
      startDatetime: depart,
      endDatetime: plusMinutes(depart, duration),
      travelerCount: travelers,
      priceAmount: fare * travelers,
      currency,
      priceBasis: 'total',
      availabilityStatus: status,
      cancellationTerms:
        row.tier === 'premium'
          ? 'Refundable up to 1 hour before departure, 10 percent fee. Changes free.'
          : row.tier === 'mid'
            ? 'Changes up to 4 hours before departure for a fee. No refund after departure.'
            : 'Non-refundable. Voucher issued if cancelled more than 15 days before departure.',
      rating: Math.round((3.9 + (hash(`${seed}|rat`) % 10) / 10) * 10) / 10,
      reviewCount: spread(`${seed}|rev`, 150, 12500),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(row.supplier)}/${productId}`,
      bookingActionType: 'deep_link',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        mode: row.mode,
        operator: row.operator,
        travelClass: row.travelClass,
        transfers: row.transfers,
        durationMinutes: duration,
        departureStation: row.fromStation,
        arrivalStation: row.toStation,
        seatReservation: row.seatReservation,
        wifi: row.wifi,
        luggageAllowance: row.luggage,
        farePerPerson: fare,
        powerSockets: row.mode !== 'ferry',
        bicyclesAllowed: row.mode !== 'train',
        fareTier: row.tier,
        ratingScale: '0-5',
      },
    };
  });

  fitBudget(results, intent.budget);
  return done({ results });
}

export const groundTransportAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Ground transport agent',
  supplierNames: [...SUPPLIERS],
  search,
};
