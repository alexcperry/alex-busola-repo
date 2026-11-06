import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';

// Only the four display components and the pure price helper are loaded.
// No server, credentials, supplier adapters or provider requests are involved.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = mkdtempSync(path.join(tmpdir(), 'busola-price-display-'));
symlinkSync(path.join(root, 'node_modules'), path.join(compiled, 'node_modules'), 'dir');
after(() => rmSync(compiled, { recursive: true, force: true }));
const previousFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('Network access is forbidden in price display tests.'); };
after(() => { globalThis.fetch = previousFetch; });
for (const relative of ['components/OptionCard.tsx', 'components/ExecutiveDecisionView.tsx', 'components/CompareDrawer.tsx', 'components/TripWorkspacePanel.tsx', 'lib/price-display.ts', 'lib/ranking.ts', 'lib/contract.ts', 'lib/trip-workspace.ts', 'lib/explain.ts', 'lib/place-intelligence.ts', 'lib/booking-handoff.ts']) {
  const source = path.join(root, 'src', relative);
  if (!existsSync(source)) continue; // permits pre-fix UI characterization
  const target = path.join(compiled, relative.replace(/\.tsx?$/, '.js'));
  mkdirSync(path.dirname(target), { recursive: true });
  const text = readFileSync(source, 'utf8').replace(/(['"])@\/([^'"]+)\1/g, (_, _quote, alias) => JSON.stringify(path.join(compiled, alias)));
  const result = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: source });
  writeFileSync(target, result.outputText);
}
const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const OptionCard = require(path.join(compiled, 'components/OptionCard.js')).default;
const ExecutiveDecisionView = require(path.join(compiled, 'components/ExecutiveDecisionView.js')).default;
const CompareDrawer = require(path.join(compiled, 'components/CompareDrawer.js')).default;
const TripWorkspacePanel = require(path.join(compiled, 'components/TripWorkspacePanel.js')).default;
const noop = () => {};
function option(overrides = {}, id = 'one') {
  return { result: { requestId: 'request', category: 'hotel', supplierName: 'Fixture supplier', supplierProductId: id, title: `Fixture ${id}`, description: '', origin: '', destination: 'Lisbon', startDatetime: '2027-05-01T12:00:00Z', endDatetime: '2027-05-03T12:00:00Z', travelerCount: 2, priceAmount: 120, currency: 'USD', priceBasis: 'total', availabilityStatus: 'on_request', cancellationTerms: 'Confirm with supplier', rating: null, reviewCount: null, imageUrls: [], bookingUrl: '', bookingActionType: 'quote_request', isLiveData: true, sourceTimestamp: '2026-10-28T12:00:00Z', ...overrides }, place: null, total: 70, components: { travelerPreferenceFit: 0.8, priceValueFit: 0, tripadvisorTrustSignal: 0, foursquareGeographicRelevance: 0, convenienceLogistics: 0.5, flexibilityCancellation: 0.5, supplierReliability: 0.5 }, explanation: 'Location fits the request.', memorySignals: [], labels: ['recommended', 'lowest_price', 'best_value'], confidence: 'low' };
}
function trip(options, events = true) {
  const components = options.map((entry, i) => ({ componentId: `component-${i}`, category: entry.result.category, title: entry.result.title, supplierName: entry.result.supplierName, startDatetime: entry.result.startDatetime, endDatetime: entry.result.endDatetime, priceAmount: entry.result.priceAmount, currency: entry.result.currency, status: 'selected', confirmationReference: null, resultRef: entry.result }));
  return { tripId: 'trip-fixture', title: 'Fixture trip', destination: 'Lisbon', startDate: '2027-05-01', endDate: '2027-05-03', travelers: 2, budget: { amount: 1000, currency: 'USD' }, components, shortlist: [], itinerary: [], bookingEvents: events ? components.map((entry, i) => ({ eventId: `event-${i}`, tripId: 'trip-fixture', componentId: entry.componentId, category: entry.category, supplierName: entry.supplierName, actionType: 'quote_request', bookingUrl: '', status: 'quote_requested', createdAt: '2026-10-28T12:00:00Z', priceAtHandoff: entry.priceAmount, currency: entry.currency })) : [], monitors: [], createdAt: '2026-10-28T12:00:00Z', updatedAt: '2026-10-28T12:00:00Z' };
}
const renderOption = entry => renderToStaticMarkup(React.createElement(OptionCard, { option: entry, mode: 'discovery' }));
const renderExecutive = (options, byCategory = {}) => renderToStaticMarkup(React.createElement(ExecutiveDecisionView, { options, byCategory, memoryUsed: [], compareIds: [], onToggleCompare: noop, onOpenCompare: noop, loading: false }));
const renderCompare = options => renderToStaticMarkup(React.createElement(CompareDrawer, { open: true, options, onClose: noop, onRemove: noop, onClear: noop }));
const renderTrip = value => renderToStaticMarkup(React.createElement(TripWorkspacePanel, { trip: value, loading: false, error: null, onSetStatus: noop, onRemove: noop, onRefresh: noop, busy: false }));
function assertUnknown(html) {
  assert.match(html, /Price on request/);
  assert.doesNotMatch(html, /(?:\$0(?:\D|$)|\$-|-\$|\$NaN|\$∞|Price: Live data|Lowest price|Best value)/);
}
const unknownCases = [
  ['request placeholder', { priceAmount: 0, priceBasis: 'on request' }],
  ['mixed-case request with positive placeholder', { priceAmount: 99, priceBasis: 'Quote On ReQuEsT' }],
  ['negative amount', { priceAmount: -1 }],
  ['nonfinite amount', { priceAmount: Infinity }],
  ['NaN amount', { priceAmount: NaN }],
];
for (const [name, change] of unknownCases) {
  test(`option card: ${name} is not a quoted price`, () => assertUnknown(renderOption(option(change))));
  test(`executive lead and alternatives: ${name} has no numeric price comparison`, () => {
    const html = renderExecutive([option(change), option(change, 'two')]);
    assertUnknown(html);
    assert.doesNotMatch(html, /Price is effectively the same|(?:Costs|Saves) .* against the recommendation/);
  });
  test(`comparison: ${name} has no cheapest baseline or price delta`, () => {
    const html = renderCompare([option(change), option(change, 'two')]);
    assertUnknown(html);
    assert.doesNotMatch(html, /Cheapest of the compared options|Costs .* more than the baseline/);
  });
  test(`trip: ${name} withholds component, handoff and aggregate quotes`, () => {
    const html = renderTrip(trip([option(change)]));
    assertUnknown(html);
    assert.doesNotMatch(html, /percent planned|Selected components exceed/);
    const totals = html.slice(html.indexOf('Budget summary'), html.indexOf('Trip id'));
    assert.doesNotMatch(totals, /class="bu-num">\$|class="bu-price-amount bu-num">\$/);
  });
}
test('mixed known and unknown package never presents the known subtotal as a full total', () => {
  const known = option(); const unknown = option({ category: 'activity', priceBasis: 'on request', priceAmount: 0 }, 'activity');
  const html = renderExecutive([known, unknown], { hotel: [known], activity: [unknown] });
  const summary = html.slice(html.indexOf('Combined itinerary estimate'), html.indexOf('Top option in each'));
  assert.match(summary, /Price on request/); assert.doesNotMatch(summary, /\$120/);
  const workspace = renderTrip(trip([known, unknown]));
  const totals = workspace.slice(workspace.indexOf('Budget summary'), workspace.indexOf('Trip id'));
  assert.match(totals, /Price on request/); assert.doesNotMatch(totals, /\$120|percent planned/);
  assert.match(workspace.slice(workspace.indexOf('aria-label="Trip components"')), /\$120/);
});
test('mixed comparison does not treat unknown zero as cheapest', () => {
  const html = renderCompare([option(), option({ priceAmount: 0, priceBasis: 'on request' }, 'unknown')]);
  assert.match(html, /Price on request/); assert.match(html, /\$120/);
  assert.doesNotMatch(html, /Cheapest of the compared options|Costs .* more than the baseline/);
});
test('explicit quoted zero remains a real zero across all four surfaces', () => {
  const free = option({ priceAmount: 0, priceBasis: 'total' });
  for (const html of [renderOption(free), renderExecutive([free], { hotel: [free] }), renderCompare([free]), renderTrip(trip([free]))]) {
    assert.match(html, /\$0/); assert.doesNotMatch(html, /Price on request/);
  }
});
test('known prices preserve money, labels, comparisons and complete totals', () => {
  const first = option(); const second = option({ priceAmount: 180 }, 'two');
  assert.match(renderOption(first), /\$120/); assert.match(renderOption(first), /Lowest price/);
  assert.match(renderExecutive([first, second], { hotel: [first] }), /Costs \$60 against the recommendation/);
  assert.match(renderCompare([first, second]), /Costs \$60 more than the baseline, about 50 percent/);
  const saved = renderTrip(trip([first, second]));
  assert.match(saved, /\$300/); assert.match(saved, /30 percent planned/);
});
test('handoff lookup preserves positive quotes while orphaned zero stays unknown', () => {
  const saved = trip([option({ priceAmount: 0 })]);
  saved.components = [];
  assert.match(renderTrip(saved).slice(renderTrip(saved).indexOf('Price at handoff')), /Price on request/);
  saved.bookingEvents[0].priceAtHandoff = 120;
  assert.match(renderTrip(saved).slice(renderTrip(saved).indexOf('Price at handoff')), /\$120/);
});
test('an invalid source quote cannot become a free handoff through a numeric event placeholder', () => {
  const saved = trip([option({ priceAmount: NaN })]);
  saved.bookingEvents[0].priceAtHandoff = 0;
  const html = renderTrip(saved);
  assertUnknown(html);
});
test('shared quote helper preserves real zero and rejects each unknown-price input', () => {
  const { hasQuotedPrice, formatQuotedPrice, formatMoney } = require(path.join(compiled, 'lib/price-display.js'));
  for (const [, change] of unknownCases) {
    const result = option(change).result;
    assert.equal(hasQuotedPrice(result), false);
    assert.equal(formatQuotedPrice(result), 'Price on request');
  }
  for (const amount of [0, 12.5, 120]) {
    const result = option({ priceAmount: amount }).result;
    assert.equal(hasQuotedPrice(result), true);
    assert.equal(formatQuotedPrice(result), formatMoney(amount, 'USD'));
  }
});
// Optional frozen known-price markup allows a before/after equivalence check.
if (process.env.PRICE_DISPLAY_SNAPSHOT) {
  const known = option(); const free = option({ priceAmount: 0 }, 'free');
  const snapshot = { option: renderOption(known), executive: renderExecutive([known, free], { hotel: [known] }), compare: renderCompare([known, free]), trip: renderTrip(trip([known, free])) };
  if (process.env.PRICE_DISPLAY_WRITE_SNAPSHOT === '1') writeFileSync(process.env.PRICE_DISPLAY_SNAPSHOT, JSON.stringify(snapshot, null, 2));
  else test('all-known rendered markup exactly matches the frozen pre-fix baseline', () => assert.deepEqual(snapshot, JSON.parse(readFileSync(process.env.PRICE_DISPLAY_SNAPSHOT, 'utf8'))));
}


function observed(overrides = {}) {
  const priceEvidence = { kind: 'web_observed', sourceUrl: 'https://hotel.example/offer', sourceTitle: 'Hotel published rate', observedAt: '2026-10-29T18:00:00Z', excerpt: 'Rooms from EUR 129.45 per night. Taxes extra.', amount: 129.45, currency: 'EUR', basis: 'per night', isFromPrice: true, matchesRequest: false, taxes: 'excluded', ...overrides };
  return option({ priceAmount: priceEvidence.amount, currency: priceEvidence.currency, priceBasis: priceEvidence.basis, priceEvidence });
}
test('observed web amount, provenance and conditions appear on every price surface without a quote claim', () => {
  const web = observed();
  for (const html of [renderOption(web), renderExecutive([web], { hotel: [web] }), renderCompare([web]), renderTrip(trip([web]))]) {
    assert.match(html, /From €129.45/);
    assert.match(html, /href="https:\/\/hotel.example\/offer"/);
    assert.match(html, /2026-10-29T18:00:00Z/);
    assert.match(html, /Rooms from EUR 129.45 per night. Taxes extra./);
    assert.match(html, /Published web price, not a quote for your dates or party/);
    assert.match(html, /Taxes excluded. Other fees are unverified/);
    assert.doesNotMatch(html, /Taxes and fees excluded/);
    assert.doesNotMatch(html, /Price: Live data|Lowest price|Best value|Cheapest of the compared options|percent planned/);
  }
});
test('web evidence must agree exactly with displayed amount, currency and basis', () => {
  const { hasQuotedPrice, hasDisplayPrice, formatQuotedPrice } = require(path.join(compiled, 'lib/price-display.js'));
  const valid = observed().result;
  assert.equal(hasDisplayPrice(valid), true); assert.equal(hasQuotedPrice(valid), false);
  for (const change of [{ priceAmount: 0 }, { currency: 'USD' }, { priceBasis: 'total' }, { priceEvidence: { ...valid.priceEvidence, sourceUrl: 'javascript:alert(1)' } }, { priceEvidence: { ...valid.priceEvidence, observedAt: 'invalid' } }]) {
    const value = { ...valid, ...change };
    assert.equal(hasDisplayPrice(value), false); assert.equal(formatQuotedPrice(value), 'Price on request');
  }
  assert.equal(formatQuotedPrice(observed({ amount: 0, isFromPrice: false }).result), '€0');
});
test('unknown price does not become zero and exact currency/decimals are preserved', () => {
  const { formatMoney, hasDisplayPrice, hasQuotedPrice, hasTotalPrice } = require(path.join(compiled, 'lib/price-display.js'));
  assert.equal(formatMoney(129.45, 'EUR'), '€129.45');
  assert.equal(formatMoney(129.456, 'EUR'), '€129.456');
  assert.equal(formatMoney(10, ''), 'Price unavailable');
  assert.equal(hasDisplayPrice(option({ priceAmount: 0, priceBasis: 'on request' }).result), false);
  const quote = observed({ kind: 'supplier_quote', basis: 'total', matchesRequest: true, isFromPrice: false, taxes: 'included' }).result;
  assert.equal(hasQuotedPrice(quote), true); assert.equal(hasTotalPrice(quote), true);
  assert.equal(hasTotalPrice({ ...quote, priceEvidence: { ...quote.priceEvidence, taxes: 'unknown' } }), false);
});
test('observed web prices and unit rates cannot become package totals, budget savings or cheapest ranking', () => {
  const { comparablePrice, scorePriceValueFit } = require(path.join(compiled, 'lib/ranking.js'));
  const { budgetSummary } = require(path.join(compiled, 'lib/trip-workspace.js'));
  const web = observed();
  assert.equal(comparablePrice(web.result), null);
  assert.equal(scorePriceValueFit(web.result, { budget: { amount: 1000, currency: 'EUR' } }, { budgetByCategory: {} }), 0.5);
  const value = trip([web, option({ currency: 'EUR', priceAmount: 100 })]); value.budget.currency = 'EUR';
  const budget = budgetSummary(value);
  assert.equal(budget.total, 100); assert.equal(budget.complete, false); assert.equal(budget.remaining, null);
  assert.deepEqual(budget.unpricedComponentIds, ['component-0']);
  const unit = option({ priceBasis: 'per night' });
  const html = renderExecutive([unit], { hotel: [unit] });
  assert.match(html, /complete total quote/);
});
test('mixed currency, dates and price units do not produce a cheapest comparison', () => {
  for (const change of [{ currency: 'EUR' }, { priceBasis: 'per night' }, { startDatetime: '2027-06-01T12:00:00Z' }, { travelerCount: 4 }]) {
    const html = renderCompare([option(), option(change, 'two')]);
    assert.doesNotMatch(html, /Cheapest of the compared options|Costs .* more than the baseline/);
  }
});


test('handoff preserves observed evidence after the component is removed', () => {
  const { recordHandoff } = require(path.join(compiled, 'lib/booking-handoff.js'));
  const web = observed();
  const saved = trip([web], false);
  const event = recordHandoff(saved, 'component-0', 'redirect', '2026-10-29T18:01:00Z');
  assert.equal(event.priceEvidence.amount, 129.45);
  web.result.priceEvidence.amount = 1;
  assert.equal(event.priceEvidence.amount, 129.45);
  saved.components = [];
  const html = renderTrip(saved);
  assert.match(html, /From €129.45/); assert.match(html, /Published web price, not a quote/);
});


test('web sources do not gain recommendation, flexibility, premium or suitability claims from neutral defaults', () => {
  const { rankOptions } = require(path.join(compiled, 'lib/ranking.js'));
  const { emptyProfile } = require(path.join(compiled, 'lib/contract.js'));
  const web = observed();
  const ranked = rankOptions([web.result], emptyProfile(), { categories: ['hotel'], destination: 'Lisbon', travelerCount: 2 });
  assert.deepEqual(ranked[0].labels, []);
  assert.deepEqual(ranked[0].memorySignals, []);
  assert.equal(ranked[0].confidence, 'low');
  for (const html of [renderOption(web), renderExecutive([web], { hotel: [web] }), renderCompare([web])]) {
    assert.doesNotMatch(html, /Recommended|Most flexible|Most premium|(?:Weighted total )?70 of 100/);
  }
  assert.match(renderExecutive([web]), /Web source to explore/);
  assert.match(renderOption(web), /Suitability has not been verified/);
  assert.match(renderCompare([web]), /Suitability unverified/);
});


test('published price sources precede link-only results without inventing a suitability ranking', () => {
  const { rankOptions } = require(path.join(compiled, 'lib/ranking.js'));
  const { emptyProfile } = require(path.join(compiled, 'lib/contract.js'));
  const priced = observed().result; priced.title = 'Z first provider result';
  const second = { ...observed().result, title: 'A second provider result' };
  const link = option({ title: 'A discovery link', priceAmount: 0, currency: '', priceBasis: 'on request', detail: { discoveryOnly: true } }).result;
  const ranked = rankOptions([link, priced, second], emptyProfile(), { categories: ['hotel'], destination: 'Lisbon', travelerCount: 2 });
  assert.deepEqual(ranked.map(o => o.result.title), [priced.title, second.title, link.title]);
  assert.ok(ranked.every(o => o.labels.length === 0));
});

test('draft trips save web sources with unspecified party size without inventing a traveler', () => {
  const { createTrip, addComponent, updateTrip, describeTrip } = require(path.join(compiled, 'lib/trip-workspace.js'));
  const { recordHandoff } = require(path.join(compiled, 'lib/booking-handoff.js'));
  const draft = createTrip({ title: 'Lisbon sources', destination: 'Lisbon', startDate: '', endDate: '', travelers: 0 });
  const web = observed(); web.result.travelerCount = 0; web.result.startDatetime = ''; web.result.endDatetime = '';
  const saved = addComponent(draft, { result: web.result }).trip;
  assert.equal(saved.travelers, 0); assert.equal(saved.components.length, 1);
  const event = recordHandoff(saved, saved.components[0].componentId, 'redirect');
  assert.equal(event.priceEvidence.amount, 129.45);
  assert.match(renderTrip(saved), /Traveler count not specified/);
  assert.doesNotMatch(renderTrip(saved), /0 travelers/);
  assert.match(describeTrip(saved).join(' '), /traveler count not specified/);
  const specified = updateTrip(saved, { travelers: 2 });
  assert.equal(specified.travelers, 2); assert.match(renderTrip(specified), /2 travelers/);
  assert.equal(updateTrip(specified, { travelers: 0 }).travelers, 0);
  for (const travelers of [-1, 1.5, NaN, Infinity, 10001, undefined, null]) {
    assert.throws(() => createTrip({ title: 'Invalid', destination: '', startDate: '', endDate: '', travelers }), /Traveler count/);
    if (travelers !== undefined) assert.throws(() => updateTrip(saved, { travelers }), /Traveler count/);
  }
});


test('calendar dates do not shift backward in a western timezone', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const { formatDate } = require(path.join(compiled, 'components/OptionCard.js'));
    assert.equal(formatDate('2026-12-10'), 'Dec 10, 2026');
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
test('a verified supplier booking is counted even without an earlier Busola handoff', () => {
  const workspace = trip([option()], false);
  workspace.components[0].status = 'confirmed'; workspace.components[0].confirmationReference = 'SUPPLIER-123';
  workspace.components[0].bookingProof = 'supplier_confirmed';
  const { handoffSummary } = require(path.join(compiled, 'lib/booking-handoff.js'));
  assert.equal(handoffSummary(workspace).confirmedBySupplier, 1);
});
test('suggested alternatives are excluded from the selected trip subtotal', () => {
  const workspace = trip([option({}, 'selected'), option({priceAmount:900}, 'alternative')]);
  workspace.components[1].status = 'suggested';
  const html = renderTrip(workspace), totals = html.slice(html.indexOf('Budget summary'), html.indexOf('Trip id'));
  assert.match(totals, /\$120/); assert.doesNotMatch(totals, /\$1,020|\$900/);
});

test('different quote currencies cannot produce a complete-looking budget percentage', () => {
  const workspace = trip([option({ currency: 'USD', priceAmount: 900 })]);
  workspace.budget = { amount: 1000, currency: 'EUR' };
  const html = renderTrip(workspace), totals = html.slice(html.indexOf('Budget summary'), html.indexOf('Trip id'));
  assert.match(totals, /Your budget: €1,000/);
  assert.match(totals, /common-currency total/);
  assert.doesNotMatch(totals, /percent|bu-bar/);
});

test('supplier-confirmed dates supersede unverified web discovery dates', () => {
  const workspace = trip([observed()], false), component = workspace.components[0];
  component.status = 'confirmed'; component.bookingProof = 'supplier_confirmed';
  component.confirmationReference = 'SUPPLIER-123';
  component.bookingReceipt = { supplierId: 'hotel', reference: 'SUPPLIER-123', supplierProductId: 'hotel-1', checkedAt: '2026-11-05T12:00:00Z',
    bookedScope: { startDate: '2026-12-10', endDate: '2026-12-14', travelers: 2 } };
  assert.match(renderTrip(workspace), /Dec 10, 2026 to Dec 14, 2026 · supplier-confirmed dates/);
  component.status = 'selected'; component.bookingProof = 'traveler_reported';
  assert.doesNotMatch(renderTrip(workspace), /supplier-confirmed dates/);
});
