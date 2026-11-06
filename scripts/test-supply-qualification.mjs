import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';

// Pure policy only: no server, secret resolver, inventory provider or HTTP client.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = mkdtempSync(path.join(tmpdir(), 'busola-supply-policy-'));
after(() => rmSync(compiled, { recursive: true, force: true }));
for (const name of ['market-config', 'supply-qualification', 'supplier-api-registry']) {
  const source = path.join(root, 'src/lib', name + '.ts');
  writeFileSync(path.join(compiled, name + '.js'), ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: source,
  }).outputText);
}
const require = createRequire(import.meta.url);
const market = require(path.join(compiled, 'market-config.js'));
const policy = require(path.join(compiled, 'supply-qualification.js'));
const registry = require(path.join(compiled, 'supplier-api-registry.js'));
const now = Date.parse('2026-11-05T12:00:00Z');
const at = delta => new Date(now + delta).toISOString();
const q = () => ({ id: 'qualification-1', supplierId: 'firm', legalEntityId: 'firm-pl', sourceId: 'firm-api', category: 'hotel', market: 'PL',
  status: 'verified', agreementRef: 'contract-reviewed', verifiedAt: at(-86400000), validUntil: at(86400000),
  operations: { discover: true, quote: true, lead: true, book: true },
  rights: Object.fromEntries(policy.SOURCE_RIGHTS.map(right => [right, true])), maxPriceAgeMs: 15 * 60000,
  allowedSourceOrigins: ['https://hotel.example'], allowedHandoffOrigins: ['https://hotel.example'], supplierOwnedCheckout: true,
  authenticatedPath: { verificationRef: 'qualified-server-path', verifiedAt: at(-86400000), validUntil: at(86400000) } });
const request = () => ({ requestId: 'request-1', supplierId: 'firm', category: 'hotel', market: 'PL', origin: 'Warsaw', destination: 'Rome',
  startDate: '2027-01-12', endDate: '2027-01-15', party: { adults: 2, childAges: [6, 11], rooms: 1 }, currency: 'EUR', roomType: 'family', board: 'breakfast',
  requiredConditions: ['cancellable'] });
const offer = (id = 'offer-1') => ({ offerId: id, qualificationId: 'qualification-1', supplierId: 'firm', legalEntityId: 'firm-pl', sourceId: 'firm-api',
  category: 'hotel', market: 'PL', requestId: 'request-1', sourceKind: 'supplier_api', sourceUrl: 'https://hotel.example/offer',
  origin: 'Warsaw', destination: 'Rome', startDate: '2027-01-12', endDate: '2027-01-15', party: { adults: 2, childAges: [11, 6], rooms: 1 },
  roomType: 'family', board: 'breakfast', conditions: ['cancellable', 'breakfast'], cancellationTerms: 'Refundable before 2027-01-01',
  price: { amount: 540, currency: 'EUR', basis: 'total', isFromPrice: false, taxes: 'included', mandatoryFees: 'included' },
  priceCheckedAt: at(-60000), validUntil: at(600000), availability: 'confirmed', availabilityCheckedAt: at(-60000), handoffUrl: 'https://hotel.example/book/offer' });
const assess = (o = offer(), r = request(), qualification = q(), time = now) => policy.qualifySupplierOffer(o, r, qualification, time);
const deal = id => ({ id, offer: offer(id), request: request(), promoEndAt: at(3600000) });

test('English is not a market; language changes preserve contract, currency and departure', () => {
  const context = market.createMarketContext({ market: 'PL', language: 'en', currency: 'EUR', departureCountry: 'RO', residencyCountry: 'CZ' });
  assert.deepEqual(market.updateMarketContext(context, { language: 'cs' }), { ...context, language: 'cs' });
  assert.equal(market.updateMarketContext(context, { market: 'CZ' }).currency, 'EUR');
  assert.throws(() => market.createMarketContext({ market: 'EN' }), /market/);
  assert.throws(() => market.createMarketContext({}), /market/);
  assert.throws(() => market.updateMarketContext(context, { currency: undefined }), /explicit/);
  assert.throws(() => market.updateMarketContext(context, { supplierMarket: 'RO' }), /Unknown/);
  assert.equal(market.createMarketContext({ market: 'CZ' }).language, 'cs');
});

