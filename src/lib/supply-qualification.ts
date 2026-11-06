import type { Category } from './contract';
import { isMarketCode, type MarketCode } from './market-config';

export type SupplyCategory = Category | 'package' | 'restaurant' | 'event' | 'esim' | 'parking';
export const SUPPLY_OPERATIONS = ['discover', 'quote', 'lead', 'book'] as const;
export type SupplyOperation = (typeof SUPPLY_OPERATIONS)[number];
export const SOURCE_RIGHTS = ['display', 'rank', 'ai', 'summarize', 'store', 'derive', 'disclose'] as const;
export type SourceRight = (typeof SOURCE_RIGHTS)[number];

/** Trusted server configuration only. Never accept these grants from a browser,
 * model response, supplier marketing page, or search result. No defaults grant access.
 * A reference records reviewed entitlement; this module does not obtain a contract
 * or authenticate callbacks. `book` permits supplier-owned handoff, never Busola checkout.
 */
export interface SupplierQualification {
  id: string;
  supplierId: string;
  legalEntityId: string;
  sourceId: string;
  category: SupplyCategory;
  market: MarketCode;
  status: 'verified' | 'unknown' | 'revoked';
  agreementRef: string;
  verifiedAt: string;
  validUntil: string;
  operations: Partial<Record<SupplyOperation, boolean>>;
  rights: Partial<Record<SourceRight, boolean>>;
  maxPriceAgeMs: number;
  allowedSourceOrigins: readonly string[];
  allowedHandoffOrigins: readonly string[];
  supplierOwnedCheckout: boolean;
  authenticatedPath?: { verificationRef: string; verifiedAt: string; validUntil: string };
}

export interface SupplyScope { supplierId: string; category: SupplyCategory; market: MarketCode }
export interface PolicyDecision { allowed: boolean; reasons: string[] }
export interface TravelParty { adults: number; childAges: readonly number[]; rooms?: number }
export interface ExactSupplyRequest extends SupplyScope {
  requestId: string;
  origin: string;
  destination: string;
  startDate: string;
  endDate: string;
  party: TravelParty;
  currency: string;
  roomType?: string;
  board?: string;
  requiredConditions?: readonly string[];
}
export interface QualifiedSupplierOffer {
  offerId: string;
  qualificationId: string;
  supplierId: string;
  legalEntityId: string;
  sourceId: string;
  category: SupplyCategory;
  market: MarketCode;
  requestId: string;
  sourceKind: 'supplier_api' | 'supplier_feed' | 'web' | 'mock';
  sourceUrl: string;
  origin: string;
  destination: string;
  startDate: string;
  endDate: string;
  party: TravelParty;
  price: { amount: number | null; currency: string; basis: 'total' | 'per_night' | 'per_person' | 'unknown';
    isFromPrice: boolean; taxes: 'included' | 'excluded' | 'unknown'; mandatoryFees: 'included' | 'excluded' | 'unknown' };
  roomType?: string;
  board?: string;
  conditions: readonly string[];
  cancellationTerms: string;
  priceCheckedAt: string;
  validUntil: string;
  availability: 'confirmed' | 'unknown' | 'unavailable';
  availabilityCheckedAt?: string;
  handoffUrl: string;
}
export interface OfferAssessment {
  qualified: boolean;
  reasons: string[];
  priceKind: 'verified_quote' | 'published_price' | 'unavailable';
  availabilityConfirmed: boolean;
  bookingConfirmed: false;
}

