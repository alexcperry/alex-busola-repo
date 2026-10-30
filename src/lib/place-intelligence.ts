/**
 * Place Intelligence Agent (spec 5.5, 8, 9, 10).
 *
 * Two providers, kept strictly separate end to end:
 *   - Tripadvisor Terra  -> ratings, review counts, review recency, sentiment
 *   - Foursquare Places  -> place identity, geography, attributes, popularity
 *
 * Hard rules encoded here:
 *  - Spec 10.1: the two providers' ratings are NEVER averaged. They are not even
 *    on the same scale: Tripadvisor is 0..5, Foursquare is 0..10. Each provider
 *    gets its own normalized signal and they are returned side by side.
 *  - No live credential exists in this sandbox, so live mode returns an explicit
 *    unavailable error. A live record is never fabricated (spec 15.2).
 *  - `isLiveData` is always false on a mock record, and `sourceAttribution` is
 *    never empty while a provider's data is present (spec 8.5, 9.1).
 *  - Deterministic: every varying value is seeded from a hash of the place name.
 *    No Math.random, no network, no filesystem, no new dependencies.
 */
import type { PlaceCategory, PlaceIntelligence } from '@/lib/contract';
import { PLACE_CATEGORIES } from '@/lib/contract';

/* ------------------------------------------------------------------ *
 * Attribution. Rendered verbatim by the UI (spec 8.5, 9.1).
 * ------------------------------------------------------------------ */

export const TRIPADVISOR_ATTRIBUTION = 'Ratings and reviews by Tripadvisor';
export const FOURSQUARE_ATTRIBUTION = 'Place data by Foursquare';

/**
 * Demo marker. These rows are plausible inventions written for the sandbox,
 * not licensed Tripadvisor or Foursquare content, and they say so.
 */
export const FIXTURE_ATTRIBUTION =
  'fixture: true (Busola demo sandbox fixture data, not licensed Tripadvisor or Foursquare content)';

/* ------------------------------------------------------------------ *
 * Provider surface types.
 * ------------------------------------------------------------------ */

export type PlaceProviderMode = 'mock' | 'live';

export interface PlaceProviderError {
  code: string;
  message: string;
}

export type ProviderResponse<T> = { ok: true; data: T } | { ok: false; error: PlaceProviderError };

export interface PlaceLookupOptions {
  /** Mock is the sandbox default. 'live' always returns an unavailable error. */
  mode?: PlaceProviderMode;
  /** Overridable only so callers can pin a deterministic stamp. */
  now?: string;
  /** Radius for proximity work. Default 50 km. */
  radiusKm?: number;
}

/** A geographic anchor: the traveler's hotel, current location, or a city. */
export interface PlaceAnchor {
  /** Free text: a hotel name, a fixture place name, or a city name. */
  label?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
}

export type ItineraryTimeBlock =
  | 'early_morning'
  | 'morning'
  | 'midday'
  | 'afternoon'
  | 'evening'
  | 'late_night'
  | 'any';

/** Tripadvisor Terra location record. Ratings live on a 0..5 scale. */
export interface TripadvisorLocationRecord {
  provider: 'tripadvisor';
  locationId: string;
  name: string;
  /** Tripadvisor's own taxonomy, not the contract's PlaceCategory. */
  tripadvisorCategory: 'restaurants' | 'hotels' | 'attractions';
  /** Contract category, carried so cross-provider matching can compare. */
  placeCategory: PlaceCategory;
  addressString: string;
  latitude: number;
  longitude: number;
  /** 0..5. Never averaged with a Foursquare value. */
  rating: number;
  reviewCount: number;
  ratingImageUrl: string;
  sentimentSummary: string;
  sentimentDirection: SentimentDirection;
  /** 0..1 agreement across reviews. */
  reviewConsistency: number;
  /** 0..1 how recent the review flow is. */
  reviewRecencyScore: number;
  travelerHighlights: string[];
  photoUrls: string[];
  attribution: string;
  fixture: true;
  isLiveData: false;
  sourceTimestamp: string;
}

/** Foursquare Places record. Ratings live on a 0..10 scale. */
export interface FoursquarePlaceRecord {
  provider: 'foursquare';
  fsqPlaceId: string;
  name: string;
  /** Foursquare's own taxonomy labels. */
  foursquareCategories: string[];
  /** Contract category, carried so cross-provider matching can compare. */
  placeCategory: PlaceCategory;
  formattedAddress: string;
  neighborhood: string;
  latitude: number;
  longitude: number;
  /** 0..10. Never averaged with a Tripadvisor value. */
  rating: number | null;
  /** 0..1 foot-traffic style popularity. */
  popularity: number;
  attributes: string[];
  photoUrls: string[];
  attribution: string;
  fixture: true;
  isLiveData: false;
  sourceTimestamp: string;
}

export type SentimentDirection = 'improving' | 'steady' | 'softening' | 'unknown';
export type SentimentConsistency = 'highly_consistent' | 'mostly_consistent' | 'mixed' | 'unknown';

/* ------------------------------------------------------------------ *
 * Deterministic seeding. FNV-1a over the place name, one salt per field,
 * so no two fields are transforms of each other.
 * ------------------------------------------------------------------ */

