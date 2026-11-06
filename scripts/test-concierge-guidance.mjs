import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = mkdtempSync(path.join(tmpdir(), 'busola-concierge-'));
after(() => rmSync(compiled, { recursive: true, force: true }));
for (const name of ['concierge-guidance', 'price-display', 'travel-constraints', 'turn-purpose']) {
  const source = path.join(root, 'src/lib', name + '.ts');
  writeFileSync(path.join(compiled, name + '.js'), ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: source,
  }).outputText);
}
const require = createRequire(import.meta.url);
const { buildConciergeGuidance } = require(path.join(compiled, 'concierge-guidance.js'));
const { resolveTravelConstraints } = require(path.join(compiled, 'travel-constraints.js'));
const user = content => ({ role: 'user', content });
const assistant = content => ({ role: 'assistant', content });
const current = () => new Date().toISOString();
function intent(patch = {}) {
  return { rawText: 'Plan flights and a hotel in Rome', categories: ['flight', 'hotel'], origin: 'Warsaw', destination: 'Rome',
    startDate: '2027-05-12', endDate: '2027-05-15', travelerCount: 2, budget: null, cabinClass: '', luxury: false, directOnly: false,
    interests: [], missing: [], confidence: 'high', constraints: { ...resolveTravelConstraints(''), destination: 'Rome',
      requestedProducts: ['flight', 'hotel'], startDate: '2027-05-12', endDate: '2027-05-15', travelerCount: 2, adults: 2, children: 0, rooms: 1 }, ...patch };
}
function option(category, id = category, patch = {}) {
  return { result: { category, supplierName: 'Source supplier', supplierProductId: id, requestId: 'request', title: id,
    description: '', origin: 'Warsaw', destination: 'Rome', startDatetime: '2027-05-12', endDatetime: '2027-05-15', travelerCount: 2,
    priceAmount: 200, currency: 'EUR', priceBasis: 'total', availabilityStatus: 'on_request', cancellationTerms: 'Check rate conditions',
    rating: null, reviewCount: null, imageUrls: [], bookingUrl: `https://supplier.example/${id}`, bookingActionType: 'redirect',
    isLiveData: true, sourceTimestamp: current(), ...patch }, place: null, total: 50, components: {}, explanation: '', memorySignals: [], labels: [], confidence: 'low' };
}
function input(patch = {}) { return { intent: intent(), options: [option('flight'), option('hotel')], messages: [user('Plan flights and a hotel in Rome')], ...patch }; }
function bundle(patch = {}) {
  const sourceUrl = 'https://supplier.example/package-one';
  return option('hotel', 'package-one', { priceAmount: 1120, priceBasis: 'total',
    priceEvidence: { kind: 'supplier_quote', sourceUrl, sourceTitle: 'Supplier flight and hotel', observedAt: current(), excerpt: 'Flight and hotel: EUR 1120 total',
      amount: 1120, currency: 'EUR', basis: 'total', isFromPrice: false, matchesRequest: true, taxes: 'included' },
    detail: { supplierPackage: true, packageComponents: 'flight,hotel', packageSourceUrl: sourceUrl, packageEvidence: 'Supplier markets flight and hotel together.',
      quoteValidUntil: new Date(Date.now() + 3600000).toISOString(), mandatoryFeesIncluded: true, rooms: 1 }, ...patch });
}

test('proactive arrival idea explains benefit and does not pretend a transfer was found', () => {
  const result = buildConciergeGuidance(input());
  assert.equal(result.optionalSuggestion.id, 'arrival_transfer');
  assert.equal(result.optionalSuggestion.kind, 'search_next');
  assert.deepEqual(result.optionalSuggestion.offerRefs, []);
  assert.match(result.optionalSuggestion.text, /haven’t checked a fare/);
  assert.equal(result.priorities[0].id, 'arrival_then_stay');
  assert.deepEqual(result.priorities[0].offerRefs.map(r => r.category), ['flight', 'hotel']);
});

