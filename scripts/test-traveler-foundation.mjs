import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { TravelerRepository } from '../src/lib/traveler-repository.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'busola-traveler-'));
  const repository = new TravelerRepository(join(dir, 'state.sqlite'));
  t.after(() => { try { repository.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  return { dir, repository, scope: repository.session(null).scope };
}
test('state and immutable trip revisions survive repository close/reopen', t => {
  const { repository, scope, dir } = fixture(t);
  repository.write(scope, 'trip', 'one', { title: 'Rome', components: [] }, 0);
  repository.write(scope, 'trip', 'one', { title: 'Rome with dinner', components: [] }, 1);
  repository.close();
  const reopened = new TravelerRepository(join(dir, 'state.sqlite'));
  assert.equal(reopened.read(scope, 'trip', 'one').version, 2);
  assert.deepEqual(reopened.versions(scope, 'trip', 'one').map(r => r.value.title), ['Rome', 'Rome with dinner']);
  assert.throws(() => reopened.db.prepare('UPDATE traveler_versions SET payload=?').run('{}'), /immutable/);
  reopened.close();
});
test('concurrent repositories reject stale writes without altering history', t => {
  const { repository, scope, dir } = fixture(t);
  repository.write(scope, 'trip', 'one', { title: 'First' }, 0);
  const second = new TravelerRepository(join(dir, 'state.sqlite'));
  repository.write(scope, 'trip', 'one', { title: 'Winner' }, 1);
  assert.throws(() => second.write(scope, 'trip', 'one', { title: 'Stale' }, 1), e => e.status === 409);
  assert.equal(second.read(scope, 'trip', 'one').value.title, 'Winner');
  assert.equal(second.versions(scope, 'trip', 'one').length, 2);
  second.close();
});
test('traveler and tenant predicates prevent cross-scope reads and deletion', t => {
  const { repository, scope } = fixture(t);
  repository.write(scope, 'trip', 'one', { title: 'Private' }, 0);
  const other = repository.session(null).scope;
  for (const alien of [other, { ...scope, tenantId: 'different' }]) {
    assert.equal(repository.read(alien, 'trip', 'one'), null);
    assert.deepEqual(repository.list(alien, 'trip'), []);
    assert.deepEqual(repository.versions(alien, 'trip', 'one'), []);
    assert.equal(repository.erase(alien, 'trip', 'one', 0), false);
  }
  assert.equal(repository.read(scope, 'trip', 'one').value.title, 'Private');
});
test('cookie tokens are opaque, hash-only at rest and tenant-bound', t => {
  const { repository } = fixture(t);
  const a = repository.session('attacker_supplied_token', 'a');
  assert.match(a.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(repository.session(a.token, 'a').scope.travelerId, a.scope.travelerId);
  assert.notEqual(repository.session(a.token, 'b').scope.travelerId, a.scope.travelerId);
  const row = repository.db.prepare('SELECT * FROM traveler_sessions WHERE traveler_id=?').get(a.scope.travelerId);
  assert.equal(Object.values(row).includes(a.token), false);
});
test('profile erasure removes saved profile content and context without resetting CAS version', t => {
  const { repository, scope } = fixture(t);
  repository.write(scope, 'profile', 'profile', { name: 'PRIVATE', memoryEnabled: true }, 0);
  repository.write(scope, 'conversation', 'token', { assistant: 'private preference' }, 0);
  const blank = repository.eraseMemory(scope, 1, { memoryEnabled: false });
  assert.equal(blank.version, 2);
  assert.deepEqual(repository.read(scope, 'profile', 'profile').value, { memoryEnabled: false });
  assert.equal(repository.read(scope, 'conversation', 'token'), null);
  assert.deepEqual(repository.versions(scope, 'profile', 'profile'), []);
  assert.throws(() => repository.write(scope, 'profile', 'profile', { name: 'stale' }, 1), e => e.status === 409);
});
test('shares are snapshot-only, scoped for revocation, expiring, and cascade on trip erasure', t => {
  let now = Date.parse('2026-11-05T12:00:00Z');
  const repository = new TravelerRepository(':memory:', { now: () => now });
  t.after(() => repository.close());
  const scope = repository.session(null).scope, other = repository.session(null).scope;
  repository.write(scope, 'trip', 'one', { title: 'Secret', public: 'Allowed' }, 0);
  const share = repository.share(scope, 'one', 1, trip => ({ title: trip.public }), 60);
  assert.deepEqual(repository.shared(share.shareToken, scope.tenantId), { title: 'Allowed' });
  assert.equal(repository.shared(share.shareToken, 'different'), null);
  assert.throws(() => repository.revokeShare(other, 'one', share.shareToken, 1), e => e.status === 404);
  repository.write(scope, 'trip', 'one', { title: 'Changed', public: 'New' }, 1);
  assert.deepEqual(repository.shared(share.shareToken, scope.tenantId), { title: 'Allowed' });
  assert.throws(() => repository.revokeShare(scope, 'one', share.shareToken, 1), e => e.status === 409);
  assert.equal(repository.revokeShare(scope, 'one', share.shareToken, 2), true);
  assert.equal(repository.shared(share.shareToken, scope.tenantId), null);
  const expires = repository.share(scope, 'one', 2, trip => ({ title: trip.public }), 60);
  now += 60001;
  assert.equal(repository.shared(expires.shareToken, scope.tenantId), null);
  const erased = repository.share(scope, 'one', 2, trip => ({ title: trip.public }), 60);
  repository.erase(scope, 'trip', 'one', 2);
  assert.equal(repository.shared(erased.shareToken, scope.tenantId), null);
  assert.deepEqual(repository.versions(scope, 'trip', 'one'), []);
});

// Load actual TypeScript modules without a server or network. Node built-ins and
// the SQLite implementation remain real; only Next's JSON response is adapted.
const nativeRequire = createRequire(import.meta.url), root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const modules = new Map();
function load(name, parent = join(root, 'src/lib')) {
  if (name === 'next/server') return { NextResponse: class extends Response { static json(value, init) { return Response.json(value, init); } } };
  if (name.startsWith('node:')) return nativeRequire(name);
  const filename = name.startsWith('@/') ? join(root, 'src', name.slice(2)) : resolve(parent, name);
  const file = /\.(?:mjs|ts)$/.test(filename) ? filename : `${filename}.ts`;
  if (file.endsWith('.mjs')) return nativeRequire(file);
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} }; modules.set(file, module);
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: child => load(child, dirname(file)), process,
    console, Buffer, URL, Response, Request, Headers, AbortController, AbortSignal, performance, crypto, structuredClone,
    setTimeout, clearTimeout }, { filename: file });
  return module.exports;
}
const apiDir = mkdtempSync(join(tmpdir(), 'busola-api-'));
process.env.NODE_ENV = 'test'; process.env.BUSOLA_STATE_DB_PATH = join(apiDir, 'api.sqlite');
Object.assign(process.env, { DEMO_ENV: 'sandbox', SANDBOX_PORT: '3221', LOCAL_LLM_URL: 'http://127.0.0.1:20128/v1/chat/completions', LOCAL_LLM_MODEL: 'busola-ai-local-zero-cost' });
const session = load('@/lib/traveler-session');
const api = load('@/app/api/trip/route'), memory = load('@/app/api/memory/route');
after(() => { session.travelerRepository().close(); rmSync(apiDir, { recursive: true, force: true }); });
const req = (url, cookie, body) => new Request(`http://127.0.0.1:3221${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { cookie } : {}), origin: 'http://127.0.0.1:3221' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const cookieOf = response => response.headers.get('set-cookie')?.split(';')[0];
const draft = { title: 'Draft', destination: '', startDate: '', endDate: '', travelers: 0, budget: null };
test('HTTP session cookie is private; separate browsers get separate trip lists and identities', async () => {
  const initial = await api.GET(req('/api/trip'));
  assert.match(initial.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const a = cookieOf(initial), other = await api.GET(req('/api/trip')), b = cookieOf(other);
  assert.notEqual(a, b);
  const created = await api.POST(req('/api/trip', a, { create: draft }));
  assert.equal(created.status, 201);
  const trip = await created.json();
  assert.equal(trip.version, 1); assert.equal(trip.travelers, 0); assert.equal(trip.startDate, '');
  const alien = await api.GET(req(`/api/trip?tripId=${trip.tripId}`, b));
  assert.equal(alien.status, 404);
  assert.deepEqual(await (await api.GET(req('/api/trip?list=1', b))).json(), { trips: [] });
});
test('actual trip API preserves revisions and rejects missing/stale versions and fake confirmation', async () => {
  const initial = await api.GET(req('/api/trip')), cookie = cookieOf(initial);
  let response = await api.POST(req('/api/trip', cookie, { create: draft })), trip = await response.json();
  response = await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, patch: { title: 'Changed' } }));
  assert.equal(response.status, 428);
  response = await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: 1, patch: { title: 'Changed' } }));
  assert.equal(response.status, 200); assert.equal((await response.json()).version, 2);
  response = await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: 1, patch: { title: 'Stale' } }));
  assert.equal(response.status, 409);
  const versions = await (await api.GET(req(`/api/trip?tripId=${trip.tripId}&versions=1`, cookie))).json();
  assert.deepEqual(versions.versions.map(v => v.trip.title), ['Draft', 'Changed']);
  response = await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: 2, confirmation: { reference: 'FAKE' } }));
  assert.equal(response.status, 403);
  response = await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: 2, add: { result: { title: 'Forged', isLiveData: true } } }));
  assert.equal(response.status, 400);
});
test('private profiles persist per cookie with CAS, consent screening, export and erasure', async () => {
  const first = await memory.GET(req('/api/memory')), a = cookieOf(first);
  assert.equal((await first.json()).memoryEnabled, false);
  const second = await memory.GET(req('/api/memory')), b = cookieOf(second);
  let response = await memory.POST(req('/api/memory', a, { expectedVersion: 0, enable: true }));
  assert.equal(response.status, 200); assert.equal((await response.json()).storageVersion, 1);
  response = await memory.POST(req('/api/memory', a, { expectedVersion: 1, patch: { cuisinePreferences: ['seafood'] } }));
  assert.equal(response.status, 200);
  const profile = await response.json(); assert.equal(profile.storageVersion, 2); assert.deepEqual(profile.cuisinePreferences, ['seafood']);
  assert.deepEqual((await (await memory.GET(req('/api/memory', b))).json()).cuisinePreferences, []);
  assert.equal((await memory.POST(req('/api/memory', a, { expectedVersion: 1, disable: true }))).status, 409);
  response = await memory.POST(req('/api/memory', a, { export: true }));
  assert.deepEqual((await response.json()).cuisinePreferences, ['seafood']);
  response = await memory.POST(req('/api/memory', a, { expectedVersion: 2, deleteAll: true }));
  assert.equal(response.status, 200); const erased = await response.json();
  assert.deepEqual(erased.cuisinePreferences, []); assert.equal(erased.memoryEnabled, false); assert.equal(erased.storageVersion, 3);
});
test('invalid calendar dates, scope spoofing and raw booked status are rejected', async () => {
  const initial = await api.GET(req('/api/trip')), cookie = cookieOf(initial);
  assert.equal((await api.POST(req('/api/trip', cookie, { create: { ...draft, startDate: '2026-02-31' } }))).status, 400);
  assert.equal((await api.POST(req('/api/trip', cookie, { tenantId: 'other', create: draft }))).status, 400);
  const trip = await (await api.POST(req('/api/trip', cookie, { create: draft }))).json();
  assert.equal((await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: 1, status: { componentId: 'fake', status: 'booked' } }))).status, 400);
});
const hotelResult = () => ({ requestId: 'server-search', category: 'hotel', supplierName: 'Example Hotel', supplierProductId: 'HOTEL-1',
  title: 'Public hotel', description: 'Published source', origin: '', destination: 'Rome', startDatetime: '', endDatetime: '', travelerCount: 0,
  priceAmount: 120, currency: 'EUR', priceBasis: 'per night', availabilityStatus: 'on_request', cancellationTerms: 'Check supplier', rating: null, reviewCount: null,
  imageUrls: [], bookingUrl: 'https://hotel.example/rooms?tracking=private', bookingActionType: 'redirect', isLiveData: true, sourceTimestamp: new Date().toISOString(),
  priceEvidence: { kind: 'web_observed', sourceUrl: 'https://hotel.example/rooms?session=private', sourceTitle: 'Public rooms', observedAt: new Date().toISOString(),
    excerpt: 'Unneeded raw page text', amount: 120, currency: 'EUR', basis: 'per night', isFromPrice: true, matchesRequest: false, taxes: 'unknown' } });
async function receipt(cookie, result = hotelResult()) {
  let token;
  await session.withTravelerSession(req('/api/chat', cookie), () => {
    token = load('@/lib/option-receipts').issueOptionReceipt(result); return Response.json({ ok: true });
  });
  return token;
}
test('selection receipts are session-bound; share projection excludes private reference and raw fields', async () => {
  const a = cookieOf(await api.GET(req('/api/trip'))), b = cookieOf(await api.GET(req('/api/trip')));
  const selectionToken = await receipt(a);
  const alien = await api.POST(req('/api/trip', b, { add: { selectionToken }, status: 'selected' }));
  assert.equal(alien.status, 400);
  let response = await api.POST(req('/api/trip', a, { add: { selectionToken, result: { title: 'CLIENT FORGERY' } }, status: 'selected' }));
  let trip = await response.json(); assert.equal(response.status, 201);
  assert.equal(trip.components[0].title, 'Public hotel');
  response = await api.POST(req('/api/trip', a, { tripId: trip.tripId, expectedVersion: trip.version, reportBooking: { componentId: trip.components[0].componentId, reference: 'PRIVATE-BOOKING-REF' } }));
  trip = await response.json(); assert.equal(trip.components[0].bookingProof, 'traveler_reported');
  assert.notEqual(trip.components[0].status, 'confirmed');
  const shared = await (await api.POST(req('/api/trip', a, { tripId: trip.tripId, expectedVersion: trip.version, share: { expiresInSeconds: 60 } }))).json();
  const view = await (await api.GET(req(`/api/trip?share=${shared.shareToken}`))).json();
  assert.equal(view.readOnly, true); assert.equal(view.destination, 'Rome');
  assert.equal(view.components[0].sourceUrl, 'https://hotel.example/rooms');
  const serialized = JSON.stringify(view);
  for (const privateValue of [trip.tripId, trip.components[0].componentId, 'PRIVATE-BOOKING-REF', 'CLIENT FORGERY', 'session=private', 'raw page text']) assert.equal(serialized.includes(privateValue), false);
  assert.equal((await api.POST(req('/api/trip', b, { tripId: trip.tripId, expectedVersion: trip.version, revokeShare: shared.shareToken }))).status, 404);
  await api.POST(req('/api/trip', a, { tripId: trip.tripId, expectedVersion: trip.version, deleteTrip: true }));
  assert.equal((await api.GET(req(`/api/trip?share=${shared.shareToken}`))).status, 404);
});
test('real configured verification path upgrades only matching receipt and handles cancellation truthfully', async () => {
  const cookie = cookieOf(await api.GET(req('/api/trip'))), selectionToken = await receipt(cookie);
  let trip = await (await api.POST(req('/api/trip', cookie, { add: { selectionToken }, status: 'selected' }))).json();
  const componentId = trip.components[0].componentId;
  trip = await (await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: trip.version,
    patch: { startDate: '2026-12-01', endDate: '2026-12-03', travelers: 2 } }))).json();
  trip = await (await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: trip.version, reportBooking: { componentId, reference: 'REAL-REF' } }))).json();
  let response = await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: trip.version, verifyBooking: { componentId } }));
  trip = await response.json(); assert.equal(response.status, 200); assert.equal(trip.components[0].bookingVerification.status, 'not_configured');
  assert.equal(trip.components[0].bookingProof, 'traveler_reported');
  let supplierStatus = 'confirmed', wrongScope = false;
  const unregister = load('@/lib/supplier-api-registry').registerSupplierApi({ id: 'test-verifier', categories: ['hotel'], supplierNames: ['Example Hotel'],
    search: async () => { throw Error('Search must never run in this test'); },
    verifyBooking: async request => {
      assert.deepEqual({ ...request.expectedScope }, { startDate: '2026-12-01', endDate: '2026-12-03', travelers: 2 });
      return { status: supplierStatus, reference: request.reference, supplierProductId: request.supplierProductId,
        checkedAt: new Date().toISOString(), confirmationId: 'supplier-receipt',
        bookedScope: { ...request.expectedScope, ...(wrongScope ? { endDate: '2026-12-04' } : {}) } };
    } });
  try {
    response = await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: trip.version, verifyBooking: { componentId } }));
    trip = await response.json(); assert.equal(response.status, 200);
    assert.equal(trip.components[0].status, 'confirmed'); assert.equal(trip.components[0].bookingProof, 'supplier_confirmed');
    assert.equal(trip.components[0].confirmationReference, 'REAL-REF');
    assert.equal(trip.components[0].bookingReceipt.supplierId, 'test-verifier');
    assert.equal(trip.components[0].bookingReceipt.confirmationId, 'supplier-receipt');
    assert.deepEqual(trip.components[0].bookingReceipt.bookedScope, { startDate: '2026-12-01', endDate: '2026-12-03', travelers: 2 });
    const confirmedVersion = trip.version;
    const share = await (await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: trip.version, share: {} }))).json();
    const view = JSON.stringify(await (await api.GET(req(`/api/trip?share=${share.shareToken}`))).json());
    assert.equal(view.includes('bookingReceipt'), false); assert.equal(view.includes('supplier-receipt'), false);
    wrongScope = true;
    trip = await (await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: trip.version, verifyBooking: { componentId } }))).json();
    assert.equal(trip.components[0].bookingVerification.status, 'mismatched');
    assert.notEqual(trip.components[0].status, 'confirmed'); assert.equal(trip.components[0].bookingReceipt, undefined);
    wrongScope = false;
    supplierStatus = 'cancelled';
    trip = await (await api.POST(req('/api/trip', cookie, { tripId: trip.tripId, expectedVersion: trip.version, verifyBooking: { componentId } }))).json();
    assert.equal(trip.components[0].bookingVerification.status, 'cancelled');
    assert.notEqual(trip.components[0].status, 'confirmed'); assert.notEqual(trip.components[0].bookingProof, 'supplier_confirmed');
    assert.equal(trip.components[0].confirmationReference, null);
    const history = await (await api.GET(req(`/api/trip?tripId=${trip.tripId}&versions=1`, cookie))).json();
    assert.equal(history.versions.find(v => v.version === confirmedVersion).trip.components[0].confirmationReference, 'REAL-REF');
  } finally { unregister(); }
});
test('async request contexts remain private when handlers interleave', async () => {
  const a = cookieOf(await api.GET(req('/api/trip'))), b = cookieOf(await api.GET(req('/api/trip')));
  const scopedStore = load('@/lib/store').store;
  await Promise.all([
    session.withTravelerSession(req('/api/chat', a), async () => { await new Promise(r => setTimeout(r, 5)); scopedStore.saveConversation('same', { owner: 'a' }); return Response.json({ ok: true }); }),
    session.withTravelerSession(req('/api/chat', b), async () => { scopedStore.saveConversation('same', { owner: 'b' }); await new Promise(r => setTimeout(r, 10)); assert.equal(scopedStore.getConversation('same').owner, 'b'); return Response.json({ ok: true }); }),
  ]);
  await session.withTravelerSession(req('/api/chat', a), () => { assert.equal(scopedStore.getConversation('same').owner, 'a'); return Response.json({ ok: true }); });
});
test('first Add inherits draft context; explicit new trip starts blank and deletion clears only its dialogue', async () => {
  const cookie = cookieOf(await api.GET(req('/api/trip'))), selectionToken = await receipt(cookie);
  const token = 'A'.repeat(43), scopedStore = load('@/lib/store').store;
  await session.withTravelerSession(req('/api/chat', cookie), () => {
    scopedStore.saveConversation(`dialogue:general:${token}`, { marker: 'private draft' });
    return Response.json({ ok: true });
  });
  const first = await (await api.POST(req('/api/trip', cookie, { add: { selectionToken }, status: 'selected' }))).json();
  const second = await (await api.POST(req('/api/trip', cookie, { create: draft }))).json();
  await session.withTravelerSession(req('/api/chat', cookie), () => {
    assert.equal(scopedStore.getConversation(`dialogue:${first.tripId}:${token}`).marker, 'private draft');
    assert.equal(scopedStore.getConversation(`dialogue:${second.tripId}:${token}`), null);
    scopedStore.saveConversation(`dialogue:${second.tripId}:${token}`, { marker: 'another trip' });
    return Response.json({ ok: true });
  });
  assert.equal((await api.POST(req('/api/trip', cookie, { tripId: first.tripId, expectedVersion: first.version, deleteTrip: true }))).status, 200);
  await session.withTravelerSession(req('/api/chat', cookie), () => {
    assert.equal(scopedStore.getConversation(`dialogue:${first.tripId}:${token}`), null);
    assert.equal(scopedStore.getConversation(`dialogue:${second.tripId}:${token}`).marker, 'another trip');
    assert.equal(scopedStore.getConversation(`dialogue:general:${token}`).marker, 'private draft');
    return Response.json({ ok: true });
  });
});
test('proposed sensitive preferences are not written to disk before exact-value consent', async () => {
  const cookie = cookieOf(await memory.GET(req('/api/memory')));
  await memory.POST(req('/api/memory', cookie, { expectedVersion: 0, enable: true }));
  const pending = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: 1, patch: { loyaltyPrograms: [{ program: 'Example Air', tier: 'Gold', number: 'AA12345678' }] } }))).json();
  assert.equal(pending.pendingConsent.length, 1); assert.deepEqual(pending.loyaltyPrograms, []);
  await session.withTravelerSession(req('/api/memory', cookie), () => {
    const ctx = session.requireTravelerContext();
    const saved = ctx.repository.read(ctx.scope, 'profile', 'profile');
    assert.equal(JSON.stringify(saved).includes('AA12345678'), false);
    return Response.json({ ok: true });
  });
  const item = pending.pendingConsent[0];
  const confirmed = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: pending.storageVersion, consent: { field: item.field, value: item.value, decision: 'confirm' } }))).json();
  assert.deepEqual(confirmed.loyaltyPrograms, [{ program: 'Example Air', tier: 'Gold', number: 'AA12345678' }]);
  assert.deepEqual(confirmed.pendingConsent, []);
});
test('explicit UI replacement removes one and clears all across reread and database reopen', async () => {
  const cookie = cookieOf(await memory.GET(req('/api/memory')));
  let profile = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: 0, patch: { cuisinePreferences: ['seafood', 'Italian'] } }))).json();
  profile = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: profile.storageVersion, replaceFields: true, patch: { cuisinePreferences: ['Italian'] } }))).json();
  assert.deepEqual(profile.cuisinePreferences, ['Italian']);
  const second = new TravelerRepository(process.env.BUSOLA_STATE_DB_PATH);
  const scope = second.session(cookie.split('=')[1]).scope;
  assert.deepEqual(second.read(scope, 'profile', 'profile').value.cuisinePreferences, ['Italian']);
  profile = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: profile.storageVersion, replaceFields: true, patch: { cuisinePreferences: [] } }))).json();
  assert.deepEqual(profile.cuisinePreferences, []);
  assert.deepEqual(second.read(scope, 'profile', 'profile').value.cuisinePreferences, []);
  second.close();
  assert.deepEqual((await (await memory.GET(req('/api/memory', cookie))).json()).cuisinePreferences, []);
});
test('full profile saves and explicit replacement preserve prior consent and gate only new sensitive values', async () => {
  const cookie = cookieOf(await memory.GET(req('/api/memory')));
  const member = { program: 'Example Air', tier: 'Gold', number: 'AA12345678' };
  let profile = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: 0, patch: { loyaltyPrograms: [member] } }))).json();
  const item = profile.pendingConsent[0];
  profile = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: profile.storageVersion, consent: { field: item.field, value: item.value, decision: 'confirm' } }))).json();
  profile = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: profile.storageVersion, profile: { ...profile, seatPreference: 'Window' } }))).json();
  assert.deepEqual(profile.loyaltyPrograms, [member]); assert.deepEqual(profile.pendingConsent, []);
  profile = await (await memory.POST(req('/api/memory', cookie, { expectedVersion: profile.storageVersion, replaceFields: true, patch: { loyaltyPrograms: [member, { ...member, number: 'AA87654321' }] } }))).json();
  assert.deepEqual(profile.loyaltyPrograms, [member]); assert.equal(profile.pendingConsent.length, 1);
  assert.match(profile.pendingConsent[0].value, /AA87654321/);
});
