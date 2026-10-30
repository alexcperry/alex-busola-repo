/** Hermetic tests: modules loaded in a VM with fake fetch/key; no real credentials/network. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
const nativeRequire = createRequire(import.meta.url);
const sources = Object.fromEntries(['firecrawl-page', 'web-price-evidence', 'web-travel-search'].map(name => [name, ts.transpileModule(readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText]));
function setup(fetch = async () => { throw new Error('Unexpected offline fetch'); }, key = () => 'offline-fictional-key') {
  const modules = {};
  function load(name) {
    if (modules[name]) return modules[name];
    const module = { exports: {} }; modules[name] = module.exports;
    vm.runInNewContext(sources[name], { module, exports: module.exports, fetch, URL, AbortController, AbortSignal, setTimeout, clearTimeout, TextDecoder, Uint8Array, performance, console,
      require(id) { if (id === '@/lib/firecrawl-key') return { getFirecrawlKey: key }; if (id.startsWith('node:')) return nativeRequire(id); return load(id.split('/').at(-1)); } });
    return module.exports;
  }
  return { page: load('firecrawl-page'), price: load('web-price-evidence'), travel: load('web-travel-search') };
}
const response = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const signal = () => new AbortController().signal;
const page = overrides => ({ url: 'https://harbor.example.com/room', title: 'Harbor Hotel', observedAt: '2026-10-29T18:00:00Z', markdown: '', html: '', ...overrides });
const ld = obj => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
const hotel = offers => ({ '@type': 'Hotel', name: 'Harbor Hotel', offers });
const offer = overrides => ({ '@type': 'Offer', price: '129.95', priceCurrency: 'EUR', description: 'per night taxes included', ...overrides });
const intent = { rawText: 'Hotel Lisbon in May site:example.com', categories: ['hotel'], origin: '', destination: 'Lisbon', startDate: '', endDate: '', travelerCount: 0, budget: null, cabinClass: '', luxury: false, directOnly: false, interests: [], missing: [], confidence: 'high' };
const options = overrides => ({ requestId: 'fixture', mode: 'live', profile: {}, signal: signal(), allowBrowserRead: false, ...overrides });

test('structured named offer preserves exact decimals, unit, tax, source and unmatched scope', () => {
  const result = setup().price.extractWebPrice(page({ html: ld(hotel(offer())) }), 'hotel');
  assert.equal(result.evidence.amount, 129.95); assert.equal(result.evidence.basis, 'per night'); assert.equal(result.evidence.taxes, 'included');
  assert.equal(result.evidence.matchesRequest, false); assert.equal(result.evidence.kind, 'web_observed'); assert.equal(result.title, 'Harbor Hotel');
});
test('independently named room offers return multiple products without inventing a cheapest quote', () => {
  const result = setup().price.extractWebPrices(page({ html: ld(hotel([offer({ name: 'Classic Room', price: '91' }), offer({ name: 'Deluxe Room', price: '113.50' })])) }), 'hotel');
  assert.deepEqual(Array.from(result, r => [r.title, r.evidence.amount]), [['Harbor Hotel — Classic Room', 91], ['Harbor Hotel — Deluxe Room', 113.5]]);
  assert.equal(setup().price.extractWebPrices(page({ html: ld(hotel([offer(), offer({ price: '151' })])) }), 'hotel').length, 0);
});
test('heading scoped real public room prices retain room names and from status', () => {
  const result = setup().price.extractWebPrices(page({ markdown: '# Harbor Hotel\nRooms\n### Classic Room\nFrom 91€ per night\n### Deluxe Room\nFrom 113,50 EUR per night' }), 'hotel');
  assert.deepEqual(Array.from(result, r => [r.title, r.evidence.amount, r.evidence.isFromPrice]), [['Harbor Hotel — Classic Room', 91, true], ['Harbor Hotel — Deluxe Room', 113.5, true]]);
});
test('text money parser consumes full spaced-group amount rather than a substring', () => {
  for (const label of ['EUR 1 234,56', '1 234,56 EUR', 'EUR 1,234.56', '1.234,56 EUR']) {
    const result = setup().price.extractWebPrice(page({ markdown: `# Harbor Hotel\nRate: ${label} per night` }), 'hotel');
    assert.equal(result?.evidence.amount, 1234.56, label);
  }
});
test('ambiguous currency/grouping, negatives, ranges, old prices and fees are not prices', () => {
  for (const label of ['$100 per night', 'EUR 1,234 per night', '-EUR100 per night', 'EUR-100 per night', 'EUR100–200 per night', '~~EUR100~~ per night', 'Parking fee EUR20 per night', 'Membership price EUR50 per year', 'Gift card EUR100', 'Was EUR100 per night']) {
    assert.equal(setup().price.extractWebPrice(page({ markdown: `# Harbor Hotel\nRate: ${label}` }), 'hotel'), null, label);
  }
});
test('article/listicle, generic organization and expired/unavailable offers are not current evidence', () => {
  const p = setup().price;
  for (const overrides of [{ priceValidUntil: '2020-01-01' }, { availability: 'https://schema.org/SoldOut' }, { availability: 'https://schema.org/OutOfStock' }, { '@type': 'AggregateOffer', lowPrice: 50 }]) {
    assert.equal(p.extractWebPrice(page({ html: ld(hotel(offer(overrides))) }), 'hotel'), null);
  }
  for (const title of ['Harbor Hotel review', 'Top 10 hotels', 'Best hotels in Lisbon', 'Lisbon travel guide']) assert.equal(p.extractWebPrice(page({ title, markdown: `# ${title}\nRate: EUR100 per night` }), 'hotel'), null);
  assert.equal(p.extractWebPrice(page({ html: ld({ '@type': 'Organization', name: 'Agency', offers: offer() }) }), 'hotel'), null);
  assert.equal(p.extractWebPrice(page({ html: ld([{ '@type': 'Article', name: 'Advice' }, hotel(offer())]) }), 'hotel'), null);
});
test('generic category extraction accepts actual explicitly named activity and flight offers', () => {
  for (const [category, title, unit] of [['activity', 'Lisbon sunset boat tour', 'per person'], ['flight', 'Boston to Lisbon flight', 'one way'], ['car_rental', 'Lisbon car rental', 'per day']]) {
    const result = setup().price.extractWebPrice(page({ title, html: ld({ '@type': 'Product', name: title, offers: offer({ description: unit }) }) }), category);
    assert.equal(result.evidence.basis, unit); assert.equal(result.evidence.matchesRequest, false);
  }
});
test('public URL guard refuses local/IP/auth/transaction URLs and retains broad domains', () => {
  const p = setup().page;
  for (const url of ['http://127.0.0.1/a', 'http://2130706433/a', 'http://[::1]/', 'http://host.local/', 'file:///tmp/x', 'https://u:p@example.com/', 'https://example.com/checkout', 'https://example.com/?access_token=secret']) assert.equal(p.publicWebUrl(url), null, url);
  assert.equal(p.publicWebUrl('https://independent-lodge.org/rooms?dates=May#rooms'), 'https://independent-lodge.org/rooms?dates=May');
});
test('search request uses documented typed sources, 500-character limit, no site restriction', async () => {
  const calls = []; const api = setup(async (url, init) => { calls.push({ url, init }); return response({ success: true, data: { web: [] } }); });
  await api.page.searchPublicPages('x'.repeat(900), { signal: signal() });
  const body = JSON.parse(calls[0].init.body); assert.equal(body.query.length, 500); assert.deepEqual(body.sources, [{ type: 'web' }]); assert.equal(calls[0].init.redirect, 'error');
});
test('fresh full scrape uses maxAge0, no cache, no profile and preserves actual redirect source URL', async () => {
  let sent; const api = setup(async (_, init) => { sent = JSON.parse(init.body); return response({ success: true, data: { markdown: '# Harbor Hotel\nRate EUR91 per night', metadata: { url: 'https://hotel.example.org/actual', sourceURL: 'https://harbor.example.com/room', title: 'Harbor Hotel' } } }); });
  const out = await api.page.scrapePublicPage('https://harbor.example.com/room', { signal: signal() });
  assert.equal(out.ok, true); assert.equal(out.page.url, 'https://hotel.example.org/actual'); assert.equal(sent.maxAge, 0); assert.equal(sent.storeInCache, false); assert.equal(sent.profile, undefined); assert.equal(sent.proxy, 'basic');
});
test('restricted, cached and private final pages are refused', async () => {
  for (const data of [{ markdown: 'Verify you are human' }, { metadata: { statusCode: 403 } }, { metadata: { cacheState: 'hit' } }, { metadata: { url: 'http://127.0.0.1/' } }]) {
    const out = await setup(async () => response({ success: true, data })).page.scrapePublicPage('https://hotel.example.org/room', { signal: signal() }); assert.equal(out.ok, false);
  }
});
test('cancelled request neither reads vault nor dispatches; provider errors do not leak contents', async () => {
  const abort = new AbortController(); abort.abort(); let keys = 0; let calls = 0;
  const api = setup(async () => { calls++; throw new Error('SENSITIVE_FAKE_ERROR'); }, () => { keys++; return 'fake'; });
  assert.equal((await api.page.searchPublicPages('x', { signal: abort.signal })).ok, false); assert.equal(keys, 0); assert.equal(calls, 0);
  const result = await api.page.searchPublicPages('x', { signal: signal() }); assert.doesNotMatch(JSON.stringify(result), /SENSITIVE/);
});
test('response byte ceiling rejects oversized advertised bodies before consumption', async () => {
  const out = await setup(async () => new Response('{}', { headers: { 'content-length': '2000000' } })).page.searchPublicPages('x', { signal: signal() });
  assert.equal(out.ok, false); assert.equal(out.code, 'web_response_size');
});
test('browser read has no mutations and always stops owned scrape session', async () => {
  const calls = []; const input = page({ scrapeId: '12345678-1234-1234-1234-123456789abc' });
  const api = setup(async (url, init) => { calls.push({ url, init }); return response(init.method === 'DELETE' ? { success: true } : { success: true, exitCode: 0, stdout: JSON.stringify({ url: input.url, title: input.title, text: '# Harbor Hotel\nRate EUR91 per night', structured: [] }) }); });
  const out = await api.page.readPublicBrowserPage(input, { signal: signal() });
  assert.equal(out.ok, true); assert.equal(calls.length, 2); assert.equal(calls[1].init.method, 'DELETE');
  const body = JSON.parse(calls[0].init.body); assert.equal(body.prompt, undefined); assert.doesNotMatch(body.code, /\.click\(|\.fill\(|\.goto\(|cookie|localStorage/);
});
test('browser execution failure still deletes and cleanup uncertainty is visible', async () => {
  let count = 0; const out = await setup(async (_, init) => { count++; if (init.method === 'DELETE') throw new Error('network'); return response({ success: true, exitCode: 1 }); }).page.readPublicBrowserPage(page({ scrapeId: '12345678-1234-1234-1234-123456789abc' }), { signal: signal() });
  assert.equal(count, 2); assert.equal(out.code, 'web_browser_cleanup_unconfirmed');
});
test('search never converts snippet money to price or invents stay/party/currency', async () => {
  let searches = 0; const api = setup(async url => { if (url.endsWith('/search')) { searches++; return response({ success: true, data: { web: [{ title: 'Real source', url: 'https://hotel.example.org/', description: 'EUR 10 per night snippet' }] } }); } return response({ success: true, data: { markdown: 'No public price', metadata: { title: 'Real source' } } }); });
  const out = await api.travel.searchWebTravel('hotel', intent, options());
  assert.equal(out.results.length, 1); assert.equal(out.results[0].priceAmount, 0); assert.equal(out.results[0].currency, ''); assert.equal(out.results[0].startDatetime, ''); assert.equal(out.results[0].endDatetime, ''); assert.equal(out.results[0].travelerCount, 0); assert.equal(out.results[0].isLiveData, true); assert.equal(searches, 1);
});
test('web search emits individually named full-page products with exact cents', async () => {
  const api = setup(async url => response(url.endsWith('/search') ? { success: true, data: { web: [{ title: 'Harbor Hotel', url: 'https://hotel.example.org/', description: '' }] } } : { success: true, data: { rawHtml: ld(hotel([offer({ name: 'Classic', price: '91.25' }), offer({ name: 'Deluxe', price: '113.50' })])), metadata: { title: 'Harbor Hotel' } } }));
  const out = await api.travel.searchWebTravel('hotel', intent, options()); assert.equal(out.results.length, 2); assert.deepEqual(Array.from(out.results, r => r.priceAmount), [91.25, 113.5]); assert.ok(out.results.every(r => r.priceEvidence.matchesRequest === false));
});
test('shared budget reservations bound concurrent categories and no read claim on skipped pages', async () => {
  let count = 0; const api = setup(async () => { count++; return response({ success: true, data: { web: [{ title: 'Public source', url: 'https://hotel.example.org/' }] } }); });
  const budget = { searches: 1, pages: 0, browserReads: 0 };
  const [one, two] = await Promise.all([api.travel.searchWebTravel('hotel', intent, options({ webBudget: budget })), api.travel.searchWebTravel('activity', intent, options({ webBudget: budget }))]);
  assert.equal(count, 1); assert.equal(budget.searches, 0); assert.equal(one.results[0].detail.publicPageRead, false); assert.equal(two.error.code, 'web_request_budget');
});
test('provider authorization/credit failures retain actionable degraded error without fake prices', async () => {
  const api = setup(async url => url.endsWith('/search') ? response({ success: true, data: { web: [{ title: 'Public source', url: 'https://hotel.example.org/' }] } }) : new Response('{}', { status: 402 }));
  const out = await api.travel.searchWebTravel('hotel', intent, options()); assert.equal(out.results[0].priceAmount, 0); assert.equal(out.error.code, 'web_credits_unavailable'); assert.equal(out.results[0].detail.publicPageRead, false);
});


test('expired or sold-out structured prices cannot reappear via markdown fallback', () => {
  for (const o of [offer({ priceValidUntil: '2020-01-01' }), offer({ availability: 'https://schema.org/SoldOut' })]) {
    assert.equal(setup().price.extractWebPrices(page({ html: ld(hotel(o)), markdown: '# Harbor Hotel\nRate EUR99 per night' }), 'hotel').length, 0);
  }
});
test('nontravel section headings and unicode/word range prices are refused', () => {
  for (const heading of ['Membership', 'Gift Shop', 'Donation', 'Parking']) assert.equal(setup().price.extractWebPrices(page({ markdown: `# Harbor Hotel\n## ${heading}\nPrice EUR50 per year` }), 'hotel').length, 0);
  for (const label of ['EUR100 to200 per night', '−EUR100 per night', '-100 EUR per night']) assert.equal(setup().price.extractWebPrice(page({ markdown: `# Harbor Hotel\nRate: ${label}` }), 'hotel'), null, label);
});
test('compound price units retain person/room and time scope', () => {
  for (const [label, expected] of [['per person per night', 'per person per night'], ['per person per day', 'per person per day'], ['/person/night', 'per person per night'], ['per room per night', 'per room per night']]) {
    const row = setup().price.extractWebPrice(page({ markdown: `# Harbor Hotel\nRate: EUR100 ${label}` }), 'hotel'); assert.equal(row.evidence.basis, expected, label);
  }
});


test('hotel ancillary restaurant/spa products do not become accommodation prices', () => {
  for (const heading of ['Restaurant', 'Spa treatments', 'Hotel facilities']) assert.equal(setup().price.extractWebPrices(page({ markdown: `# Harbor Hotel\n## ${heading}\nPrice EUR50 per person` }), 'hotel').length, 0);
});
test('adjacent occupancy and tax conditions survive extraction with compound units', () => {
  const input = page({ markdown: '# Harbor Hotel\n## Superior Room\nFrom EUR129 per night\nPer person, based on double occupancy; taxes excluded' });
  const result = setup().price.extractWebPrice(input, 'hotel'); assert.equal(result.evidence.basis, 'per person per night'); assert.equal(result.evidence.taxes, 'excluded'); assert.match(result.evidence.excerpt, /double occupancy/);
  const structured = hotel(offer({ description: 'per night' })); structured.description = 'Per person based on double occupancy; taxes excluded';
  const jsonResult = setup().price.extractWebPrice(page({ html: ld(structured) }), 'hotel'); assert.equal(jsonResult.evidence.basis, 'per person per night'); assert.equal(jsonResult.evidence.taxes, 'excluded'); assert.match(jsonResult.evidence.excerpt, /double occupancy/);
});
test('query keeps product location and novel constraints without repetitive aggregator bait', () => {
  const build = setup().travel.buildWebTravelQuery;
  assert.equal(build('hotel', { ...intent, rawText: 'Hotel rooms in Lisbon published room rates per night' }), 'Lisbon hotel official rooms rates');
  const withDates = build('hotel', { ...intent, rawText: 'Find Lisbon hotels in May for two adults site:booking.com' });
  assert.match(withDates, /May/); assert.match(withDates, /two adults/); assert.doesNotMatch(withDates, /site:|booking.com/);
});


test('VAT-only inclusion does not claim all taxes included or hide city tax exclusions', () => {
  const extract = setup().price.extractWebPrice;
  const vatOnly = offer({ description: 'per night', priceSpecification: { valueAddedTaxIncluded: true } });
  assert.equal(extract(page({ html: ld(hotel(vatOnly)) }), 'hotel').evidence.taxes, 'unknown');
  vatOnly.description = 'per night; plus city tax';
  assert.equal(extract(page({ html: ld(hotel(vatOnly)) }), 'hotel').evidence.taxes, 'excluded');
});

const currencyControl = code => `<button aria-label="Prices in ${code === 'USD' ? 'U.S. Dollar ' : ''}${code}"><span>${code}</span></button>`;
const linkedCard = (name = 'River Hotel', amount = '$189.16', conditions = '1 night, 2 adults') => `[**${name}** \\\n\\\nHotel in Lisbon](https://lodging.example.org/property "${name}")\n\nGuest review\n\nPrice from\n\n${amount}\n\n${conditions}\n\n[Check availability](https://lodging.example.org/search)`;
test('named multiline public cards retain cents, current selected currency and displayed stay scope', () => {
  const input = page({ title: '10 Best Hotels in Lisbon', markdown: `# Search hotels in Lisbon\n${linkedCard()}\n\n${linkedCard('Harbor Suites Hotel', '$108.48')}`, html: currencyControl('USD') });
  const rows = setup().price.extractWebPrices(input, 'hotel');
  assert.deepEqual(Array.from(rows, r => [r.title, r.evidence.amount, r.evidence.currency, r.evidence.basis]), [['River Hotel', 189.16, 'USD', '1 night, 2 adults'], ['Harbor Suites Hotel', 108.48, 'USD', '1 night, 2 adults']]);
  assert.ok(rows.every(row => row.evidence.isFromPrice && row.evidence.matchesRequest === false));
  assert.match(rows[0].evidence.excerpt, /Prices in U.S. Dollar USD/);
});
test('bare dollar card prices require one actual visible selected currency control', () => {
  const p = setup().price;
  for (const html of ['', '<p>Our USD terms apply</p>', `<script>${currencyControl('USD')}</script>`, `<script>${currencyControl('USD')}`, `<template>${currencyControl('USD')}</template>`, `<div hidden>${currencyControl('USD')}</div>`, `<div style="display:none">${currencyControl('USD')}</div>`, currencyControl('USD') + currencyControl('CAD'), '<button aria-label="Available currencies USD CAD">USD</button>', '<button aria-label="Prices in USD">Choose currency</button>', currencyControl('JPY')]) {
    assert.equal(p.extractWebPrices(page({ markdown: linkedCard(), html }), 'hotel').length, 0, html);
  }
  assert.equal(p.extractWebPrices(page({ markdown: linkedCard(), html: currencyControl('CAD') }), 'hotel')[0].evidence.currency, 'CAD');
});
test('card amounts stay associated and do not take later footer or neighboring prices', () => {
  const p = setup().price;
  const input = page({ markdown: `${linkedCard('River Hotel', '$189.16')}\n[![next image](https://img.example.org/a.jpg)](https://lodging.example.org/next)\nUnlabeled hotel\nPrice from\n$5\n1 night, 2 adults`, html: currencyControl('USD') });
  const rows = p.extractWebPrices(input, 'hotel'); assert.equal(rows.length, 1); assert.equal(rows[0].evidence.amount, 189.16);
  for (const amount of ['-$100', '$100–200', '~~$100~~', '$1,234', '$100 to200']) assert.equal(p.extractWebPrices(page({ markdown: linkedCard('River Hotel', amount), html: currencyControl('USD') }), 'hotel').length, 0, amount);
  for (const conditions of ['Sold out', 'Previously available', 'Parking fee', 'Average historical rate']) assert.equal(p.extractWebPrices(page({ markdown: linkedCard('River Hotel', '$100', conditions), html: currencyControl('USD') }), 'hotel').length, 0, conditions);
});
test('explicit-code linked cards remain broad but articles and invalid structured offers cannot revive', () => {
  const p = setup().price;
  assert.equal(p.extractWebPrices(page({ markdown: linkedCard('River Hotel', 'EUR 100.50') }), 'hotel')[0].evidence.amount, 100.5);
  for (const title of ['Lisbon travel guide', 'Hotel review blog', 'Average price roundup']) assert.equal(p.extractWebPrices(page({ title, markdown: linkedCard('River Hotel', 'EUR100') }), 'hotel').length, 0);
  assert.equal(p.extractWebPrices(page({ markdown: linkedCard('River Hotel', 'EUR100'), html: ld(hotel(offer({ priceValidUntil: '2020-01-01' }))) }), 'hotel').length, 0);
});

test('linked hotel ancillary products do not become accommodation prices', () => {
  const extract = setup().price.extractWebPrices;
  for (const title of ['River Hotel Restaurant', 'Harbor Hotel Spa Treatment', 'Hotel Parking']) assert.equal(extract(page({ markdown: linkedCard(title, 'EUR50') }), 'hotel').length, 0, title);
});


test('currency attributes use exact names and hidden controls/text cannot identify a display currency', () => {
  const extract = setup().price.extractWebPrices;
  for (const html of ['<button data-aria-label="Prices in USD">USD</button>', '<div aria-hidden=true><button aria-label="Prices in USD">USD</button></div>', '<button aria-label="Prices in USD"><span hidden>USD</span></button>', '<button aria-label="Prices in USD"><span aria-hidden=true>USD</span></button>']) assert.equal(extract(page({ markdown: linkedCard(), html }), 'hotel').length, 0, html);
});
test('an unbolded neighboring card link cannot lend its amount to the previous property', () => {
  const markdown = '[**River Hotel** Hotel in Lisbon](https://river.example/room)\nNo rate\n[Neighbor Hotel](https://neighbor.example/room)\nPrice from\nEUR 75\n1 night, 2 adults';
  assert.equal(setup().price.extractWebPrices(page({ markdown }), 'hotel').length, 0);
});


test('quoted prose cannot masquerade as a selected-currency HTML attribute', () => {
  const extract = setup().price.extractWebPrices;
  for (const html of [`<button title='some aria-label="Prices in USD"'>USD</button>`, `<button data-info="some aria-label='Prices in USD'">USD</button>`, `<button title="Currency" aria-label="Prices in USD" aria-label="Prices in CAD">USD</button>`]) assert.equal(extract(page({ markdown: linkedCard(), html }), 'hotel').length, 0, html);
});
