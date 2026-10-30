import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { OFFLINE_TEST_FILES, offlineInvocation } from './run-offline-tests.mjs';
import { liveTestTarget, assertInventoryProvenance, withAdminSnapshot } from './live-test-contract.mjs';

const optedIn = { BUSOLA_LIVE_TEST_URL: 'http://127.0.0.1:3222',
  BUSOLA_LIVE_TEST_OPT_IN: 'disposable', BUSOLA_LIVE_TEST_PROVIDER_OPT_IN: '1' };

test('offline gate includes actual cancellation/lifecycle suites but never discovers live HTTP tests', () => {
  for (const name of ['test-stop-cancellation.cjs', 'test-voice-lifecycle.cjs', 'test-sandbox-lifecycle.mjs']) {
    assert.ok(OFFLINE_TEST_FILES.includes(`scripts/${name}`));
  }
  assert.ok(!OFFLINE_TEST_FILES.includes('scripts/test-live-sandbox.mjs'));
  const { args, options } = offlineInvocation({ PATH: '/fixture/bin', HOME: '/fixture/home',
    TMPDIR: '/fixture/tmp', NODE_OPTIONS: '--require evil', BUSOLA_TEST_JSDOM: '/other',
    STOP_TEST_BASELINE: '/old-source', VOICE_LIFECYCLE_SOURCE: '/old-hook',
    PRICE_DISPLAY_WRITE_SNAPSHOT: '1', FIRECRAWL_API_KEY: 'fixture-secret', ...optedIn });
  assert.ok(args.includes('--import'));
  assert.ok(args.some(arg => arg.endsWith('/offline-test-guard.mjs')));
  assert.ok(!args.some(arg => arg.includes('*')));
  assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'NEXT_TELEMETRY_DISABLED', 'NODE_ENV', 'PATH', 'TMPDIR', 'TZ'].sort());
  assert.equal(options.env.NODE_ENV, 'test');
});

test('offline preload rejects every supported real transport before dispatch', () => {
  let dispatched = 0, synchronized = false;
  const original = () => { dispatched++; throw Error('fixture original transport reached'); };
  const http = { get: original, request: original }, https = { ...http };
  const net = { connect: original, createConnection: original, Socket: { prototype: { connect: original } } };
  const tls = { connect: original };
  const context = { http, https, net, tls, syncBuiltinESMExports() { synchronized = true; } };
  vm.createContext(context);
  vm.runInContext(readFileSync(new URL('./offline-test-guard.mjs', import.meta.url), 'utf8').replace(/^import .*;\n/gm, ''), context);
  for (const invoke of [() => context.fetch(), () => new context.WebSocket(),
    () => http.get(), () => http.request(), () => https.get(), () => https.request(),
    () => net.connect(), () => net.createConnection(), () => net.Socket.prototype.connect(), () => tls.connect()]) {
    assert.throws(invoke, /Network access is forbidden/);
  }
  assert.equal(dispatched, 0);
  assert.equal(synchronized, true);
});

test('live test target has no implicit port or inherited SANDBOX_PORT fallback', () => {
  for (const env of [{}, { SANDBOX_PORT: '3221' }, { ...optedIn, BUSOLA_LIVE_TEST_URL: undefined },
    { ...optedIn, BUSOLA_LIVE_TEST_OPT_IN: undefined }, { ...optedIn, BUSOLA_LIVE_TEST_PROVIDER_OPT_IN: undefined }]) {
    assert.throws(() => liveTestTarget(env));
  }
});

test('live target always refuses shared port, credentials, remote hosts and URL decorations', () => {
  for (const url of ['http://127.0.0.1:3221', 'http://127.0.0.1:3221/',
    'http://localhost:3222', 'http://127.0.0.1:3100', 'http://127.0.0.1:3240',
    'https://127.0.0.1:3222', 'http://user:pass@127.0.0.1:3222',
    'http://127.0.0.1:3222/path', 'http://127.0.0.1:3222?x', 'http://127.0.0.1:3222#x',
    'http://127.0.0.1:3222.evil.invalid']) {
    assert.throws(() => liveTestTarget({ ...optedIn, BUSOLA_LIVE_TEST_URL: url }), url);
  }
  assert.equal(liveTestTarget(optedIn), 'http://127.0.0.1:3222');
  assert.equal(liveTestTarget({ ...optedIn, BUSOLA_LIVE_TEST_URL: 'http://127.0.0.1:3239/' }), 'http://127.0.0.1:3239');
});

