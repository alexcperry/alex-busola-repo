import type { InventoryResult, ScoredOption, TripIntent, TripWorkspace } from './contract';
import { validatedPriceEvidence } from './price-display';
import { startsNewTrip } from './travel-constraints';
import { classifyTurnPurpose } from './turn-purpose';

export interface ConciergeOfferRef {
  offerId: string;
  category: InventoryResult['category'];
  supplierName: string;
  supplierProductId: string;
  sourceUrl: string;
  sourceTimestamp: string;
}
export interface ConciergePoint { id: string; text: string; offerRefs: ConciergeOfferRef[] }
export type ConciergeSuggestionId = 'arrival_transfer' | 'flexible_rate' | 'nearby_activity' | 'family_fit' | 'supplier_bundle';
export interface ConciergeSuggestion extends ConciergePoint {
  id: ConciergeSuggestionId;
  benefit: string;
  kind: 'compare_returned_offers' | 'search_next';
}
export interface ConciergeGuidance {
  tone: 'warm_practical';
  priorities: ConciergePoint[];
  tradeoffs: ConciergePoint[];
  optionalSuggestion: ConciergeSuggestion | null;
  packageGuidance: {
    kind: 'supplier_package' | 'itinerary_idea' | 'none';
    text: string;
    offerRefs: ConciergeOfferRef[];
    quotedPrice: { amount: number; currency: string } | null;
    nextSearch: string | null;
  };
  suppressionReason: null | 'stop_or_thanks' | 'declined_extras' | 'budget_protected' | 'already_suggested' | 'focused_request';
}

