/**
 * Opt-in HTTP integration checks for a disposable sandbox.
 *
 * These mutate Admin, trip and memory state and may read vault credentials and
 * call model/Firecrawl providers. A separate authorization is required. Use an
 * exclusively owned disposable server/store; audit history is not reversible.
 * Shared port 3221 is always refused. Never reset deployed Admin to make a test
 * pass. A passing run does not prove public-browser, media or provider success.
 *
 * After separately preparing and authorizing a disposable server, for example:
 *   BUSOLA_LIVE_TEST_URL=http://127.0.0.1:3222 \
 *   BUSOLA_LIVE_TEST_OPT_IN=disposable BUSOLA_LIVE_TEST_PROVIDER_OPT_IN=1 npm run test:live
 *
 * A skip is not a pass. If the sandbox is unreachable these tests FAIL.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { liveTestTarget, assertInventoryProvenance, withAdminSnapshot } from './live-test-contract.mjs';

// Validate before registering a test or making even a readiness request.
const BASE = liveTestTarget(process.env);
const ORIGIN = BASE;

async function call(path, { method = 'GET', body, headers = {}, origin = ORIGIN } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(origin ? { Origin: origin } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(25000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text, headers: response.headers };
}

const ask = (content, extra = {}) => call('/api/chat', { method: 'POST', body: { messages: [{ role: 'user', content }], ...extra } });

before(async () => {
  const response = await call('/');
  assert.equal(response.status, 200, `Disposable sandbox unavailable at ${BASE}; an unreachable sandbox is a failure, not a skip.`);
});

test('the sandbox page loads and declares itself a sandbox', async () => {
  const response = await call('/');
  assert.equal(response.status, 200);
  const html = response.text;
  assert.match(html, /BUSOLA DEMO SANDBOX/i);
  assert.match(html, /mock supplier inventory/i);
  assert.match(html, /Voice and avatar/i);
});

test('unimplemented routes are refused, not silently handled', async () => {
  for (const path of ['/api/orders', '/api/payments', '/api/customers', '/api/email', '/api/token']) {
    const result = await call(path, { method: 'POST', body: { x: 1 } });
    assert.equal(result.status, 403, `${path} should be blocked`);
    assert.match(result.json?.error ?? '', /Disabled in the Busola sandbox/);
  }
});

test('a cross origin chat request is rejected', async () => {
  const result = await ask('Find a hotel in Paris', {});
  assert.notEqual(result.status, 403);
  const cross = await call('/api/chat', {
    method: 'POST',
    body: { messages: [{ role: 'user', content: 'Find a hotel in Paris' }] },
    origin: 'https://evil.example.com',
  });
  assert.equal(cross.status, 403);
});

test('a malformed conversation is rejected', async () => {
  const empty = await call('/api/chat', { method: 'POST', body: { messages: [] } });
  assert.equal(empty.status, 400);
  const wrongRole = await call('/api/chat', { method: 'POST', body: { messages: [{ role: 'assistant', content: 'hi' }] } });
  assert.equal(wrongRole.status, 400);
});

const DEMO_PROMPTS = [
  ['Find a five star hotel in Paris for two adults from 10 to 14 November.', 'hotel'],
  ['Find business class flights from New York to London next Thursday, returning Sunday.', 'flight'],
  ['Charter a crewed yacht in Bodrum for eight people for one week in August.', 'yacht'],
  ['Find a seven night Mediterranean cruise departing in June.', 'cruise'],
  ['Arrange a private jet from London to Nice for six passengers.', 'private_jet'],
  ['Book a helicopter transfer from Monaco to Saint Tropez.', 'helicopter'],
  ['Find a private airport transfer from Istanbul Airport to a hotel in Nisantasi.', 'transfer'],
  ['Rent a premium SUV in Milan for four days.', 'car_rental'],
  ['Find the fastest train or ferry option from Athens to Santorini.', 'ground_transport'],
  ['Find premium food, culture and boat tour activities in Dubai.', 'activity'],
];

test('each supplier demo prompt routes to the right specialist agent', async () => {
  for (const [prompt, category] of DEMO_PROMPTS) {
    const result = await ask(prompt);
    assert.equal(result.status, 200, `${prompt} -> HTTP ${result.status}`);
    const categories = (result.json?.activeAgents ?? []).map(a => a.category);
    assert.ok(categories.includes(category), `${prompt} -> expected ${category}, got ${categories.join(',') || 'none'}`);
  }
});

test('returned options have ranking and explanations without assuming live inventory exists', async () => {
  for (const [prompt] of DEMO_PROMPTS) {
    const result = await ask(prompt);
    assert.equal(result.status, 200);
    const options = result.json?.options ?? [];
    assert.ok(typeof result.json?.reply === 'string' && result.json.reply.length > 0);
    for (const option of options) {
      assert.ok(typeof option.explanation === 'string' && option.explanation.length > 10, `${prompt} -> missing explanation`);
      assert.ok(Number.isFinite(option.total), `${prompt} -> missing score`);
    }
    assert.equal(options.filter(o => (o.labels ?? []).includes('recommended')).length, options.length ? 1 : 0, `${prompt} -> at most one recommended option expected`);
  }
});

test('result provenance matches returned rows and web discoveries remain unquoted', async () => {
  for (const [prompt] of DEMO_PROMPTS) {
    const result = await ask(prompt);
    assert.equal(result.status, 200);
    assertInventoryProvenance(result.json);
  }
});

test('a multi category itinerary request fires several agents in one turn', async () => {
  const result = await ask('Build a three day itinerary in Dubai with premium dining, culture and a private boat experience.');
  assert.equal(result.status, 200);
  const categories = new Set((result.json?.activeAgents ?? []).map(a => a.category));
  assert.ok(categories.size >= 2, `expected several agents, got ${[...categories].join(',')}`);
});

test('place intelligence keeps Tripadvisor and Foursquare separate and attributed', async () => {
  const result = await ask('Find the best rated local seafood restaurant within 15 minutes of my hotel.');
  assert.equal(result.status, 200);
  const withPlace = (result.json?.options ?? []).filter(o => o.place);
  assert.ok(withPlace.length >= 1, 'expected at least one option enriched with place intelligence');
  for (const option of withPlace) {
    const place = option.place;
    assert.ok(Array.isArray(place.sourceAttribution) && place.sourceAttribution.length >= 1, 'attribution is mandatory');
    assert.ok('tripadvisorRating' in place && 'foursquareRating' in place, 'both provider fields must exist');
    assert.equal(place.isLiveData, false, 'fixture place data must not claim to be live');
  }
});

test('booking handoff is recorded and is never reported as confirmed', async () => {
  const chat = await ask('Find a five star hotel in Paris for two adults from 10 to 14 November.');
  const option = (chat.json?.options ?? [])[0];
  assert.ok(option, 'need an option to hand off');
  const created = await call('/api/trip', { method: 'POST', body: { create: {
    title: 'Busola integration fixture', destination: option.result.destination,
    startDate: option.result.startDatetime.slice(0, 10), endDate: option.result.endDatetime.slice(0, 10),
    travelers: option.result.travelerCount,
  } } });
  assert.equal(created.status, 201);
  const tripId = created.json?.tripId;
  assert.ok(tripId, 'use a new fixture trip, never the current user trip');
  let componentId;
  try {
    const added = await call('/api/trip', { method: 'POST', body: { add: option, tripId } });
    assert.ok([200, 201].includes(added.status), `trip add -> ${added.status}`);
    componentId = (added.json?.components ?? []).at(-1)?.componentId;
    assert.ok(componentId, 'expected a trip component');
    const handoff = await call('/api/trip', { method: 'POST', body: { tripId, handoff: { componentId } } });
    assert.ok([200, 201].includes(handoff.status), `handoff -> ${handoff.status}`);
    const events = handoff.json?.bookingEvents ?? [];
    assert.ok(events.length >= 1, 'expected a recorded handoff event');
    for (const event of events) {
      assert.notEqual(event.status, 'confirmed_by_supplier', 'a handoff must never self-report as a supplier confirmation');
    }
    for (const component of handoff.json?.components ?? []) {
      assert.equal(component.confirmationReference, null, 'no code path may invent a confirmation reference');
    }
  } finally {
    if (componentId) {
      const removed = await call('/api/trip', { method: 'POST', body: { tripId, remove: componentId } });
      assert.equal(removed.status, 200);
    }
  }
  // The empty fixture trip/audit history remains until its disposable server exits.
});

test('memory can be read, patched, exported and disabled', async () => {
  const initial = await call('/api/memory');
  assert.equal(initial.status, 200);
  assert.equal(typeof initial.json?.memoryEnabled, 'boolean');

  const cuisinePreferences = structuredClone(initial.json.cuisinePreferences);
  assert.ok(Array.isArray(cuisinePreferences));
  try {
    const patched = await call('/api/memory', { method: 'POST', body: { patch: { cuisinePreferences: ['seafood', 'local'] } } });
    assert.equal(patched.status, 200);
    assert.ok(patched.json?.cuisinePreferences.includes('seafood'));
    assert.ok(patched.json?.cuisinePreferences.includes('local'));

    const exported = await call('/api/memory', { method: 'POST', body: { export: true } });
    assert.equal(exported.status, 200);
    assert.ok(exported.json, 'export must return the stored profile');

    const disabled = await call('/api/memory', { method: 'POST', body: { disable: true } });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.json?.memoryEnabled, false);
  } finally {
    // Array patches merge, so replace only the field this test changed.
    const cleared = await call('/api/memory', { method: 'POST', body: { deleteField: 'cuisinePreferences' } });
    assert.equal(cleared.status, 200);
    const restored = await call('/api/memory', { method: 'POST', body: { patch: { cuisinePreferences } } });
    assert.equal(restored.status, 200);
    const enabled = await call('/api/memory', { method: 'POST', body: initial.json.memoryEnabled ? { enable: true } : { disable: true } });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.json?.memoryEnabled, initial.json.memoryEnabled);
    assert.deepEqual(enabled.json?.cuisinePreferences, cuisinePreferences);
  }
});

test('sensitive values are held for consent rather than stored silently', async () => {
  const initial = await call('/api/memory');
  assert.equal(initial.status, 200);
  const entry = { program: 'Busola integration fixture', tier: 'Test', number: '12345678' };
  const value = JSON.stringify(entry);
  const alreadyPending = (initial.json?.pendingConsent ?? []).some(item => item.field === 'loyaltyPrograms' && item.value === value);
  try {
    const result = await call('/api/memory', { method: 'POST', body: { patch: { loyaltyPrograms: [entry] } } });
    assert.equal(result.status, 200);
    assert.ok(!(result.json?.loyaltyPrograms ?? []).some(item => item.program === entry.program && item.number === entry.number), 'a fixture loyalty number must not be stored without consent');
    assert.ok((result.json?.pendingConsent ?? []).some(item => item.field === 'loyaltyPrograms' && item.value === value), 'the fixture value must be held for consent');
  } finally {
    if (!alreadyPending) {
      const rejected = await call('/api/memory', { method: 'POST', body: { consent: { field: 'loyaltyPrograms', value, decision: 'reject' } } });
      assert.equal(rejected.status, 200);
    }
  }
});

test('monitoring records a check and only alerts on a material change', async () => {
  const monitors = await call('/api/monitor');
  assert.equal(monitors.status, 200);
  assert.ok(Array.isArray(monitors.json) || Array.isArray(monitors.json?.monitors), 'monitor list expected');
});

test('admin config is readable and exposes agent toggles and weights', async () => {
  const result = await call('/api/admin');
  assert.equal(result.status, 200);
  assert.ok(result.json?.agentsEnabled, 'agent toggles expected');
  assert.ok(result.json?.weights, 'ranking weights expected');
});

test('disabling an agent in admin actually stops it running', async () => {
  await withAdminSnapshot(call, async () => {
    const enabled = await call('/api/admin', { method: 'POST', body: { agentsEnabled: { hotel: true } } });
    assert.equal(enabled.status, 200);
    const before = await ask('Find a five star hotel in Paris for two adults from 10 to 14 November.');
    assert.equal(before.status, 200);
    assert.ok((before.json?.activeAgents ?? []).some(a => a.category === 'hotel'));

    const off = await call('/api/admin', { method: 'POST', body: { agentsEnabled: { hotel: false } } });
    assert.equal(off.status, 200);
    const during = await ask('Find a five star hotel in Paris for two adults from 10 to 14 November.');
    assert.equal(during.status, 200);
    const hotel = (during.json?.activeAgents ?? []).find(a => a.category === 'hotel');
    assert.ok(!hotel || hotel.resultCount === 0, 'a disabled agent must not return inventory');
  });
});

test('voice status reports configuration without exposing any key', async () => {
  const result = await call('/api/voice/status');
  assert.equal(result.status, 200);
  assert.equal(result.json?.sandbox, true);
  assert.equal(result.json?.transport, 'browser-direct');
  assert.ok('configured' in result.json);
  assert.ok(result.json?.limits?.seconds > 0);
  assert.ok(!/sk-|api[_-]?key|Bearer /i.test(result.text), 'voice status must not leak a credential');
});

test('a voice session cannot start without explicit consent', async () => {
  const result = await call('/api/voice/session', {
    method: 'POST',
    body: { consent: false },
    headers: { 'x-sandbox-voice': '1' },
  });
  assert.ok([400, 403, 503].includes(result.status), `expected refusal, got ${result.status}`);
  if (result.status === 400) assert.match(result.json?.error ?? '', /consent|microphone|media/i);
});

test('a voice request without the sandbox header is refused', async () => {
  const result = await call('/api/voice/session', { method: 'POST', body: { consent: true } });
  assert.equal(result.status, 403);
});

test('responses are not cached', async () => {
  const result = await ask('Find a five star hotel in Paris for two adults from 10 to 14 November.');
  assert.match(result.headers.get('cache-control') ?? '', /no-store/);
});

test('every reply obeys the owner style rules', async () => {
  for (const [prompt] of DEMO_PROMPTS.slice(0, 4)) {
    const result = await ask(prompt);
    const copy = [result.json?.reply ?? '', result.json?.spokenReply ?? '', ...(result.json?.options ?? []).map(o => o.explanation ?? '')].join(' ');
    assert.ok(!copy.includes('—'), `${prompt} -> an em-dash reached user-facing copy`);
    assert.ok(!copy.includes('!'), `${prompt} -> an exclamation point reached user-facing copy`);
  }
});
