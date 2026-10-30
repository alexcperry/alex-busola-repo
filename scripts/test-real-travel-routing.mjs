import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = mkdtempSync(path.join(tmpdir(), 'busola-real-routing-'));
symlinkSync(path.join(root, 'node_modules'), path.join(compiled, 'node_modules'), 'dir');
after(() => rmSync(compiled, { recursive: true, force: true }));
for (const name of readdirSync(path.join(root, 'src/lib'), { recursive: true })) {
  if (!/\.(ts|mjs)$/.test(name)) continue;
  const source = path.join(root, 'src/lib', name);
  const target = path.join(compiled, 'lib', name.replace(/\.ts$/, '.js'));
  mkdirSync(path.dirname(target), { recursive: true });
  if (name.endsWith('.mjs')) { copyFileSync(source, target); continue; }
  const rewritten = readFileSync(source, 'utf8').replace(/(['"])@\/([^'"]+)\1/g, (_, quote, alias) => JSON.stringify(path.join(compiled, alias)));
  writeFileSync(target, ts.transpileModule(rewritten, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: source,
  }).outputText);
}
const require = createRequire(import.meta.url);
const { searchRealTravel, publicSearchIntent } = require(path.join(compiled, 'lib/real-travel-search.js'));
const { registerSupplierApi, supplierApisFor } = require(path.join(compiled, 'lib/supplier-api-registry.js'));
const { emptyProfile } = require(path.join(compiled, 'lib/contract.js'));
const { parseIntentFromMessages } = require(path.join(compiled, 'lib/intent.js'));
const base = { requestId: 'test', signal: new AbortController().signal, mode: 'live', profile: emptyProfile() };
const intent = { ...parseIntentFromMessages([{ role: 'user', content: 'Hotels in Lisbon' }]), startDate: '2027-05-12', endDate: '2027-05-14', travelerCount: 2 };
const quote = { description: 'API room quote', origin: '', cancellationTerms: 'Check terms', imageUrls: [], sourceTimestamp: '2026-10-29T12:00:00Z', rating: null, reviewCount: null, bookingActionType: 'redirect', startDatetime: intent.startDate, endDatetime: intent.endDate, travelerCount: intent.travelerCount, destination: intent.destination, requestId: 'test', supplierName: 'Company PMS', supplierProductId: 'room-1', title: 'Hotel', bookingUrl: 'https://hotel.example/quote', availabilityStatus: 'available', category: 'hotel', isLiveData: true, priceAmount: 212.37, currency: 'EUR', priceBasis: 'total',
  priceEvidence: { kind: 'supplier_quote', sourceUrl: 'https://hotel.example/quote', sourceTitle: 'Hotel', observedAt: '2026-10-29T12:00:00Z', excerpt: 'EUR 212.37 total', amount: 212.37, currency: 'EUR', basis: 'total', isFromPrice: false, matchesRequest: true, taxes: 'included' } };
const response = results => ({ category: 'hotel', results, mode: 'live', elapsedMs: 0 });
const adapter = search => ({ id: 'firm-system', categories: ['hotel'], search });

test('configured company API succeeds before public-web fallback', async () => {
  let webCalls = 0;
  const result = await searchRealTravel('hotel', intent, base, { apis: [adapter(async () => response([quote]))], web: async () => { webCalls++; return response([]); } });
  assert.equal(webCalls, 0);
  assert.equal(result.results[0].priceAmount, 212.37);
});

test('unavailable, invalid, empty or unconfigured API falls back to web, never fixture inventory', async () => {
  for (const apis of [[], [adapter(async () => { throw new Error('unavailable'); })], [adapter(async () => response([]))], [adapter(async () => response([{ ...quote, isLiveData: false }]))], [adapter(async () => response([{ ...quote, priceEvidence: undefined }]))]]) {
    let calls = 0;
    const result = await searchRealTravel('hotel', intent, base, { apis, web: async () => { calls++; return response([]); } });
    assert.equal(calls, 1);
    assert.deepEqual(result.results, []);
    assert.equal(result.mode, 'live');
  }
});

test('API timeout leaves room for fallback and aborts adapter work', async () => {
  let apiSignal;
  const result = await searchRealTravel('hotel', intent, base, { apiTimeoutMs: 5, apis: [adapter(async (_, options) => { apiSignal = options.signal; return new Promise(() => {}); })], web: async () => response([]) });
  assert.equal(apiSignal.aborted, true);
  assert.deepEqual(result.results, []);
});

test('user cancellation stops API-to-web fallback', async () => {
  const controller = new AbortController();
  let webCalls = 0;
  await assert.rejects(searchRealTravel('hotel', intent, { ...base, signal: controller.signal }, {
    apis: [adapter(async () => { controller.abort(); throw controller.signal.reason; })],
    web: async () => { webCalls++; return response([]); },
  }), /abort/i);
  assert.equal(webCalls, 0);
});

test('user cancellation returns promptly even when the API ignores its signal', async () => {
  const controller = new AbortController();
  let webCalls = 0;
  const began = performance.now();
  const work = searchRealTravel('hotel', intent, { ...base, signal: controller.signal }, {
    apiTimeoutMs: 1000, apis: [adapter(async () => new Promise(() => {}))],
    web: async () => { webCalls++; return response([]); },
  });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(work, /abort/i);
  assert.ok(performance.now() - began < 500);
  assert.equal(webCalls, 0);
});

test('firm adapters register by category without hardcoded platform lists', () => {
  const unregister = registerSupplierApi(adapter(async () => response([quote])));
  try {
    assert.equal(supplierApisFor('hotel').length, 1);
    assert.equal(supplierApisFor('flight').length, 0);
    assert.throws(() => registerSupplierApi(adapter(async () => response([]))), /unique/);
  } finally { unregister(); }
  assert.equal(supplierApisFor('hotel').length, 0);
});

test('web scope never promotes parser defaults into agreed dates or party', () => {
  const result = publicSearchIntent(intent, ['Hotels in Lisbon']);
  assert.equal(result.startDate, ''); assert.equal(result.endDate, ''); assert.equal(result.travelerCount, 0);
  for (const text of ['Hotels in Lisbon for two nights', 'Hotels in Lisbon for one hundred euros', 'Hotels in Lisbon for a couple of nights']) assert.equal(publicSearchIntent(intent, [text]).travelerCount, 0, text);
  const month = publicSearchIntent({ ...intent, startDate: '2027-05-01', endDate: '2027-05-05' }, ['Hotels in Lisbon in May']);
  assert.equal(month.startDate, ''); assert.equal(month.endDate, '');
  const explicit = publicSearchIntent({ ...intent, startDate: '2027-05-12', endDate: '2027-05-14', travelerCount: 2 }, ['Hotels in Lisbon from 2027-05-12 to 2027-05-14 for 2 adults']);
  assert.equal(explicit.startDate, '2027-05-12'); assert.equal(explicit.endDate, '2027-05-14'); assert.equal(explicit.travelerCount, 2);
});

test('public restarts seed neutral profile and no fictional trips', () => {
  const previous = process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW;
  process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW = '1';
  try {
    const { seedState } = require(path.join(compiled, 'lib/store.js'));
    for (let i = 0; i < 2; i++) {
      const state = seedState();
      assert.deepEqual(state.trips, []);
      assert.deepEqual(state.profile.budgetByCategory, {});
      assert.deepEqual(state.profile.companions, []);
      assert.equal(state.profile.memoryEnabled, false);
      assert.ok(Object.values(state.config.supplierMode).every(mode => mode === 'live'));
    }
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW;
    else process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW = previous;
  }
});


test('API rejects unmatched, from, misbound and unsafe quotes before fallback', async () => {
  const invalid = [
    { ...quote, priceEvidence: { ...quote.priceEvidence, matchesRequest: false } },
    { ...quote, priceEvidence: { ...quote.priceEvidence, isFromPrice: true } },
    { ...quote, travelerCount: 4 }, { ...quote, startDatetime: '2027-06-01' },
    { ...quote, destination: 'Paris' }, { ...quote, requestId: 'other' },
    { ...quote, bookingUrl: 'http://127.0.0.1/quote' },
    { ...quote, cancellationTerms: undefined }, { ...quote, imageUrls: 'wrong' },
    { ...quote, startDatetime: intent.startDate + 'not-a-date' },
    { ...quote, bookingActionType: 'pay' }, { ...quote, sourceTimestamp: 'yesterday' },
  ];
  for (const row of invalid) {
    let calls = 0;
    await searchRealTravel('hotel', intent, base, { apis: [adapter(async () => response([row]))], web: async () => { calls++; return response([]); } });
    assert.equal(calls, 1);
  }
  let calls = 0;
  await searchRealTravel('hotel', { ...intent, travelerCount: 0, startDate: '', endDate: '' }, base,
    { apis: [adapter(async () => response([quote]))], web: async () => { calls++; return response([]); } });
  assert.equal(calls, 1);
});


test('API rejects impossible calendar dates even when prefixes match', async () => {
  const invalid = { ...intent, startDate: '2027-02-30' };
  let calls = 0;
  await searchRealTravel('hotel', invalid, base, { apis: [adapter(async () => response([{ ...quote, startDatetime: invalid.startDate }]))], web: async () => { calls++; return response([]); } });
  assert.equal(calls, 1);
});
