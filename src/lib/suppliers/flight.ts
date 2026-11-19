/**
 * Flight specialist agent. Mock inventory only (spec 15.2).
 * Supplier: Skyscanner.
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

const CATEGORY = 'flight' as const;
const SUPPLIER = 'Skyscanner';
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

/** Normalizes "Business", "premium economy", "PREMIUM_ECONOMY" to one key. */
const CABIN_MULTIPLIER: Record<string, number> = {
  economy: 1,
  premium_economy: 1.85,
  business: 3.4,
  first: 5.6,
};

function cabinOf(intent: TripIntent, profile: TravelerProfile): string {
  const raw = (intent.cabinClass || profile.cabinClass || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (raw in CABIN_MULTIPLIER) return raw;
  return wantsLuxury(intent, profile) ? 'business' : 'economy';
}

function cabinLabel(cabin: string): string {
  return cabin.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

interface FlightRow {
  readonly airline: string;
  readonly iata: string;
  readonly tier: Tier;
  readonly baseFare: number;
  readonly durationMinutes: number;
  readonly stops: number;
  readonly via: string;
  readonly aircraft: string;
  readonly departHour: number;
  readonly fareBrand: string;
  readonly carryOn: number;
  readonly checked: number;
}

const POOL: readonly FlightRow[] = [
  { airline: 'Iberia', iata: 'IB', tier: 'mid', baseFare: 412, durationMinutes: 395, stops: 0, via: '', aircraft: 'Airbus A330-200', departHour: 9, fareBrand: 'Optima', carryOn: 1, checked: 1 },
  { airline: 'TAP Air Portugal', iata: 'TP', tier: 'value', baseFare: 338, durationMinutes: 420, stops: 0, via: '', aircraft: 'Airbus A321neo', departHour: 7, fareBrand: 'Basic', carryOn: 1, checked: 0 },
  { airline: 'Lufthansa', iata: 'LH', tier: 'premium', baseFare: 596, durationMinutes: 510, stops: 1, via: 'Frankfurt (FRA)', aircraft: 'Airbus A350-900', departHour: 11, fareBrand: 'Flex', carryOn: 1, checked: 2 },
  { airline: 'British Airways', iata: 'BA', tier: 'premium', baseFare: 548, durationMinutes: 465, stops: 0, via: '', aircraft: 'Boeing 787-9', departHour: 13, fareBrand: 'Plus', carryOn: 1, checked: 2 },
  { airline: 'Air France', iata: 'AF', tier: 'mid', baseFare: 455, durationMinutes: 540, stops: 1, via: 'Paris (CDG)', aircraft: 'Airbus A220-300', departHour: 16, fareBrand: 'Standard', carryOn: 1, checked: 1 },
  { airline: 'KLM', iata: 'KL', tier: 'mid', baseFare: 436, durationMinutes: 555, stops: 1, via: 'Amsterdam (AMS)', aircraft: 'Boeing 737-800', departHour: 6, fareBrand: 'Standard', carryOn: 1, checked: 1 },
  { airline: 'Vueling', iata: 'VY', tier: 'value', baseFare: 284, durationMinutes: 405, stops: 0, via: '', aircraft: 'Airbus A320', departHour: 18, fareBrand: 'Basic', carryOn: 1, checked: 0 },
  { airline: 'Swiss', iata: 'LX', tier: 'premium', baseFare: 612, durationMinutes: 480, stops: 0, via: '', aircraft: 'Airbus A320neo', departHour: 15, fareBrand: 'Flex', carryOn: 1, checked: 2 },
];

function selectRows(candidates: readonly FlightRow[], luxury: boolean, count: number, seed: string): FlightRow[] {
  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['value', 'mid', 'premium'];
  const ranked = [...candidates].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  if (ranked.length === 0) return [];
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
    return done({ results: [], error: { code: 'aborted', message: 'Flight search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No Skyscanner supplier contract or credential exists in this sandbox, so live fares cannot be fetched and are never fabricated.',
      },
    });
  }

  const origin = intent.origin.trim() || 'Boston (BOS)';
  const destination = intent.destination.trim() || 'Lisbon (LIS)';
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const outDay = dayOf(intent.startDate);
  const backDay = /^\d{4}-\d{2}-\d{2}$/.test(intent.endDate) && intent.endDate > outDay ? intent.endDate : '';
  const roundTrip = backDay !== '';
  const luxury = wantsLuxury(intent, options.profile);
  const cabin = cabinOf(intent, options.profile);
  const cabinMult = CABIN_MULTIPLIER[cabin] ?? 1;
  const currency = intent.budget?.currency || 'USD';
  // directOnly is honoured strictly; the pool keeps enough nonstop stock to do so.
  const candidates = intent.directOnly ? POOL.filter((r) => r.stops === 0) : POOL;
  const base = `${CATEGORY}|${origin}|${destination}|${outDay}|${backDay}|${travelers}|${cabin}|${intent.directOnly}`;
  const count = 4 + (hash(`${base}|count`) % 2);
  const preferred = new Set(options.profile.preferredAirlines.map((a) => a.toLowerCase()));

  const results: InventoryResult[] = selectRows(candidates, luxury, count, base).map((row) => {
    const seed = `${base}|${SUPPLIER}|${row.iata}`;
    const outDepart = `${outDay}T${String(row.departHour).padStart(2, '0')}:${hash(`${seed}|min`) % 2 === 0 ? '10' : '45'}:00.000Z`;
    const outDuration = row.durationMinutes + spread(`${seed}|dur`, -20, 35);
    const outArrive = plusMinutes(outDepart, outDuration);
    const backDepart = roundTrip ? `${backDay}T${String((row.departHour + 8) % 24).padStart(2, '0')}:20:00.000Z` : '';
    const backDuration = outDuration + spread(`${seed}|rdur`, -15, 25);
    const endDatetime = roundTrip ? plusMinutes(backDepart, backDuration) : outArrive;
    const farePerPerson = Math.round(
      row.baseFare * cabinMult * (roundTrip ? 1.86 : 1) * (0.92 + unit(`${seed}|fare`) * 0.2),
    );
    const availRoll = hash(`${seed}|avail`) % 10;
    const status: AvailabilityStatus = availRoll < 6 ? 'available' : 'limited';
    const productId = `FLT-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;
    const flightNumber = `${row.iata} ${spread(`${seed}|num`, 100, 998)}`;
    const checked = cabin === 'economy' ? row.checked : Math.max(1, row.checked) + 1;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: SUPPLIER,
      supplierProductId: productId,
      title: `${row.airline} ${flightNumber}, ${origin} to ${destination}${roundTrip ? ' round trip' : ''}`,
      description: `${row.stops === 0 ? 'Nonstop' : `${row.stops} stop via ${row.via}`} in ${cabinLabel(cabin)} on ${row.aircraft}. ${Math.floor(outDuration / 60)}h ${outDuration % 60}m outbound. ${row.fareBrand} fare.`,
      origin,
      destination,
      startDatetime: outDepart,
      endDatetime,
      travelerCount: travelers,
      priceAmount: farePerPerson * travelers,
      currency,
      priceBasis: 'total',
      availabilityStatus: status,
      cancellationTerms:
        row.fareBrand === 'Basic'
          ? 'Non-refundable, no changes. Taxes refundable on cancellation.'
          : row.fareBrand === 'Flex'
            ? 'Free changes and refund up to 24 hours before departure.'
            : 'Changes allowed for a fee plus fare difference. No refund after ticketing.',
      rating: Math.round((3.7 + (hash(`${seed}|rat`) % 9) / 10) * 10) / 10,
      reviewCount: spread(`${seed}|rev`, 420, 18500),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(SUPPLIER)}/${productId}`,
      bookingActionType: 'deep_link',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        airline: row.airline,
        airlineCode: row.iata,
        flightNumber,
        cabinClass: cabinLabel(cabin),
        stops: row.stops,
        connectionVia: row.via || null,
        durationMinutes: outDuration,
        returnDurationMinutes: roundTrip ? backDuration : null,
        returnDeparture: roundTrip ? backDepart : null,
        aircraft: row.aircraft,
        fareBrand: row.fareBrand,
        carryOnBags: row.carryOn,
        checkedBags: checked,
        seatSelection: row.fareBrand === 'Basic' ? 'Paid at check-in' : 'Included',
        tripType: roundTrip ? 'round_trip' : 'one_way',
        pricePerPerson: farePerPerson,
        preferredAirline: preferred.has(row.airline.toLowerCase()),
        ratingScale: '0-5',
      },
    };
  });

  fitBudget(results, intent.budget);
  return done({ results });
}

export const flightAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Flight agent',
  supplierNames: [...SUPPLIERS],
  search,
};