function nonempty(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0; }
function day(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}
function timestamp(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !day(value.slice(0, 10))) return NaN;
  return Date.parse(value);
}
function currentWindow(start: unknown, end: unknown, now: number): boolean {
  const a = timestamp(start), b = timestamp(end);
  return Number.isFinite(now) && Number.isFinite(a) && Number.isFinite(b) && a <= now && now < b && a < b;
}
function fresh(at: unknown, maxAge: number, now: number): boolean {
  const observed = timestamp(at);
  return Number.isFinite(maxAge) && maxAge > 0 && Number.isFinite(observed) && observed <= now && now - observed <= maxAge;
}
function url(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    // Exact approved HTTPS origins; no arbitrary LAN endpoint or credential-bearing URL.
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
      !parsed.hostname.includes('.') || /^(?:\d+\.){3}\d+$/.test(parsed.hostname) ||
      parsed.hostname.startsWith('[') || /\.(?:localhost|local|internal|test|invalid)$/.test(parsed.hostname)) return null;
    return parsed;
  } catch { return null; }
}
function validParty(party: TravelParty | undefined): boolean {
  return !!party && Number.isInteger(party.adults) && party.adults > 0 && party.adults <= 99 &&
    (party.rooms === undefined || (Number.isInteger(party.rooms) && party.rooms > 0 && party.rooms <= 99)) &&
    Array.isArray(party.childAges) && party.childAges.length <= 99 && party.childAges.every(age => Number.isInteger(age) && age >= 0 && age < 18);
}
function approvedOrigin(value: unknown, origins: readonly string[] | undefined): boolean {
  const target = url(value);
  return !!target && Array.isArray(origins) && origins.some(origin => {
    const approved = url(origin); return !!approved && approved.origin === origin && target.origin === approved.origin;
  });
}
function partiesMatch(a: TravelParty, b: TravelParty): boolean {
  return validParty(a) && validParty(b) && a.adults === b.adults && a.rooms === b.rooms &&
    [...a.childAges].sort((x, y) => x - y).join(',') === [...b.childAges].sort((x, y) => x - y).join(',');
}
function sameText(a: unknown, b: unknown): boolean {
  return typeof a === 'string' && typeof b === 'string' && a.trim().toLocaleLowerCase('en') === b.trim().toLocaleLowerCase('en');
}

function qualificationReasons(q: SupplierQualification | undefined, scope: SupplyScope, now: number): string[] {
  if (!q) return ['not_configured'];
  const reasons: string[] = [];
  if (!isMarketCode(scope.market) || q.market !== scope.market) reasons.push('market_mismatch');
  if (q.category !== scope.category || q.supplierId !== scope.supplierId) reasons.push('supplier_scope_mismatch');
  if (q.status !== 'verified' || ![q.id, q.sourceId, q.legalEntityId, q.agreementRef].every(nonempty)) reasons.push('qualification_unverified');
  if (!currentWindow(q.verifiedAt, q.validUntil, now)) reasons.push('qualification_expired_or_invalid');
  return reasons;
}

export function qualifySourceRights(q: SupplierQualification | undefined, scope: SupplyScope, required: readonly SourceRight[], now = Date.now()): PolicyDecision {
  const reasons = qualificationReasons(q, scope, now);
  for (const right of required) if (!SOURCE_RIGHTS.includes(right) || q?.rights?.[right] !== true) reasons.push(`right_missing:${right}`);
  return { allowed: reasons.length === 0, reasons };
}

export function qualifySupplierOperation(q: SupplierQualification | undefined, scope: SupplyScope, operation: SupplyOperation,
  requiredRights: readonly SourceRight[] = ['display'], now = Date.now()): PolicyDecision {
  const rights = new Set<SourceRight>(['display', ...requiredRights]);
  if (operation === 'lead' || operation === 'book') rights.add('disclose');
  const reasons = qualifySourceRights(q, scope, [...rights], now).reasons;
  if (!SUPPLY_OPERATIONS.includes(operation) || q?.operations?.[operation] !== true) reasons.push(`operation_not_entitled:${operation}`);
  if (operation === 'book' && (!q?.supplierOwnedCheckout || !q.authenticatedPath ||
      !nonempty(q.authenticatedPath.verificationRef) || !currentWindow(q.authenticatedPath.verifiedAt, q.authenticatedPath.validUntil, now))) reasons.push('authenticated_supplier_path_missing');
  return { allowed: reasons.length === 0, reasons };
}