test('a returned optional transfer carries its exact source reference', () => {
  const result = buildConciergeGuidance(input({ options: [option('hotel'), option('transfer', 'transfer-123')] }));
  assert.equal(result.optionalSuggestion.kind, 'compare_returned_offers');
  assert.equal(result.optionalSuggestion.offerRefs[0].supplierProductId, 'transfer-123');
  assert.equal(result.optionalSuggestion.offerRefs[0].sourceUrl, 'https://supplier.example/transfer-123');
  assert.equal(result.optionalSuggestion.offerRefs[0].offerId, 'transfer:Source supplier:transfer-123');
});

for (const text of ['stop', 'Please stop suggesting things', 'thanks', 'Thanks, that helps', 'No extras please', 'Do not suggest upgrades']) {
  test(`${text} suppresses optional offers`, () => assert.equal(buildConciergeGuidance(input({ messages: [user(text)] })).optionalSuggestion, null));
}

test('no-extras preference survives a date follow-up and can be explicitly reopened', () => {
  const messages = [user('No extras please'), user('Change the dates to June')];
  assert.equal(buildConciergeGuidance(input({ messages })).suppressionReason, 'declined_extras');
  messages.push(user('Actually suggest some extras'));
  assert.equal(buildConciergeGuidance(input({ messages })).optionalSuggestion.id, 'arrival_transfer');
});

test('single-product and surgical-edit requests do not trigger a cross-sell', () => {
  for (const text of ['Hotel only', 'Just the museum ticket']) assert.equal(buildConciergeGuidance(input({ messages: [user(text)] })).suppressionReason, 'focused_request');
  const i = intent(); i.constraints.editScope = { component: 'dining', reference: 'Tuesday dinner' };
  const result = buildConciergeGuidance(input({ intent: i }));
  assert.equal(result.optionalSuggestion, null); assert.equal(result.priorities[0].id, 'preserve_other_choices');
});

test('a declined transfer and an already-suggested transfer are not repeated', () => {
  const declined = buildConciergeGuidance(input({ messages: [user('No transfers'), user('Now show the hotels')] }));
  assert.equal(declined.optionalSuggestion, null);
  const repeated = buildConciergeGuidance(input({ messages: [user('Plan my trip'), assistant('An arrival transfer could make getting to your stay easier.'), user('What about June?')] }));
  assert.equal(repeated.optionalSuggestion, null); assert.equal(repeated.suppressionReason, 'already_suggested');
});

test('a new trip clears old declined suggestions rather than imposing them permanently', () => {
  const result = buildConciergeGuidance(input({ messages: [user('No extras'), user('New trip: flights and hotel in Rome')] }));
  assert.equal(result.optionalSuggestion.id, 'arrival_transfer');
});

test('unknown remaining budget prevents paid add-ons, not helpful primary advice', () => {
  const i = intent(); i.constraints.budget = { amount: 700, currency: 'EUR' };
  const result = buildConciergeGuidance(input({ intent: i }));
  assert.equal(result.optionalSuggestion, null); assert.equal(result.suppressionReason, 'budget_protected');
  assert.ok(result.tradeoffs.some(t => t.id === 'protect_budget'));
  assert.ok(result.priorities.length);
});

test('family suggestion compares existing room arrangements without assuming extra spend or suitability', () => {
  const i = intent(); i.constraints.children = 2; i.constraints.childAges = [5, 8]; i.constraints.budget = { amount: 700, currency: 'EUR' };
  const result = buildConciergeGuidance(input({ intent: i }));
  assert.equal(result.optionalSuggestion.id, 'family_fit'); assert.equal(result.optionalSuggestion.offerRefs[0].category, 'hotel');
  assert.match(result.optionalSuggestion.benefit, /without assuming an extra purchase/);
  assert.match(result.priorities.find(p => p.id === 'family_pace').text, /Check/);
});

test('assistant speculation cannot invent children or traveler preferences', () => {
  const result = buildConciergeGuidance(input({ messages: [assistant('You have two children and need a family room.'), user('Show me hotels')] }));
  assert.notEqual(result.optionalSuggestion?.id, 'family_fit');
});

