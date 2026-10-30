/**
 * Recommendation and Ranking Agent (spec 3.2, 5.4, 10.2 to 10.5, 14.3).
 *
 * Pure and deterministic: no wall clock, no Math.random, no network, no I/O.
 * The same inputs always produce the same ranking, which is what makes a demo
 * reproducible and a disagreement debuggable.
 *
 * Hard rules encoded here:
 *  - All seven ScoreComponents are normalized to 0..1 BEFORE weighting, and
 *    `total` is the weighted sum rescaled to 0..100 (spec 10.2).
 *  - Tripadvisor Trust Signal and Foursquare Geographic Relevance stay two
 *    independent components. Nothing averages a Tripadvisor rating with a
 *    Foursquare rating (spec 10.1). The Foursquare rating is not used by any
 *    component at all, precisely so it can never leak into a trust number.
 *  - A missing place record degrades honestly: both place components fall back
 *    to a neutral 0.5 and `confidence` drops. A trust signal is never invented.
 *  - Every OptionLabel is computed from the data. None is hardcoded.
 */
import type {
  Category,
  InventoryResult,
  PlaceCategory,
  OptionLabel,
  PlaceIntelligence,
  ScoreComponents,
  ScoredOption,
  TravelerProfile,
  TripIntent,
} from '@/lib/contract';
import { DEFAULT_WEIGHTS } from '@/lib/contract';
import { hasQuotedPrice, hasDisplayPrice, isUnverifiedWebResult, formatQuotedPrice } from './price-display';
import { neighborhoodOf, parseSentimentSummary } from '@/lib/place-intelligence';

export type ScoreWeights = Record<keyof ScoreComponents, number>;
export type WeightOverride = Partial<Record<keyof ScoreComponents, number>>;

const COMPONENT_KEYS: readonly (keyof ScoreComponents)[] = [
  'travelerPreferenceFit',
  'priceValueFit',
  'tripadvisorTrustSignal',
  'foursquareGeographicRelevance',
  'convenienceLogistics',
  'flexibilityCancellation',
  'supplierReliability',
];

/**
 * Merges an admin override over the contract defaults (spec 16). Negative
 * weights are clamped to zero, and an all-zero set falls back to the defaults
 * rather than producing a meaningless flat ranking.
 */
export function resolveWeights(override?: WeightOverride): ScoreWeights {
  const merged = { ...DEFAULT_WEIGHTS } as ScoreWeights;
  if (override) {
    for (const key of COMPONENT_KEYS) {
      const value = override[key];
      if (typeof value === 'number' && Number.isFinite(value)) merged[key] = Math.max(0, value);
    }
  }
  const sum = COMPONENT_KEYS.reduce((acc, key) => acc + merged[key], 0);
  return sum > 0 ? merged : ({ ...DEFAULT_WEIGHTS } as ScoreWeights);
}

/* ------------------------------------------------------------------ *
 * Small numeric and text helpers.
 * ------------------------------------------------------------------ */