const liveSource = readFileSync(new URL('./test-live-sandbox.mjs', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '');
function loadHarness(env, fetcher = () => { throw Error('Fixture disallows an HTTP request'); }) {
  const tests = new Map();
  vm.runInNewContext(liveSource, { test: (name, fn) => tests.set(name, fn), before() {}, assert,
    liveTestTarget, assertInventoryProvenance, withAdminSnapshot,
    process: { env }, fetch: fetcher, AbortSignal, URL, structuredClone });
  return tests;
}

test('actual HTTP harness refuses default/shared targets before registering tests or fetching', () => {
  let calls = 0;
  for (const env of [{}, { ...optedIn, BUSOLA_LIVE_TEST_URL: 'http://127.0.0.1:3221' }]) {
    assert.throws(() => loadHarness(env, () => { calls++; throw Error('must not fetch'); }));
  }
  assert.equal(calls, 0);
});

const initialConfig = () => ({ agentsEnabled: { hotel: false, flight: true },
  supplierMode: { 'Busola Hotel Mock': 'live', 'Flight Mock': 'mock' },
  weights: { price: 0.4, quality: 0.6 } });

for (const fail of [false, true]) test(`Admin snapshot restores exact prior state after ${fail ? 'failed' : 'successful'} exercise`, async () => {
  const initial = initialConfig(); let config = structuredClone(initial); const writes = [];
  const call = async (_path, options) => {
    if (options?.method === 'POST') { writes.push(structuredClone(options.body)); config = structuredClone(options.body); }
    return { status: 200, json: structuredClone(config) };
  };
  const run = withAdminSnapshot(call, async () => {
    config.agentsEnabled.hotel = true;
    if (fail) throw Error('injected assertion failure');
    return 'done';
  });
  if (fail) await assert.rejects(run, /injected assertion failure/);
  else assert.equal(await run, 'done');
  assert.deepEqual(config, initial);
  assert.deepEqual(writes, [initial]);
  assert.equal(writes[0].reset, undefined);
});

test('failed snapshot capture never mutates Admin and failed restoration is reported', async () => {
  let writes = 0, exercise = 0;
  await assert.rejects(withAdminSnapshot(async (_path, options) => {
    if (options) writes++; return { status: 503 };
  }, async () => { exercise++; }));
  assert.equal(writes, 0); assert.equal(exercise, 0);
  await assert.rejects(withAdminSnapshot(async (_path, options) =>
    options ? { status: 503 } : { status: 200, json: initialConfig() },
  async () => { throw Error('exercise failed'); }), error => {
    assert.ok(error instanceof AggregateError); assert.equal(error.errors.length, 2); return true;
  });
});

test('actual Admin test preserves original disabled state and live mode after an assertion fails', async () => {
  const initial = initialConfig(); let config = structuredClone(initial); const writes = [];
  const tests = loadHarness(optedIn, async (url, options) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/api/admin') {
      if (options.method === 'POST') {
        const body = JSON.parse(options.body); writes.push(body);
        config = { ...config, ...body, agentsEnabled: { ...config.agentsEnabled, ...body.agentsEnabled } };
      }
      return new Response(JSON.stringify(config));
    }
    assert.equal(pathname, '/api/chat');
    return new Response(JSON.stringify({ activeAgents: [] })); // Deliberate failure after enabling hotel.
  });
  await assert.rejects(tests.get('disabling an agent in admin actually stops it running')());
  assert.deepEqual(config, initial);
  assert.equal(writes.length, 2);
  assert.equal(writes.at(-1).supplierMode['Busola Hotel Mock'], 'live');
});

test('actual memory test restores changed preferences and disabled state after an assertion fails', async () => {
  const initial = { cuisinePreferences: ['original'], memoryEnabled: false };
  const profile = structuredClone(initial);
  const tests = loadHarness(optedIn, async (url, options) => {
    assert.equal(new URL(url).pathname, '/api/memory');
    const body = options.body ? JSON.parse(options.body) : {};
    if (body.export) return new Response('{}', { status: 503 });
    if (body.deleteField) profile.cuisinePreferences = [];
    if (body.patch) profile.cuisinePreferences.push(...body.patch.cuisinePreferences);
    if (body.enable) profile.memoryEnabled = true;
    if (body.disable) profile.memoryEnabled = false;
    return new Response(JSON.stringify(profile));
  });
  await assert.rejects(tests.get('memory can be read, patched, exported and disabled')());
  assert.deepEqual(profile, initial);
});

test('actual handoff test uses its own trip and removes its component after failure', async () => {
  const writes = [];
  const row = { destination: 'Lisbon', startDatetime: '2027-05-01T00:00:00Z', endDatetime: '2027-05-04T00:00:00Z', travelerCount: 2 };
  const tests = loadHarness(optedIn, async (url, options) => {
    if (new URL(url).pathname === '/api/chat') return new Response(JSON.stringify({ options: [{ result: row }], trip: { tripId: 'user-trip' } }));
    const body = JSON.parse(options.body); writes.push(body);
    if (body.create) return new Response(JSON.stringify({ tripId: 'fixture-trip' }), { status: 201 });
    assert.equal(body.tripId, 'fixture-trip');
    if (body.add) return new Response(JSON.stringify({ components: [{ componentId: 'fixture-component' }] }), { status: 201 });
    if (body.handoff) return new Response('{}', { status: 503 });
    assert.equal(body.remove, 'fixture-component');
    return new Response('{}');
  });
  await assert.rejects(tests.get('booking handoff is recorded and is never reported as confirmed')());
  assert.equal(writes.at(-1).remove, 'fixture-component');
  assert.equal(writes.some(body => body.tripId === 'user-trip'), false);
});

test('provenance accepts truthful mixed/live discovery and rejects fabricated summary or quotes', () => {
  const discovery = { isLiveData: true, priceBasis: 'on request', availabilityStatus: 'on_request',
    sourceTimestamp: '2026-10-29T00:00:00Z', detail: { discoveryOnly: true, sourceUrl: 'https://hotel.example/page' } };
  const body = { options: [{ result: discovery }, { result: { isLiveData: false } }], dataModeSummary: { live: 1, mock: 1 } };
  assert.doesNotThrow(() => assertInventoryProvenance(body));
  assert.throws(() => assertInventoryProvenance({ ...body, dataModeSummary: { live: 0, mock: 2 } }));
  assert.throws(() => assertInventoryProvenance({ ...body, options: [{ result: { ...discovery, priceBasis: 'per stay' } }] }));
});