function hash32(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 0..1, seeded by the place name plus a field salt. */
function unit(name: string, salt: string): number {
  return (hash32(`${salt}|${name}`) % 100000) / 100000;
}

function pick<T>(pool: readonly T[], name: string, salt: string): T {
  return pool[hash32(`${salt}|${name}`) % pool.length];
}

function pickMany<T>(pool: readonly T[], name: string, salt: string, count: number): T[] {
  const take = Math.min(count, pool.length);
  const out: T[] = [];
  let cursor = hash32(`${salt}|${name}`) % pool.length;
  for (let i = 0; i < take; i += 1) {
    out.push(pool[cursor % pool.length]);
    cursor += 1 + (hash32(`${salt}|${name}|${i}`) % (pool.length - 1 || 1));
  }
  return Array.from(new Set(out)).slice(0, take);
}

function round(value: number, places: number): number {
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function slugify(value: string): string {
  return stripDiacritics(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/* ------------------------------------------------------------------ *
 * Name normalization and duplicate detection.
 * ------------------------------------------------------------------ */

/**
 * Generic words that carry no identity. Two different restaurants both called
 * "... Kitchen" are not the same place, so these are dropped before matching.
 */
const NAME_STOPWORDS = new Set([
  'the', 'le', 'la', 'les', 'el', 'il', 'de', 'du', 'des', 'da', 'di', 'al', 'and', 'et',
  'of', 'a', 'an', 'at', 'on', 'in', 'restaurant', 'ristorante', 'trattoria', 'cafe',
  'bar', 'hotel', 'resort', 'suites', 'suite', 'house', 'room', 'rooms', 'lounge', 'club',
  'grill', 'kitchen', 'terrace', 'deck', 'table', 'bistro', 'meyhane', 'villas', 'villa',
  'residence', 'residences', 'tour', 'tours', 'walk', 'street', 'row', 'lanes', 'site',
]);

/** Lowercased, diacritic-free, punctuation-free. Used for exact comparison. */
export function normalizePlaceName(name: string): string {
  return stripDiacritics(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

/** Identity tokens only: normalized, stopwords removed, de-duplicated. */
export function placeNameTokens(name: string): string[] {
  const tokens = normalizePlaceName(name)
    .split(' ')
    .filter((t) => t.length > 1 && !NAME_STOPWORDS.has(t));
  // Fall back to the raw normalized tokens when a name is nothing but stopwords.
  const usable = tokens.length > 0 ? tokens : normalizePlaceName(name).split(' ').filter(Boolean);
  return Array.from(new Set(usable));
}

/** Sorensen-Dice over identity tokens. 0..1. */
export function nameSimilarity(a: string, b: string): number {
  if (normalizePlaceName(a) === normalizePlaceName(b)) return 1;
  const ta = new Set(placeNameTokens(a));
  const tb = new Set(placeNameTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  ta.forEach((t) => {
    if (tb.has(t)) shared += 1;
  });
  return (2 * shared) / (ta.size + tb.size);
}

const EARTH_RADIUS_KM = 6371.0088;

export function haversineKm(
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLon = (bLon - aLon) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

export interface PlaceMatchCandidate {
  name: string;
  latitude: number;
  longitude: number;
  category?: PlaceCategory | null;
}

export type PlaceMatchInput =
  | PlaceMatchCandidate
  | PlaceIntelligence
  | TripadvisorLocationRecord
  | FoursquarePlaceRecord;

function asCandidate(input: PlaceMatchInput): PlaceMatchCandidate {
  if ('placeName' in input) {
    return {
      name: input.placeName,
      latitude: input.latitude,
      longitude: input.longitude,
      category: input.category,
    };
  }
  if ('placeCategory' in input) {
    return {
      name: input.name,
      latitude: input.latitude,
      longitude: input.longitude,
      category: input.placeCategory,
    };
  }
  return input;
}

export interface SamePlaceVerdict {
  same: boolean;
  nameSimilarity: number;
  distanceKm: number;
  /** Which rule decided it, so the admin surface can show the reasoning. */
  rule: 'exact_name_near' | 'similar_name_colocated' | 'category_conflict' | 'too_far' | 'name_mismatch';
}

/**
 * Cross-provider duplicate detection: normalized name plus geographic
 * proximity. Tripadvisor and Foursquare disagree on spelling and on the exact
 * pin, so neither axis alone is trusted.
 */
export function samePlaceVerdict(a: PlaceMatchInput, b: PlaceMatchInput): SamePlaceVerdict {
  const x = asCandidate(a);
  const y = asCandidate(b);
  const sim = nameSimilarity(x.name, y.name);
  const distanceKm = round(haversineKm(x.latitude, x.longitude, y.latitude, y.longitude), 4);
  const exact = normalizePlaceName(x.name) === normalizePlaceName(y.name);
  const categoriesConflict =
    x.category != null && y.category != null && x.category !== y.category;

  // A hotel and its restaurant share a pin and often a name fragment, so a
  // category conflict demands an exact name and a very tight pin.
  if (categoriesConflict) {
    if (exact && distanceKm <= 0.15) {
      return { same: true, nameSimilarity: sim, distanceKm, rule: 'exact_name_near' };
    }
    return { same: false, nameSimilarity: sim, distanceKm, rule: 'category_conflict' };
  }
  if (exact && distanceKm <= 1) {
    return { same: true, nameSimilarity: sim, distanceKm, rule: 'exact_name_near' };
  }
  if (sim >= 0.6 && distanceKm <= 0.25) {
    return { same: true, nameSimilarity: sim, distanceKm, rule: 'similar_name_colocated' };
  }
  if (sim >= 0.6) {
    return { same: false, nameSimilarity: sim, distanceKm, rule: 'too_far' };
  }
  return { same: false, nameSimilarity: sim, distanceKm, rule: 'name_mismatch' };
}

export function isSamePlace(a: PlaceMatchInput, b: PlaceMatchInput): boolean {
  return samePlaceVerdict(a, b).same;
}

export function isPlaceCategory(value: unknown): value is PlaceCategory {
  return typeof value === 'string' && (PLACE_CATEGORIES as readonly string[]).includes(value);
}

/* ------------------------------------------------------------------ *
 * Fixture set. Plausible demo places across twelve destinations and all
 * six place categories. Invented, not scraped: see FIXTURE_ATTRIBUTION.
 * ------------------------------------------------------------------ */

type FixtureRow = readonly [
  name: string,
  category: PlaceCategory,
  city: string,
  country: string,
  address: string,
  neighborhood: string,
  latitude: number,
  longitude: number,
  tags: readonly string[],
  highlights: readonly string[],
  priceTier: 1 | 2 | 3 | 4,
];

const FIXTURE_ROWS: readonly FixtureRow[] = [
  // --- Paris ---
  ['Le Jardin Saint-Honore', 'restaurant', 'Paris', 'France', '212 Rue Saint-Honore, 75001 Paris', '1er Arrondissement', 48.8656, 2.3331, ['fine dining', 'french', 'wine', 'tasting menu'], ['Courtyard garden tables', 'Seasonal tasting menu', 'Sommelier pairings'], 4],
  ['Hotel Rivoli Lumiere', 'hotel', 'Paris', 'France', '9 Rue de Rivoli, 75004 Paris', 'Le Marais', 48.8559, 2.3570, ['design', 'spa', 'views', 'luxury'], ['Rooftop plunge pool', 'Quiet courtyard rooms', 'Walkable to the Marais galleries'], 4],
  ['Galerie Pont Neuf', 'attraction', 'Paris', 'France', '3 Quai du Louvre, 75001 Paris', 'Louvre', 48.8584, 2.3410, ['art', 'museums', 'architecture', 'photography'], ['Impressionist rooms are quiet before noon', 'Seine-facing windows', 'Timed entry recommended'], 2],
  ['Seine Sunset Cruise Atelier', 'activity', 'Paris', 'France', 'Port de Suffren, 75007 Paris', 'Tour Eiffel', 48.8600, 2.2930, ['views', 'photography', 'walking tour', 'family friendly'], ['Golden hour departure', 'Small open-deck boats', 'Guide speaks English and French'], 2],
  ['Bar Montaigne Vingt', 'nightlife', 'Paris', 'France', '20 Avenue Montaigne, 75008 Paris', 'Champs-Elysees', 48.8664, 2.3045, ['cocktails', 'live music', 'luxury'], ['Jazz trio on weekends', 'Reservation essential after nine', 'Classic cocktail list'], 4],
  ['Maison Faubourg Select', 'shopping', 'Paris', 'France', '48 Rue du Faubourg Saint-Honore, 75008 Paris', 'Faubourg Saint-Honore', 48.8700, 2.3160, ['shopping', 'design', 'luxury'], ['Personalized tailoring appointments', 'Quietest on weekday mornings', 'Leather workshop upstairs'], 4],

  // --- London ---
  ['The Mayfair Larder', 'restaurant', 'London', 'United Kingdom', '14 Mount Street, London W1K', 'Mayfair', 51.5100, -0.1498, ['fine dining', 'seafood', 'wine'], ['Shellfish counter', 'Pre-theatre menu', 'Attentive but unhurried service'], 4],
  ['Belgrave Court House', 'hotel', 'London', 'United Kingdom', '2 Chesham Place, London SW1X', 'Belgravia', 51.4985, -0.1535, ['luxury', 'spa', 'design'], ['Townhouse suites with garden access', 'Spa is guest-only', 'Short walk to Hyde Park'], 4],
  ['Southbank Observatory Walk', 'attraction', 'London', 'United Kingdom', 'Belvedere Road, London SE1', 'South Bank', 51.5045, -0.1195, ['views', 'architecture', 'photography', 'family friendly'], ['Clear river views at dusk', 'Step-free route throughout', 'Busy on weekend afternoons'], 1],
  ['Thames Heritage Skiff Tour', 'activity', 'London', 'United Kingdom', 'Victoria Embankment, London WC2', 'Westminster', 51.5080, -0.1220, ['history', 'walking tour', 'photography'], ['Ninety minute narrated route', 'Covered seating in poor weather', 'Guides are river historians'], 2],
  ['Soho Brass Room', 'nightlife', 'London', 'United Kingdom', '31 Greek Street, London W1D', 'Soho', 51.5135, -0.1320, ['live music', 'cocktails', 'nightlife'], ['Brass band sets on Thursdays', 'Standing room only late', 'Cash-free bar'], 3],
  ['Burlington Arcade Edit', 'shopping', 'London', 'United Kingdom', '51 Piccadilly, London W1J', 'Piccadilly', 51.5075, -0.1397, ['shopping', 'luxury', 'architecture'], ['Covered Victorian arcade', 'Watch and jewellery specialists', 'Quiet early on Sundays'], 4],

  // --- Bodrum ---
  ['Yalikavak Fish Terrace', 'restaurant', 'Bodrum', 'Turkey', 'Yalikavak Marina, Bodrum', 'Yalikavak', 37.1100, 27.2960, ['seafood', 'local cuisine', 'views', 'wine'], ['Catch of the day at the counter', 'Marina sunset tables', 'Meze selection is the highlight'], 3],
  ['Paradise Bay Retreat', 'hotel', 'Bodrum', 'Turkey', 'Golturkbuku, Bodrum', 'Golturkbuku', 37.1230, 27.3540, ['beach', 'spa', 'luxury', 'views'], ['Private swimming platforms', 'Hammam and spa on site', 'Boat transfer to Bodrum town'], 4],
  ['Bodrum Castle Promenade', 'attraction', 'Bodrum', 'Turkey', 'Cumhuriyet Caddesi, Bodrum', 'Bodrum Center', 37.0320, 27.4290, ['history', 'museums', 'architecture', 'photography'], ['Underwater archaeology collection', 'Harbour views from the ramparts', 'Shade is limited at midday'], 2],
  ['Gulet Day Charter Aegean', 'activity', 'Bodrum', 'Turkey', 'Bodrum Marina, Bodrum', 'Bodrum Center', 37.0290, 27.4250, ['sailing', 'beach', 'diving', 'family friendly'], ['Traditional wooden gulet', 'Lunch cooked on board', 'Three swimming stops'], 3],
  ['Kumbahce Shore Lounge', 'nightlife', 'Bodrum', 'Turkey', 'Kumbahce Mahallesi, Bodrum', 'Kumbahce', 37.0360, 27.4330, ['cocktails', 'nightlife', 'beach club', 'live music'], ['Beachfront seating', 'Live set after eleven', 'Table minimums on weekends'], 3],
  ['Bodrum Bazaar Artisans', 'shopping', 'Bodrum', 'Turkey', 'Kale Caddesi, Bodrum', 'Bodrum Center', 37.0335, 27.4275, ['markets', 'shopping', 'local cuisine'], ['Leather sandal makers', 'Spice and dried fruit stalls', 'Haggling is expected'], 2],

  // --- Mykonos ---
  ['Alemagou Table', 'restaurant', 'Mykonos', 'Greece', 'Ftelia Beach, Mykonos', 'Ftelia', 37.4560, 25.3660, ['seafood', 'local cuisine', 'beach club', 'wine'], ['Beachfront long lunch', 'Greek wine list', 'Afternoon service runs late'], 4],
  ['Agios Ioannis Cliff Suites', 'hotel', 'Mykonos', 'Greece', 'Agios Ioannis, Mykonos', 'Agios Ioannis', 37.4230, 25.3180, ['views', 'luxury', 'beach', 'spa'], ['Sunset-facing terraces', 'Private plunge pools', 'Shuttle to Mykonos Town'], 4],
  ['Little Venice Windmills Walk', 'attraction', 'Mykonos', 'Greece', 'Kato Myli, Mykonos Town', 'Mykonos Town', 37.4450, 25.3250, ['views', 'architecture', 'photography', 'history'], ['Best light an hour before sunset', 'Narrow lanes, flat shoes advised', 'Crowded in high season'], 1],
  ['Delos Archaeology Sail', 'activity', 'Mykonos', 'Greece', 'Old Port, Mykonos', 'Mykonos Town', 37.4480, 25.3290, ['history', 'sailing', 'walking tour', 'museums'], ['Licensed archaeologist guide', 'Morning departures are cooler', 'Minimal shade on the island'], 3],
  ['Scorpios Sunset Deck', 'nightlife', 'Mykonos', 'Greece', 'Paraga Beach, Mykonos', 'Paraga', 37.4100, 25.3480, ['beach club', 'live music', 'cocktails', 'nightlife'], ['Sunset ritual with live percussion', 'Daybeds book out early', 'Smart beach dress code'], 4],
  ['Matogianni Boutique Row', 'shopping', 'Mykonos', 'Greece', 'Matogianni Street, Mykonos Town', 'Mykonos Town', 37.4455, 25.3280, ['shopping', 'design', 'luxury'], ['Greek designer resort wear', 'Open late in summer', 'Jewellery ateliers at the north end'], 3],

  // --- Santorini ---
  ['Caldera Vine Kitchen', 'restaurant', 'Santorini', 'Greece', 'Oia Main Street, Santorini', 'Oia', 36.4615, 25.3760, ['fine dining', 'wine', 'views', 'local cuisine'], ['Assyrtiko wine flights', 'Caldera-edge tables', 'Sunset seating books weeks ahead'], 4],
  ['Imerovigli Cave Villas', 'hotel', 'Santorini', 'Greece', 'Imerovigli, Santorini', 'Imerovigli', 36.4340, 25.4210, ['views', 'luxury', 'spa', 'design'], ['Carved cave suites', 'Infinity pools face the caldera', 'Many steps, limited step-free access'], 4],
  ['Akrotiri Excavation Site Walk', 'attraction', 'Santorini', 'Greece', 'Akrotiri, Santorini', 'Akrotiri', 36.3515, 25.4030, ['history', 'museums', 'architecture'], ['Bronze age streets under cover', 'Fully shaded route', 'Guided slots fill by midday'], 2],
  ['Catamaran Caldera Cruise', 'activity', 'Santorini', 'Greece', 'Vlychada Marina, Santorini', 'Vlychada', 36.3400, 25.4330, ['sailing', 'views', 'diving', 'photography'], ['Hot springs swim stop', 'Barbecue lunch on deck', 'Afternoon departure catches the sunset'], 3],
  ['Fira Rooftop Cellar', 'nightlife', 'Santorini', 'Greece', 'Ypapantis Street, Fira', 'Fira', 36.4165, 25.4320, ['wine', 'cocktails', 'views'], ['Volcanic wine by the glass', 'Small rooftop, arrive early', 'Quieter than the Fira main strip'], 3],
  ['Oia Ceramics Atelier', 'shopping', 'Santorini', 'Greece', 'Nikolaou Nomikou, Oia', 'Oia', 36.4625, 25.3745, ['shopping', 'design', 'markets'], ['Studio-fired pieces', 'Shipping arranged in store', 'Open through the afternoon'], 2],

  // --- Dubai ---
  ['Dunes Grill Jumeirah', 'restaurant', 'Dubai', 'United Arab Emirates', 'Jumeirah Beach Road, Dubai', 'Jumeirah', 25.2090, 55.2460, ['fine dining', 'seafood', 'local cuisine'], ['Charcoal grill counter', 'Terrace faces the beach', 'Alcohol-free menu available'], 4],
  ['Marina Crescent Tower Hotel', 'hotel', 'Dubai', 'United Arab Emirates', 'Dubai Marina Walk, Dubai', 'Dubai Marina', 25.0800, 55.1400, ['luxury', 'views', 'spa', 'family friendly'], ['Marina-view high floors', 'Three pools including a kids pool', 'Metro station at the door'], 4],
  ['Downtown Fountain Boardwalk', 'attraction', 'Dubai', 'United Arab Emirates', 'Mohammed Bin Rashid Boulevard, Dubai', 'Downtown Dubai', 25.1950, 55.2750, ['views', 'architecture', 'photography', 'family friendly'], ['Fountain shows every half hour', 'Fully step-free promenade', 'Cooler after sunset'], 1],
  ['Al Marmoom Desert Safari', 'activity', 'Dubai', 'United Arab Emirates', 'Al Qudra Road, Dubai', 'Al Marmoom', 24.8600, 55.3600, ['desert', 'photography', 'family friendly', 'walking tour'], ['Conservation reserve route', 'Falconry demonstration', 'Dune drive is optional'], 3],
  ['Palm Skyline Terrace', 'nightlife', 'Dubai', 'United Arab Emirates', 'Palm Jumeirah Crescent, Dubai', 'Palm Jumeirah', 25.1300, 55.1170, ['cocktails', 'views', 'luxury', 'nightlife'], ['Skyline views across the bay', 'Resident DJ from ten', 'Smart dress enforced'], 4],
  ['Gold Souk Heritage Lanes', 'shopping', 'Dubai', 'United Arab Emirates', 'Sikkat Al Khail Road, Deira', 'Deira', 25.2690, 55.2960, ['markets', 'shopping', 'history'], ['Gold sold by weight', 'Covered walkways', 'Quietest in the early evening'], 2],

  // --- Milan ---
  ['Trattoria Brera Quindici', 'restaurant', 'Milan', 'Italy', 'Via Brera 15, 20121 Milan', 'Brera', 45.4720, 9.1880, ['local cuisine', 'wine', 'family friendly'], ['Risotto alla milanese is the order', 'Courtyard tables in summer', 'Family run for three generations'], 3],
  ['Montenapoleone Residenza', 'hotel', 'Milan', 'Italy', 'Via Montenapoleone 8, 20121 Milan', 'Quadrilatero della Moda', 45.4690, 9.1950, ['luxury', 'design', 'shopping', 'spa'], ['Apartment-style suites', 'Steps from the fashion quadrilateral', 'Breakfast served in the courtyard'], 4],
  ['Duomo Rooftop Terraces', 'attraction', 'Milan', 'Italy', 'Piazza del Duomo, 20122 Milan', 'Duomo', 45.4642, 9.1916, ['architecture', 'views', 'history', 'photography'], ['Walk among the spires', 'Lift avoids two hundred steps', 'Earliest slot is the quietest'], 2],
  ['Navigli Design Walking Tour', 'activity', 'Milan', 'Italy', 'Naviglio Grande, 20144 Milan', 'Navigli', 45.4510, 9.1740, ['design', 'walking tour', 'art', 'architecture'], ['Studio visits along the canal', 'Two hours, flat route', 'Ends at an aperitivo bar'], 2],
  ['Porta Nuova Sky Bar', 'nightlife', 'Milan', 'Italy', 'Piazza Gae Aulenti, 20124 Milan', 'Porta Nuova', 45.4840, 9.1900, ['cocktails', 'views', 'design'], ['Aperitivo from six', 'Terrace faces the towers', 'Booking needed Thursday to Saturday'], 3],
  ['Galleria Vittorio Boutiques', 'shopping', 'Milan', 'Italy', 'Galleria Vittorio Emanuele II, 20121 Milan', 'Duomo', 45.4660, 9.1900, ['shopping', 'luxury', 'architecture'], ['Glass-roofed arcade', 'Historic cafes under the dome', 'Open walkway at all hours'], 4],

  // --- Monaco ---
  ['Larvotto Sea Grill', 'restaurant', 'Monaco', 'Monaco', 'Avenue Princesse Grace, 98000 Monaco', 'Larvotto', 43.7470, 7.4320, ['seafood', 'fine dining', 'views', 'wine'], ['Beachfront terrace', 'Whole fish carved at the table', 'Lunch is the better value service'], 4],
  ["Carre d'Or Palace Hotel", 'hotel', 'Monaco', 'Monaco', 'Avenue de Monte-Carlo, 98000 Monaco', 'Monte-Carlo', 43.7395, 7.4280, ['luxury', 'spa', 'views'], ['Harbour-facing suites', 'Thermal spa access included', 'Chauffeur service on request'], 4],
  ["Prince's Palace Ramparts", 'attraction', 'Monaco', 'Monaco', 'Place du Palais, 98000 Monaco', 'Monaco-Ville', 43.7315, 7.4205, ['history', 'architecture', 'views', 'museums'], ['Changing of the guard at midday', 'State apartments open seasonally', 'Steep approach from the port'], 2],
  ['Formula Circuit Heritage Drive', 'activity', 'Monaco', 'Monaco', 'Boulevard Albert 1er, 98000 Monaco', 'La Condamine', 43.7345, 7.4210, ['walking tour', 'history', 'photography'], ['Follows the street circuit', 'Tunnel and harbour chicane on foot', 'Ninety minutes with a guide'], 2],
  ['Casino Square Lounge', 'nightlife', 'Monaco', 'Monaco', 'Place du Casino, 98000 Monaco', 'Monte-Carlo', 43.7398, 7.4275, ['cocktails', 'luxury', 'nightlife', 'live music'], ['Terrace overlooks the casino', 'Jacket preferred after eight', 'Piano sets midweek'], 4],
  ['Metropole Golden Circle', 'shopping', 'Monaco', 'Monaco', 'Avenue des Beaux-Arts, 98000 Monaco', 'Monte-Carlo', 43.7390, 7.4265, ['shopping', 'luxury', 'design'], ['Concentrated luxury houses', 'Personal shopping by appointment', 'Air-conditioned throughout'], 4],

  // --- Saint Tropez ---
  ['La Ponche Courtyard', 'restaurant', 'Saint Tropez', 'France', 'Place du Revelin, 83990 Saint-Tropez', 'Vieux Port', 43.2720, 6.6410, ['fine dining', 'seafood', 'wine', 'local cuisine'], ['Provencal menu in a shaded courtyard', 'Rose list is extensive', 'Dinner books out in July'], 4],
  ['Pampelonne Pine Lodge', 'hotel', 'Saint Tropez', 'France', 'Route des Plages, 83350 Ramatuelle', 'Pampelonne', 43.2290, 6.6520, ['beach', 'luxury', 'spa', 'design'], ['Direct path to Pampelonne beach', 'Pine garden suites', 'Beach club shuttle included'], 4],
  ['Citadelle Maritime Museum', 'attraction', 'Saint Tropez', 'France', 'Montee de la Citadelle, 83990 Saint-Tropez', 'Citadelle', 43.2705, 6.6440, ['history', 'museums', 'views'], ['Hilltop fort with bay views', 'Maritime history galleries', 'Shaded ramparts walk'], 2],
  ['Riviera Sailing Half Day', 'activity', 'Saint Tropez', 'France', 'Nouveau Port, 83990 Saint-Tropez', 'Vieux Port', 43.2730, 6.6390, ['sailing', 'beach', 'views', 'photography'], ['Skippered day sailer', 'Swim stop at Cap Taillat', 'Morning wind is steadier'], 3],
  ['Les Caves Club Room', 'nightlife', 'Saint Tropez', 'France', 'Place des Lices, 83990 Saint-Tropez', 'Place des Lices', 43.2690, 6.6380, ['nightlife', 'cocktails', 'live music'], ['Opens at midnight in season', 'Table service only', 'Closed outside the summer months'], 4],
  ['Rue Gambetta Ateliers', 'shopping', 'Saint Tropez', 'France', 'Rue Gambetta, 83990 Saint-Tropez', 'Vieux Port', 43.2700, 6.6395, ['shopping', 'design', 'markets'], ['Sandal makers and linen ateliers', 'Pedestrian lanes', 'Most shops close for lunch'], 3],

  // --- Nice ---
  ['Cours Saleya Bistro', 'restaurant', 'Nice', 'France', 'Cours Saleya, 06300 Nice', 'Vieux Nice', 43.6955, 7.2760, ['local cuisine', 'seafood', 'markets', 'wine'], ['Socca and petits farcis', 'Market-facing terrace', 'Lunch service is the busiest'], 2],
  ['Promenade Azur Hotel', 'hotel', 'Nice', 'France', 'Promenade des Anglais, 06000 Nice', 'Promenade des Anglais', 43.6950, 7.2600, ['views', 'beach', 'family friendly', 'spa'], ['Sea-view balconies', 'Step-free access throughout', 'Airport is fifteen minutes by tram'], 3],
  ['Colline du Chateau Viewpoint', 'attraction', 'Nice', 'France', 'Montee Lesage, 06300 Nice', 'Vieux Nice', 43.6950, 7.2820, ['views', 'photography', 'history', 'walking tour'], ['Panorama over the Baie des Anges', 'Lift from the old town', 'Waterfall terrace halfway up'], 1],
  ['Provencal Market Food Walk', 'activity', 'Nice', 'France', 'Place Garibaldi, 06300 Nice', 'Vieux Nice', 43.6990, 7.2790, ['local cuisine', 'markets', 'walking tour', 'family friendly'], ['Six tastings across the old town', 'Vegetarian route available', 'Market is closed on Mondays'], 2],
  ['Rue Bonaparte Wine Bar', 'nightlife', 'Nice', 'France', 'Rue Bonaparte, 06300 Nice', 'Le Port', 43.7000, 7.2830, ['wine', 'cocktails', 'local cuisine'], ['Provencal growers by the glass', 'Small plates until late', 'Locals fill it after nine'], 2],
  ['Avenue Jean Medecin Galleries', 'shopping', 'Nice', 'France', 'Avenue Jean Medecin, 06000 Nice', "Carre d'Or", 43.7010, 7.2690, ['shopping', 'design', 'family friendly'], ['Covered galleries and department stores', 'Tram runs the length of it', 'Open through Saturday evening'], 2],

  // --- Istanbul ---
  ['Karakoy Meyhane Sekiz', 'restaurant', 'Istanbul', 'Turkey', 'Kemankes Caddesi, Karakoy, Istanbul', 'Karakoy', 41.0240, 28.9760, ['local cuisine', 'seafood', 'wine', 'live music'], ['Meze trolley at the table', 'Raki pairings explained', 'Live fasil music on weekends'], 3],
  ['Bosphorus Terrace Hotel', 'hotel', 'Istanbul', 'Turkey', 'Cihangir, Beyoglu, Istanbul', 'Cihangir', 41.0310, 28.9830, ['views', 'design', 'spa', 'luxury'], ['Strait views from upper floors', 'Hammam in the basement', 'Walkable to Istiklal and Galata'], 3],
  ['Hagia Sophia Square Walk', 'attraction', 'Istanbul', 'Turkey', 'Sultanahmet Meydani, Fatih, Istanbul', 'Sultanahmet', 41.0086, 28.9802, ['history', 'architecture', 'museums', 'photography'], ['Byzantine and Ottoman layers in one square', 'Dress code applies inside', 'Quietest at opening'], 2],
  ['Bosphorus Strait Private Boat', 'activity', 'Istanbul', 'Turkey', 'Besiktas Pier, Besiktas, Istanbul', 'Besiktas', 41.0410, 29.0060, ['sailing', 'views', 'photography', 'history'], ['Two hour private charter', 'Passes the Ottoman palaces', 'Tea served on board'], 3],
  ['Galata Rooftop Sessions', 'nightlife', 'Istanbul', 'Turkey', 'Serdar-i Ekrem Caddesi, Galata, Istanbul', 'Galata', 41.0255, 28.9740, ['cocktails', 'views', 'live music', 'nightlife'], ['Galata Tower framed from the roof', 'DJ sets from ten', 'Rooftop closes in bad weather'], 3],
  ['Grand Bazaar Carpet Houses', 'shopping', 'Istanbul', 'Turkey', 'Kapalicarsi, Beyazit, Istanbul', 'Beyazit', 41.0108, 28.9680, ['markets', 'shopping', 'history', 'design'], ['Certified kilim dealers', 'Shipping and customs handled in store', 'Closed on Sundays'], 3],

  // --- Athens ---
  ['Plaka Olive Courtyard', 'restaurant', 'Athens', 'Greece', 'Adrianou Street, Plaka, Athens', 'Plaka', 37.9730, 23.7290, ['local cuisine', 'wine', 'family friendly', 'views'], ['Acropolis visible from the roof tables', 'Vegetarian mezedes', 'Open continuously from noon'], 2],
  ['Acropolis View Residence', 'hotel', 'Athens', 'Greece', 'Dionysiou Areopagitou, Makrygianni, Athens', 'Makrygianni', 37.9690, 23.7270, ['views', 'design', 'history'], ['Rooftop faces the Parthenon', 'Metro two minutes away', 'Quiet pedestrian street'], 3],
  ['Acropolis Slopes Walk', 'attraction', 'Athens', 'Greece', 'Theorias Street, Athens', 'Acropolis', 37.9715, 23.7257, ['history', 'architecture', 'museums', 'walking tour'], ['South slope theatres en route', 'Marble paths are slippery', 'Go first thing in summer'], 2],
  ['Riviera Coast Cycling Tour', 'activity', 'Athens', 'Greece', 'Poseidonos Avenue, Glyfada, Athens', 'Glyfada', 37.8650, 23.7540, ['cycling', 'beach', 'views', 'family friendly'], ['Flat coastal cycle path', 'E-bikes available', 'Swim stop at Vouliagmeni'], 2],
  ['Kolonaki Terrace Bar', 'nightlife', 'Athens', 'Greece', 'Skoufa Street, Kolonaki, Athens', 'Kolonaki', 37.9780, 23.7400, ['cocktails', 'design', 'nightlife'], ['Lycabettus views from the terrace', 'Fills up after ten', 'Greek spirits list'], 3],
  ['Ermou Street Concept Stores', 'shopping', 'Athens', 'Greece', 'Ermou Street, Syntagma, Athens', 'Syntagma', 37.9760, 23.7310, ['shopping', 'design', 'markets'], ['Pedestrianised shopping spine', 'Greek labels near Syntagma', 'Closed Sunday'], 2],
];

export interface PlaceFixture {
  readonly name: string;
  readonly category: PlaceCategory;
  readonly city: string;
  readonly country: string;
  readonly address: string;
  readonly neighborhood: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly tags: readonly string[];
  readonly highlights: readonly string[];
  readonly priceTier: 1 | 2 | 3 | 4;
}

const FIXTURES: readonly PlaceFixture[] = FIXTURE_ROWS.map((row) => ({
  name: row[0],
  category: row[1],
  city: row[2],
  country: row[3],
  address: row[4],
  neighborhood: row[5],
  latitude: row[6],
  longitude: row[7],
  tags: row[8],
  highlights: row[9],
  priceTier: row[10],
}));

/** Read-only view of the fixture set, for demo pickers and the admin surface. */
export function listFixturePlaces(): readonly PlaceFixture[] {
  return FIXTURES;
}

export function fixtureCities(): string[] {
  return Array.from(new Set(FIXTURES.map((f) => f.city))).sort();
}

/** City centroids, plus the aliases a traveler is likely to type. */
const CITY_CENTERS: Readonly<Record<string, { latitude: number; longitude: number; city: string }>> = {
  paris: { latitude: 48.8566, longitude: 2.3522, city: 'Paris' },
  london: { latitude: 51.5074, longitude: -0.1278, city: 'London' },
  bodrum: { latitude: 37.0344, longitude: 27.4305, city: 'Bodrum' },
  mykonos: { latitude: 37.4467, longitude: 25.3289, city: 'Mykonos' },
  santorini: { latitude: 36.3932, longitude: 25.4615, city: 'Santorini' },
  thira: { latitude: 36.3932, longitude: 25.4615, city: 'Santorini' },
  dubai: { latitude: 25.2048, longitude: 55.2708, city: 'Dubai' },
  milan: { latitude: 45.4642, longitude: 9.19, city: 'Milan' },
  milano: { latitude: 45.4642, longitude: 9.19, city: 'Milan' },
  monaco: { latitude: 43.7384, longitude: 7.4246, city: 'Monaco' },
  'monte carlo': { latitude: 43.7398, longitude: 7.4275, city: 'Monaco' },
  'saint tropez': { latitude: 43.2677, longitude: 6.6407, city: 'Saint Tropez' },
  'st tropez': { latitude: 43.2677, longitude: 6.6407, city: 'Saint Tropez' },
  nice: { latitude: 43.7102, longitude: 7.262, city: 'Nice' },
  istanbul: { latitude: 41.0082, longitude: 28.9784, city: 'Istanbul' },
  athens: { latitude: 37.9838, longitude: 23.7275, city: 'Athens' },
  athina: { latitude: 37.9838, longitude: 23.7275, city: 'Athens' },
};

/* ------------------------------------------------------------------ *
 * Provider-native taxonomy labels.
 * ------------------------------------------------------------------ */

const TRIPADVISOR_CATEGORY: Readonly<Record<PlaceCategory, 'restaurants' | 'hotels' | 'attractions'>> = {
  restaurant: 'restaurants',
  hotel: 'hotels',
  attraction: 'attractions',
  activity: 'attractions',
  nightlife: 'attractions',
  shopping: 'attractions',
};

const FOURSQUARE_CATEGORY_LABELS: Readonly<Record<PlaceCategory, readonly string[]>> = {
  restaurant: ['Restaurant', 'Dining and Drinking'],
  hotel: ['Hotel', 'Travel and Transportation'],
  attraction: ['Landmark and Outdoors', 'Historic Site'],
  activity: ['Tour Provider', 'Arts and Entertainment'],
  nightlife: ['Bar', 'Nightlife Spot'],
  shopping: ['Retail', 'Shopping Plaza'],
};

const FOURSQUARE_ATTRIBUTE_POOL: readonly string[] = [
  'outdoor_seating', 'reservations', 'credit_cards', 'wheelchair_accessible', 'wifi',
  'terrace', 'sea_view', 'valet_parking', 'late_hours', 'family_friendly',
  'air_conditioned', 'english_spoken', 'step_free_entry',
];

const SENTIMENT_OPENERS: readonly string[] = [
  'Reviewers return for the setting',
  'Reviewers praise the service above all',
  'Reviewers call it a highlight of the trip',
  'Reviewers rate it strong on value for the standard',
  'Reviewers single out the staff',
];

/* ------------------------------------------------------------------ *
 * Sentiment phrasing. Written here and parsed by the ranking agent, so
 * the vocabulary lives in exactly one place and cannot drift.
 * ------------------------------------------------------------------ */

export const SENTIMENT_DIRECTION_PHRASE: Readonly<Record<Exclude<SentimentDirection, 'unknown'>, string>> = {
  improving: 'Recent reviews are improving',
  steady: 'Recent reviews are steady',
  softening: 'Recent reviews are softening',
};

export const SENTIMENT_CONSISTENCY_PHRASE: Readonly<
  Record<Exclude<SentimentConsistency, 'unknown'>, string>
> = {
  highly_consistent: 'Feedback is highly consistent',
  mostly_consistent: 'Feedback is mostly consistent',
  mixed: 'Feedback is mixed',
};

/**
 * Recovers direction and consistency from a Tripadvisor sentiment summary.
 * Tolerant by design: a summary written by any other source still parses, and
 * anything unrecognized reports 'unknown' rather than a flattering guess.
 */
export function parseSentimentSummary(summary: string): {
  direction: SentimentDirection;
  consistency: SentimentConsistency;
} {
  const text = summary.toLowerCase();
  const direction: SentimentDirection = /improv/.test(text)
    ? 'improving'
    : /soften|declin|worsen|slipping/.test(text)
      ? 'softening'
      : /steady|stable|consistently strong/.test(text)
        ? 'steady'
        : 'unknown';
  const consistency: SentimentConsistency = /highly consistent/.test(text)
    ? 'highly_consistent'
    : /mostly consistent/.test(text)
      ? 'mostly_consistent'
      : /mixed|divided|polarised|polarized/.test(text)
        ? 'mixed'
        : 'unknown';
  return { direction, consistency };
}

/** Fixed snapshot stamp keeps mock results reproducible across calls and machines. */
const MOCK_SOURCE_TIMESTAMP = '2026-10-23T00:00:00.000Z';

function nowStamp(options?: PlaceLookupOptions): string {
  return options?.now ?? MOCK_SOURCE_TIMESTAMP;
}

/* ------------------------------------------------------------------ *
 * Tripadvisor Terra provider (mock).
 * ------------------------------------------------------------------ */

const TRIPADVISOR_LIVE_ERROR: PlaceProviderError = {
  code: 'tripadvisor_live_unavailable',
  message:
    'No Tripadvisor Terra API key or content licence exists in this sandbox, so live ratings and reviews cannot be fetched and are never fabricated.',
};

const FOURSQUARE_LIVE_ERROR: PlaceProviderError = {
  code: 'foursquare_live_unavailable',
  message:
    'No Foursquare Places API key exists in this sandbox, so live place data cannot be fetched and is never fabricated.',
};

function tripadvisorRecord(fixture: PlaceFixture, stamp: string): TripadvisorLocationRecord {
  const name = fixture.name;
  // Every field draws on its own salt, so no field is a transform of another.
  const rating = round(3.5 + unit(name, 'ta-rating') * 1.4, 1);
  const reviewCount = Math.round(80 + unit(name, 'ta-reviews') ** 2 * 9700);
  const recency = round(0.45 + unit(name, 'ta-recency') * 0.52, 2);
  const consistencyValue = round(0.42 + unit(name, 'ta-consistency') * 0.56, 2);
  const directionRoll = unit(name, 'ta-direction');
  const direction: Exclude<SentimentDirection, 'unknown'> =
    directionRoll > 0.62 ? 'improving' : directionRoll > 0.2 ? 'steady' : 'softening';
  const consistencyBand: Exclude<SentimentConsistency, 'unknown'> =
    consistencyValue >= 0.8 ? 'highly_consistent' : consistencyValue >= 0.58 ? 'mostly_consistent' : 'mixed';
  const highlights = pickMany(fixture.highlights, name, 'ta-highlights', 3);
  const opener = pick(SENTIMENT_OPENERS, name, 'ta-opener');
  const summary =
    `${SENTIMENT_DIRECTION_PHRASE[direction]}. ` +
    `${SENTIMENT_CONSISTENCY_PHRASE[consistencyBand]} across ${reviewCount} reviews. ` +
    `${opener}.`;

  return {
    provider: 'tripadvisor',
    locationId: `ta-mock-${(hash32(`ta-id|${name}`) % 9000000 + 1000000).toString(10)}`,
    name,
    tripadvisorCategory: TRIPADVISOR_CATEGORY[fixture.category],
    placeCategory: fixture.category,
    addressString: fixture.address,
    latitude: fixture.latitude,
    longitude: fixture.longitude,
    rating,
    reviewCount,
    ratingImageUrl: `/sandbox/fixtures/tripadvisor/rating-${String(rating).replace('.', '')}.svg`,
    sentimentSummary: summary,
    sentimentDirection: direction,
    reviewConsistency: consistencyValue,
    reviewRecencyScore: recency,
    travelerHighlights: highlights,
    photoUrls: fixturePhotoUrls(fixture, 'tripadvisor'),
    attribution: TRIPADVISOR_ATTRIBUTION,
    fixture: true,
    isLiveData: false,
    sourceTimestamp: stamp,
  };
}

function foursquareRecord(fixture: PlaceFixture, stamp: string): FoursquarePlaceRecord {
  const name = fixture.name;
  // Foursquare's scale is 0..10 and its own salt, deliberately independent of
  // the Tripadvisor value. The two are never reconciled into one number.
  const rating = round(6.3 + unit(name, 'fsq-rating') * 3.4, 1);
  const popularity = round(0.34 + unit(name, 'fsq-popularity') * 0.64, 2);
  const extras = pickMany(FOURSQUARE_ATTRIBUTE_POOL, name, 'fsq-attributes', 4);
  const hex = (hash32(`fsq-id|${name}`) >>> 0).toString(16).padStart(8, '0');
  const hex2 = (hash32(`fsq-id2|${name}`) >>> 0).toString(16).padStart(8, '0');
  const hex3 = (hash32(`fsq-id3|${name}`) >>> 0).toString(16).padStart(8, '0');

  return {
    provider: 'foursquare',
    fsqPlaceId: `fsq-mock-${hex}${hex2}${hex3}`,
    name,
    foursquareCategories: [...FOURSQUARE_CATEGORY_LABELS[fixture.category]],
    placeCategory: fixture.category,
    formattedAddress: fixture.address,
    neighborhood: fixture.neighborhood,
    latitude: fixture.latitude,
    longitude: fixture.longitude,
    rating,
    popularity,
    // The neighborhood travels as an attribute so a consumer that only holds a
    // PlaceIntelligence record can still read it (the contract has no field).
    attributes: [
      `neighborhood:${fixture.neighborhood}`,
      `city:${fixture.city}`,
      `price_tier:${fixture.priceTier}`,
      ...fixture.tags.map((t) => `tag:${t}`),
      ...extras,
    ],
    photoUrls: fixturePhotoUrls(fixture, 'foursquare'),
    attribution: FOURSQUARE_ATTRIBUTION,
    fixture: true,
    isLiveData: false,
    sourceTimestamp: stamp,
  };
}

/** Placeholder asset paths. No network fetch happens in this module. */
function fixturePhotoUrls(fixture: PlaceFixture, provider: 'tripadvisor' | 'foursquare'): string[] {
  const base = `/sandbox/fixtures/places/${slugify(fixture.city)}/${slugify(fixture.name)}`;
  const count = 1 + (hash32(`${provider}-photos|${fixture.name}`) % 3);
  return Array.from({ length: count }, (_, i) => `${base}-${provider}-${i + 1}.jpg`);
}

/* ------------------------------------------------------------------ *
 * The two providers, as separate objects. Nothing in one reads the other.
 * ------------------------------------------------------------------ */

export interface PlaceProvider<TRecord> {
  readonly providerName: string;
  readonly attribution: string;
  /** Scale of this provider's rating field, stated so nothing averages them. */
  readonly ratingScale: '0-5' | '0-10';
  lookupByName(query: string, category: PlaceCategory | null, options?: PlaceLookupOptions): ProviderResponse<TRecord[]>;
  nearby(
    latitude: number,
    longitude: number,
    category: PlaceCategory | null,
    limit: number,
    options?: PlaceLookupOptions,
  ): ProviderResponse<TRecord[]>;
}

function matchFixtures(query: string, category: PlaceCategory | null): PlaceFixture[] {
  const pool = category ? FIXTURES.filter((f) => f.category === category) : FIXTURES;
  const normalizedQuery = normalizePlaceName(query);
  if (normalizedQuery === '') return [];
  const queryTokens = placeNameTokens(query);
  // A query made only of generic words ("hotel", "the bar") identifies nothing,
  // so it may match on an exact name and never on a substring.
  const queryIsGeneric = normalizedQuery
    .split(' ')
    .filter(Boolean)
    .every((t) => NAME_STOPWORDS.has(t));
  const scored = pool
    .map((fixture) => {
      const normalizedName = normalizePlaceName(fixture.name);
      let score = nameSimilarity(query, fixture.name);
      if (normalizedName === normalizedQuery) score = 1;
      else if (queryIsGeneric) score = 0;
      else if (normalizedName.includes(normalizedQuery) || normalizedQuery.includes(normalizedName)) {
        score = Math.max(score, 0.82);
      } else if (queryTokens.length > 0) {
        const nameTokens = new Set(placeNameTokens(fixture.name));
        const covered = queryTokens.filter((t) => nameTokens.has(t)).length;
        if (covered === queryTokens.length) score = Math.max(score, 0.75);
      }
      return { fixture, score };
    })
    .filter((row) => row.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.fixture.name.localeCompare(b.fixture.name));
  return scored.map((row) => row.fixture);
}

function nearbyFixtures(
  latitude: number,
  longitude: number,
  category: PlaceCategory | null,
  limit: number,
  radiusKm: number,
): PlaceFixture[] {
  const pool = category ? FIXTURES.filter((f) => f.category === category) : FIXTURES;
  return pool
    .map((fixture) => ({
      fixture,
      distance: haversineKm(latitude, longitude, fixture.latitude, fixture.longitude),
    }))
    .filter((row) => row.distance <= radiusKm)
    .sort((a, b) => a.distance - b.distance || a.fixture.name.localeCompare(b.fixture.name))
    .slice(0, Math.max(0, limit))
    .map((row) => row.fixture);
}

export const tripadvisorTerraProvider: PlaceProvider<TripadvisorLocationRecord> = {
  providerName: 'Tripadvisor Terra',
  attribution: TRIPADVISOR_ATTRIBUTION,
  ratingScale: '0-5',
  lookupByName(query, category, options) {
    if ((options?.mode ?? 'mock') === 'live') return { ok: false, error: TRIPADVISOR_LIVE_ERROR };
    const stamp = nowStamp(options);
    return { ok: true, data: matchFixtures(query, category).map((f) => tripadvisorRecord(f, stamp)) };
  },
  nearby(latitude, longitude, category, limit, options) {
    if ((options?.mode ?? 'mock') === 'live') return { ok: false, error: TRIPADVISOR_LIVE_ERROR };
    const stamp = nowStamp(options);
    const radiusKm = options?.radiusKm ?? 50;
    return {
      ok: true,
      data: nearbyFixtures(latitude, longitude, category, limit, radiusKm).map((f) => tripadvisorRecord(f, stamp)),
    };
  },
};

export const foursquarePlacesProvider: PlaceProvider<FoursquarePlaceRecord> = {
  providerName: 'Foursquare Places',
  attribution: FOURSQUARE_ATTRIBUTION,
  ratingScale: '0-10',
  lookupByName(query, category, options) {
    if ((options?.mode ?? 'mock') === 'live') return { ok: false, error: FOURSQUARE_LIVE_ERROR };
    const stamp = nowStamp(options);
    return { ok: true, data: matchFixtures(query, category).map((f) => foursquareRecord(f, stamp)) };
  },
  nearby(latitude, longitude, category, limit, options) {
    if ((options?.mode ?? 'mock') === 'live') return { ok: false, error: FOURSQUARE_LIVE_ERROR };
    const stamp = nowStamp(options);
    const radiusKm = options?.radiusKm ?? 50;
    return {
      ok: true,
      data: nearbyFixtures(latitude, longitude, category, limit, radiusKm).map((f) => foursquareRecord(f, stamp)),
    };
  },
};

/* ------------------------------------------------------------------ *
 * Anchor resolution.
 * ------------------------------------------------------------------ */

export interface ResolvedAnchor {
  latitude: number;
  longitude: number;
  label: string;
  /** How the anchor was pinned, so the UI can be honest about precision. */
  source: 'coordinates' | 'city_centroid' | 'fixture_place';
}

export function resolveAnchor(anchor: PlaceAnchor | undefined): ResolvedAnchor | null {
  if (!anchor) return null;
  if (typeof anchor.latitude === 'number' && typeof anchor.longitude === 'number'
    && Number.isFinite(anchor.latitude) && Number.isFinite(anchor.longitude)) {
    return {
      latitude: anchor.latitude,
      longitude: anchor.longitude,
      label: anchor.label ?? anchor.city ?? 'supplied coordinates',
      source: 'coordinates',
    };
  }
  // A hotel name is the most useful anchor the traveler can give, so `label` is
  // tried against the fixture set first. `city` is never matched this way: it
  // would pin a whole city onto one attraction that happens to share the name.
  if (anchor.label && anchor.label.trim() !== '' && !CITY_CENTERS[normalizePlaceName(anchor.label)]) {
    const direct = matchFixtures(anchor.label, null)[0];
    if (direct) {
      return {
        latitude: direct.latitude,
        longitude: direct.longitude,
        label: direct.name,
        source: 'fixture_place',
      };
    }
  }
  for (const text of [anchor.city, anchor.label]) {
    if (!text || text.trim() === '') continue;
    const key = normalizePlaceName(text);
    const center = CITY_CENTERS[key];
    if (center) {
      return { latitude: center.latitude, longitude: center.longitude, label: center.city, source: 'city_centroid' };
    }
    // Whole-word match only. A substring test would read "Venice" as "Nice".
    const words = new Set(key.split(' ').filter(Boolean));
    const partial = Object.keys(CITY_CENTERS).find((k) => k.split(' ').every((w) => words.has(w)));
    if (partial) {
      const hit = CITY_CENTERS[partial];
      return { latitude: hit.latitude, longitude: hit.longitude, label: hit.city, source: 'city_centroid' };
    }
  }
  return null;
}

const ANCHOR_UNRESOLVED: PlaceProviderError = {
  code: 'place_anchor_unresolved',
  message:
    'The supplied location could not be pinned to coordinates, a known city or a fixture place, so no proximity claim can be made.',
};

/* ------------------------------------------------------------------ *
 * Canonical resolution: one record carrying BOTH provider identifiers.
 * ------------------------------------------------------------------ */

export interface PlaceResolution {
  place: PlaceIntelligence;
  providers: { tripadvisor: boolean; foursquare: boolean };
  /** Why the two provider rows were accepted as the same place. */
  match: SamePlaceVerdict | null;
  anchor: ResolvedAnchor | null;
}

export type PlaceLookupResult =
  | { ok: true; data: PlaceResolution }
  | { ok: false; error: PlaceProviderError };

/**
 * Builds the unified record. Both provider ratings are carried side by side on
 * their own scales. There is deliberately no combined rating field anywhere.
 */
function mergeRecords(
  tripadvisor: TripadvisorLocationRecord | null,
  foursquare: FoursquarePlaceRecord | null,
  fixture: PlaceFixture,
  anchor: ResolvedAnchor | null,
  stamp: string,
): PlaceIntelligence {
  const attribution: string[] = [];
  if (tripadvisor) attribution.push(tripadvisor.attribution);
  if (foursquare) attribution.push(foursquare.attribution);
  if (attribution.length > 0) attribution.push(FIXTURE_ATTRIBUTION);

  // Spec 8.5 and 9.1 are mandatory. An empty attribution with provider data
  // present is a fault, not a cosmetic gap, so it raises rather than ships.
  if (attribution.length === 0) {
    throw new Error(
      `Place intelligence invariant violated: no provider data for "${fixture.name}", so no record may be returned.`,
    );
  }

  const distanceKm = anchor
    ? round(haversineKm(anchor.latitude, anchor.longitude, fixture.latitude, fixture.longitude), 2)
    : null;
  const photoUrls = Array.from(
    new Set([...(foursquare?.photoUrls ?? []), ...(tripadvisor?.photoUrls ?? [])]),
  );

  return {
    canonicalPlaceId: `place-${slugify(fixture.city)}-${slugify(fixture.name)}`,
    placeName: fixture.name,
    tripadvisorLocationId: tripadvisor?.locationId ?? '',
    foursquarePlaceId: foursquare?.fsqPlaceId ?? '',
    category: fixture.category,
    address: fixture.address,
    latitude: fixture.latitude,
    longitude: fixture.longitude,
    tripadvisorRating: tripadvisor?.rating ?? null,
    tripadvisorReviewCount: tripadvisor?.reviewCount ?? null,
    tripadvisorSentimentSummary: tripadvisor?.sentimentSummary ?? '',
    tripadvisorReviewRecencyScore: tripadvisor?.reviewRecencyScore ?? null,
    travelerHighlights: [...(tripadvisor?.travelerHighlights ?? [])],
    foursquareRating: foursquare?.rating ?? null,
    foursquarePopularitySignal: foursquare?.popularity ?? null,
    foursquareAttributes: [...(foursquare?.attributes ?? [])],
    distanceFromTripLocationKm: distanceKm,
    nearbyRelevanceScore: baseNearbyRelevance(distanceKm, foursquare?.popularity ?? null),
    photoUrls,
    sourceAttribution: attribution,
    isLiveData: false,
    sourceTimestamp: stamp,
  };
}

/** Proximity and popularity only. Interests and time blocks come later. */
function baseNearbyRelevance(distanceKm: number | null, popularity: number | null): number {
  const proximity = distanceKm === null ? 0.5 : proximityScore(distanceKm);
  const pop = popularity ?? 0.5;
  return round(clamp01(proximity * 0.75 + pop * 0.25), 3);
}

/** 1.0 within walking distance, decaying to 0 at 15 km. */
function proximityScore(distanceKm: number): number {
  if (distanceKm <= 0.3) return 1;
  if (distanceKm <= 1) return 0.92 - ((distanceKm - 0.3) / 0.7) * 0.12;
  if (distanceKm <= 3) return 0.8 - ((distanceKm - 1) / 2) * 0.25;
  if (distanceKm <= 8) return 0.55 - ((distanceKm - 3) / 5) * 0.3;
  if (distanceKm <= 15) return 0.25 - ((distanceKm - 8) / 7) * 0.25;
  return 0;
}

/**
 * Resolves one place across both providers into a single canonical record.
 * Returns an explicit error rather than a half-populated record.
 */
export function resolvePlace(
  name: string,
  category?: PlaceCategory | null,
  near?: PlaceAnchor,
  options?: PlaceLookupOptions,
): PlaceLookupResult {
  const mode = options?.mode ?? 'mock';
  if (mode === 'live') {
    return {
      ok: false,
      error: {
        code: 'place_live_mode_unavailable',
        message:
          'Live place intelligence needs both a Tripadvisor Terra content licence and a Foursquare Places key, and neither exists in this sandbox. Mock fixture data is returned only in mock mode and a live record is never fabricated.',
      },
    };
  }
  if (name.trim() === '') {
    return { ok: false, error: { code: 'place_query_empty', message: 'A place name is required.' } };
  }

  const wanted = category ?? null;
  const anchor = resolveAnchor(near);
  const candidates = matchFixtures(name, wanted);
  if (candidates.length === 0) {
    return {
      ok: false,
      error: {
        code: 'place_not_found',
        message: `No fixture place matches "${name}"${wanted ? ` in category ${wanted}` : ''}. The sandbox does not invent a place to fill the gap.`,
      },
    };
  }

  // Equally good name matches are broken by proximity to the anchor, so a
  // hotel-anchored lookup prefers the place near the traveler.
  const fixture = anchor
    ? [...candidates].sort(
        (a, b) =>
          haversineKm(anchor.latitude, anchor.longitude, a.latitude, a.longitude) -
          haversineKm(anchor.latitude, anchor.longitude, b.latitude, b.longitude),
      )[0]
    : candidates[0];

  const stamp = nowStamp(options);
  const taResponse = tripadvisorTerraProvider.lookupByName(fixture.name, fixture.category, options);
  const fsqResponse = foursquarePlacesProvider.lookupByName(fixture.name, fixture.category, options);
  if (!taResponse.ok && !fsqResponse.ok) return { ok: false, error: taResponse.error };

  const taRecord = taResponse.ok
    ? taResponse.data.find((r) => normalizePlaceName(r.name) === normalizePlaceName(fixture.name)) ?? null
    : null;
  const fsqRecord = fsqResponse.ok
    ? fsqResponse.data.find((r) => normalizePlaceName(r.name) === normalizePlaceName(fixture.name)) ?? null
    : null;

  if (!taRecord && !fsqRecord) {
    return {
      ok: false,
      error: { code: 'place_not_found', message: `Neither provider returned a row for "${fixture.name}".` },
    };
  }

  // Cross-provider duplicate detection runs even here: a merge is only allowed
  // once the two rows are proven to describe the same place.
  let match: SamePlaceVerdict | null = null;
  if (taRecord && fsqRecord) {
    match = samePlaceVerdict(taRecord, fsqRecord);
    if (!match.same) {
      return {
        ok: false,
        error: {
          code: 'place_cross_provider_mismatch',
          message: `Tripadvisor and Foursquare rows for "${fixture.name}" did not pass duplicate detection (${match.rule}), so they were not merged.`,
        },
      };
    }
  }

  return {
    ok: true,
    data: {
      place: mergeRecords(taRecord, fsqRecord, fixture, anchor, stamp),
      providers: { tripadvisor: taRecord !== null, foursquare: fsqRecord !== null },
      match,
      anchor,
    },
  };
}

/** Convenience for callers that treat a miss as "no place intelligence". */
export function resolvePlaceOrNull(
  name: string,
  category?: PlaceCategory | null,
  near?: PlaceAnchor,
  options?: PlaceLookupOptions,
): PlaceIntelligence | null {
  const result = resolvePlace(name, category, near, options);
  return result.ok ? result.data.place : null;
}

/* ------------------------------------------------------------------ *
 * Nearby search.
 * ------------------------------------------------------------------ */

export type NearbyPlacesResult =
  | { ok: true; data: { anchor: ResolvedAnchor; places: PlaceIntelligence[] } }
  | { ok: false; error: PlaceProviderError };

export function nearbyPlaces(
  near: PlaceAnchor,
  category?: PlaceCategory | null,
  limit = 5,
  options?: PlaceLookupOptions,
): NearbyPlacesResult {
  if ((options?.mode ?? 'mock') === 'live') {
    return {
      ok: false,
      error: {
        code: 'place_live_mode_unavailable',
        message:
          'Live nearby search needs a Foursquare Places key, which does not exist in this sandbox. Nearby results are never fabricated as live.',
      },
    };
  }
  const anchor = resolveAnchor(near);
  if (!anchor) return { ok: false, error: ANCHOR_UNRESOLVED };

  const stamp = nowStamp(options);
  const radiusKm = options?.radiusKm ?? 50;
  const wanted = category ?? null;
  const places = nearbyFixtures(anchor.latitude, anchor.longitude, wanted, Math.max(0, limit), radiusKm)
    .map((fixture) =>
      mergeRecords(tripadvisorRecord(fixture, stamp), foursquareRecord(fixture, stamp), fixture, anchor, stamp),
    );
  return { ok: true, data: { anchor, places } };
}

/* ------------------------------------------------------------------ *
 * Separate normalized signals. Two numbers, never one.
 * ------------------------------------------------------------------ */

export interface PlaceSignals {
  /** 0..1 from the Tripadvisor 0..5 rating, or null when absent. */
  tripadvisorRatingNormalized: number | null;
  /** 0..1 review-volume confidence, Tripadvisor only. */
  tripadvisorVolumeNormalized: number | null;
  /** 0..1 from the Foursquare 0..10 rating, or null when absent. */
  foursquareRatingNormalized: number | null;
  /** 0..1 Foursquare popularity, or null when absent. */
  foursquarePopularityNormalized: number | null;
  /** States the rule in the payload itself so no consumer has to guess. */
  combinedRating: null;
  note: string;
}

/**
 * Normalizes each provider separately. `combinedRating` is permanently null:
 * the scales differ (0..5 against 0..10) and spec 10.1 forbids averaging them.
 */
export function normalizedSignals(place: PlaceIntelligence): PlaceSignals {
  const taRating = place.tripadvisorRating;
  const taReviews = place.tripadvisorReviewCount;
  const fsqRating = place.foursquareRating;
  return {
    tripadvisorRatingNormalized: taRating === null ? null : round(clamp01(taRating / 5), 3),
    tripadvisorVolumeNormalized:
      taReviews === null ? null : round(clamp01(Math.log10(1 + Math.max(0, taReviews)) / Math.log10(5001)), 3),
    foursquareRatingNormalized: fsqRating === null ? null : round(clamp01(fsqRating / 10), 3),
    foursquarePopularityNormalized:
      place.foursquarePopularitySignal === null ? null : round(clamp01(place.foursquarePopularitySignal), 3),
    combinedRating: null,
    note: 'Tripadvisor (0-5) and Foursquare (0-10) ratings are reported separately and are never averaged (spec 10.1).',
  };
}

/* ------------------------------------------------------------------ *
 * Relevance scoring against the traveler's context.
 * ------------------------------------------------------------------ */

export interface PlaceRelevanceContext {
  /** The traveler's hotel or current location. `anchor` is the canonical form. */
  anchor?: PlaceAnchor | string;
  /** Friendly aliases accepted by callers that keep hotel and current location separate. */
  hotel?: PlaceAnchor | string;
  currentLocation?: PlaceAnchor | string;
  interests?: readonly string[];
  dislikes?: readonly string[];
  /** The itinerary slot this place would fill. */
  timeBlock?: ItineraryTimeBlock;
  itineraryTimeBlock?: ItineraryTimeBlock;
}

function relevanceAnchor(context: PlaceRelevanceContext): PlaceAnchor | undefined {
  const supplied = context.anchor ?? context.hotel ?? context.currentLocation;
  if (typeof supplied === 'string') return { label: supplied };
  return supplied;
}

export interface PlaceRelevance {
  /** 0..1 overall. */
  score: number;
  components: {
    proximity: number;
    interestMatch: number;
    timeBlockFit: number;
    popularity: number;
  };
  distanceKm: number | null;
  matchedInterests: string[];
  matchedDislikes: string[];
  reasons: string[];
}

const TIME_BLOCK_FIT: Readonly<Record<PlaceCategory, Readonly<Record<ItineraryTimeBlock, number>>>> = {
  restaurant: { early_morning: 0.2, morning: 0.35, midday: 0.85, afternoon: 0.5, evening: 1, late_night: 0.45, any: 0.7 },
  hotel: { early_morning: 0.7, morning: 0.7, midday: 0.7, afternoon: 0.8, evening: 0.8, late_night: 0.7, any: 0.7 },
  attraction: { early_morning: 0.6, morning: 1, midday: 0.9, afternoon: 0.85, evening: 0.4, late_night: 0.1, any: 0.7 },
  activity: { early_morning: 0.8, morning: 1, midday: 0.8, afternoon: 0.85, evening: 0.4, late_night: 0.1, any: 0.7 },
  nightlife: { early_morning: 0.05, morning: 0.05, midday: 0.1, afternoon: 0.2, evening: 0.9, late_night: 1, any: 0.7 },
  shopping: { early_morning: 0.2, morning: 0.8, midday: 0.9, afternoon: 1, evening: 0.5, late_night: 0.1, any: 0.7 },
};

function placeCorpus(place: PlaceIntelligence): string {
  return [
    place.placeName,
    place.address,
    place.category,
    place.tripadvisorSentimentSummary,
    ...place.travelerHighlights,
    ...place.foursquareAttributes.map((a) => a.replace(/^[a-z_]+:/, '')),
  ]
    .join(' ')
    .toLowerCase();
}

function matchTerms(corpus: string, terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const term = raw.trim().toLowerCase();
    if (term.length < 3 || seen.has(term)) continue;
    seen.add(term);
    if (corpus.includes(term)) out.push(raw.trim());
  }
  return out;
}

/**
 * Scores one place against where the traveler is staying, what they like and
 * which itinerary slot is being filled.
 */
export function relevanceScore(place: PlaceIntelligence, context: PlaceRelevanceContext): PlaceRelevance {
  const anchor = resolveAnchor(relevanceAnchor(context));
  const distanceKm = anchor
    ? round(haversineKm(anchor.latitude, anchor.longitude, place.latitude, place.longitude), 2)
    : place.distanceFromTripLocationKm;
  const proximity = distanceKm === null ? 0.5 : proximityScore(distanceKm);

  const corpus = placeCorpus(place);
  const interests = context.interests ?? [];
  const dislikes = context.dislikes ?? [];
  const matchedInterests = matchTerms(corpus, interests);
  const matchedDislikes = matchTerms(corpus, dislikes);
  const interestMatch =
    interests.length === 0
      ? 0.55
      : clamp01(0.3 + (matchedInterests.length / Math.min(interests.length, 4)) * 0.7);

  const timeBlock = context.timeBlock ?? context.itineraryTimeBlock ?? 'any';
  const timeBlockFit = TIME_BLOCK_FIT[place.category][timeBlock];
  const popularity = place.foursquarePopularitySignal ?? 0.5;

  const raw =
    proximity * 0.4 + interestMatch * 0.3 + timeBlockFit * 0.2 + clamp01(popularity) * 0.1;
  const penalty = Math.min(0.3, matchedDislikes.length * 0.15);
  const score = round(clamp01(raw - penalty), 3);

  const reasons: string[] = [];
  if (distanceKm !== null && anchor) {
    reasons.push(`${distanceKm.toFixed(2)} km from ${anchor.label}`);
  } else if (distanceKm === null) {
    reasons.push('No location anchor was supplied, so proximity is held at a neutral value');
  }
  if (matchedInterests.length > 0) reasons.push(`Matches your interest in ${matchedInterests.join(' and ')}`);
  if (timeBlock !== 'any') {
    reasons.push(
      timeBlockFit >= 0.8
        ? `Well suited to the ${timeBlock.replace(/_/g, ' ')} slot`
        : `Weak fit for the ${timeBlock.replace(/_/g, ' ')} slot`,
    );
  }
  if (matchedDislikes.length > 0) reasons.push(`Penalized for ${matchedDislikes.join(' and ')}`);

  return {
    score,
    components: {
      proximity: round(proximity, 3),
      interestMatch: round(interestMatch, 3),
      timeBlockFit: round(timeBlockFit, 3),
      popularity: round(clamp01(popularity), 3),
    },
    distanceKm,
    matchedInterests,
    matchedDislikes,
    reasons,
  };
}

/** Re-pins an existing record to a new anchor, refreshing distance only. */
export function withAnchor(place: PlaceIntelligence, near: PlaceAnchor): PlaceIntelligence {
  const anchor = resolveAnchor(near);
  if (!anchor) return place;
  const distanceKm = round(haversineKm(anchor.latitude, anchor.longitude, place.latitude, place.longitude), 2);
  return {
    ...place,
    distanceFromTripLocationKm: distanceKm,
    nearbyRelevanceScore: baseNearbyRelevance(distanceKm, place.foursquarePopularitySignal),
  };
}

export function neighborhoodOf(place: PlaceIntelligence): string {
  const tagged = place.foursquareAttributes.find((a) => a.startsWith('neighborhood:'));
  return tagged ? tagged.slice('neighborhood:'.length) : '';
}
