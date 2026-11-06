/**
 * Deterministic trip intent extraction (spec 4.1, 5.1).
 *
 * This is the fast path. No model call, no network, no new dependencies and no
 * Math.random. Given the same text and the same reference clock it always
 * produces the same `TripIntent`.
 *
 * Design notes that matter when editing:
 *  - Category matching runs on a masked copy of the text. Two maskers exist so
 *    that a place reference does not become a search of its own:
 *      "to a hotel in Nisantasi"   -> the hotel is a destination, not a request
 *      "near exceptional galleries" -> a proximity qualifier, not a request
 *  - `missing` carries ONLY fields that genuinely block a search. Dates,
 *    traveler count, budget and cabin class all have sensible defaults, so they
 *    are never asked about (spec 4.1, 5.1).
 */

import { CATEGORIES, type Category, type TravelerProfile, type TripIntent } from '@/lib/contract';
import { resolveTravelConstraints, startsNewTrip } from '@/lib/travel-constraints';

/* ------------------------------------------------------------------ options */

export interface ParseIntentOptions {
  /** Reference clock for relative dates. Defaults to the current time. */
  now?: Date;
  /** Used only for defaults the traveler already confirmed (spec 5.2, 14.2). */
  profile?: TravelerProfile;
}

export interface IntentMessage {
  role: string;
  content: string;
}

/** Days of lead time applied when a request names no date at all. */
export const DEFAULT_LEAD_DAYS = 14;

/* ------------------------------------------------------------- vocabularies */

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  couple: 2,
  dozen: 12,
};

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sun: 0,
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  weds: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6,
};

function alternation(keys: readonly string[]): string {
  return [...keys].sort((a, b) => b.length - a.length).join('|');
}

const MONTH_ALT = alternation(Object.keys(MONTHS));
const WEEKDAY_ALT = alternation(Object.keys(WEEKDAYS));
const COUNT_ALT = `\\d{1,3}|${alternation(Object.keys(NUMBER_WORDS))}`;

/**
 * Place names the demo needs to resolve from lowercase text. Capitalized input
 * is handled separately, so this list only has to cover the sandbox corpus and
 * the obvious hubs around it.
 */
const PLACE_GAZETTEER: readonly string[] = [
  'abu dhabi',
  'amalfi',
  'amsterdam',
  'antalya',
  'aspen',
  'athens',
  'bali',
  'barcelona',
  'bodrum',
  'boston',
  'cabo',
  'cannes',
  'cape town',
  'capri',
  'chicago',
  'copenhagen',
  'corfu',
  'courchevel',
  'crete',
  'dallas',
  'doha',
  'dubai',
  'dubrovnik',
  'florence',
  'geneva',
  'gocek',
  'gstaad',
  'hong kong',
  'hvar',
  'ibiza',
  'istanbul',
  'izmir',
  'kos',
  'lisbon',
  'london',
  'los angeles',
  'madrid',
  'malta',
  'marmaris',
  'marrakech',
  'maldives',
  'mediterranean',
  'miami',
  'milan',
  'monaco',
  'mykonos',
  'naples',
  'new york',
  'newton',
  'nice',
  'nisantasi',
  'palma',
  'paris',
  'phuket',
  'positano',
  'rhodes',
  'riyadh',
  'rome',
  'saint barth',
  'saint tropez',
  'santorini',
  'sardinia',
  'seychelles',
  'sicily',
  'singapore',
  'split',
  'st moritz',
  'st tropez',
  'tokyo',
  'venice',
  'verbier',
  'vienna',
  'zurich',
];

/** Tokens that can never begin or extend a place name. */
const PLACE_STOPWORDS = new Set<string>([
  'a',
  'an',
  'and',
  'adult',
  'adults',
  'at',
  'back',
  'best',
  'book',
  'budget',
  'business',
  'by',
  'cabin',
  'class',
  'coming',
  'day',
  'days',
  'departing',
  'departure',
  'direct',
  'economy',
  'evening',
  'fastest',
  'ferry',
  'find',
  'first',
  'flight',
  'flights',
  'for',
  'from',
  'guest',
  'guests',
  'helicopter',
  'highly',
  'hotel',
  'hotels',
  'in',
  'into',
  'jet',
  'last',
  'local',
  'luxury',
  'me',
  'minute',
  'minutes',
  'morning',
  'my',
  'near',
  'next',
  'night',
  'nights',
  'nonstop',
  'of',
  'on',
  'one',
  'or',
  'our',
  'passenger',
  'passengers',
  'people',
  'per',
  'person',
  'premium',
  'private',
  'quiet',
  'rated',
  'restaurant',
  'restaurants',
  'return',
  'returning',
  'room',
  'rooms',
  'seating',
  'star',
  'suv',
  'the',
  'this',
  'to',
  'today',
  'tomorrow',
  'tonight',
  'tour',
  'tours',
  'train',
  'transfer',
  'traveler',
  'travelers',
  'two',
  'week',
  'weekend',
  'weeks',
  'with',
  'within',
  'yacht',
  'actually', 'change', 'keep', 'make', 'please', 'show', 'switch',
  'i', 'we', 'it', 'yes', 'no', 'ok', 'okay', 'thanks', 'thank',
  ...Object.keys(NUMBER_WORDS),
  ...Object.keys(MONTHS),
  ...Object.keys(WEEKDAYS),
]);

/** Suffix words allowed to extend a recognised place. */
const PLACE_SUFFIXES = new Set<string>(['airport', 'city', 'island', 'coast', 'riviera', 'beach', 'harbour', 'harbor', 'port', 'station']);

/* ------------------------------------------------------------ text plumbing */

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‒–—―]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeForPhrase(phrase: string): string {
  return phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
}

function hasPhrase(text: string, phrase: string): boolean {
  return new RegExp(`\\b${escapeForPhrase(phrase)}\\b`).test(text);
}

function hasAnyPhrase(text: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => hasPhrase(text, phrase));
}

/** Replaces a span with a token that still breaks words either side. */
const MASK = ' ~ ';