const NEUTRAL = 0.5;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return NEUTRAL;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function round(value: number, places: number): number {
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

/** Locale-independent thousands grouping. toLocaleString is not deterministic. */
function formatInt(value: number): string {
  const whole = Math.round(Math.abs(value)).toString();
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return value < 0 ? `-${grouped}` : grouped;
}

function formatMoney(amount: number, currency: string): string {
  if (!Number.isFinite(amount) || !/^[A-Za-z]{3}$/.test(currency)) return 'price unavailable';
  const [whole, fraction] = String(amount).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''} ${currency}`.trim();
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h <= 0) return `${m} minutes`;
  return m === 0 ? `${h} hours` : `${h} hours ${m} minutes`;
}

function lower(value: string | null | undefined): string {
  return (value ?? '').toLowerCase();
}

/* ------------------------------------------------------------------ *
 * Reading the `detail` bag. The real adapters populate it with keys such as
 * durationMinutes, stops, cabinClass, propertyTier, refundable, neighborhood.
 * Values are typed `string | number | boolean | null`, so every read is guarded.
 * ------------------------------------------------------------------ */

function detailNumber(result: InventoryResult, keys: readonly string[]): number | null {
  const detail = result.detail;
  if (!detail) return null;
  for (const key of keys) {
    const value = detail[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const parsed = parseNumericString(value);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function detailString(result: InventoryResult, keys: readonly string[]): string | null {
  const detail = result.detail;
  if (!detail) return null;
  for (const key of keys) {
    const value = detail[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

function detailBoolean(result: InventoryResult, keys: readonly string[]): boolean | null {
  const detail = result.detail;
  if (!detail) return null;
  for (const key of keys) {
    const value = detail[key];
    if (typeof value === 'boolean') return value;
  }
  return null;
}

/** Accepts "180", "2h 45m", "2:45" and "3 hours". */
function parseNumericString(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  if (text === '') return null;
  const plain = /^-?\d+(\.\d+)?$/.exec(text);
  if (plain) return Number(text);
  const hm = /^(\d+)\s*h(?:ours?|rs?)?\s*(\d+)?\s*m?/.exec(text);
  if (hm) return Number(hm[1]) * 60 + (hm[2] ? Number(hm[2]) : 0);
  const colon = /^(\d+):([0-5]\d)$/.exec(text);
  if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
  const mins = /^(\d+)\s*m(?:in(?:ute)?s?)?$/.exec(text);
  if (mins) return Number(mins[1]);
  return null;
}

/* ------------------------------------------------------------------ *
 * Price normalization. priceBasis varies by supplier ("total",
 * "per night", "per person", "estimate", "on request"), so a raw
 * priceAmount comparison across categories would be wrong.
 * ------------------------------------------------------------------ */

function nightsBetween(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.max(1, Math.round((end - start) / 86400000));
}

/**
 * One comparable total per option, in the option's own currency.
 * Returns null when the supplier will not quote a number yet.
 */
export function comparablePrice(result: InventoryResult): number | null {
  if (!hasQuotedPrice(result) || !Number.isFinite(result.priceAmount) || result.priceAmount < 0) return null;
  if (result.priceEvidence && !/^total$/i.test(result.priceBasis)) return null;
  const basis = lower(result.priceBasis);
  if (basis.includes('on request') || basis.includes('request')) return null;

  const travelers = Math.max(1, Math.trunc(result.travelerCount) || 1);
  if (basis.includes('per person') || basis.includes('per traveler') || basis.includes('pp')) {
    return result.priceAmount * travelers;
  }
  if (basis.includes('per night')) {
    const nights = detailNumber(result, ['nights']) ?? nightsBetween(result.startDatetime, result.endDatetime) ?? 1;
    const rooms = detailNumber(result, ['rooms']) ?? 1;
    return result.priceAmount * Math.max(1, nights) * Math.max(1, rooms);
  }
  if (basis.includes('per day')) {
    const days = nightsBetween(result.startDatetime, result.endDatetime) ?? 1;
    return result.priceAmount * Math.max(1, days);
  }
  // "total", "estimate" and anything unrecognized are taken at face value.
  return result.priceAmount;
}

/**
 * Reference mid-prices used only when the traveler has stated no budget.
 * Demo heuristics for a luxury-leaning marketplace, not market data.
 */
const REFERENCE_PRICE: Readonly<Record<Category, number>> = {
  hotel: 1800,
  flight: 900,
  yacht: 25000,
  cruise: 4000,
  private_jet: 18000,
  helicopter: 2500,
  transfer: 180,
  car_rental: 600,
  ground_transport: 120,
  activity: 350,
};

/** Typical door-to-door minutes, used only to judge convenience. */
const REFERENCE_DURATION: Readonly<Partial<Record<Category, number>>> = {
  flight: 420,
  transfer: 45,
  ground_transport: 60,
  helicopter: 25,
  private_jet: 300,
  cruise: 10080,
  activity: 180,
};

/** Categories where end minus start is genuinely a travel duration. */
const TRANSIT_CATEGORIES: readonly Category[] = [
  'flight',
  'transfer',
  'ground_transport',
  'helicopter',
  'private_jet',
];

/**
 * Travel duration in minutes, preferring the supplier's own `detail` value.
 * Returns null when the category has no meaningful duration.
 */
export function durationMinutes(result: InventoryResult): number | null {
  const explicit = detailNumber(result, [
    'durationMinutes',
    'duration_minutes',
    'totalDurationMinutes',
    'flightDurationMinutes',
    'transferDurationMinutes',
    'journeyMinutes',
    'duration',
  ]);
  if (explicit !== null && explicit > 0) return explicit;
  const hours = detailNumber(result, ['durationHours', 'duration_hours']);
  if (hours !== null && hours > 0) return hours * 60;
  if (TRANSIT_CATEGORIES.includes(result.category)) {
    const span = Date.parse(result.endDatetime) - Date.parse(result.startDatetime);
    if (Number.isFinite(span) && span > 0) return Math.round(span / 60000);
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Cancellation terms. Parsed against the phrasing the real adapters emit,
 * including "Non-refundable, no changes. Taxes refundable on cancellation.",
 * where a naive /refundable/ test would score a locked fare as flexible.
 * ------------------------------------------------------------------ */

export interface FlexibilityRead {
  score: number;
  note: string;
  /** True when the terms could not be interpreted, so confidence must drop. */
  unknown: boolean;
}

function noticeHours(text: string): number | null {
  const hours = /(\d+)\s*(?:hours?|hrs?)\b/.exec(text);
  if (hours) return Number(hours[1]);
  const days = /(\d+)\s*days?\b/.exec(text);
  if (days) return Number(days[1]) * 24;
  return null;
}

export function readFlexibility(result: InventoryResult): FlexibilityRead {
  const terms = result.cancellationTerms.trim();
  const text = terms.toLowerCase();
  const refundableFlag = detailBoolean(result, ['refundable', 'isRefundable']);

  if (text === '') {
    return {
      score: NEUTRAL,
      note: 'No cancellation terms were supplied',
      unknown: refundableFlag === null,
    };
  }

  const locked = /\bnon[-\s]?refundable\b|\bno refunds?\b|\bnot refundable\b|\bno refund\b/.test(text);
  const free = /\bfree cancellation\b|\bfree changes?\b|\bfully refundable\b|\bcancel any ?time\b/.test(text);
  const feeChange = /\bfor a fee\b|\bchange fee\b|\bchanges? allowed\b/.test(text);
  const notice = noticeHours(text);

  let score: number;
  let note: string;
  if (locked && !free) {
    // "Taxes refundable on cancellation" does not make a fare flexible.
    score = feeChange ? 0.26 : 0.08;
    note = feeChange
      ? 'Changes allowed for a fee, with no refund'
      : 'Non-refundable with no changes';
  } else if (free) {
    const base = 0.86;
    const adjust =
      notice === null ? 0 : notice <= 24 ? 0.1 : notice <= 48 ? 0.05 : notice <= 168 ? -0.04 : -0.2;
    score = clamp01(base + adjust);
    note =
      notice === null
        ? 'Free cancellation'
        : `Free cancellation up to ${notice >= 48 && notice % 24 === 0 ? `${notice / 24} days` : `${notice} hours`} before travel`;
  } else if (feeChange) {
    score = 0.42;
    note = 'Changes permitted for a fee';
  } else if (/\bflexible\b/.test(text)) {
    score = 0.72;
    note = 'Flexible terms';
  } else if (/\brefundable\b/.test(text)) {
    score = 0.7;
    note = 'Refundable';
  } else if (/\bdeposit\b/.test(text)) {
    score = 0.3;
    note = 'Deposit is retained on cancellation';
  } else {
    return {
      score: NEUTRAL,
      note: 'Cancellation terms could not be interpreted',
      unknown: refundableFlag === null,
    };
  }

  // The supplier's own boolean is authoritative where it exists.
  if (refundableFlag === false) score = Math.min(score, 0.3);
  if (refundableFlag === true) score = Math.max(score, 0.6);
  return { score: clamp01(score), note, unknown: false };
}

/* ------------------------------------------------------------------ *
 * Component 1: travelerPreferenceFit
 * ------------------------------------------------------------------ */

interface PreferenceMatch {
  score: number;
  signals: string[];
}

export function scoreTravelerPreferenceFit(
  result: InventoryResult,
  place: PlaceIntelligence | null,
  profile: TravelerProfile,
): PreferenceMatch {
  const signals: string[] = [];
  let total = 0;
  let matched = 0;

  // Airlines and alliances (flight categories).
  if (result.category === 'flight') {
    const airline = lower(detailString(result, ['airline', 'airlineCode', 'carrier']));
    const preferred = new Set(profile.preferredAirlines.map(lower));
    const alliances = new Set(profile.preferredAlliances.map(lower));
    if (airline && preferred.has(airline)) {
      signals.push(`Preferred airline: ${airline}`);
      matched += 1;
    } else if (alliances.size > 0) {
      // The fixture has no alliance mapping, so this is a hook for live data.
      signals.push('Alliance preference is configured');
      matched += 0.5;
    }
    total += 1;
  }

  // Hotel brands and loyalty.
  if (result.category === 'hotel') {
    const brand = lower(detailString(result, ['brand', 'hotelBrand', 'chain']));
    const preferredBrands = new Set(profile.preferredHotelBrands.map(lower));
    if (brand && preferredBrands.has(brand)) {
      signals.push(`Preferred hotel brand: ${brand}`);
      matched += 1;
    }
    total += 1;
    const loyalty = lower(detailString(result, ['loyaltyProgram', 'program', 'loyalty']));
    if (loyalty) {
      const enrolled = profile.loyaltyPrograms.some(
        (p) => lower(p.program) === loyalty && (p.tier || '').length > 0,
      );
      if (enrolled) {
        signals.push(`Loyalty member: ${loyalty}`);
        matched += 1;
      }
      total += 1;
    }
  }

  // Cuisine and dietary are available to an activity adapter when it includes
  // food; the inventory contract itself has no restaurant category.
  if (result.category === 'activity') {
    const cuisineTags = (detailString(result, ['cuisine', 'cuisines', 'foodType']) ?? '')
      .toLowerCase()
      .split(/[,;/]\s*/)
      .filter(Boolean);
    for (const pref of profile.cuisinePreferences) {
      const normalized = lower(pref);
      if (cuisineTags.some((t) => t.includes(normalized) || normalized.includes(t))) {
        signals.push(`Cuisine match: ${pref}`);
        matched += 1;
      }
      total += 1;
    }
    for (const restrict of profile.dietaryRestrictions) {
      const normalized = lower(restrict);
      if (cuisineTags.some((t) => t.includes(normalized) || normalized.includes(t))) {
        signals.push(`Dietary accommodation: ${restrict}`);
        matched += 1;
      }
      total += 1;
    }
  }

  // Neighborhood preference.
  if (profile.preferredNeighborhoods.length > 0) {
    const preferred = new Set(profile.preferredNeighborhoods.map(lower));
    const neighborhood = place ? lower(neighborhoodOf(place)) : '';
    const detailNeighborhood = lower(detailString(result, ['neighborhood', 'area', 'district', 'location']));
    for (const candidate of [neighborhood, detailNeighborhood]) {
      if (candidate && preferred.has(candidate)) {
        signals.push(`Preferred neighborhood: ${candidate}`);
        matched += 1;
        break;
      }
    }
    total += 1;
  }

  // Trip pace against activity density or transit duration.
  if (profile.tripPace !== '') {
    if (result.category === 'activity') {
      const dur = durationMinutes(result);
      if (dur !== null) {
        const paceScore =
          profile.tripPace === 'relaxed'
            ? dur <= 90 ? 1 : dur <= 180 ? 0.6 : 0.2
            : profile.tripPace === 'packed'
              ? dur >= 240 ? 1 : dur >= 120 ? 0.6 : 0.3
              : 0.7;
        signals.push(`Trip pace (${profile.tripPace}) fit`);
        total += 1;
        matched += paceScore;
      }
    }
  }

  // Cabin class match for flights.
  if (result.category === 'flight' && profile.cabinClass !== '') {
    const cabin = lower(detailString(result, ['cabinClass', 'cabin', 'class']));
    const preferred = lower(profile.cabinClass);
    if (cabin && (cabin.includes(preferred) || preferred.includes(cabin))) {
      signals.push(`Cabin class match: ${preferred}`);
      matched += 1;
    }
    total += 1;
  }

  // Budget ceiling: any option over the max for this category penalizes.
  const budget = profile.budgetByCategory[result.category];
  if (budget && budget.max > 0 && budget.currency === result.currency) {
    const price = comparablePrice(result);
    if (price !== null) {
      if (price <= budget.max) {
        signals.push('Inside stated budget');
        matched += 1;
      } else {
        signals.push('Above stated budget');
        matched -= 0.5;
      }
      total += 1;
    }
  }

  // Luxury preference.
  if (profile.luxuryPreference !== '') {
    const tier = lower(detailString(result, ['propertyTier', 'tier', 'fareBrand']));
    const isPremium = tier === 'premium' || tier === 'flex' || tier === 'plus' || tier === 'business' || tier === 'first';
    const isValue = tier === 'value' || tier === 'basic' || tier === 'economy' || tier === 'standard';
    if (
      (profile.luxuryPreference === 'premium' || profile.luxuryPreference === 'ultra_luxury') && isPremium
    ) {
      signals.push('Premium tier matches luxury preference');
      matched += 1;
    } else if (profile.luxuryPreference === 'standard' && isValue) {
      signals.push('Value tier matches standard preference');
      matched += 1;
    } else if (profile.luxuryPreference === 'standard' && isPremium) {
      signals.push('Premium tier exceeds standard preference');
      matched -= 0.5;
    }
    total += 1;
  }

  // Interests and dislikes from place intelligence.
  if (place) {
    const corpus = [
      place.placeName,
      place.category,
      place.address,
      place.tripadvisorSentimentSummary,
      ...place.travelerHighlights,
      ...place.foursquareAttributes.map((a) => a.replace(/^[a-z_]+:/, '')),
    ]
      .join(' ')
      .toLowerCase();
    for (const interest of profile.interests) {
      if (interest && corpus.includes(lower(interest))) {
        signals.push(`Interest match: ${interest}`);
        matched += 1;
      }
      total += 1;
    }
    for (const dislike of profile.dislikes) {
      if (dislike && corpus.includes(lower(dislike))) {
        signals.push(`Disliked element present: ${dislike}`);
        matched -= 1;
      }
      total += 1;
    }
  }

  if (total === 0) return { score: NEUTRAL, signals: ['No preference axes were testable for this category'] };
  return { score: clamp01(matched / total), signals };
}

/* ------------------------------------------------------------------ *
 * Component 2: priceValueFit
 * ------------------------------------------------------------------ */

export function scorePriceValueFit(
  result: InventoryResult,
  intent: TripIntent,
  profile: TravelerProfile,
): number {
  const price = comparablePrice(result);
  if (price === null) return NEUTRAL;

  const statedBudget = intent.budget?.currency === result.currency ? intent.budget : null;
  const savedBudget = profile.budgetByCategory[result.category];
  const profileBudget = savedBudget?.currency === result.currency ? savedBudget : null;
  const budgetAmount = statedBudget?.amount ?? profileBudget?.max ?? null;
  if (budgetAmount !== null && budgetAmount > 0) {
    const ratio = price / budgetAmount;
    if (ratio <= 0.7) return 0.95;
    if (ratio <= 0.9) return 0.85;
    if (ratio <= 1.1) return 0.7;
    if (ratio <= 1.3) return 0.45;
    if (ratio <= 1.6) return 0.2;
    return 0.05;
  }

  const reference = REFERENCE_PRICE[result.category] ?? 1000;
  const ratio = price / reference;
  if (ratio <= 0.5) return 0.9;
  if (ratio <= 0.75) return 0.8;
  if (ratio <= 1.0) return 0.65;
  if (ratio <= 1.3) return 0.5;
  if (ratio <= 1.7) return 0.35;
  return 0.15;
}

/* ------------------------------------------------------------------ *
 * Component 3: tripadvisorTrustSignal
 *
 * Rating (0..5), review count, recency, sentiment direction, consistency.
 * Never averages with a Foursquare value.
 * ------------------------------------------------------------------ */

export function scoreTripadvisorTrustSignal(place: PlaceIntelligence | null): { score: number; confidence: 'high' | 'medium' | 'low' } {
  if (!place) return { score: NEUTRAL, confidence: 'low' };
  if (place.tripadvisorRating === null && place.tripadvisorReviewCount === null) {
    return { score: NEUTRAL, confidence: 'low' };
  }

  let confidence: 'high' | 'medium' | 'low' = 'high';
  const rating = place.tripadvisorRating ?? 0;
  const reviewCount = place.tripadvisorReviewCount ?? 0;
  const recency = place.tripadvisorReviewRecencyScore ?? 0;
  const { direction, consistency } = parseSentimentSummary(place.tripadvisorSentimentSummary);

  // Rating component: normalized 0..1 against the 0..5 scale.
  const ratingNorm = clamp01(rating / 5);

  // Volume component: log10 to compress, capped at 5000 reviews.
  const volumeNorm = clamp01(Math.log10(1 + Math.max(0, reviewCount)) / Math.log10(5001));

  // Recency component: already 0..1 from the provider.
  const recencyNorm = clamp01(recency);

  // Direction and consistency weights.
  const directionWeight = direction === 'improving' ? 1.05 : direction === 'softening' ? 0.88 : 1;
  const consistencyWeight =
    consistency === 'highly_consistent' ? 1.05 : consistency === 'mixed' ? 0.85 : 1;

  // Composite: rating is primary, volume and recency support it.
  const composite = clamp01(
    ratingNorm * 0.55 + volumeNorm * 0.2 + recencyNorm * 0.15 + (1 - Math.abs(0.5 - ratingNorm)) * 0.1,
  );
  const score = clamp01(composite * directionWeight * consistencyWeight);

  // Confidence drops when the signal is thin.
  if (reviewCount < 50) confidence = 'low';
  else if (reviewCount < 200) confidence = 'medium';

  return { score: round(score, 3), confidence };
}

/* ------------------------------------------------------------------ *
 * Component 4: foursquareGeographicRelevance
 *
 * Distance, category match, neighborhood relevance, popularity.
 * The Foursquare rating (0..10) is NOT used here; it would bleed a
 * non-geographic signal into a geographic component.
 * ------------------------------------------------------------------ */

export function scoreFoursquareGeographicRelevance(
  place: PlaceIntelligence | null,
  context: {
    anchor?: { latitude: number; longitude: number };
    category?: PlaceCategory;
    neighborhood?: string;
  } = {},
): { score: number; confidence: 'high' | 'medium' | 'low' } {
  if (!place) return { score: NEUTRAL, confidence: 'low' };
  if (place.foursquarePopularitySignal === null && place.distanceFromTripLocationKm === null) {
    return { score: NEUTRAL, confidence: 'low' };
  }

  let confidence: 'high' | 'medium' | 'low' = 'high';

  // Proximity: 1 at the door, decays to near-zero at 15 km.
  const distance = place.distanceFromTripLocationKm;
  const anchor = context.anchor ?? (distance !== null ? { latitude: 0, longitude: 0 } : null);
  const proximity =
    distance === null
      ? NEUTRAL
      : distance <= 0.3
        ? 1
        : distance <= 1
          ? 0.92 - ((distance - 0.3) / 0.7) * 0.12
          : distance <= 3
            ? 0.8 - ((distance - 1) / 2) * 0.25
            : distance <= 8
              ? 0.55 - ((distance - 3) / 5) * 0.3
              : distance <= 15
                ? 0.25 - ((distance - 8) / 7) * 0.25
                : 0;

  // Category match: the provider's category is authoritative when a requested
  // category is supplied; otherwise the matched canonical category is still a
  // positive signal, but not a fabricated exact match.
  const categoryMatch = context.category
    ? place.category === context.category ? 1 : 0
    : 0.75;

  // Neighborhood relevance: a requested neighborhood gets an exact match or an
  // explicit mismatch, while an absent request stays neutral.
  const neighborhoodTag = place.foursquareAttributes.find((a) => a.startsWith('neighborhood:'));
  const neighborhood = neighborhoodTag?.slice('neighborhood:'.length).toLowerCase() ?? '';
  const requestedNeighborhood = context.neighborhood?.trim().toLowerCase();
  const neighborhoodRelevance = requestedNeighborhood
    ? neighborhood === requestedNeighborhood ? 1 : 0.25
    : neighborhoodTag ? 0.75 : 0.5;

  // Popularity: 0..1 foot-traffic signal from the provider.
  const popularityNorm = place.foursquarePopularitySignal === null ? NEUTRAL : clamp01(place.foursquarePopularitySignal);

  const score = clamp01(
    proximity * 0.45 + clamp01(categoryMatch) * 0.2 + neighborhoodRelevance * 0.15 + popularityNorm * 0.2,
  );

  if (distance === null) confidence = 'medium';
  if (place.foursquarePopularitySignal === null) confidence = 'medium';

  return { score: round(score, 3), confidence };
}

/* ------------------------------------------------------------------ *
 * Component 5: convenienceLogistics
 *
 * Transit duration, stops, connection ease, baggage friction. Only
 * meaningful for transit categories; neutral otherwise.
 * ------------------------------------------------------------------ */

export function scoreConvenienceLogistics(
  result: InventoryResult,
  place: PlaceIntelligence | null,
): { score: number; confidence: 'high' | 'medium' | 'low' } {
  const transit = TRANSIT_CATEGORIES.includes(result.category);

  if (!transit) {
    return { score: NEUTRAL, confidence: 'medium' };
  }

  let confidence: 'high' | 'medium' | 'low' = 'high';

  const dur = durationMinutes(result);
  const reference = REFERENCE_DURATION[result.category] ?? dur ?? 60;
  const durNorm = dur === null ? NEUTRAL : clamp01(1 - Math.max(0, dur - reference * 0.8) / (reference * 2));

  const stops = detailNumber(result, ['stops', 'stopCount', 'connections']);
  const stopsNorm = stops === null ? NEUTRAL : stops === 0 ? 1 : stops === 1 ? 0.6 : stops === 2 ? 0.3 : 0.1;

  const cabin = lower(detailString(result, ['cabinClass', 'cabin', 'class']));
  const cabinNorm = cabin === 'business' || cabin === 'first' ? 1 : cabin === 'premium_economy' ? 0.8 : 0.65;

  const carryOn = detailNumber(result, ['carryOnBags', 'carryOn', 'handBaggage']);
  const checked = detailNumber(result, ['checkedBags', 'checkedBaggage', 'checked']);
  let baggageNorm = NEUTRAL;
  if (carryOn !== null && checked !== null) {
    baggageNorm = carryOn >= 1 && checked >= 1 ? 1 : carryOn >= 1 ? 0.75 : 0.5;
  } else if (carryOn !== null) {
    baggageNorm = carryOn >= 1 ? 0.85 : 0.55;
  }

  const score = clamp01(durNorm * 0.35 + stopsNorm * 0.25 + cabinNorm * 0.25 + baggageNorm * 0.15);

  if (dur === null && stops === null) confidence = 'low';
  else if (dur === null || stops === null) confidence = 'medium';

  return { score: round(score, 3), confidence };
}

/* ------------------------------------------------------------------ *
 * Component 6: flexibilityCancellation
 * ------------------------------------------------------------------ */

export function scoreFlexibilityCancellation(
  result: InventoryResult,
  _place: PlaceIntelligence | null,
): { score: number; confidence: 'high' | 'medium' | 'low' } {
  const read = readFlexibility(result);
  const score = read.score;
  const confidence = read.unknown ? 'low' : 'high';
  return { score: round(score, 3), confidence };
}

/* ------------------------------------------------------------------ *
 * Component 7: supplierReliability
 *
 * Supplier's own rating and review count only. Tripadvisor and Foursquare
 * are handled in components 3 and 4.
 * ------------------------------------------------------------------ */

export function scoreSupplierReliability(result: InventoryResult): { score: number; confidence: 'high' | 'medium' | 'low' } {
  const rating = result.rating;
  const reviewCount = result.reviewCount;

  if (rating === null && reviewCount === null) {
    return { score: NEUTRAL, confidence: 'low' };
  }

  const ratingNorm = rating === null ? NEUTRAL : clamp01(rating / 5);
  const volumeNorm = reviewCount === null ? NEUTRAL : clamp01(Math.log10(1 + Math.max(0, reviewCount)) / Math.log10(5001));

  const score = clamp01(ratingNorm * 0.7 + volumeNorm * 0.3);
  const confidence = reviewCount !== null && reviewCount >= 100 ? 'high' : 'medium';

  return { score: round(score, 3), confidence };
}

/* ------------------------------------------------------------------ *
 * Full score assembly.
 * ------------------------------------------------------------------ */

export interface ScoreOptionWeights extends WeightOverride {
  [key: string]: number | undefined;
}

function confidenceRank(value: 'high' | 'medium' | 'low'): number {
  return value === 'high' ? 2 : value === 'medium' ? 1 : 0;
}

function lowestConfidence(
  values: readonly ('high' | 'medium' | 'low')[],
): 'high' | 'medium' | 'low' {
  if (values.some((v) => v === 'low')) return 'low';
  if (values.some((v) => v === 'medium')) return 'medium';
  return 'high';
}

function effectiveWeights(override?: WeightOverride): ScoreWeights {
  return resolveWeights(override);
}

function weightedTotal(components: ScoreComponents, weights: ScoreWeights): number {
  const weightSum = COMPONENT_KEYS.reduce((sum, key) => sum + weights[key], 0);
  if (weightSum <= 0) return 50;
  const weighted = COMPONENT_KEYS.reduce((sum, key) => sum + components[key] * weights[key], 0);
  return round(clamp01(weighted / weightSum) * 100, 2);
}

function dedupeStrings(values: readonly string[]): string[] {
  return Array.from(new Set(values.filter((value) => value.trim() !== '')));
}

function componentReason(label: string, value: number): string | null {
  if (value >= 0.78) return label;
  if (value <= 0.3) return `${label} is lower`;
  return null;
}

function ratingReason(result: InventoryResult, place: PlaceIntelligence | null): string | null {
  if (result.rating !== null) return `${result.rating.toFixed(1)} out of 5 supplier rating`;
  if (place?.tripadvisorRating !== null && place?.tripadvisorRating !== undefined) {
    return `Tripadvisor rating ${place.tripadvisorRating.toFixed(1)} out of 5`;
  }
  return null;
}

function explanationFor(
  result: InventoryResult,
  place: PlaceIntelligence | null,
  components: ScoreComponents,
  memorySignals: readonly string[],
  confidence: 'high' | 'medium' | 'low',
): string {
  const reasons: string[] = [];
  const preference = componentReason('your preferences', components.travelerPreferenceFit);
  const value = componentReason('price value', components.priceValueFit);
  const convenience = componentReason('convenience', components.convenienceLogistics);
  const flexibility = componentReason('flexibility', components.flexibilityCancellation);
  const reliability = componentReason('supplier reliability', components.supplierReliability);
  if (preference) reasons.push(preference);
  if (value) reasons.push(value);
  if (convenience) reasons.push(convenience);
  if (flexibility) reasons.push(flexibility);
  if (reliability) reasons.push(reliability);

  const rating = ratingReason(result, place);
  if (rating && components.supplierReliability >= 0.7) reasons.push(rating);

  if (place) {
    if (components.tripadvisorTrustSignal >= 0.78) {
      const ta = place.tripadvisorRating === null ? 'strong Tripadvisor trust signal' : `Tripadvisor ${place.tripadvisorRating.toFixed(1)} out of 5 rating`;
      reasons.push(ta);
    }
    if (components.foursquareGeographicRelevance >= 0.78) reasons.push('strong Foursquare geographic relevance');
  } else {
    reasons.push('place intelligence is unavailable');
  }

  if (memorySignals.length > 0 && components.travelerPreferenceFit >= 0.65) {
    reasons.push('remembered preferences');
  }

  const unique = dedupeStrings(reasons);
  if (unique.length === 0) {
    unique.push('balanced price, convenience, and supplier signals');
  }
  const visible = unique.slice(0, 3);
  const tail = confidence === 'low' ? ' with limited confidence' : confidence === 'medium' ? ' with moderate confidence' : '';
  // This deliberately emits exactly one sentence and never uses a contraction
  // or an em dash. The confidence caveat is part of the traveler-facing truth.
  return `This option is ranked on ${joinReasons(visible)}${tail}.`;
}

function joinReasons(values: readonly string[]): string {
  if (values.length === 1) return values[0];
  if (values.length === 2) return `${values[0]} and ${values[1]}`;
  return `${values.slice(0, -1).join(', ')}, and ${values[values.length - 1]}`;
}

function scoreWithNoMemory(
  result: InventoryResult,
  place: PlaceIntelligence | null,
  intent: TripIntent,
  weights: WeightOverride | undefined,
): ScoredOption {
  const emptyProfile: TravelerProfile = {
    version: 1,
    updatedAt: '',
    memoryEnabled: false,
    preferredAirlines: [],
    preferredAlliances: [],
    cabinClass: '',
    seatPreference: '',
    preferredHotelBrands: [],
    loyaltyPrograms: [],
    cuisinePreferences: [],
    dietaryRestrictions: [],
    preferredNeighborhoods: [],
    tripPace: '',
    budgetByCategory: {},
    luxuryPreference: '',
    companions: [],
    accessibilityNeeds: [],
    interests: [],
    dislikes: [],
    pastTripFeedback: [],
    pendingConsent: [],
  };
  return scoreOption(result, place, emptyProfile, intent, weights);
}

/**
 * Scores one inventory result. The optional fifth argument is an admin weight
 * override; omitted weights resolve to the contract's DEFAULT_WEIGHTS.
 */
export function scoreOption(
  result: InventoryResult,
  place: PlaceIntelligence | null,
  profile: TravelerProfile,
  intent: TripIntent,
  weights?: WeightOverride,
): ScoredOption {
  if (isUnverifiedWebResult(result)) {
    // A retrieved page is a source to inspect, not scored supplier inventory.
    const components: ScoreComponents = { travelerPreferenceFit: NEUTRAL, priceValueFit: NEUTRAL, tripadvisorTrustSignal: NEUTRAL, foursquareGeographicRelevance: NEUTRAL, convenienceLogistics: NEUTRAL, flexibilityCancellation: NEUTRAL, supplierReliability: NEUTRAL };
    return { result, place: null, total: 50, components, memorySignals: [], labels: [], confidence: 'low',
      explanation: `${result.title}: ${formatQuotedPrice(result)}. Suitability, dates, occupancy and availability need confirmation on the source page.` };
  }

  const activeProfile: TravelerProfile = profile.memoryEnabled
    ? profile
    : {
        ...profile,
        preferredAirlines: [],
        preferredAlliances: [],
        cabinClass: '',
        seatPreference: '',
        preferredHotelBrands: [],
        loyaltyPrograms: [],
        cuisinePreferences: [],
        dietaryRestrictions: [],
        preferredNeighborhoods: [],
        tripPace: '',
        budgetByCategory: {},
        luxuryPreference: '',
        interests: [],
        dislikes: [],
        pastTripFeedback: [],
      };

  const preference = scoreTravelerPreferenceFit(result, place, activeProfile);
  const trust = scoreTripadvisorTrustSignal(place);
  const geographic = scoreFoursquareGeographicRelevance(place);
  const convenience = scoreConvenienceLogistics(result, place);
  const flexibility = scoreFlexibilityCancellation(result, place);
  const reliability = scoreSupplierReliability(result);

  // Every value is clamped before any weight is applied. This keeps a malformed
  // adapter value from making a component or total leave the 0..1 / 0..100 range.
  const components: ScoreComponents = {
    travelerPreferenceFit: round(clamp01(preference.score), 3),
    priceValueFit: round(clamp01(scorePriceValueFit(result, intent, activeProfile)), 3),
    tripadvisorTrustSignal: round(clamp01(trust.score), 3),
    foursquareGeographicRelevance: round(clamp01(geographic.score), 3),
    convenienceLogistics: round(clamp01(convenience.score), 3),
    flexibilityCancellation: round(clamp01(flexibility.score), 3),
    supplierReliability: round(clamp01(reliability.score), 3),
  };

  const confidence = lowestConfidence([
    trust.confidence,
    geographic.confidence,
    convenience.confidence,
    flexibility.confidence,
    reliability.confidence,
  ]);
  const memorySignals = profile.memoryEnabled ? dedupeStrings(preference.signals) : [];

  return {
    result,
    place,
    total: weightedTotal(components, effectiveWeights(weights)),
    components,
    explanation: explanationFor(result, place, components, memorySignals, confidence),
    memorySignals,
    labels: [],
    confidence,
  };
}

/* ------------------------------------------------------------------ *
 * Ranking labels.
 * ------------------------------------------------------------------ */

export interface RankInput {
  result: InventoryResult;
  place: PlaceIntelligence | null;
}

export type PlaceByResult =
  | ReadonlyMap<string, PlaceIntelligence>
  | Readonly<Record<string, PlaceIntelligence | null>>
  | ((result: InventoryResult) => PlaceIntelligence | null);

function isTravelerProfile(value: TravelerProfile | PlaceByResult | null): value is TravelerProfile {
  return value !== null && typeof value === 'object' && 'memoryEnabled' in value;
}

function placeForResult(result: InventoryResult, places: PlaceByResult | null | undefined): PlaceIntelligence | null {
  if (!places) return null;
  if (typeof places === 'function') return places(result);
  if (places instanceof Map) return places.get(result.supplierProductId) ?? null;
  if (typeof places === 'object') {
    const record = places as Readonly<Record<string, PlaceIntelligence | null>>;
    return record[result.supplierProductId] ?? null;
  }
  return null;
}

function asRankInputs(
  options: readonly (RankInput | InventoryResult)[],
  places?: PlaceByResult | null,
): RankInput[] {
  return options.map((item) =>
    'result' in item
      ? { result: item.result, place: item.place }
      : { result: item, place: placeForResult(item, places) },
  );
}

function priceFor(option: ScoredOption): number | null {
  return comparablePrice(option.result);
}

function bestIndex<T>(
  options: readonly ScoredOption[],
  valueOf: (option: ScoredOption) => number | null,
  descending: boolean,
): number | null {
  let best: number | null = null;
  let bestValue = descending ? -Infinity : Infinity;
  options.forEach((option, index) => {
    const value = valueOf(option);
    if (value === null || !Number.isFinite(value)) return;
    const better = descending ? value > bestValue : value < bestValue;
    if (better) {
      bestValue = value;
      best = index;
    }
  });
  return best;
}

function premiumScore(option: ScoredOption): number {
  const tier = lower(detailString(option.result, ['propertyTier', 'tier', 'fareBrand', 'cabinClass']));
  const tierScore = tier === 'ultra_luxury' || tier === 'first' ? 1 : tier === 'premium' || tier === 'business' || tier === 'flex' || tier === 'plus' ? 0.8 : tier === 'mid' || tier === 'standard' ? 0.5 : tier === 'value' || tier === 'basic' || tier === 'economy' ? 0.2 : 0.4;
  const explicit = detailNumber(option.result, ['starRating', 'stars']);
  const starScore = explicit === null ? 0.5 : clamp01(explicit / 5);
  return tierScore * 0.65 + starScore * 0.35;
}

function ratedScore(option: ScoredOption): number | null {
  const supplier = option.result.rating;
  const ta = option.place?.tripadvisorRating ?? null;
  if (supplier === null && ta === null) return null;
  // This is a choice of the best available rating, not an average between
  // providers. Tripadvisor and supplier scales are both 0..5 here, but remain
  // separate fields and this label never changes either record.
  return Math.max(supplier ?? 0, ta ?? 0);
}

function addLabel(options: ScoredOption[], index: number | null, label: OptionLabel): void {
  if (index === null) return;
  if (!options[index].labels.includes(label)) options[index].labels.push(label);
}

function assignLabels(options: ScoredOption[]): void {
  // Published pages cannot win inventory recommendation or comparative labels.
  options = options.filter(option => !isUnverifiedWebResult(option.result));
  addLabel(options, options.length > 0 ? 0 : null, 'recommended');

  const compatiblePrices = new Set(options.filter(o => priceFor(o) !== null).map(o => `${o.result.category}|${o.result.currency}|${o.result.startDatetime}|${o.result.endDatetime}|${o.result.travelerCount}`)).size <= 1;
  if (compatiblePrices) addLabel(options, bestIndex(options, priceFor, false), 'lowest_price');
  addLabel(
    options,
    bestIndex(
      options,
      (option) => {
        const price = priceFor(option);
        return !compatiblePrices || price === null ? null : price / Math.max(option.total, 1);
      },
      false,
    ),
    'best_value',
  );
  addLabel(options, bestIndex(options, (option) => scoreFlexibilityCancellation(option.result, option.place).score, true), 'most_flexible');
  addLabel(options, bestIndex(options, premiumScore, true), 'most_premium');
  addLabel(options, bestIndex(options, (option) => durationMinutes(option.result), false), 'fastest');
  addLabel(options, bestIndex(options, ratedScore, true), 'best_rated');
}

export interface RankOptionsConfig {
  places?: PlaceByResult | null;
  weights?: WeightOverride;
}

/** Retain search relevance for web sources; evidence-backed prices precede link-only discoveries. */
function orderOptions(a: ScoredOption, b: ScoredOption): number {
  const aWeb = isUnverifiedWebResult(a.result); const bWeb = isUnverifiedWebResult(b.result);
  if (aWeb !== bWeb) return aWeb ? 1 : -1;
  if (aWeb && bWeb) return Number(hasDisplayPrice(b.result)) - Number(hasDisplayPrice(a.result));
  return b.total - a.total || a.result.title.localeCompare(b.result.title);
}

/**
 * Ranks a set of inventory options. Each label is assigned from the option data
 * after all options have been scored, which is required for comparative labels.
 */
export function rankOptions(
  options: readonly (RankInput | InventoryResult)[],
  profile: TravelerProfile,
  intent: TripIntent,
  weights?: WeightOverride,
): ScoredOption[];
export function rankOptions(
  results: readonly InventoryResult[],
  places: PlaceByResult | null,
  profile: TravelerProfile,
  intent: TripIntent,
  weights?: WeightOverride,
): ScoredOption[];
export function rankOptions(
  options: readonly (RankInput | InventoryResult)[],
  profileOrPlaces: TravelerProfile | PlaceByResult | null,
  intentOrProfile: TripIntent | TravelerProfile,
  weightsOrIntent?: WeightOverride | TripIntent,
  finalWeights?: WeightOverride,
): ScoredOption[] {
  let profile: TravelerProfile;
  let intent: TripIntent;
  let places: PlaceByResult | null | undefined;
  let weights: WeightOverride | undefined;

  if (isTravelerProfile(profileOrPlaces)) {
    profile = profileOrPlaces;
    intent = intentOrProfile as TripIntent;
    places = null;
    weights = weightsOrIntent as WeightOverride | undefined;
  } else {
    places = profileOrPlaces;
    profile = intentOrProfile as TravelerProfile;
    intent = weightsOrIntent as TripIntent;
    weights = finalWeights;
  }

  const ranked = asRankInputs(options, places)
    .map(({ result, place }) => scoreOption(result, place, profile, intent, weights))
    .sort(orderOptions);
  assignLabels(ranked);
  return ranked;
}

/** Convenience overload for callers that prefer a config object. */
export function rankOptionsWithConfig(
  options: readonly (RankInput | InventoryResult)[],
  profile: TravelerProfile,
  intent: TripIntent,
  config: RankOptionsConfig = {},
): ScoredOption[] {
  const inputs = asRankInputs(options, config.places ?? null);
  const ranked = inputs
    .map(({ result, place }) => scoreOption(result, place, profile, intent, config.weights))
    .sort(orderOptions);
  assignLabels(ranked);
  return ranked;
}

/* ------------------------------------------------------------------ *
 * Side-by-side comparison.
 * ------------------------------------------------------------------ */

export type TradeoffWinner = 'a' | 'b' | 'tie';

export interface OptionTradeoff {
  dimension: string;
  a: string;
  b: string;
  winner: TradeoffWinner;
}

export interface OptionComparison {
  a: ScoredOption;
  b: ScoredOption;
  tradeoffs: OptionTradeoff[];
  summary: string;
}

function winnerFor(a: number | null, b: number | null, higherIsBetter: boolean): TradeoffWinner {
  if (a === null || b === null) return 'tie';
  if (Math.abs(a - b) < 0.005) return 'tie';
  if (higherIsBetter) return a > b ? 'a' : 'b';
  return a < b ? 'a' : 'b';
}

function winnerText(winner: TradeoffWinner, aName: string, bName: string): string {
  return winner === 'a' ? aName : winner === 'b' ? bName : 'both options';
}

function confidenceValue(value: 'high' | 'medium' | 'low'): number {
  return confidenceRank(value) / 2;
}

export function compareOptions(a: ScoredOption, b: ScoredOption): OptionComparison {
  const aPrice = priceFor(a);
  const bPrice = priceFor(b);
  const aDuration = durationMinutes(a.result);
  const bDuration = durationMinutes(b.result);
  const aFlex = scoreFlexibilityCancellation(a.result, a.place).score;
  const bFlex = scoreFlexibilityCancellation(b.result, b.place).score;
  const aRating = ratedScore(a);
  const bRating = ratedScore(b);
  const aDistance = a.place?.distanceFromTripLocationKm ?? null;
  const bDistance = b.place?.distanceFromTripLocationKm ?? null;

  const tradeoffs: OptionTradeoff[] = [
    {
      dimension: 'total score',
      a: `${a.total.toFixed(1)} out of 100`,
      b: `${b.total.toFixed(1)} out of 100`,
      winner: winnerFor(a.total, b.total, true),
    },
    {
      dimension: 'price',
      a: aPrice === null ? 'price unavailable' : formatMoney(aPrice, a.result.currency),
      b: bPrice === null ? 'price unavailable' : formatMoney(bPrice, b.result.currency),
      winner: a.result.currency === b.result.currency && a.result.category === b.result.category && a.result.startDatetime === b.result.startDatetime && a.result.endDatetime === b.result.endDatetime && a.result.travelerCount === b.result.travelerCount ? winnerFor(aPrice, bPrice, false) : 'tie',
    },
    {
      dimension: 'cancellation flexibility',
      a: readFlexibility(a.result).note,
      b: readFlexibility(b.result).note,
      winner: winnerFor(aFlex, bFlex, true),
    },
    {
      dimension: 'duration',
      a: aDuration === null ? 'duration unavailable' : formatDuration(aDuration),
      b: bDuration === null ? 'duration unavailable' : formatDuration(bDuration),
      winner: winnerFor(aDuration, bDuration, false),
    },
    {
      dimension: 'rating',
      a: aRating === null ? 'rating unavailable' : `${aRating.toFixed(1)} out of 5 available rating`,
      b: bRating === null ? 'rating unavailable' : `${bRating.toFixed(1)} out of 5 available rating`,
      winner: winnerFor(aRating, bRating, true),
    },
    {
      dimension: 'distance',
      a: aDistance === null ? 'distance unavailable' : `${aDistance.toFixed(2)} km`,
      b: bDistance === null ? 'distance unavailable' : `${bDistance.toFixed(2)} km`,
      winner: winnerFor(aDistance, bDistance, false),
    },
    {
      dimension: 'confidence',
      a: a.confidence,
      b: b.confidence,
      winner: winnerFor(confidenceValue(a.confidence), confidenceValue(b.confidence), true),
    },
  ];

  const winsA = tradeoffs.filter((t) => t.winner === 'a').length;
  const winsB = tradeoffs.filter((t) => t.winner === 'b').length;
  const summary =
    winsA === winsB
      ? `${a.result.title} and ${b.result.title} trade off across price, score, flexibility, and convenience.`
      : `${winnerText(winsA > winsB ? 'a' : 'b', a.result.title, b.result.title)} leads on ${Math.max(winsA, winsB)} of ${tradeoffs.length} measured tradeoffs.`;

  return { a, b, tradeoffs, summary };
}
