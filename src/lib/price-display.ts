import type { InventoryResult, PriceEvidence } from './contract';

type PriceDisplay = Pick<InventoryResult, 'priceAmount' | 'currency' | 'priceBasis'> &
  Partial<Pick<InventoryResult, 'priceEvidence'>>;
type PriceInput = Pick<PriceDisplay, 'priceAmount' | 'priceBasis'> &
  Partial<Pick<PriceDisplay, 'currency' | 'priceEvidence'>>;

/** Web discoveries have no verified suitability for the requested dates or party. */
export function isUnverifiedWebResult(result: Pick<InventoryResult, 'priceEvidence' | 'detail'>): boolean {
  return result.priceEvidence?.kind === 'web_observed' || result.detail?.discoveryOnly === true;
}

/** Validate evidence before using its amount, link or claims in any surface. */
export function validatedPriceEvidence(result: PriceInput): PriceEvidence | null {
  const e = result.priceEvidence;
  if (!e || !['web_observed', 'supplier_quote'].includes(e.kind) ||
      !Number.isFinite(e.amount) || e.amount < 0 || e.amount !== result.priceAmount ||
      typeof e.currency !== 'string' || !/^[A-Z]{3}$/.test(e.currency) ||
      e.currency !== result.currency?.toUpperCase() || typeof e.basis !== 'string' ||
      !e.basis.trim() || e.basis !== result.priceBasis ||
      typeof e.sourceTitle !== 'string' || !e.sourceTitle.trim() || e.sourceTitle.length > 500 ||
      typeof e.excerpt !== 'string' || !e.excerpt.trim() || e.excerpt.length > 2000 ||
      typeof e.observedAt !== 'string' || !Number.isFinite(Date.parse(e.observedAt)) ||
      typeof e.isFromPrice !== 'boolean' || typeof e.matchesRequest !== 'boolean' ||
      !['included', 'excluded', 'unknown'].includes(e.taxes)) return null;
  try {
    const url = new URL(e.sourceUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || e.sourceUrl.length > 2048) return null;
  } catch { return null; }
  return e;
}

/** Legacy fixture/API prices remain supported; web evidence never establishes a quote. */
export function hasQuotedPrice(result: PriceInput): boolean {
  if (result.priceEvidence !== undefined) {
    const e = validatedPriceEvidence(result);
    if (!e || e.kind !== 'supplier_quote' || !e.matchesRequest || e.isFromPrice) return false;
  }
  return Number.isFinite(result.priceAmount) && result.priceAmount >= 0 &&
    typeof result.priceBasis === 'string' && !/request|unknown|unavailable/i.test(result.priceBasis) &&
    (result.currency === undefined || /^[A-Za-z]{3}$/.test(result.currency));
}

export function hasDisplayPrice(result: PriceInput): boolean {
  return result.priceEvidence !== undefined
    ? validatedPriceEvidence(result) !== null
    : hasQuotedPrice(result);
}

/** Only complete totals can be added; a nightly/from/web rate is not a trip total. */
export function hasTotalPrice(result: PriceInput): boolean {
  return hasQuotedPrice(result) && /^total$/i.test(result.priceBasis.trim()) &&
    (!result.priceEvidence || result.priceEvidence.taxes === 'included');
}

export function formatQuotedPrice(result: PriceDisplay): string {
  if (!hasDisplayPrice(result)) return 'Price on request';
  const e = validatedPriceEvidence(result);
  return `${e?.isFromPrice ? 'From ' : ''}${formatMoney(result.priceAmount, result.currency)}`;
}

export function priceEvidenceSummary(result: PriceInput): string | null {
  const e = validatedPriceEvidence(result);
  if (!e) return null;
  const classification = e.kind === 'web_observed'
    ? 'Published web price, not a quote for your dates or party. Availability is unverified.'
    : e.matchesRequest && !e.isFromPrice ? 'Supplier quote for the requested details. Availability can change.'
      : 'Supplier published price; a matched quote is still required.';
  return `${classification} Taxes ${e.taxes === 'unknown' ? 'not stated' : e.taxes}. Other fees are unverified.`;
}

export function formatMoney(amount: number, currency: string): string {
  if (!Number.isFinite(amount) || !/^[A-Za-z]{3}$/.test(currency)) return 'Price unavailable';
  const unit = currency.toUpperCase();
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency', currency: unit,
      minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 8,
    }).format(amount);
  } catch { return `${unit} ${amount}`; }
}