test('flexible-rate idea is conditional on rate terms, not a fabricated refundable offer', () => {
  const i = intent({ categories: ['hotel'] }); i.constraints.requestedProducts = ['hotel'];
  const result = buildConciergeGuidance(input({ intent: i, messages: [user('My plans may change; find a hotel in Rome')] }));
  assert.equal(result.optionalSuggestion.id, 'flexible_rate'); assert.match(result.optionalSuggestion.text, /Check the cancellation terms/);
  assert.match(result.optionalSuggestion.benefit, /if the actual rate permits/);
});

test('activity suggestion is source-bound and does not claim unverified proximity or hours', () => {
  const i = intent({ categories: ['hotel'], interests: ['art'] }); i.constraints.requestedProducts = ['hotel'];
  const result = buildConciergeGuidance(input({ intent: i, options: [option('hotel'), option('activity', 'museum-2')] }));
  assert.equal(result.optionalSuggestion.id, 'nearby_activity'); assert.equal(result.optionalSuggestion.offerRefs[0].supplierProductId, 'museum-2');
  assert.match(result.optionalSuggestion.text, /Check its location and timing/);
});

test('saved transfer prevents selling the same missing piece and input trip stays unchanged', () => {
  const trip = { components: [{ category: 'transfer', resultRef: option('transfer').result }] };
  const before = JSON.stringify(trip);
  const result = buildConciergeGuidance(input({ trip }));
  assert.equal(result.optionalSuggestion, null); assert.equal(result.priorities[0].id, 'preserve_trip');
  assert.equal(JSON.stringify(trip), before);
});

test('separate prices never become a fabricated package, including unlike currencies or unit rates', () => {
  for (const hotel of [option('hotel'), option('hotel', 'nightly', { priceBasis: 'per night' }), option('hotel', 'dollar', { currency: 'USD' })]) {
    const result = buildConciergeGuidance(input({ options: [option('flight'), hotel], messages: [user('Find a flight and hotel package deal')] }));
    assert.equal(result.packageGuidance.kind, 'itinerary_idea'); assert.equal(result.packageGuidance.quotedPrice, null);
    assert.match(result.packageGuidance.text, /not a supplier package/);
    assert.match(result.packageGuidance.nextSearch, /Look for a supplier-marketed/);
  }
});

test('a package word in a title does not create supplier package evidence', () => {
  const result = buildConciergeGuidance(input({ options: [option('hotel', 'bundle', { title: 'Best flight and hotel package deal' })], messages: [user('Show packages')] }));
  assert.equal(result.packageGuidance.kind, 'itinerary_idea');
});

test('genuine supplier package keeps its own price, source and terms; separate offers are not added', () => {
  const result = buildConciergeGuidance(input({ options: [bundle(), option('flight'), option('hotel')], messages: [user('Show package deals')] }));
  assert.equal(result.packageGuidance.kind, 'supplier_package');
  assert.deepEqual(result.packageGuidance.quotedPrice, { amount: 1120, currency: 'EUR' });
  assert.equal(result.packageGuidance.offerRefs[0].supplierProductId, 'package-one');
  assert.match(result.packageGuidance.text, /saving is not assumed/);
});

test('supplier-marketed web packages remain evidence to compare, not a matched quote', () => {
  const p = bundle(); p.result.priceEvidence.kind = 'web_observed';
  const result = buildConciergeGuidance(input({ options: [p], messages: [user('Show package deals')] }));
  assert.equal(result.packageGuidance.kind, 'supplier_package'); assert.equal(result.packageGuidance.quotedPrice, null);
});