test('missing, unknown, revoked and expired qualifications deny independently of an adapter', () => {
  for (const invalid of [undefined, { ...q(), status: 'unknown' }, { ...q(), status: 'revoked' }, { ...q(), validUntil: at(0) },
    { ...q(), verifiedAt: at(1) }, { ...q(), agreementRef: '' }, { ...q(), legalEntityId: '' }]) {
    assert.equal(policy.qualifySupplierOperation(invalid, request(), 'discover', ['display'], now).allowed, false);
  }
});

test('market, category and source rights never inherit from another grant', () => {
  for (const r of [{ ...request(), market: 'RO' }, { ...request(), category: 'flight' }, { ...request(), supplierId: 'other' }]) {
    assert.equal(policy.qualifySupplierOperation(q(), r, 'quote', ['display'], now).allowed, false);
  }
  const grant = q(); delete grant.rights.ai;
  assert.equal(policy.qualifySupplierOperation(grant, request(), 'discover', ['display'], now).allowed, true);
  assert.equal(policy.qualifySupplierOperation(grant, request(), 'discover', ['ai'], now).allowed, false);
  grant.rights = {};
  assert.equal(policy.qualifySupplierOperation(grant, request(), 'discover', [], now).allowed, false);
});

test('discovery does not imply quote, lead or supplier booking permission', () => {
  const grant = { ...q(), operations: { discover: true } };
  for (const operation of ['quote', 'lead', 'book']) assert.equal(policy.qualifySupplierOperation(grant, request(), operation, ['display'], now).allowed, false);
  for (const invalid of [{ ...q(), authenticatedPath: undefined }, { ...q(), supplierOwnedCheckout: false },
    { ...q(), authenticatedPath: { ...q().authenticatedPath, validUntil: at(0) } }]) {
    assert.equal(policy.qualifySupplierOperation(invalid, request(), 'book', ['display'], now).allowed, false);
  }
});

test('a fresh exact quote is not by itself a confirmed booking', () => {
  assert.deepEqual(assess(), { qualified: true, reasons: [], priceKind: 'verified_quote', availabilityConfirmed: true, bookingConfirmed: false });
  const o = offer(); o.price.amount = 0;
  assert.equal(assess(o).qualified, true, 'an explicitly supported free offer remains valid');
  o.availabilityCheckedAt = at(-1800000);
  assert.equal(assess(o).qualified, true);
  assert.equal(assess(o).availabilityConfirmed, false);
});

for (const [label, mutate, reason] of [
  ['child ages', o => { o.party.childAges = [6, 10]; }, 'party_missing_or_mismatched'],
  ['rooms', o => { o.party.rooms = 2; }, 'party_missing_or_mismatched'],
  ['party count', o => { o.party.adults = 1; }, 'party_missing_or_mismatched'],
  ['date', o => { o.startDate = '2027-01-13'; }, 'dates_missing_or_mismatched'],
  ['destination', o => { o.destination = 'Paris'; }, 'location_mismatch'],
  ['currency', o => { o.price.currency = 'PLN'; }, 'currency_mismatch'],
  ['room type', o => { o.roomType = 'single'; }, 'room_or_board_mismatch'],
  ['board', o => { o.board = 'room-only'; }, 'room_or_board_mismatch'],
  ['required condition', o => { o.conditions = ['nonrefundable']; }, 'conditions_missing_or_mismatched'],
  ['cancellation terms', o => { o.cancellationTerms = ''; }, 'conditions_missing_or_mismatched'],
  ['unknown amount', o => { o.price.amount = null; }, 'price_unknown'],
  ['NaN amount', o => { o.price.amount = NaN; }, 'price_unknown'],
  ['From price', o => { o.price.isFromPrice = true; }, 'price_scope_incomplete'],
  ['nightly subtotal', o => { o.price.basis = 'per_night'; }, 'price_scope_incomplete'],
  ['unknown taxes', o => { o.price.taxes = 'unknown'; }, 'mandatory_costs_incomplete'],
  ['excluded mandatory fees', o => { o.price.mandatoryFees = 'excluded'; }, 'mandatory_costs_incomplete'],
  ['wrong legal entity', o => { o.legalEntityId = 'firm-ro'; }, 'offer_provenance_mismatch'],
  ['wrong request', o => { o.requestId = 'other'; }, 'offer_scope_mismatch'],
  ['stale price', o => { o.priceCheckedAt = at(-3600000); }, 'price_stale_or_invalid'],
  ['future price', o => { o.priceCheckedAt = at(1000); }, 'price_stale_or_invalid'],
  ['expired offer', o => { o.validUntil = at(0); }, 'price_stale_or_invalid'],
  ['unapproved source', o => { o.sourceUrl = 'https://hotel.example.evil.example/quote'; }, 'source_url_not_approved'],
]) test(`exact quote rejects ${label}`, () => {
  const o = offer(); mutate(o);
  const result = assess(o);
  assert.equal(result.qualified, false);
  assert.ok(result.reasons.includes(reason), result.reasons.join(','));
  assert.equal(result.availabilityConfirmed, false);
});

