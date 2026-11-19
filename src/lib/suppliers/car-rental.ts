/**
 * Car rental specialist agent. Mock inventory only (spec 15.2).
 * Suppliers: CarTrawler, Discover Cars.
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

const CATEGORY = 'car_rental' as const;
const SUPPLIERS = ['CarTrawler', 'Discover Cars'];
const HANDOFF_BASE = `${appBaseUrl()}/handoff`;
const SNAPSHOT_TS = '2026-10-23T00:00:00.000Z';
const FALLBACK_DAY = '2026-11-02';
const DEFAULT_DAYS = 3;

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

function daysBetween(start: string, end: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return DEFAULT_DAYS;
  const diff = Math.round(
    (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86400000,
  );
  return diff >= 1 ? Math.min(diff, 30) : DEFAULT_DAYS;
}

function wantsLuxury(intent: TripIntent, profile: TravelerProfile): boolean {
  return intent.luxury || profile.luxuryPreference === 'premium' || profile.luxuryPreference === 'ultra_luxury';
}

interface CarRow {
  readonly model: string;
  readonly carClass: string;
  readonly supplier: string;
  readonly rentalCompany: string;
  readonly tier: Tier;
  readonly transmission: string;
  readonly fuel: string;
  readonly seats: number;
  readonly bags: number;
  readonly doors: number;
  readonly dailyRate: number;
  readonly fuelPolicy: string;
  readonly mileage: string;
  readonly insurance: string;
  readonly deposit: number;
}

const POOL: readonly CarRow[] = [
  { model: 'Fiat Panda or similar', carClass: 'Mini', supplier: 'Discover Cars', rentalCompany: 'Centauro', tier: 'value', transmission: 'Manual', fuel: 'Petrol', seats: 4, bags: 1, doors: 4, dailyRate: 24, fuelPolicy: 'Full to full', mileage: 'Unlimited', insurance: 'Third party, 1200 excess', deposit: 300 },
  { model: 'Volkswagen Golf or similar', carClass: 'Compact', supplier: 'CarTrawler', rentalCompany: 'Avis', tier: 'value', transmission: 'Manual', fuel: 'Diesel', seats: 5, bags: 2, doors: 5, dailyRate: 39, fuelPolicy: 'Full to full', mileage: 'Unlimited', insurance: 'Third party, 950 excess', deposit: 350 },
  { model: 'Toyota Corolla Hybrid or similar', carClass: 'Intermediate', supplier: 'CarTrawler', rentalCompany: 'Hertz', tier: 'mid', transmission: 'Automatic', fuel: 'Hybrid', seats: 5, bags: 2, doors: 5, dailyRate: 56, fuelPolicy: 'Full to full', mileage: 'Unlimited', insurance: 'Collision damage waiver, 400 excess', deposit: 400 },
  { model: 'Peugeot 5008 or similar', carClass: 'Seven-seat MPV', supplier: 'Discover Cars', rentalCompany: 'Sixt', tier: 'mid', transmission: 'Automatic', fuel: 'Diesel', seats: 7, bags: 4, doors: 5, dailyRate: 78, fuelPolicy: 'Full to full', mileage: '250 km per day, then 0.28 per km', insurance: 'Collision damage waiver, 500 excess', deposit: 500 },
  { model: 'Tesla Model 3 Long Range', carClass: 'Electric saloon', supplier: 'CarTrawler', rentalCompany: 'Hertz', tier: 'mid', transmission: 'Automatic', fuel: 'Electric', seats: 5, bags: 2, doors: 4, dailyRate: 88, fuelPolicy: 'Same charge level at return', mileage: 'Unlimited', insurance: 'Collision damage waiver, 450 excess', deposit: 450 },
  { model: 'BMW 5 Series or similar', carClass: 'Premium saloon', supplier: 'CarTrawler', rentalCompany: 'Sixt', tier: 'premium', transmission: 'Automatic', fuel: 'Petrol', seats: 5, bags: 3, doors: 4, dailyRate: 132, fuelPolicy: 'Full to full', mileage: 'Unlimited', insurance: 'Full protection, zero excess', deposit: 800 },
  { model: 'Mercedes GLE or similar', carClass: 'Premium SUV', supplier: 'Discover Cars', rentalCompany: 'Europcar', tier: 'premium', transmission: 'Automatic', fuel: 'Diesel', seats: 5, bags: 4, doors: 5, dailyRate: 164, fuelPolicy: 'Full to full', mileage: '300 km per day, then 0.35 per km', insurance: 'Full protection, zero excess', deposit: 900 },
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
    return done({ results: [], error: { code: 'aborted', message: 'Car rental search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No CarTrawler or Discover Cars supplier contract or credential exists in this sandbox, so live rental rates cannot be fetched and are never fabricated.',
      },
    });
  }

  const city = intent.destination.trim() || 'Lisbon';
  const pickupLocation = `${city} airport rental centre`;
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const days = daysBetween(intent.startDate, intent.endDate);
  const startDay = dayOf(intent.startDate);
  const endDay = addDays(startDay, days);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'EUR';
  const base = `${CATEGORY}|${city}|${startDay}|${endDay}|${travelers}`;

  // A car that cannot seat the party is not an option.
  const sized = POOL.filter((r) => r.seats >= travelers);
  const candidates = sized.length >= 3 ? sized : POOL;
  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['value', 'mid', 'premium'];
  const ranked = [...candidates].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const count = 5 + (hash(`${base}|count`) % 2);
  const offset = luxury ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: Math.min(count, ranked.length) }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${row.supplier}|${row.model}`;
    const daily = Math.round(row.dailyRate * (luxury ? 1.08 : 1) * (0.93 + unit(`${seed}|rate`) * 0.17));
    const availRoll = hash(`${seed}|avail`) % 10;
    const status: AvailabilityStatus = availRoll < 7 ? 'available' : 'limited';
    const productId = `CAR-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: row.supplier,
      supplierProductId: productId,
      title: `${row.carClass}, ${row.model}, ${city}`,
      description: `${row.rentalCompany} at ${pickupLocation}. ${row.transmission}, ${row.fuel}, ${row.seats} seats, ${row.bags} large bags. ${days} day${days > 1 ? 's' : ''}. Fuel policy ${row.fuelPolicy.toLowerCase()}, mileage ${row.mileage.toLowerCase()}.`,
      origin: pickupLocation,
      destination: pickupLocation,
      startDatetime: `${startDay}T10:00:00.000Z`,
      endDatetime: `${endDay}T10:00:00.000Z`,
      travelerCount: travelers,
      priceAmount: daily * days,
      currency,
      priceBasis: 'total',
      availabilityStatus: status,
      cancellationTerms:
        row.tier === 'value'
          ? 'Free cancellation up to 48 hours before pickup. No refund inside 48 hours.'
          : 'Free cancellation up to 24 hours before pickup. One day charged inside 24 hours.',
      rating: Math.round((3.8 + (hash(`${seed}|rat`) % 11) / 10) * 10) / 10,
      reviewCount: spread(`${seed}|rev`, 90, 7400),
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(row.supplier)}/${productId}`,
      bookingActionType: 'deep_link',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        carClass: row.carClass,
        model: row.model,
        rentalCompany: row.rentalCompany,
        transmission: row.transmission,
        fuelType: row.fuel,
        fuelPolicy: row.fuelPolicy,
        mileage: row.mileage,
        insurance: row.insurance,
        seats: row.seats,
        largeBags: row.bags,
        doors: row.doors,
        airConditioning: true,
        rentalDays: days,
        dailyRate: daily,
        securityDeposit: row.deposit,
        pickupLocation,
        dropoffLocation: pickupLocation,
        secondDriverFee: row.tier === 'premium' ? 0 : spread(`${seed}|driver`, 8, 14),
        crossBorderAllowed: row.tier !== 'value',
        vehicleTier: row.tier,
        ratingScale: '0-5',
      },
    };
  });

  fitBudget(results, intent.budget);
  return done({ results });
}

export const carRentalAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Car rental agent',
  supplierNames: [...SUPPLIERS],
  search,
};