/** A matching quote and live availability are separate evidence statements. */
export function qualifySupplierOffer(offer: QualifiedSupplierOffer, request: ExactSupplyRequest, q: SupplierQualification | undefined,
  now = Date.now()): OfferAssessment {
  const reasons = qualifySupplierOperation(q, request, 'quote', ['display'], now).reasons;
  if (!offer || typeof offer !== 'object') return { qualified: false, reasons: [...reasons, 'offer_invalid'], priceKind: 'unavailable', availabilityConfirmed: false, bookingConfirmed: false };
  if (offer.sourceKind !== 'supplier_api' && offer.sourceKind !== 'supplier_feed') reasons.push('not_supplier_quote');
  if (!nonempty(offer.offerId) || offer.qualificationId !== q?.id || offer.legalEntityId !== q?.legalEntityId || offer.sourceId !== q?.sourceId) reasons.push('offer_provenance_mismatch');
  if (offer.requestId !== request.requestId || !nonempty(request.requestId) || offer.supplierId !== request.supplierId ||
      offer.category !== request.category || offer.market !== request.market) reasons.push('offer_scope_mismatch');
  if (!nonempty(request.destination) || !sameText(offer.destination, request.destination) || !sameText(offer.origin, request.origin)) reasons.push('location_mismatch');
  if (!day(request.startDate) || !day(request.endDate) || request.startDate > request.endDate ||
      offer.startDate !== request.startDate || offer.endDate !== request.endDate) reasons.push('dates_missing_or_mismatched');
  if (!partiesMatch(offer.party, request.party)) reasons.push('party_missing_or_mismatched');
  if ((request.category === 'hotel' || request.category === 'package') && request.party?.rooms === undefined) reasons.push('room_count_missing');
  if ((request.roomType !== undefined && offer.roomType !== request.roomType) || (request.board !== undefined && offer.board !== request.board)) reasons.push('room_or_board_mismatch');
  const price = offer.price;
  const amountKnown = price && typeof price.amount === 'number' && Number.isFinite(price.amount) && price.amount >= 0;
  if (!amountKnown) reasons.push('price_unknown');
  if (!price || !/^[A-Z]{3}$/.test(request.currency) || price.currency !== request.currency) reasons.push('currency_mismatch');
  if (!price || price.basis !== 'total' || price.isFromPrice !== false) reasons.push('price_scope_incomplete');
  if (!price || price.taxes !== 'included' || price.mandatoryFees !== 'included') reasons.push('mandatory_costs_incomplete');
  if (!Array.isArray(offer.conditions) || !offer.conditions.length || !offer.conditions.every(nonempty) || !nonempty(offer.cancellationTerms) ||
      (request.requiredConditions ?? []).some(condition => !offer.conditions?.includes(condition))) reasons.push('conditions_missing_or_mismatched');
  const freshPrice = !!q && fresh(offer.priceCheckedAt, q.maxPriceAgeMs, now) && currentWindow(offer.priceCheckedAt, offer.validUntil, now);
  if (!freshPrice) reasons.push('price_stale_or_invalid');
  if (!approvedOrigin(offer.sourceUrl, q?.allowedSourceOrigins)) reasons.push('source_url_not_approved');
  const qualified = reasons.length === 0;
  const discovery = qualifySupplierOperation(q, request, 'discover', ['display'], now);
  const displayWeb = offer.sourceKind === 'web' && discovery.allowed && amountKnown && freshPrice && approvedOrigin(offer.sourceUrl, q?.allowedSourceOrigins) &&
    offer.market === request.market && offer.supplierId === request.supplierId && offer.category === request.category &&
    offer.sourceId === q?.sourceId && offer.qualificationId === q?.id && offer.legalEntityId === q?.legalEntityId && /^[A-Z]{3}$/.test(price.currency);
  return { qualified, reasons, priceKind: qualified ? 'verified_quote' : displayWeb ? 'published_price' : 'unavailable',
    availabilityConfirmed: qualified && offer.availability === 'confirmed' && !!q && fresh(offer.availabilityCheckedAt, q.maxPriceAgeMs, now), bookingConfirmed: false };
}