test('invalid/missing request constraints do not use invented defaults', () => {
  for (const r of [{ ...request(), startDate: '2027-02-30' }, { ...request(), startDate: '' }, { ...request(), party: { adults: 0, childAges: [], rooms: 1 } },
    { ...request(), party: { adults: 2, childAges: [6, 11] } }, { ...request(), currency: '' }, { ...request(), destination: '' }]) assert.equal(assess(offer(), r).qualified, false);
  const o = { ...offer(), category: 'flight', party: { adults: 2, childAges: [6, 11] } };
  const r = { ...request(), category: 'flight', party: { adults: 2, childAges: [6, 11] } };
  assert.equal(assess(o, r, { ...q(), category: 'flight' }).qualified, true, 'flights do not invent a hotel room count');
});

test('public rates remain published evidence; absent rights or mocks do not become prices', () => {
  const web = { ...offer(), sourceKind: 'web', price: { ...offer().price, isFromPrice: true, taxes: 'unknown' } };
  const discovery = { ...q(), operations: { discover: true } };
  const result = assess(web, request(), discovery);
  assert.equal(result.priceKind, 'published_price'); assert.equal(result.qualified, false); assert.equal(result.availabilityConfirmed, false);
  assert.equal(assess(web, request(), { ...discovery, rights: {} }).priceKind, 'unavailable');
  assert.equal(assess({ ...web, legalEntityId: 'other' }, request(), discovery).priceKind, 'unavailable');
  assert.equal(assess({ ...offer(), sourceKind: 'mock' }).priceKind, 'unavailable');
});

test('supplier handoff requires approved exact origin, scoped quote and independently fresh availability', () => {
  const base = { qualification: q(), request: request(), operation: 'book', url: offer().handoffUrl, offer: offer(), now };
  assert.deepEqual(policy.qualifySupplierHandoff(base), { allowed: true, reasons: [], checkoutOwner: 'supplier', bookingConfirmed: false });
  for (const u of ['https://hotel.example.evil.example/book', 'http://hotel.example/book', 'https://user:pass@hotel.example/book',
    'https://127.0.0.1/book', 'https://hotel.example:8443/book']) assert.equal(policy.qualifySupplierHandoff({ ...base, url: u }).allowed, false);
  assert.equal(policy.qualifySupplierHandoff({ ...base, offer: { ...offer(), availability: 'unknown' } }).allowed, false);
  assert.equal(policy.qualifySupplierHandoff({ ...base, offer: undefined }).allowed, false);
  assert.equal(policy.qualifySupplierHandoff({ ...base, url: 'https://hotel.example/different-offer' }).allowed, false);
});

test('lead consent and disclosure rights are independent of discovery', () => {
  const base = { qualification: q(), request: request(), operation: 'lead', url: 'https://hotel.example/request', now };
  assert.equal(policy.qualifySupplierHandoff(base).allowed, false);
  assert.equal(policy.qualifySupplierHandoff({ ...base, leadConsent: true }).allowed, true);
  assert.equal(policy.qualifySupplierHandoff({ ...base, leadConsent: true, qualification: { ...q(), rights: { display: true } } }).allowed, false);
});

test('coverage is category/market-specific configuration, never inventory or all-provider completeness', () => {
  const pl = policy.buildSupplyCoverageReport([q()], 'PL', ['hotel', 'flight', 'esim'], now);
  assert.equal(pl[0].operations.quote.status, 'qualified');
  assert.equal(pl[0].inventoryStatus, 'not_checked');
  assert.equal(pl[1].operations.quote.status, 'not_configured');
  assert.equal(pl[2].operations.book.status, 'not_configured');
  assert.equal(policy.buildSupplyCoverageReport([q()], 'RO', ['hotel'], now)[0].operations.quote.status, 'not_configured');
  assert.equal(policy.buildSupplyCoverageReport([{ ...q(), status: 'revoked' }], 'PL', ['hotel'], now)[0].operations.quote.status, 'not_authorized');
});

