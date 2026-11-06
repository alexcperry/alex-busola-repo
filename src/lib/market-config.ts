/** Language is a presentation choice, never a supplier-contract market. */
export const MARKET_CODES = ['RO', 'PL', 'CZ'] as const;
export type MarketCode = (typeof MARKET_CODES)[number];
export const UI_LANGUAGES = ['ro', 'pl', 'cs', 'en'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

export const MARKET_CONFIGS = Object.freeze({
  RO: Object.freeze({ market: 'RO', language: 'ro', currency: 'RON', locale: 'ro-RO', timeZone: 'Europe/Bucharest' }),
  PL: Object.freeze({ market: 'PL', language: 'pl', currency: 'PLN', locale: 'pl-PL', timeZone: 'Europe/Warsaw' }),
  CZ: Object.freeze({ market: 'CZ', language: 'cs', currency: 'CZK', locale: 'cs-CZ', timeZone: 'Europe/Prague' }),
} as const);

export interface MarketContext {
  market: MarketCode;
  language: UiLanguage;
  currency: string;
  departureCountry: string | null;
  residencyCountry: string | null;
}

export function isMarketCode(value: unknown): value is MarketCode {
  return MARKET_CODES.includes(value as MarketCode);
}

function country(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^[A-Z]{2}$/.test(value)) throw new Error('Country must be an explicit uppercase country code.');
  return value;
}

/** No implicit Romanian fallback: the initial commercial market is required. */
export function createMarketContext(input: Pick<MarketContext, 'market'> & Partial<Omit<MarketContext, 'market'>>): MarketContext {
  if (!isMarketCode(input.market)) throw new Error('Unsupported supplier market.');
  const defaults = MARKET_CONFIGS[input.market];
  const language = input.language ?? defaults.language;
  const currency = input.currency ?? defaults.currency;
  if (!UI_LANGUAGES.includes(language)) throw new Error('Unsupported interface language.');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must be an explicit uppercase currency code.');
  return { market: input.market, language, currency,
    departureCountry: country(input.departureCountry), residencyCountry: country(input.residencyCountry) };
}

/** Changing language, origin or currency never silently changes contract scope. */
export function updateMarketContext(current: MarketContext, patch: Partial<MarketContext>): MarketContext {
  for (const key of Object.keys(patch)) {
    if (!['market', 'language', 'currency', 'departureCountry', 'residencyCountry'].includes(key)) throw new Error('Unknown market context field.');
    if (patch[key as keyof MarketContext] === undefined) throw new Error('Market updates must be explicit.');
  }
  return createMarketContext({ ...current, ...patch });
}