/** "to a hotel in Nisantasi", "of my hotel", "near the resort". */
function maskPlaceReferences(text: string): string {
  return text.replace(
    /\b(?:to|from|at|in|near|of|by|around|beside)\s+(?:a|an|the|my|our|your|his|her|their)\s+(hotel|hotels|resort|accommodation|room|villa|riad|apartment|ship|yacht)\b/g,
    MASK,
  );
}

const PROXIMITY_MARKER =
  /\b(?:near|nearby|close to|next to|a short walk from|walking distance (?:of|from|to)|around the corner from|within\s+[\w\s]{0,24}?\s+of)\b/;

function splitAtProximity(text: string): { head: string; tail: string } {
  const match = PROXIMITY_MARKER.exec(text);
  if (!match || match.index === undefined) return { head: text, tail: '' };
  return { head: text.slice(0, match.index).trim(), tail: text.slice(match.index + match[0].length).trim() };
}

function parseCount(token: string): number | null {
  const trimmed = token.trim().toLowerCase();
  if (/^\d{1,3}$/.test(trimmed)) {
    const value = Number.parseInt(trimmed, 10);
    return Number.isFinite(value) ? value : null;
  }
  const word = NUMBER_WORDS[trimmed];
  return typeof word === 'number' ? word : null;
}

/* ------------------------------------------------------------- date helpers */

interface Ymd {
  y: number;
  m: number;
  d: number;
}

function ymdFromLocalDate(date: Date): Ymd {
  return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
}

function ymdToUtcMs(value: Ymd): number {
  return Date.UTC(value.y, value.m - 1, value.d);
}