test('Flash hides undersupply, deduplicates offers, caps valid strip at five and never pads', () => {
  const select = deals => policy.selectQualifiedFlashDeals({ deals, qualifications: [q()], market: 'PL', now });
  assert.deepEqual(select([deal('1'), deal('2')]).deals, []);
  assert.equal(select([deal('1'), deal('1'), deal('2')]).visible, false);
  assert.equal(select([deal('1'), deal('2'), deal('3')]).deals.length, 3);
  assert.equal(select(Array.from({ length: 8 }, (_, i) => deal(String(i)))).deals.length, 5);
});

test('Flash requires current price and promotion separately, correct market, real source and approved handoff', () => {
  const invalid = [
    { ...deal('bad'), promoEndAt: at(0) },
    { ...deal('bad'), offer: { ...offer('bad'), priceCheckedAt: at(-3600000) } },
    { ...deal('bad'), offer: { ...offer('bad'), sourceKind: 'mock' } },
    { ...deal('bad'), offer: { ...offer('bad'), availability: 'unavailable' } },
    { ...deal('bad'), offer: { ...offer('bad'), handoffUrl: 'https://other.example/book' } },
  ];
  for (const bad of invalid) {
    const result = policy.selectQualifiedFlashDeals({ deals: [deal('1'), deal('2'), bad], qualifications: [q()], market: 'PL', now });
    assert.equal(result.visible, false); assert.equal(result.rejected.length, 1);
  }
  assert.equal(policy.selectQualifiedFlashDeals({ deals: [deal('1'), deal('2'), deal('3')], qualifications: [q()], market: 'RO', now }).visible, false);
  assert.equal(policy.selectQualifiedFlashDeals({ deals: [deal('1'), deal('2'), deal('3')], qualifications: [q(), q()], market: 'PL', now }).visible, false);
});

test('registry preserves enterprise adapter seam but qualified selection requires reviewed grants', () => {
  let calls = 0;
  const cleanup = registry.registerSupplierApi({ id: 'firm', categories: ['hotel'], search: async () => { calls++; throw new Error('must not call'); }, qualifications: [q()] });
  const cleanupLegacy = registry.registerSupplierApi({ id: 'legacy', categories: ['hotel'], search: async () => { calls++; throw new Error('must not call'); } });
  try {
    assert.equal(registry.supplierApisFor('hotel').length, 2);
    assert.deepEqual(registry.qualifiedSupplierApisFor('hotel', 'PL', 'quote', ['display'], now).map(x => x.id), ['firm']);
    assert.deepEqual(registry.qualifiedSupplierApisFor('hotel', 'RO', 'quote', ['display'], now), []);
    assert.equal(calls, 0);
  } finally { cleanup(); cleanupLegacy(); }
});

const bookingScope = () => ({ startDate: '2027-05-12', endDate: '2027-05-15', travelers: 2 });
const lookupRequest = () => ({ supplierId: 'Company PMS', reference: 'ABC-123', tripId: 'trip-1', componentId: 'component-1', supplierProductId: 'hotel-room-1', expectedScope: bookingScope() });
const lookupOptions = () => ({ signal: new AbortController().signal });
const bookingResponse = (status = 'confirmed') => ({ status, reference: 'ABC-123', supplierProductId: 'hotel-room-1', checkedAt: new Date().toISOString(), confirmationId: 'provider-record-1', bookedScope: bookingScope() });
const registerBooking = verifyBooking => registry.registerSupplierApi({ id: 'booking-api', supplierNames: ['Company PMS'], categories: ['hotel'],
  search: async () => { throw new Error('verification must not search or book'); }, verifyBooking });

test('unconfigured booking lookup never promotes the traveler report', async () => {
  const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
  assert.equal(result.status, 'not_configured'); assert.equal(result.confirmationId, undefined);
});