export interface HandoffDecision extends PolicyDecision { checkoutOwner: 'supplier'; bookingConfirmed: false }
export function qualifySupplierHandoff(input: { qualification?: SupplierQualification; request: ExactSupplyRequest; operation: 'discover' | 'lead' | 'book';
  url: string; offer?: QualifiedSupplierOffer; leadConsent?: boolean; now?: number }): HandoffDecision {
  const { qualification: q, request, operation } = input;
  const now = input.now ?? Date.now();
  const reasons = qualifySupplierOperation(q, request, operation, ['display'], now).reasons;
  if (!approvedOrigin(input.url, q?.allowedHandoffOrigins)) reasons.push('handoff_destination_not_approved');
  if (operation === 'lead' && input.leadConsent !== true) reasons.push('lead_consent_required');
  if (operation === 'book') {
    if (!input.offer) reasons.push('matched_offer_required');
    else {
      const assessment = qualifySupplierOffer(input.offer, request, q, now);
      reasons.push(...assessment.reasons);
      if (input.offer.handoffUrl !== input.url) reasons.push('offer_handoff_mismatch');
      if (!assessment.availabilityConfirmed) reasons.push('availability_not_confirmed');
    }
  }
  return { allowed: reasons.length === 0, reasons: [...new Set(reasons)], checkoutOwner: 'supplier', bookingConfirmed: false };
}

/** Qualification coverage is not a search result or a promise of inventory. */
export function buildSupplyCoverageReport(qualifications: readonly SupplierQualification[], market: MarketCode,
  categories: readonly SupplyCategory[], now = Date.now()) {
  return [...new Set(categories)].map(category => ({ market, category, inventoryStatus: 'not_checked' as const,
    operations: Object.fromEntries(SUPPLY_OPERATIONS.map(operation => {
      const candidates = qualifications.filter(q => q.category === category && q.market === market);
      const supplierIds = [...new Set(candidates.filter(q => qualifySupplierOperation(q, { supplierId: q.supplierId, category, market }, operation, ['display'], now).allowed).map(q => q.supplierId))];
      return [operation, { status: supplierIds.length ? 'qualified' : candidates.length ? 'not_authorized' : 'not_configured', supplierIds }];
    })) as Record<SupplyOperation, { status: 'qualified' | 'not_authorized' | 'not_configured'; supplierIds: string[] }>,
  }));
}

export interface FlashDeal { id: string; offer: QualifiedSupplierOffer; request: ExactSupplyRequest; promoEndAt: string }
/** No fillers or implicit fixture fallback. Price-check and promotion expiry are independent. */
export function selectQualifiedFlashDeals(input: { deals: readonly FlashDeal[]; qualifications: readonly SupplierQualification[]; market: MarketCode; now?: number }): {
  visible: boolean; deals: FlashDeal[]; reason: 'qualified' | 'insufficient_qualified_deals'; rejected: { id: string; reasons: string[] }[];
} {
  const now = input.now ?? Date.now();
  const selected: FlashDeal[] = [], rejected: { id: string; reasons: string[] }[] = [];
  const seen = new Set<string>();
  for (const deal of input.deals) {
    const matches = input.qualifications.filter(q => q.id === deal.offer.qualificationId);
    const q = matches.length === 1 ? matches[0] : undefined;
    const assessment = qualifySupplierOffer(deal.offer, deal.request, q, now);
    const reasons = [...assessment.reasons];
    if (deal.offer.availability === 'unavailable') reasons.push('offer_unavailable');
    if (!approvedOrigin(deal.offer.handoffUrl, q?.allowedHandoffOrigins)) reasons.push('handoff_destination_not_approved');
    if (deal.request.market !== input.market || deal.offer.market !== input.market) reasons.push('market_mismatch');
    if (!Number.isFinite(timestamp(deal.promoEndAt)) || timestamp(deal.promoEndAt) <= now) reasons.push('promotion_expired_or_invalid');
    if (!nonempty(deal.id)) reasons.push('deal_id_missing');
    const identity = `${deal.offer.supplierId}\u0000${deal.offer.offerId}`;
    if (seen.has(identity)) reasons.push('duplicate_offer');
    if (reasons.length) rejected.push({ id: deal.id, reasons: [...new Set(reasons)] });
    else { seen.add(identity); selected.push(deal); }
  }
  const deals = selected.length >= 3 ? selected.slice(0, 5) : [];
  return { visible: deals.length >= 3, deals, reason: deals.length ? 'qualified' : 'insufficient_qualified_deals', rejected };
}