function ymdFromUtcMs(ms: number): Ymd {
  const date = new Date(ms);
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function addDays(value: Ymd, days: number): Ymd {
  return ymdFromUtcMs(ymdToUtcMs(value) + days * 86400000);
}

function diffDays(a: Ymd, b: Ymd): number {
  return Math.round((ymdToUtcMs(a) - ymdToUtcMs(b)) / 86400000);
}

function weekdayOf(value: Ymd): number {
  return new Date(ymdToUtcMs(value)).getUTCDay();
}

function toIsoDate(value: Ymd): string {
  const month = String(value.m).padStart(2, '0');
  const day = String(value.d).padStart(2, '0');
  return `${value.y}-${month}-${day}`;
}

function clampDay(y: number, m: number, d: number): Ymd {
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { y, m, d: Math.min(Math.max(d, 1), lastDay) };
}

/** Next occurrence of a month, rolling into next year when already past. */
function monthStartFrom(today: Ymd, month: number): Ymd {
  const candidate = { y: today.y, m: month, d: 1 };
  return ymdToUtcMs(candidate) < ymdToUtcMs(today) ? { y: today.y + 1, m: month, d: 1 } : candidate;
}

function dayInMonthFrom(today: Ymd, month: number, day: number): Ymd {
  const candidate = clampDay(today.y, month, day);
  return ymdToUtcMs(candidate) < ymdToUtcMs(today) ? clampDay(today.y + 1, month, day) : candidate;
}

/** First instance of a weekday strictly after the anchor. */
function nextWeekdayAfter(anchor: Ymd, weekday: number): Ymd {
  const delta = (weekday - weekdayOf(anchor) + 7) % 7;
  return addDays(anchor, delta === 0 ? 7 : delta);
}

/* ------------------------------------------------------- category knowledge */

interface CategoryRule {
  category: Category;
  phrases: readonly string[];
  /** When any of these appear anywhere in the request the rule stands down. */
  blockedBy?: readonly string[];
}

const CATEGORY_RULES: readonly CategoryRule[] = [
  {
    category: 'hotel',
    phrases: [
      'hotel',
      'hotels',
      'stay',
      'stays',
      'staying',
      'room',
      'rooms',
      'accommodation',
      'accomodation',
      'resort',
      'resorts',
      'suite',
      'suites',
      'lodging',
      'boutique hotel',
      'place to stay',
      'where to stay',
      'guesthouse',
      'riad',
      'villa',
      'aparthotel',
      'check in',
    ],
  },
  {
    category: 'flight',
    phrases: [
      'flight',
      'flights',
      'fly',
      'flying',
      'airfare',
      'airline',
      'airlines',
      'business class',
      'economy class',
      'first class',
      'premium economy',
      'nonstop',
      'non-stop',
      'return flight',
      'round trip',
      'one way',
    ],
    blockedBy: ['private jet', 'jet charter', 'charter flight', 'private aviation'],
  },
  {
    category: 'yacht',
    phrases: [
      'yacht',
      'yachts',
      'yacht charter',
      'crewed',
      'bareboat',
      'catamaran',
      'gulet',
      'motor yacht',
      'sailing yacht',
      'skippered',
      'private boat',
      'boat charter',
      'charter a boat',
      'boat hire',
    ],
    blockedBy: ['catamaran ferry'],
  },
  {
    // Bare "charter" is ambiguous, so it only reaches yacht when nothing
    // airborne or road bound is in the request.
    category: 'yacht',
    phrases: ['charter', 'charters'],
    blockedBy: ['jet', 'flight', 'flights', 'helicopter', 'heli', 'plane', 'aircraft', 'aviation', 'bus', 'coach', 'car'],
  },
  {
    category: 'cruise',
    phrases: ['cruise', 'cruises', 'cruising', 'cruise line', 'cruise ship', 'ocean liner', 'river cruise', 'shore excursion'],
  },
  {
    category: 'cruise',
    phrases: ['sailing', 'ship', 'voyage'],
    blockedBy: ['yacht', 'yachts', 'bareboat', 'crewed', 'private boat', 'gulet', 'catamaran'],
  },
  {
    category: 'private_jet',
    phrases: [
      'private jet',
      'jet',
      'jets',
      'jet charter',
      'charter flight',
      'private aviation',
      'gulfstream',
      'bombardier',
      'light jet',
      'midsize jet',
      'heavy jet',
      'empty leg',
    ],
    blockedBy: ['jet ski', 'jetski', 'jet lag'],
  },
  {
    category: 'helicopter',
    phrases: ['helicopter', 'helicopters', 'heli', 'heli transfer', 'chopper', 'helipad', 'rotorcraft'],
  },
  {
    category: 'transfer',
    phrases: [
      'airport transfer',
      'private transfer',
      'chauffeur',
      'car service',
      'meet and greet',
      'limo',
      'limousine',
      'black car',
      'private driver',
      'pickup',
      'pick up',
      'pick-up',
      'airport pickup',
    ],
  },
  {
    category: 'transfer',
    phrases: ['transfer', 'transfers', 'drop off', 'dropoff', 'ride to', 'lift to'],
    blockedBy: ['helicopter', 'heli', 'chopper', 'private jet', 'yacht', 'bank transfer'],
  },
  {
    category: 'car_rental',
    phrases: [
      'car rental',
      'rental car',
      'rent a car',
      'rent an suv',
      'car hire',
      'hire a car',
      'self drive',
      'self-drive',
      'suv',
      'convertible',
      'sports car',
      '4x4',
      'jeep',
      'hertz',
      'avis',
      'sixt',
    ],
  },
  {
    category: 'ground_transport',
    phrases: [
      'train',
      'trains',
      'rail',
      'railway',
      'by rail',
      'high speed train',
      'bus',
      'buses',
      'coach',
      'ferry',
      'ferries',
      'hydrofoil',
      'catamaran ferry',
      'metro',
      'subway',
      'tram',
      'eurostar',
      'tgv',
      'shinkansen',
      'seabus',
    ],
    blockedBy: ['coach class'],
  },
  {
    category: 'activity',
    phrases: [
      'activity',
      'activities',
      'tour',
      'tours',
      'guided tour',
      'boat tour',
      'boat trip',
      'boat experience',
      'day trip',
      'excursion',
      'experience',
      'experiences',
      'things to do',
      'what to do',
      'ticket',
      'tickets',
      'museum',
      'museums',
      'gallery',
      'galleries',
      'restaurant',
      'restaurants',
      'dining',
      'dine',
      'food',
      'culinary',
      'gastronomy',
      'cuisine',
      'seafood',
      'culture',
      'cultural',
      'sightseeing',
      'attraction',
      'attractions',
      'landmark',
      'landmarks',
      'nightlife',
      'show',
      'shows',
      'itinerary',
      'wine tasting',
      'spa',
      'workshop',
      'market',
      'markets',
      'bazaar',
      'souk',
    ],
  },
];

export const CATEGORY_RULE_COUNT = CATEGORY_RULES.length;

export function matchCategories(scope: string, blockScope: string = scope): Category[] {
  const found: Category[] = [];
  for (const rule of CATEGORY_RULES) {
    if (found.includes(rule.category)) continue;
    if (rule.blockedBy && hasAnyPhrase(blockScope, rule.blockedBy)) continue;
    if (hasAnyPhrase(scope, rule.phrases)) found.push(rule.category);
  }
  return found;
}

function orderCategories(found: readonly Category[]): Category[] {
  return CATEGORIES.filter((category) => found.includes(category));
}

/**
 * Category extraction. Place references and proximity qualifiers are masked so
 * that "a hotel in Nisantasi" stays a destination and "near exceptional
 * restaurants and galleries" stays a qualifier on a hotel search.
 */
export function detectCategories(text: string): Category[] {
  const masked = maskPlaceReferences(normalizeText(text));
  const { head } = splitAtProximity(masked);
  const fromHead = head ? matchCategories(head, masked) : [];
  if (fromHead.length > 0) return orderCategories(fromHead);
  return orderCategories(matchCategories(masked, masked));
}

/* --------------------------------------------------------- place extraction */

interface Token {
  raw: string;
  lower: string;
  capitalized: boolean;
}

function tokenize(text: string): Token[] {
  const matches = text.match(/[A-Za-zÀ-ɏ'’.-]+|\d+/g) ?? [];
  return matches.map((raw) => ({
    raw,
    lower: raw.toLowerCase().replace(/[.']/g, ''),
    capitalized: /^[A-Z]/.test(raw),
  }));
}

const GAZETTEER = new Set(PLACE_GAZETTEER);

function titleCase(words: readonly string[]): string {
  return words
    .map((word) => (word.length <= 2 && word !== 'st' ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

/** Longest place phrase starting at `index`, or null. */
function placeAt(tokens: readonly Token[], index: number): { name: string; length: number } | null {
  const first = tokens[index];
  if (!first || PLACE_STOPWORDS.has(first.lower) || /^\d+$/.test(first.lower)) return null;

  let best: { name: string; length: number } | null = null;
  const words: string[] = [];
  const raws: string[] = [];

  for (let span = 0; span < 4 && index + span < tokens.length; span += 1) {
    const token = tokens[index + span];
    const isSuffix = span > 0 && PLACE_SUFFIXES.has(token.lower);
    if (span > 0 && !isSuffix && PLACE_STOPWORDS.has(token.lower)) break;
    if (/^\d+$/.test(token.lower)) break;
    if (!token.capitalized && !isSuffix && !GAZETTEER.has([...words, token.lower].join(' ')) && !isPrefixOfGazetteer([...words, token.lower].join(' '))) {
      if (span === 0) break;
      break;
    }
    words.push(token.lower);
    raws.push(token.raw);
    const phrase = words.join(' ');
    const allCapitalized = raws.every((raw) => /^[A-Z]/.test(raw));
    const known = GAZETTEER.has(phrase);
    const extendsKnown = span > 0 && isSuffix && (GAZETTEER.has(words.slice(0, span).join(' ')) || raws.slice(0, span).every((raw) => /^[A-Z]/.test(raw)));
    if (known || allCapitalized || extendsKnown) {
      best = { name: known && !allCapitalized ? titleCase(words) : raws.join(' '), length: span + 1 };
    }
  }
  return best;
}

function isPrefixOfGazetteer(phrase: string): boolean {
  return PLACE_GAZETTEER.some((known) => known.startsWith(`${phrase} `));
}

interface PlacePair {
  origin: string;
  destination: string;
}

/**
 * Origin and destination. Capitalized input and lowercase input both work: a
 * phrase qualifies when every word is capitalized or the phrase is a known
 * place.
 */
export function detectPlaces(text: string): PlacePair {
  const cleaned = text.replace(/[‒–—―]/g, '-').replace(/\s+/g, ' ').trim();
  const tokens = tokenize(cleaned);
  let origin = '';
  let destination = '';

  // Pattern one: "from X to Y" and bare "X to Y".
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].lower !== 'to') continue;
    const left = findPlaceEndingAt(tokens, i - 1);
    const right = placeAt(tokens, i + 1);
    if (left && right) {
      origin = left;
      destination = right.name;
      break;
    }
    if (left && !origin) origin = left;
  }

  // Pattern two: explicit departure wording.
  if (!origin) {
    const fromIndex = tokens.findIndex((token) => token.lower === 'from');
    if (fromIndex >= 0) {
      const place = placeAt(tokens, fromIndex + 1);
      if (place) origin = place.name;
    }
  }

  // Pattern three: destination from "in X", "to X", "at X", "for X".
  if (!destination) {
    for (let i = 0; i < tokens.length; i += 1) {
      if (!['in', 'to', 'at', 'around', 'into', 'for'].includes(tokens[i].lower)) continue;
      const place = placeAt(tokens, i + 1);
      if (place && place.name.toLowerCase() !== origin.toLowerCase()) {
        destination = place.name;
        break;
      }
    }
  }

  // Pattern four: any standalone known place, which covers region requests
  // such as "seven night Mediterranean cruise".
  if (!destination) {
    for (let i = 0; i < tokens.length; i += 1) {
      const place = placeAt(tokens, i);
      const known = place && GAZETTEER.has(place.name.toLowerCase());
      const barePlaceReply = place && i === 0 && place.length === tokens.length;
      if (place && (known || barePlaceReply) && place.name.toLowerCase() !== origin.toLowerCase()) {
        destination = place.name;
        break;
      }
      if (place) i += place.length - 1;
    }
  }

  if (origin && destination && origin.toLowerCase() === destination.toLowerCase()) origin = '';
  return { origin, destination };
}

function findPlaceEndingAt(tokens: readonly Token[], endIndex: number): string {
  for (let start = Math.max(0, endIndex - 3); start <= endIndex; start += 1) {
    const place = placeAt(tokens, start);
    if (place && start + place.length - 1 === endIndex) return place.name;
  }
  return '';
}

/* ---------------------------------------------------------- date extraction */

interface DateRead {
  startDate: string;
  endDate: string;
  explicitStart: boolean;
  explicitEnd: boolean;
  nights: number | null;
}

/** Nights applied when a category is requested without a duration. */
const DEFAULT_NIGHTS: Record<Category, number> = {
  hotel: 3,
  flight: 0,
  yacht: 7,
  cruise: 7,
  private_jet: 0,
  helicopter: 0,
  transfer: 0,
  car_rental: 3,
  ground_transport: 0,
  activity: 0,
};

function readDuration(text: string): number | null {
  const nightMatch = new RegExp(`\\b(${COUNT_ALT})[\\s-]*(night|nights)\\b`).exec(text);
  if (nightMatch) {
    const count = parseCount(nightMatch[1]);
    if (count !== null && count > 0) return count;
  }
  const weekMatch = new RegExp(`\\b(${COUNT_ALT})[\\s-]*(week|weeks)\\b`).exec(text);
  if (weekMatch) {
    const count = parseCount(weekMatch[1]);
    if (count !== null && count > 0) return count * 7;
  }
  const dayMatch = new RegExp(`\\b(${COUNT_ALT})[\\s-]*(day|days)\\b`).exec(text);
  if (dayMatch) {
    const count = parseCount(dayMatch[1]);
    if (count !== null && count > 0) return Math.max(0, count - 1);
  }
  const monthMatch = new RegExp(`\\b(${COUNT_ALT})[\\s-]*(month|months)\\b`).exec(text);
  if (monthMatch) {
    const count = parseCount(monthMatch[1]);
    if (count !== null && count > 0) return count * 30;
  }
  return null;
}

const RETURN_CLAUSE = new RegExp(
  `\\b(?:return|returning|returns|back|home)\\s*(?:on|by)?\\s*(?:the\\s+)?(?:(${WEEKDAY_ALT})|(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})|(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?)\\b`,
);

function readDates(text: string, today: Ymd, categories: readonly Category[]): DateRead {
  const duration = readDuration(text);

  // The return clause is captured first and then masked, so that a trailing
  // weekday is never mistaken for the departure day.
  let returnWeekday: number | null = null;
  let returnDate: Ymd | null = null;
  const returnMatch = RETURN_CLAUSE.exec(text);
  let working = text;
  if (returnMatch) {
    if (returnMatch[1]) returnWeekday = WEEKDAYS[returnMatch[1]] ?? null;
    else if (returnMatch[2] && returnMatch[3]) returnDate = dayInMonthFrom(today, MONTHS[returnMatch[3]], Number.parseInt(returnMatch[2], 10));
    else if (returnMatch[4] && returnMatch[5]) returnDate = dayInMonthFrom(today, MONTHS[returnMatch[4]], Number.parseInt(returnMatch[5], 10));
    working = working.replace(returnMatch[0], MASK);
  }

  let start: Ymd | null = null;
  let end: Ymd | null = null;
  let explicitStart = false;
  let explicitEnd = false;

  // Full ISO dates win outright.
  const isoMatches = working.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (isoMatches && isoMatches.length > 0) {
    const parsed = isoMatches
      .map((value) => value.split('-').map((part) => Number.parseInt(part, 10)))
      .map((parts) => ({ y: parts[0], m: parts[1], d: parts[2] }))
      .sort((a, b) => ymdToUtcMs(a) - ymdToUtcMs(b));
    start = parsed[0];
    explicitStart = true;
    if (parsed.length > 1) {
      end = parsed[parsed.length - 1];
      explicitEnd = true;
    }
  }

  // "10 to 14 November" and "10-14 Nov".
  if (!start) {
    const range = new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:to|-|through|thru|until|till|til)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})\\b`,
    ).exec(working);
    if (range) {
      const month = MONTHS[range[3]];
      start = dayInMonthFrom(today, month, Number.parseInt(range[1], 10));
      end = clampDay(start.y, month, Number.parseInt(range[2], 10));
      if (ymdToUtcMs(end) < ymdToUtcMs(start)) end = clampDay(start.y + 1, month, Number.parseInt(range[2], 10));
      explicitStart = true;
      explicitEnd = true;
    }
  }

  // "November 10 to 14".
  if (!start) {
    const range = new RegExp(
      `\\b(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:to|-|through|thru|until|till|til)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b`,
    ).exec(working);
    if (range) {
      const month = MONTHS[range[1]];
      start = dayInMonthFrom(today, month, Number.parseInt(range[2], 10));
      end = clampDay(start.y, month, Number.parseInt(range[3], 10));
      if (ymdToUtcMs(end) < ymdToUtcMs(start)) end = clampDay(start.y + 1, month, Number.parseInt(range[3], 10));
      explicitStart = true;
      explicitEnd = true;
    }
  }

  // Single day plus month, either order.
  if (!start) {
    const dayFirst = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})\\b`).exec(working);
    const monthFirst = new RegExp(`\\b(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(working);
    if (dayFirst) {
      const day = Number.parseInt(dayFirst[1], 10);
      if (day >= 1 && day <= 31) {
        start = dayInMonthFrom(today, MONTHS[dayFirst[2]], day);
        explicitStart = true;
      }
    }
    if (!start && monthFirst) {
      const day = Number.parseInt(monthFirst[2], 10);
      if (day >= 1 && day <= 31) {
        start = dayInMonthFrom(today, MONTHS[monthFirst[1]], day);
        explicitStart = true;
      }
    }
  }

  // Immediate relative words.
  if (!start) {
    if (/\bday after tomorrow\b/.test(working)) {
      start = addDays(today, 2);
      explicitStart = true;
    } else if (/\btomorrow\b/.test(working)) {
      start = addDays(today, 1);
      explicitStart = true;
    } else if (/\b(?:today|tonight|this evening|right now|asap|as soon as possible)\b/.test(working)) {
      start = today;
      explicitStart = true;
    } else if (/\bnext weekend\b/.test(working)) {
      start = addDays(nextWeekdayAfter(today, 6), 7);
      explicitStart = true;
      if (!end) {
        end = addDays(start, 1);
        explicitEnd = true;
      }
    } else if (/\b(?:this|the)\s+weekend\b/.test(working)) {
      start = nextWeekdayAfter(today, 6);
      explicitStart = true;
      if (!end) {
        end = addDays(start, 1);
        explicitEnd = true;
      }
    } else if (/\bnext week\b/.test(working)) {
      start = nextWeekdayAfter(today, 1);
      explicitStart = true;
    } else if (/\bnext month\b/.test(working)) {
      start = today.m === 12 ? { y: today.y + 1, m: 1, d: 1 } : { y: today.y, m: today.m + 1, d: 1 };
      explicitStart = true;
    }
  }

  // Weekday, with or without a leading qualifier.
  if (!start) {
    const weekday = new RegExp(`\\b(?:next|this|on|coming|upcoming)?\\s*(${WEEKDAY_ALT})\\b`).exec(working);
    if (weekday) {
      start = nextWeekdayAfter(today, WEEKDAYS[weekday[1]]);
      explicitStart = true;
    }
  }

  // Month only, which covers "departing in June" and "one week in August".
  if (!start) {
    const month = new RegExp(`\\b(?:in|during|for|departing in|sometime in|over)\\s+(${MONTH_ALT})\\b`).exec(working);
    const bare = new RegExp(`\\b(${MONTH_ALT})\\b`).exec(working);
    if (month) {
      start = monthStartFrom(today, MONTHS[month[1]]);
      explicitStart = true;
    } else if (bare) {
      start = monthStartFrom(today, MONTHS[bare[1]]);
      explicitStart = true;
    }
  }

  // Nothing dated. Discovery requests default to today, everything else gets
  // a realistic lead time. Neither case is a blocking gap.
  if (!start) {
    const discoveryOnly = categories.length > 0 && categories.every((category) => category === 'activity');
    start = discoveryOnly ? today : addDays(today, DEFAULT_LEAD_DAYS);
  }

  if (!end) {
    if (returnDate) {
      end = ymdToUtcMs(returnDate) >= ymdToUtcMs(start) ? returnDate : addDays(returnDate, 365);
      explicitEnd = true;
    } else if (returnWeekday !== null) {
      end = nextWeekdayAfter(start, returnWeekday);
      explicitEnd = true;
    } else if (duration !== null) {
      end = addDays(start, duration);
      explicitEnd = true;
    } else {
      const nights = categories.reduce((max, category) => Math.max(max, DEFAULT_NIGHTS[category]), 0);
      end = addDays(start, nights);
    }
  }

  if (ymdToUtcMs(end) < ymdToUtcMs(start)) end = start;

  return {
    startDate: toIsoDate(start),
    endDate: toIsoDate(end),
    explicitStart,
    explicitEnd,
    nights: duration !== null ? duration : diffDays(end, start),
  };
}

/* --------------------------------------------------------- other attributes */

const TRAVELER_NOUNS = 'adults?|people|persons?|passengers?|guests?|travel+ers?|pax|of us|kids|children';

export function explicitTravelerCount(text: string): number | null {
  const normalized = normalizeText(text);

  const adults = new RegExp(`\\b(${COUNT_ALT})\\s+adults?\\b`).exec(normalized);
  const children = new RegExp(`\\b(${COUNT_ALT})\\s+(?:children|kids?)\\b`).exec(normalized);
  if (adults && children) {
    const total = (parseCount(adults[1]) ?? 0) + (parseCount(children[1]) ?? 0);
    if (total > 0 && total <= 60) return total;
  }
  const explicit = new RegExp(`\\b(${COUNT_ALT})\\s+(?:${TRAVELER_NOUNS})\\b`).exec(normalized);
  if (explicit) {
    const count = parseCount(explicit[1]);
    if (count !== null && count > 0) return Math.min(count, 60);
  }

  const party = new RegExp(`\\b(?:party|group|family|table)\\s+of\\s+(${COUNT_ALT})\\b`).exec(normalized);
  if (party) {
    const count = parseCount(party[1]);
    if (count !== null && count > 0) return Math.min(count, 60);
  }

  if (/\b(?:just me|myself|solo|on my own|alone)\b/.test(normalized)) return 1;
  if (/\b(?:my wife|my husband|my partner)\b/.test(normalized)) return 2;
  if (/\ba couple\b(?!\s+of\s+(?:nights?|days?|weeks?|months?|hours?|minutes?|rooms?|hundred|thousand)\b)/.test(normalized)) return 2;

  // Bare "for two" and "for four" are party sizes. Quantified stays, rooms,
  // ratings and prices must not replace an existing traveler count.
  const nonPartyUnits = 'nights?|days?|weeks?|months?|hours?|minutes?|stars?|rooms?|bedrooms?|beds?|hundred|thousand|million|people|couple';
  const currencyUnits = alternation(Object.keys(CURRENCY_WORDS));
  // A range is monetary only when its second amount carries a currency.
  const currencyRangeTail = `\\s*(?:-|to)\\s*(?:[$€£₺]\\s*\\d[\\d,.]*|\\d[\\d,.]*\\s*(?:[$€£₺]|(?:${currencyUnits})s?\\b))`;
  const loose = new RegExp(`\\bfor\\s+(${COUNT_ALT})\\b(?![.,]\\d|\\s*[$€£₺]|${currencyRangeTail}|[\\s-]*(?:of\\s+)?(?:${nonPartyUnits}|(?:${currencyUnits})s?)\\b)`).exec(
    normalized,
  );
  if (loose) {
    const count = parseCount(loose[1]);
    if (count !== null && count > 0) return Math.min(count, 60);
  }

  return null;
}

export function detectTravelerCount(text: string, profile?: TravelerProfile): number {
  const explicit = explicitTravelerCount(text);
  if (explicit !== null) return explicit;

  if (profile && profile.memoryEnabled && profile.companions.length > 0) {
    return Math.min(1 + profile.companions.length, 60);
  }
  return 1;
}

const CURRENCY_SYMBOLS: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '₺': 'TRY' };
const CURRENCY_WORDS: Record<string, string> = {
  usd: 'USD',
  dollar: 'USD',
  dollars: 'USD',
  eur: 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  gbp: 'GBP',
  pound: 'GBP',
  pounds: 'GBP',
  sterling: 'GBP',
  try: 'TRY',
  lira: 'TRY',
  aed: 'AED',
  dirham: 'AED',
  chf: 'CHF',
  franc: 'CHF',
};

export function detectBudget(text: string): { amount: number; currency: string } | null {
  const normalized = normalizeText(text);
  const pattern =
    /(?:under|below|less than|max|maximum|up to|no more than|budget of|budget is|around|about|roughly|cap of|ceiling of)\s*([$€£₺])?\s*([\d][\d,.]*)\s*(k|m)?\s*([a-z]{3,8})?/;
  const match = pattern.exec(normalized);
  if (!match) return null;

  const digits = match[2].replace(/,/g, '');
  let amount = Number.parseFloat(digits);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (match[3] === 'k') amount *= 1000;
  if (match[3] === 'm') amount *= 1000000;

  const symbol = match[1] ? CURRENCY_SYMBOLS[match[1]] : undefined;
  const word = match[4] ? CURRENCY_WORDS[match[4]] : undefined;
  return { amount: Math.round(amount), currency: symbol ?? word ?? 'USD' };
}

export function detectCabinClass(text: string, categories: readonly Category[], profile?: TravelerProfile): string {
  const normalized = normalizeText(text);
  if (/\bfirst class\b/.test(normalized)) return 'first';
  if (/\b(?:business class|biz class|j class)\b/.test(normalized)) return 'business';
  if (/\bpremium economy\b/.test(normalized)) return 'premium_economy';
  if (/\b(?:economy class|coach class|economy)\b/.test(normalized)) return 'economy';
  const airborne = categories.includes('flight') || categories.includes('private_jet');
  if (airborne && profile && profile.memoryEnabled && profile.cabinClass) return profile.cabinClass;
  return '';
}

const LUXURY_MARKERS: readonly string[] = [
  'luxury',
  'luxurious',
  'quiet luxury',
  'ultra luxury',
  'ultra-luxury',
  'five star',
  '5 star',
  '5-star',
  'premium',
  'high end',
  'high-end',
  'upscale',
  'exclusive',
  'vip',
  'deluxe',
  'finest',
  'opulent',
  'michelin',
  'first class',
  'business class',
  'private jet',
  'crewed yacht',
  'superyacht',
  'concierge',
];

export function detectLuxury(text: string, profile?: TravelerProfile): boolean {
  const normalized = normalizeText(text);
  if (hasAnyPhrase(normalized, LUXURY_MARKERS)) return true;
  if (profile && profile.memoryEnabled && (profile.luxuryPreference === 'premium' || profile.luxuryPreference === 'ultra_luxury')) return true;
  return false;
}

const DIRECT_MARKERS: readonly string[] = [
  'direct',
  'direct only',
  'direct flight',
  'nonstop',
  'non-stop',
  'no stops',
  'no layover',
  'no layovers',
  'no connections',
  'no connection',
  'fastest',
  'quickest',
  'shortest',
];

export function detectDirectOnly(text: string): boolean {
  return hasAnyPhrase(normalizeText(text), DIRECT_MARKERS);
}

/** Normalized interest vocabulary. Order here is the output order. */
const INTEREST_RULES: readonly { tag: string; phrases: readonly string[] }[] = [
  { tag: 'fine dining', phrases: ['dining', 'dine', 'restaurant', 'restaurants', 'food', 'culinary', 'gastronomy', 'cuisine', 'michelin', 'tasting menu', 'chef'] },
  { tag: 'seafood', phrases: ['seafood', 'fish', 'oysters', 'sushi'] },
  { tag: 'local cuisine', phrases: ['local food', 'local cuisine', 'local seafood', 'authentic', 'traditional food', 'street food', 'regional'] },
  { tag: 'culture', phrases: ['culture', 'cultural', 'museum', 'museums', 'gallery', 'galleries', 'art', 'history', 'historic', 'heritage', 'architecture', 'archaeology'] },
  { tag: 'nightlife', phrases: ['nightlife', 'bars', 'bar scene', 'clubs', 'club', 'cocktails', 'late night'] },
  { tag: 'waterfront', phrases: ['waterfront', 'waterfront seating', 'sea view', 'seaside', 'coastal', 'beach', 'beaches', 'by the water'] },
  { tag: 'boating', phrases: ['boat', 'boat tour', 'boat trip', 'boat experience', 'sailing', 'yacht', 'catamaran', 'cruise'] },
  { tag: 'wellness', phrases: ['spa', 'wellness', 'massage', 'hammam', 'thermal', 'yoga'] },
  { tag: 'shopping', phrases: ['shopping', 'boutiques', 'market', 'markets', 'souk', 'bazaar', 'designer'] },
  { tag: 'nature', phrases: ['nature', 'hiking', 'park', 'parks', 'gardens', 'desert', 'safari', 'wildlife', 'mountains'] },
  { tag: 'family friendly', phrases: ['family', 'family friendly', 'kids', 'children', 'child friendly'] },
  { tag: 'quiet', phrases: ['quiet', 'peaceful', 'calm', 'secluded', 'intimate', 'low key', 'serene'] },
  { tag: 'highly rated', phrases: ['best rated', 'highly rated', 'top rated', 'best reviewed', 'acclaimed', 'award winning', 'well reviewed', 'exceptional'] },
  { tag: 'central location', phrases: ['central', 'city centre', 'city center', 'downtown', 'walkable', 'old town'] },
  { tag: 'fastest route', phrases: ['fastest', 'quickest', 'shortest'] },
  { tag: 'accessible', phrases: ['accessible', 'step free', 'wheelchair'] },
  { tag: 'pet friendly', phrases: ['pet friendly', 'dog friendly'] },
];

export function detectInterests(text: string, profile?: TravelerProfile): string[] {
  const normalized = normalizeText(text);
  const tags: string[] = [];
  for (const rule of INTEREST_RULES) {
    if (hasAnyPhrase(normalized, rule.phrases)) tags.push(rule.tag);
  }
  if (profile && profile.memoryEnabled) {
    for (const value of [...profile.interests, ...profile.cuisinePreferences]) {
      const tag = value.trim().toLowerCase();
      if (tag && !tags.includes(tag)) tags.push(tag);
    }
  }
  return tags.slice(0, 10);
}

/* ---------------------------------------------------------- anchors, gaps */

const ANCHOR_PATTERN =
  /\b(?:my|our|the)\s+(?:hotel|accommodation|room|resort|villa|riad|apartment|ship|yacht)\b|\bnear me\b|\bnearby\b|\baround here\b|\bwalking distance\b/;

/** Categories that cannot be searched without a starting point. */
const ORIGIN_REQUIRED: readonly Category[] = ['flight', 'private_jet', 'helicopter', 'transfer', 'ground_transport'];

function missingFields(categories: readonly Category[], origin: string, destination: string, anchored: boolean): string[] {
  if (categories.length === 0) return ['categories'];
  const gaps: string[] = [];
  if (!destination && !anchored) gaps.push('destination');
  if (!origin && categories.some((category) => ORIGIN_REQUIRED.includes(category))) gaps.push('origin');
  return gaps;
}

/* ------------------------------------------------------------- entry points */

interface IntentRead {
  intent: TripIntent;
  explicitStart: boolean;
  explicitEnd: boolean;
}

function readIntent(text: string, options: ParseIntentOptions): IntentRead {
  const rawText = text.trim();
  const extractionText = rawText.replace(/\bnot\s+[^,;.!?]{1,70}?\s+(?:but|rather)\s+/gi, '');
  const profile = options.profile;
  const today = ymdFromLocalDate(options.now ?? new Date());

  const categories = detectCategories(extractionText);
  const places = detectPlaces(extractionText);
  const normalized = normalizeText(extractionText);
  const anchored = ANCHOR_PATTERN.test(normalized);

  let destination = places.destination;
  if (!destination && anchored && profile && profile.memoryEnabled && profile.preferredNeighborhoods.length > 0) {
    destination = profile.preferredNeighborhoods[0];
  }
  if (!destination && anchored) destination = 'near your hotel';

  const dates = readDates(normalized, today, categories);
  const missing = missingFields(categories, places.origin, destination, anchored);

  const confidence: TripIntent['confidence'] =
    missing.length > 0 || categories.length === 0 ? 'low' : destination && dates.explicitStart ? 'high' : 'medium';

  return {
    intent: {
      rawText,
      categories,
      origin: places.origin,
      destination,
      startDate: dates.startDate,
      endDate: dates.endDate,
      travelerCount: detectTravelerCount(extractionText, profile),
      budget: detectBudget(extractionText),
      cabinClass: detectCabinClass(extractionText, categories, profile),
      luxury: detectLuxury(extractionText, profile),
      directOnly: detectDirectOnly(extractionText),
      interests: detectInterests(extractionText, profile),
      missing,
      confidence,
    },
    explicitStart: dates.explicitStart,
    explicitEnd: dates.explicitEnd,
  };
}

/** Single-message intent extraction. */
export function parseIntent(text: string, options: ParseIntentOptions = {}): TripIntent {
  const intent = readIntent(text, options).intent;
  const explicitPlaces = detectPlaces(text.replace(/\bnot\s+[^,;.!?]{1,70}?\s+(?:but|rather)\s+/gi, ''));
  intent.constraints = resolveTravelConstraints(text, { now: options.now, explicitTravelerCount: explicitTravelerCount(text), parsedIntent: {
    ...intent, origin: explicitPlaces.origin, destination: explicitPlaces.destination,
    cabinClass: detectCabinClass(text, intent.categories),
  } });
  if (intent.constraints.travelerCount !== null && !intent.constraints.issues.some(i=>i.field==='travelerCount')) intent.travelerCount=intent.constraints.travelerCount;
  if (intent.constraints.directOnly !== null) intent.directOnly = intent.constraints.directOnly;
  if (intent.constraints.luxury !== null) intent.luxury = intent.constraints.luxury;
  return intent;
}

/** Alias kept for callers that prefer the longer name. */
export const parseTripIntent = parseIntent;

/**
 * Conversation-aware extraction. The newest user message leads; earlier user
 * messages only fill fields the newest one left empty, so a follow-up such as
 * "make it four nights" keeps the city from the turn before.
 */
export function parseIntentFromMessages(messages: readonly IntentMessage[], options: ParseIntentOptions = {}): TripIntent {
  const userTexts = messages
    .filter((message) => message.role === 'user' && typeof message.content === 'string' && message.content.trim().length > 0)
    .map((message) => message.content.trim());

  if (userTexts.length === 0) return parseIntent('', options);
  const latest = readIntent(userTexts[userTexts.length - 1], options);
  latest.intent = parseIntent(userTexts[userTexts.length - 1], options);
  if (userTexts.length === 1 || startsNewTrip(latest.intent.rawText)) return latest.intent;

  // Resolve earlier turns in order: concatenating them selects the first city
  // and duration again, so a later refinement can undo the previous one.
  const context = parseIntentFromMessages(
    userTexts.slice(0, -1).map(content => ({ role: 'user', content })), options,
  );
  const merged: TripIntent = { ...latest.intent };

  // A bare place answers the one unresolved departure field. Explicit wording
  // such as "Change destination to Paris" still updates the destination.
  const bareReply = latest.intent.rawText
    .replace(/(?:,\s*|\s+)please[.!?]*$/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  if (
    context.missing.includes('origin') && context.destination &&
    !latest.intent.origin && latest.intent.destination &&
    latest.intent.categories.length === 0 &&
    normalizeText(bareReply) === normalizeText(latest.intent.destination)
  ) {
    merged.origin = latest.intent.destination;
    merged.destination = context.destination;
  }

  if (merged.categories.length === 0) merged.categories = context.categories;
  if (!merged.origin) merged.origin = context.origin;
  if (!merged.destination) merged.destination = context.destination;
  if (!merged.cabinClass) merged.cabinClass = context.cabinClass;
  if (!merged.budget) merged.budget = context.budget;
  // A profile supplies the initial default, never an override of an explicit
  // prior turn. One traveler is an explicit correction, not a missing value.
  merged.travelerCount = explicitTravelerCount(latest.intent.rawText) ?? context.travelerCount;
  if (!merged.luxury) merged.luxury = context.luxury;
  if (!merged.directOnly) merged.directOnly = context.directOnly;
  for (const interest of context.interests) {
    if (!merged.interests.includes(interest)) merged.interests.push(interest);
  }
  merged.interests = merged.interests.slice(0, 10);

  if (!latest.explicitStart) merged.startDate = context.startDate;
  const duration = readDuration(normalizeText(userTexts[userTexts.length - 1]));
  if (duration !== null) {
    merged.endDate = new Date(Date.parse(merged.startDate) + duration * 86400000).toISOString().slice(0, 10);
  } else if (!latest.explicitEnd) {
    const previousDuration = Date.parse(context.endDate) - Date.parse(context.startDate);
    merged.endDate = new Date(Date.parse(merged.startDate) + previousDuration).toISOString().slice(0, 10);
  }

  const anchored = ANCHOR_PATTERN.test(normalizeText(userTexts.slice(-3).join('. ')));
  merged.missing = missingFields(merged.categories, merged.origin, merged.destination, anchored);
  merged.confidence =
    merged.missing.length > 0 || merged.categories.length === 0
      ? 'low'
      : merged.destination && (latest.explicitStart || context.confidence === 'high')
        ? 'high'
        : 'medium';
  const explicitPlaces = detectPlaces(latest.intent.rawText.replace(/\bnot\s+[^,;.!?]{1,70}?\s+(?:but|rather)\s+/gi, ''));
  merged.constraints = resolveTravelConstraints(latest.intent.rawText, {
    previous: context.constraints, now: options.now, turn: userTexts.length - 1, explicitTravelerCount: explicitTravelerCount(latest.intent.rawText),
    parsedIntent: { ...latest.intent, origin: explicitPlaces.origin, destination: explicitPlaces.destination,
      cabinClass: detectCabinClass(latest.intent.rawText, latest.intent.categories) },
  });
  // Bare replies to departure questions have already been resolved above.
  if (merged.origin && merged.origin !== context.origin && !explicitPlaces.origin && context.missing.includes('origin')) {
    merged.constraints.origin = merged.origin;
    merged.constraints.destination = context.constraints?.destination ?? context.destination;
    merged.constraints.evidence.origin = { source: 'user', text: latest.intent.rawText, turn: userTexts.length - 1 };
  }
  if (merged.constraints.travelerCount !== null && !merged.constraints.issues.some(i=>i.field==='travelerCount')) merged.travelerCount=merged.constraints.travelerCount;
  if (merged.constraints.directOnly !== null) merged.directOnly = merged.constraints.directOnly;
  if (merged.constraints.luxury !== null) merged.luxury = merged.constraints.luxury;
  return merged;
}

/** Short operator-facing summary of a parsed intent. Used in logs and debug UI. */
export function describeIntent(intent: TripIntent): string {
  const parts: string[] = [];
  parts.push(intent.categories.length > 0 ? intent.categories.join(', ') : 'no category');
  if (intent.origin) parts.push(`from ${intent.origin}`);
  if (intent.destination) parts.push(`to ${intent.destination}`);
  parts.push(intent.startDate === intent.endDate ? intent.startDate : `${intent.startDate} to ${intent.endDate}`);
  parts.push(`${intent.travelerCount} traveler${intent.travelerCount === 1 ? '' : 's'}`);
  if (intent.cabinClass) parts.push(intent.cabinClass);
  if (intent.luxury) parts.push('luxury');
  if (intent.directOnly) parts.push('direct only');
  return parts.join(' / ');
}