test('matched server lookup verifies directly without another approval or commercial-qualification screen', async () => {
  let seen;
  const cleanup = registerBooking(async request => { seen = request; return bookingResponse(); });
  try {
    const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
    assert.equal(result.status, 'confirmed'); assert.equal(result.supplierId, 'booking-api');
    assert.equal(result.reference, 'ABC-123'); assert.equal(result.supplierProductId, 'hotel-room-1');
    assert.equal(result.tripId, 'trip-1'); assert.equal(result.componentId, 'component-1');
    assert.equal(result.confirmationId, 'provider-record-1'); assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
    assert.equal(seen.supplierId, 'booking-api'); assert.equal(Object.isFrozen(seen), true);
    assert.deepEqual(seen.expectedScope, bookingScope()); assert.equal(Object.isFrozen(seen.expectedScope), true);
    assert.deepEqual(result.bookedScope, bookingScope());
  } finally { cleanup(); }
});

test('verification never trusts another reference/product or a caller-like invalid result', async () => {
  for (const response of [{ ...bookingResponse(), reference: 'somebody-else' }, { ...bookingResponse(), supplierProductId: 'different-hotel' },
    { ...bookingResponse(), status: 'paid' }, { ...bookingResponse(), checkedAt: 'not-a-time' }]) {
    const cleanup = registerBooking(async () => response);
    try {
      const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
      assert.notEqual(result.status, 'confirmed'); assert.equal(result.confirmationId, undefined);
      assert.equal(result.reference, 'ABC-123');
    } finally { cleanup(); }
  }
});

test('stale or future supplier lookup timestamps cannot revive booking status', async () => {
  for (const status of ['confirmed', 'pending', 'cancelled', 'not_found']) {
    for (const checkedAt of ['2000-01-01T00:00:00Z', new Date(Date.now() + 600000).toISOString()]) {
      const unregister = registerBooking(async () => ({ ...bookingResponse(status), checkedAt }));
      try {
        const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
        assert.equal(result.status, 'unavailable'); assert.equal(result.reason, 'stale_supplier_lookup');
        assert.equal(result.confirmationId, undefined); assert.equal(result.supplierCheckedAt, undefined);
      } finally { unregister(); }
    }
  }
});

test('current supplier lookup preserves its timestamp with bounded clock skew', async () => {
  const checkedAt = new Date(Date.now() - 10000).toISOString();
  const unregister = registerBooking(async () => ({ ...bookingResponse(), checkedAt }));
  try {
    const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
    assert.equal(result.status, 'confirmed'); assert.equal(result.supplierCheckedAt, checkedAt);
    assert.ok(Date.parse(result.checkedAt) >= Date.parse(checkedAt));
  } finally { unregister(); }
});

test('pending, not-found and cancellation are preserved as supplier outcomes', async () => {
  for (const status of ['pending', 'not_found', 'cancelled']) {
    const cleanup = registerBooking(async () => bookingResponse(status));
    try { assert.equal((await registry.verifySupplierBooking(lookupRequest(), lookupOptions())).status, status); }
    finally { cleanup(); }
  }
});

test('ambiguous display names cannot select a different supplier silently', async () => {
  let calls = 0;
  const cleanup = registerBooking(async () => { calls++; return bookingResponse(); });
  const other = registry.registerSupplierApi({ id: 'other-api', supplierNames: ['Company PMS'], categories: ['hotel'], search: async () => {},
    verifyBooking: async () => { calls++; return bookingResponse(); } });
  try {
    assert.equal((await registry.verifySupplierBooking(lookupRequest(), lookupOptions())).status, 'not_configured');
    assert.equal(calls, 0);
    assert.equal((await registry.verifySupplierBooking({ ...lookupRequest(), supplierId: 'booking-api' }, lookupOptions())).status, 'confirmed');
  } finally { cleanup(); other(); }
});

test('supplier failure and timeout remain unavailable, with aborted downstream work', async () => {
  let signal;
  const cleanup = registerBooking(async (_request, options) => { signal = options.signal; return new Promise(() => {}); });
  try {
    const result = await registry.verifySupplierBooking(lookupRequest(), { ...lookupOptions(), timeoutMs: 5 });
    assert.equal(result.status, 'unavailable'); assert.equal(signal.aborted, true);
  } finally { cleanup(); }
  const fail = registerBooking(async () => { throw new Error('provider credentials/details must not leak'); });
  try {
    const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
    assert.equal(result.status, 'unavailable'); assert.doesNotMatch(JSON.stringify(result), /credentials/);
  } finally { fail(); }
});

