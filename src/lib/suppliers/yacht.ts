/**
 * Yacht charter specialist agent. Mock inventory only (spec 15.2).
 * Suppliers: Booking Manager / MMK, NauSYS, Click&Boat.
 * Charter stock is never instantly confirmable, so every row is
 * on_request plus request_to_book.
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

const CATEGORY = 'yacht' as const;
const SUPPLIERS = ['Booking Manager / MMK', 'NauSYS', 'Click&Boat'];
const HANDOFF_BASE = `${appBaseUrl()}/handoff`;
const SNAPSHOT_TS = '2026-10-23T00:00:00.000Z';
const FALLBACK_DAY = '2026-11-02';
const DEFAULT_DAYS = 7;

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
  return diff >= 1 ? Math.min(diff, 21) : DEFAULT_DAYS;
}

function wantsLuxury(intent: TripIntent, profile: TravelerProfile): boolean {
  return intent.luxury || profile.luxuryPreference === 'premium' || profile.luxuryPreference === 'ultra_luxury';
}

interface YachtRow {
  readonly name: string;
  readonly supplier: string;
  readonly tier: Tier;
  readonly builder: string;
  readonly model: string;
  readonly year: number;
  readonly lengthM: number;
  readonly cabins: number;
  readonly berths: number;
  readonly crew: number;
  readonly marina: string;
  readonly weeklyBase: number;
  readonly rig: string;
  readonly rated: boolean;
}

const POOL: readonly YachtRow[] = [
  { name: 'Serena', supplier: 'NauSYS', tier: 'value', builder: 'Bavaria', model: 'Cruiser 46', year: 2021, lengthM: 14.3, cabins: 4, berths: 8, crew: 0, marina: 'Marina Kastela', weeklyBase: 4300, rig: 'Sailing monohull, bareboat', rated: true },
  { name: 'Mistral', supplier: 'Click&Boat', tier: 'value', builder: 'Lagoon', model: '42 Catamaran', year: 2020, lengthM: 12.8, cabins: 4, berths: 10, crew: 1, marina: 'Port Vell', weeklyBase: 6900, rig: 'Catamaran, skippered', rated: true },
  { name: 'Aurelia', supplier: 'Booking Manager / MMK', tier: 'mid', builder: 'Sunseeker', model: 'Predator 60', year: 2019, lengthM: 18.4, cabins: 3, berths: 6, crew: 2, marina: 'Marina Ibiza', weeklyBase: 24500, rig: 'Motor yacht, crewed', rated: true },
  { name: 'Calliope', supplier: 'NauSYS', tier: 'mid', builder: 'Fountaine Pajot', model: 'Saba 50', year: 2022, lengthM: 15.4, cabins: 5, berths: 11, crew: 2, marina: 'Marina Mandalina', weeklyBase: 18200, rig: 'Catamaran, crewed', rated: true },
  { name: 'Nerissa', supplier: 'Booking Manager / MMK', tier: 'premium', builder: 'Benetti', model: 'Delfino 95', year: 2018, lengthM: 29.0, cabins: 5, berths: 10, crew: 5, marina: 'Port Hercule', weeklyBase: 96000, rig: 'Superyacht, full crew', rated: false },
  { name: 'Ardea', supplier: 'Click&Boat', tier: 'premium', builder: 'Azimut', model: 'Grande 27M', year: 2021, lengthM: 27.0, cabins: 5, berths: 10, crew: 4, marina: 'Marina Grande', weeklyBase: 78000, rig: 'Motor yacht, full crew', rated: true },
  { name: 'Thalassa', supplier: 'Booking Manager / MMK', tier: 'premium', builder: 'Perini Navi', model: 'Sloop 38M', year: 2016, lengthM: 38.0, cabins: 6, berths: 12, crew: 7, marina: 'Marina Zeas', weeklyBase: 165000, rig: 'Sailing superyacht, full crew', rated: false },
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
    return done({ results: [], error: { code: 'aborted', message: 'Yacht search aborted before it started.' } });
  }
  if (options.mode === 'live') {
    return done({
      results: [],
      error: {
        code: 'live_mode_unavailable',
        message: 'No Booking Manager / MMK, NauSYS or Click&Boat charter contract or credential exists in this sandbox, so live charter availability cannot be fetched and is never fabricated.',
      },
    });
  }

  const region = intent.destination.trim() || 'Balearic Islands';
  const origin = intent.origin.trim() || region;
  const travelers = Math.max(1, Math.trunc(intent.travelerCount) || 1);
  const days = daysBetween(intent.startDate, intent.endDate);
  const startDay = dayOf(intent.startDate);
  const endDay = addDays(startDay, days);
  const luxury = wantsLuxury(intent, options.profile);
  const currency = intent.budget?.currency || 'EUR';
  const base = `${CATEGORY}|${region}|${startDay}|${endDay}|${travelers}`;

  // Berths must actually hold the party; fall back to the whole pool only if
  // filtering would leave fewer than three options.
  const sized = POOL.filter((r) => r.berths >= travelers);
  const candidates = sized.length >= 3 ? sized : POOL;
  const order: Tier[] = luxury ? ['premium', 'mid', 'value'] : ['mid', 'value', 'premium'];
  const ranked = [...candidates].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  const count = Math.min(4, ranked.length);
  const offset = luxury ? 0 : hash(`${base}|offset`) % ranked.length;
  const rows = Array.from({ length: count }, (_, i) => ranked[(offset + i) % ranked.length]);

  const results: InventoryResult[] = rows.map((row) => {
    const seed = `${base}|${row.supplier}|${row.name}`;
    const season = 0.95 + unit(`${seed}|season`) * 0.3;
    const luxMult = luxury ? 1.12 : 1;
    const dailyRate = Math.round((row.weeklyBase / 7) * season * luxMult);
    const charterFee = dailyRate * days;
    const apaPercent = row.crew >= 3 ? 30 : row.crew >= 1 ? 15 : 0;
    const productId = `YCT-${hash(seed).toString(36).toUpperCase().slice(0, 6)}`;

    return {
      requestId: options.requestId,
      category: CATEGORY,
      supplierName: row.supplier,
      supplierProductId: productId,
      title: `${row.name}, ${row.builder} ${row.model} (${row.lengthM} m)`,
      description: `${row.rig} out of ${row.marina}, ${region}. ${row.cabins} cabins, ${row.berths} berths, ${row.crew} crew. ${days}-day charter. Base fee excludes APA and VAT.`,
      origin,
      destination: region,
      startDatetime: `${startDay}T17:00:00.000Z`,
      endDatetime: `${endDay}T09:00:00.000Z`,
      travelerCount: travelers,
      priceAmount: charterFee,
      currency,
      priceBasis: 'estimate',
      availabilityStatus: 'on_request',
      cancellationTerms:
        row.crew >= 3
          ? 'MYBA terms. 50 percent on signature, balance 30 days before embarkation. No refund inside 30 days.'
          : 'Deposit 40 percent on confirmation, balance 28 days before embarkation. Deposit forfeited inside 28 days.',
      rating: row.rated ? Math.round((4.3 + (hash(`${seed}|rat`) % 6) / 10) * 10) / 10 : null,
      reviewCount: row.rated ? spread(`${seed}|rev`, 6, 140) : null,
      imageUrls: [],
      bookingUrl: `${HANDOFF_BASE}/${slug(row.supplier)}/${productId}`,
      bookingActionType: 'request_to_book',
      isLiveData: false,
      sourceTimestamp: SNAPSHOT_TS,
      detail: {
        builder: row.builder,
        model: row.model,
        buildYear: row.year,
        lengthMetres: row.lengthM,
        cabins: row.cabins,
        berths: row.berths,
        crewSize: row.crew,
        marina: `${row.marina}, ${region}`,
        charterDays: days,
        dailyRate,
        weeklyBaseFee: row.weeklyBase,
        apaPercent,
        apaNote: apaPercent > 0 ? `Advance provisioning allowance of ${apaPercent} percent charged separately` : 'Bareboat, fuel and provisions paid directly',
        vatNote: 'VAT assessed by cruising area, quoted at confirmation',
        rigType: row.rig,
        tenderIncluded: row.crew > 0,
        charterTier: row.tier,
        ratingScale: row.rated ? '0-5' : 'not rated by supplier',
      },
    };
  });

  return done({ results });
}

export const yachtAgent: SpecialistAgent = {
  category: CATEGORY,
  label: 'Yacht charter agent',
  supplierNames: [...SUPPLIERS],
  search,
};