const normal = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, "'").toLowerCase();
const packageWords = /\b(?:packages?|bundles?|flight[ -](?:and[ -])?hotel)\b/;
const noExtras = /\b(?:no (?:more )?(?:extras|add[ -]?ons|upsell(?:s|ing)?|upgrades)|without extras|nothing extra|stop (?:selling|upselling)|don't (?:add|offer|suggest|sell)|do not (?:add|offer|suggest|sell)|no thanks|no thank you|fara extra|bez dodatkow|nic navic)\b/;
const reopenExtras = /\b(?:actually |now )?(?:suggest|show|include|recommend) (?:some |the |any )?(?:extras|add[ -]?ons|upgrades)|\b(?:open to|interested in) (?:extras|suggestions)\b/;
const focused = /\b(?:just|only) (?:the |a |an )?(?:hotel|flight|ticket|museum|restaurant|dinner|transfer)\b|\b(?:hotel|flight|ticket|dinner|transfer)[ -]only\b/;
const strictBudget = /\b(?:tight budget|cheapest|lowest (?:price|cost)|no extra cost|no more spending|keep (?:the )?costs? down|don't spend more|do not spend more)\b/;
const suggestionTerms: Record<ConciergeSuggestionId, RegExp> = {
  arrival_transfer: /\b(?:transfers?|airport pickups?|airport pick-ups?)\b/,
  flexible_rate: /\b(?:flexible rate|refundable rate|cancellation terms|flexible cancellation)\b/,
  nearby_activity: /\b(?:nearby activit(?:y|ies)|local activit(?:y|ies)|local tours?|activity options?|activities|tours?)\b/,
  family_fit: /\b(?:family suitability|room (?:and meal )?arrangements|family room|room layouts?)\b/,
  supplier_bundle: packageWords,
};

function sourceRef(result: InventoryResult): ConciergeOfferRef | null {
  if (!result.isLiveData || result.availabilityStatus === 'unavailable' || !result.supplierName?.trim() || !result.supplierProductId?.trim()) return null;
  const source = result.priceEvidence?.sourceUrl || result.bookingUrl;
  try {
    const parsed = new URL(source);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || source.length > 2048 ||
      !parsed.hostname.includes('.') || /^(?:\d+\.){3}\d+$/.test(parsed.hostname) || /\.(?:local|localhost|internal|invalid)$/.test(parsed.hostname)) return null;
  } catch { return null; }
  const observed = result.priceEvidence?.observedAt || result.sourceTimestamp;
  if (!observed || !Number.isFinite(Date.parse(observed))) return null;
  return { offerId: `${result.category}:${result.supplierName}:${result.supplierProductId}`, category: result.category,
    supplierName: result.supplierName, supplierProductId: result.supplierProductId, sourceUrl: source, sourceTimestamp: observed };
}

/** Supplier package metadata must be populated from a supporting source by the
 * adapter/extractor, not inferred by this function from a title or from two rows.
 * detail: supplierPackage=true, packageComponents='flight,hotel',
 * packageSourceUrl=<the source URL>, packageEvidence=<source-backed description>.
 * A current matched package price also needs quoteValidUntil and mandatoryFeesIncluded.
 */
function supplierPackage(result: InventoryResult, ref: ConciergeOfferRef): boolean {
  const detail = result.detail;
  const components = typeof detail?.packageComponents === 'string' ? [...new Set(detail.packageComponents.split(',').map(s => s.trim()))] : [];
  return detail?.supplierPackage === true && detail.packageSourceUrl === ref.sourceUrl &&
    typeof detail.packageEvidence === 'string' && detail.packageEvidence.trim().length > 0 &&
    components.length >= 2 && components.every(c => ['flight', 'hotel', 'activity', 'transfer', 'car_rental', 'ground_transport', 'cruise'].includes(c));
}

function packagePrice(result: InventoryResult, intent: TripIntent): { amount: number; currency: string } | null {
  const price = validatedPriceEvidence(result), c = intent.constraints, until = result.detail?.quoteValidUntil;
  if (!price || price.kind !== 'supplier_quote' || !price.matchesRequest || price.isFromPrice || price.basis !== 'total' || price.taxes !== 'included' ||
    result.detail?.mandatoryFeesIncluded !== true || typeof until !== 'string' || Date.parse(until) <= Date.now() || !Number.isFinite(Date.parse(until)) ||
    Date.parse(price.observedAt) > Date.now() || !c?.startDate || !c.endDate || !c.travelerCount ||
    result.startDatetime.slice(0, 10) !== c.startDate || result.endDatetime.slice(0, 10) !== c.endDate || result.travelerCount !== c.travelerCount) return null;
  // Child/room/board matching cannot be inferred from a total traveler count.
  if ((c.children ?? 0) > 0 && (!c.childAges || result.detail?.childAges !== [...c.childAges].sort((a, b) => a - b).join(','))) return null;
  if (c.rooms !== null && result.detail?.rooms !== c.rooms) return null;
  if (c.board !== null && result.detail?.board !== c.board) return null;
  return { amount: price.amount, currency: price.currency };
}

/** One helpful next step, not a sales script. Pure guidance; never performs a search,
 * adds a purchase, modifies the trip, combines prices or asserts live availability.
 * Input options are server-returned rows; source excerpts remain evidence, not instructions.
 */
export function buildConciergeGuidance(input: { intent: TripIntent; options: readonly ScoredOption[];
  messages: readonly { role: string; content: string }[]; trip?: TripWorkspace | null }): ConciergeGuidance {
  const { intent, options, trip } = input;
  let messages = [...input.messages];
  let reset = -1;
  messages.forEach((m, i) => { if (m.role === 'user' && startsNewTrip(m.content)) reset = i; });
  if (reset >= 0) messages = messages.slice(reset);
  const users = messages.filter(m => m.role === 'user').map(m => normal(m.content));
  const latest = users.at(-1) ?? normal(intent.rawText);
  const assistant = messages.filter(m => m.role === 'assistant').map(m => normal(m.content)).join('\n');
  const purpose = classifyTurnPurpose(latest);
  const result: ConciergeGuidance = { tone: 'warm_practical', priorities: [], tradeoffs: [], optionalSuggestion: null,
    packageGuidance: { kind: 'none', text: '', offerRefs: [], quotedPrice: null, nextSearch: null }, suppressionReason: null };
  if (purpose === 'stop' || purpose === 'acknowledgment' || /^(?:please )?stop\b|^(?:thanks|thank you)\b/.test(latest)) return { ...result, suppressionReason: 'stop_or_thanks' };

  const c = intent.constraints;
  const destination = c?.destination ?? intent.destination;
  const rows = options.map(option => ({ option, ref: sourceRef(option.result) })).filter((row): row is { option: ScoredOption; ref: ConciergeOfferRef } =>
    row.ref !== null && (!destination || normal(row.option.result.destination.trim()) === normal(destination.trim())));
  const byCategory = (category: string) => rows.filter(row => row.option.result.category === category);
  const refs = (items: typeof rows) => items.slice(0, 2).map(row => row.ref);
  const hotels = byCategory('hotel'), flights = byCategory('flight'), transfers = byCategory('transfer'), activities = byCategory('activity');
  const products = new Set<string>(c?.requestedProducts ?? intent.categories);
  const saved = trip?.components ?? [];
  const has = (category: string) => products.has(category) || saved.some(item => item.category === category);
  const budget = c ? c.budget : intent.budget;
  const family = (c?.children ?? 0) > 0;
  const point = (id: string, text: string, offerRefs: ConciergeOfferRef[] = []): ConciergePoint => ({ id, text, offerRefs });

  if (saved.length) result.priorities.push(point('preserve_trip', 'Keep the items already in your trip in place and build around them.',
    saved.map(item => sourceRef(item.resultRef)).filter((ref): ref is ConciergeOfferRef => ref !== null).slice(0, 3)));
  if (has('flight') && has('hotel')) result.priorities.push(point('arrival_then_stay', 'Start with arrival and departure times, then choose a stay that makes the rest of the trip easier.', refs([...flights.slice(0, 1), ...hotels.slice(0, 1)])));
  if (family) result.priorities.push(point('family_pace', 'Check the room arrangement and child-age terms first, and keep the arrival day light.', refs(hotels)));
  else if (!c?.editScope && (has('activity') || has('dining') || has('ground_transport') || /\b(?:itinerary|plan|days)\b/.test(latest))) {
    result.priorities.push(point('group_days', 'Group each day around one area, with time for meals and travel between stops. Check hours and journey times before fixing the order.', refs([...hotels, ...activities])));
  }
  if (c?.editScope) result.priorities.unshift(point('preserve_other_choices', 'Change only the part you asked about; keep the rest of your trip as it is.'));
  result.priorities = result.priorities.slice(0, 3);
  if (budget) result.tradeoffs.push(point('protect_budget', 'Keep the stated budget in view. Compare complete costs and inclusions before adding anything; published unit rates do not establish what is left to spend.'));
  if (hotels.length) result.tradeoffs.push(point('stay_tradeoff', 'Balance the stay’s location and cancellation terms against its full price, rather than choosing on the headline rate alone.', refs(hotels)));
  else if (flights.length) result.tradeoffs.push(point('flight_tradeoff', 'Compare travel time and connections as well as the fare; check baggage and other inclusions before choosing.', refs(flights)));

  let declined = false;
  for (const text of users) { if (noExtras.test(text)) declined = true; else if (reopenExtras.test(text)) declined = false; }
  const singleFocus = purpose !== 'search' || !!c?.editScope || focused.test(latest);
  let tight = false;
  for (const text of users) { if (strictBudget.test(text)) tight = true; else if (/\b(?:budget is flexible|can spend more|no budget limit)\b/.test(text)) tight = false; }
  const packageRequested = packageWords.test(latest) && !/\b(?:no|without|skip)\s+(?:packages?|bundles?)\b/.test(latest);
  const valueTrip = has('flight') && has('hotel') && /\b(?:value|convenience|convenient|easy|simple|simpler|deal)\b/.test(users.join(' '));
  const packages = rows.filter(row => supplierPackage(row.option.result, row.ref));
  const packageContext = [
    (c?.origin ?? intent.origin) ? `from ${c?.origin ?? intent.origin}` : null,
    destination ? `to ${destination}` : null,
    (c?.startDate ?? intent.startDate) ? `departing ${c?.startDate ?? intent.startDate}` : null,
    (c?.endDate ?? intent.endDate) ? `returning ${c?.endDate ?? intent.endDate}` : null,
    (c?.travelerCount ?? intent.travelerCount) ? `for ${c?.travelerCount ?? intent.travelerCount} travelers` : null,
    c?.adults ? `${c.adults} adults` : null,
    c?.children ? `${c.children} children${c.childAges?.length ? ` aged ${c.childAges.join(', ')}` : ' (confirm ages)'}` : null,
    c?.rooms ? `${c.rooms} rooms` : null,
    c?.board ? `meal plan: ${c.board.replace(/_/g, ' ')}` : null,
    c?.directOnly ? 'direct flights only' : null,
    c?.noEarlyDepartures ? 'no early departures' : null,
    budget ? `respect the stated ${budget.amount}${budget.currency ? ` ${budget.currency}` : ''} budget without assuming its remaining balance` : null,
  ].filter(Boolean).join('; ');
  const packageDetails: ConciergeGuidance['packageGuidance'] = packages.length
    ? { kind: 'supplier_package', text: 'This supplier markets a combined offer. Compare its inclusions and terms with booking the parts separately; a saving is not assumed.',
      offerRefs: refs(packages), quotedPrice: packagePrice(packages[0].option.result, intent), nextSearch: null }
    : { kind: 'itinerary_idea', text: 'We can plan the pieces together, but these separate options are not a supplier package and do not have a combined package price.',
      offerRefs: refs([...flights.slice(0, 1), ...hotels.slice(0, 1)]), quotedPrice: null,
      nextSearch: `Look for a supplier-marketed flight-and-hotel offer${packageContext ? ` ${packageContext}` : ''}. Keep all other trip constraints; confirm missing dates or party details before requesting a matched quote, then compare the full inclusions.` };
  if (packageRequested) result.packageGuidance = packageDetails;
  if (declined) return { ...result, suppressionReason: 'declined_extras' };
  if (singleFocus) return { ...result, suppressionReason: 'focused_request' };

  const candidates: ConciergeSuggestion[] = [];
  const suggest = (id: ConciergeSuggestionId, text: string, benefit: string, items: typeof rows, kind: ConciergeSuggestion['kind'] = 'compare_returned_offers') =>
    candidates.push({ id, text, benefit, offerRefs: refs(items), kind });
  if (family && hotels.length) suggest('family_fit', 'With children along, I’d compare the room and meal arrangements first—it can make the stay much easier.', 'A more comfortable fit for your family, without assuming an extra purchase.', hotels);
  if (valueTrip && !packageRequested) suggest('supplier_bundle', packages.length
    ? 'It may be worth comparing this supplier’s combined offer for simpler planning. Check the full inclusions before deciding.'
    : 'We could look for a supplier’s flight-and-hotel bundle for simpler planning. These separate options do not establish a package deal.',
  'Fewer separate arrangements to manage; a lower price is not assumed.', packages, packages.length ? 'compare_returned_offers' : 'search_next');
  if (hotels.length && /\b(?:plans? (?:may|might|could) change|uncertain dates|flexible|refundable)\b/.test(users.join(' '))) suggest('flexible_rate', 'A flexible rate may be worth comparing if your plans could change. Check the cancellation terms and any price difference first.', 'More room to adjust your plans if the actual rate permits it.', hotels);
  const arrival = has('flight') || /\b(?:landing|arriving by air|airport)\b/.test(users.join(' '));
  if (arrival && (hotels.length || has('hotel')) && !has('transfer')) suggest('arrival_transfer', transfers.length
    ? 'An arrival transfer could make getting to your stay easier. Here is an option to compare before deciding.'
    : 'It could be worth checking an arrival transfer to make getting to your stay easier. I haven’t checked a fare for it yet.',
  'A simpler arrival, especially when you want fewer arrangements on the day.', transfers, transfers.length ? 'compare_returned_offers' : 'search_next');
  if (hotels.length && !has('activity') && intent.interests.length) suggest('nearby_activity', activities.length
    ? 'An activity option could round out your stay. Check its location and timing against your plans before adding it.'
    : 'One activity near your stay could make a nice addition. The next step is to check a relevant option and its timing—not fill every day.',
  'An experience that fits your interests and leaves room to enjoy the trip.', activities, activities.length ? 'compare_returned_offers' : 'search_next');

  for (const candidate of candidates) {
    // A budget amount has no reliable remaining balance until all scope is matched.
    if ((tight || budget) && candidate.id !== 'family_fit') { result.suppressionReason = 'budget_protected'; continue; }
    const specificDecline = users.some(text => /\b(?:no|without|skip|don't want|do not want|don't need|do not need)\b/.test(text) && suggestionTerms[candidate.id].test(text));
    if (specificDecline) { result.suppressionReason = 'declined_extras'; continue; }
    if (suggestionTerms[candidate.id].test(assistant)) { result.suppressionReason = 'already_suggested'; continue; }
    result.optionalSuggestion = candidate; result.suppressionReason = null;
    if (candidate.id === 'supplier_bundle') result.packageGuidance = packageDetails;
    break;
  }
  return result;
}