test('cancelled booking lookup cannot deliver a late confirmation', async () => {
  const controller = new AbortController();
  const cleanup = registerBooking(async () => { controller.abort(); return bookingResponse(); });
  try { await assert.rejects(registry.verifySupplierBooking(lookupRequest(), { signal: controller.signal }), /abort/i); }
  finally { cleanup(); }
});

test('lookup identifiers are bound before asynchronous callers mutate their request', async () => {
  const input = lookupRequest();
  const cleanup = registerBooking(async () => { input.reference = 'changed'; input.componentId = 'changed'; input.expectedScope.travelers = 9; return bookingResponse(); });
  try {
    const result = await registry.verifySupplierBooking(input, lookupOptions());
    assert.equal(result.status, 'confirmed'); assert.equal(result.reference, 'ABC-123'); assert.equal(result.componentId, 'component-1');
    assert.deepEqual(result.expectedScope, bookingScope());
  } finally { cleanup(); }
});

for (const [field, different] of [['startDate', '2027-05-13'], ['endDate', '2027-05-16'], ['travelers', 3]]) {
  test(`a booking for different ${field} cannot confirm this trip component`, async () => {
    const cleanup = registerBooking(async () => ({ ...bookingResponse(), bookedScope: { ...bookingScope(), [field]: different } }));
    try {
      const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
      assert.equal(result.status, 'mismatched'); assert.equal(result.reason, 'supplier_booking_scope_does_not_match_component');
      assert.equal(result.confirmationId, undefined); assert.equal(result.bookedScope[field], different);
    } finally { cleanup(); }
  });
  test(`a supplier response missing known ${field} stays unverified`, async () => {
    const actual = bookingScope(); delete actual[field];
    const cleanup = registerBooking(async () => ({ ...bookingResponse(), bookedScope: actual }));
    try {
      const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
      assert.equal(result.status, 'unavailable'); assert.equal(result.reason, 'supplier_booking_scope_incomplete');
      assert.equal(result.confirmationId, undefined);
    } finally { cleanup(); }
  });
}

test('a legacy supplier response without booked scope cannot confirm known trip dates or party', async () => {
  const response = bookingResponse(); delete response.bookedScope;
  const cleanup = registerBooking(async () => response);
  try {
    assert.equal((await registry.verifySupplierBooking(lookupRequest(), lookupOptions())).reason, 'supplier_booking_scope_incomplete');
  } finally { cleanup(); }
});

test('unknown draft fields are omitted, not defaulted or treated as known booking constraints', async () => {
  const cleanup = registerBooking(async () => bookingResponse());
  try {
    const result = await registry.verifySupplierBooking({ ...lookupRequest(), expectedScope: { travelers: 2 } }, lookupOptions());
    assert.equal(result.status, 'confirmed'); assert.deepEqual(result.expectedScope, { travelers: 2 });
    assert.deepEqual(result.bookedScope, bookingScope());
  } finally { cleanup(); }
});

test('invalid expected calendar dates and party fail before a provider lookup', async () => {
  let calls = 0;
  const cleanup = registerBooking(async () => { calls++; return bookingResponse(); });
  try {
    for (const expectedScope of [{ startDate: '2027-02-30' }, { startDate: '2027-05-15', endDate: '2027-05-12' },
      { travelers: 0 }, { travelers: 2.5 }, { travelers: NaN }]) {
      const result = await registry.verifySupplierBooking({ ...lookupRequest(), expectedScope }, lookupOptions());
      assert.equal(result.reason, 'invalid_lookup_request');
    }
    assert.equal(calls, 0);
  } finally { cleanup(); }
});

test('malformed supplier actual scope never becomes a confirmed receipt', async () => {
  for (const bookedScope of [{ startDate: '2027-02-30' }, { travelers: 0 }, { travelers: 2.5 }, null]) {
    const cleanup = registerBooking(async () => ({ ...bookingResponse(), bookedScope }));
    try {
      const result = await registry.verifySupplierBooking(lookupRequest(), lookupOptions());
      assert.equal(result.reason, 'invalid_supplier_response'); assert.equal(result.confirmationId, undefined);
    } finally { cleanup(); }
  }
});

test('not-found remains honest without nonexistent booking scope', async () => {
  const response = bookingResponse('not_found'); delete response.bookedScope; delete response.confirmationId;
  const cleanup = registerBooking(async () => response);
  try { assert.equal((await registry.verifySupplierBooking(lookupRequest(), lookupOptions())).status, 'not_found'); }
  finally { cleanup(); }
});