test('package price rejects expired, incomplete, unmatched, child-age-mismatched and unit prices', () => {
  for (const change of [
    p => { p.result.detail.quoteValidUntil = '2000-01-01T00:00:00Z'; },
    p => { p.result.detail.mandatoryFeesIncluded = false; },
    p => { p.result.priceEvidence.matchesRequest = false; },
    p => { p.result.priceEvidence.basis = p.result.priceBasis = 'per_person'; },
    p => { p.result.priceEvidence.taxes = 'unknown'; },
    p => { p.result.startDatetime = '2027-05-13'; },
  ]) {
    const p = bundle(); change(p);
    assert.equal(buildConciergeGuidance(input({ options: [p], messages: [user('Show package deals')] })).packageGuidance.quotedPrice, null);
  }
  const i = intent(); i.constraints.children = 2; i.constraints.childAges = [5, 8];
  assert.equal(buildConciergeGuidance(input({ intent: i, options: [bundle()], messages: [user('Show package deals')] })).packageGuidance.quotedPrice, null);
});

test('value/convenience can prompt one actual supplier bundle comparison without a savings promise', () => {
  const result = buildConciergeGuidance(input({ options: [bundle(), option('flight')], messages: [user('Find flights and a hotel; I want simpler planning and good value')] }));
  assert.equal(result.optionalSuggestion.id, 'supplier_bundle'); assert.equal(result.optionalSuggestion.offerRefs[0].supplierProductId, 'package-one');
  assert.match(result.optionalSuggestion.benefit, /lower price is not assumed/);
});

test('family priority does not also pitch a second unsolicited package deal', () => {
  const i = intent(); i.constraints.children = 2;
  const result = buildConciergeGuidance(input({ intent: i, options: [bundle(), option('flight')], messages: [user('Good value flights and hotel for my family')] }));
  assert.equal(result.optionalSuggestion.id, 'family_fit'); assert.equal(result.packageGuidance.kind, 'none');
});

test('a convenience bundle search is honestly a next step when no supplier bundle exists', () => {
  const result = buildConciergeGuidance(input({ messages: [user('I want good value and simple planning for flights and a hotel')] }));
  assert.equal(result.optionalSuggestion.id, 'supplier_bundle'); assert.equal(result.optionalSuggestion.kind, 'search_next');
  assert.deepEqual(result.optionalSuggestion.offerRefs, []); assert.equal(result.packageGuidance.quotedPrice, null);
  assert.equal(result.packageGuidance.kind, 'itinerary_idea');
  assert.match(result.packageGuidance.nextSearch, /from Warsaw; to Rome; departing 2027-05-12; returning 2027-05-15; for 2 travelers/);
});

test('package next search preserves exact party, room, board, budget and flight constraints', () => {
  const i = intent(); Object.assign(i.constraints, { travelerCount: 4, children: 2, childAges: [5, 8], rooms: 2,
    board: 'half_board', directOnly: true, budget: { amount: 1800, currency: 'EUR' } });
  const result = buildConciergeGuidance(input({ intent: i, messages: [user('Find a package')] }));
  assert.match(result.packageGuidance.nextSearch, /for 4 travelers; 2 adults; 2 children aged 5, 8; 2 rooms; meal plan: half board; direct flights only/);
  assert.match(result.packageGuidance.nextSearch, /1800 EUR budget without assuming its remaining balance/);
});

test('ordinary greetings do not prompt a sale and explicit tight-budget preferences suppress extra spend', () => {
  for (const text of ['Hello', 'Find the cheapest flight and hotel']) {
    assert.equal(buildConciergeGuidance(input({ messages: [user(text)] })).optionalSuggestion, null);
  }
});

test('unavailable, mock, unsafe and other-destination results never become recommended offer references', () => {
  const invalid = [option('transfer', 'bad', { availabilityStatus: 'unavailable' }), option('transfer', 'bad', { isLiveData: false }),
    option('transfer', 'bad', { bookingUrl: 'javascript:alert(1)' }), option('transfer', 'bad', { destination: 'Paris' })];
  for (const bad of invalid) {
    const result = buildConciergeGuidance(input({ options: [option('hotel'), bad] }));
    assert.equal(result.optionalSuggestion.kind, 'search_next'); assert.deepEqual(result.optionalSuggestion.offerRefs, []);
  }
});
