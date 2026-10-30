import assert from 'node:assert/strict';

// These switches acknowledge an already-authorized run; they do not grant
// permission to read credentials, call providers, or change application state.
export function liveTestTarget(env) {
  if (env.BUSOLA_LIVE_TEST_OPT_IN !== 'disposable' || env.BUSOLA_LIVE_TEST_PROVIDER_OPT_IN !== '1') {
    throw Error('Live tests mutate state and can read credentials/call providers. Use a separately authorized disposable server, BUSOLA_LIVE_TEST_OPT_IN=disposable and BUSOLA_LIVE_TEST_PROVIDER_OPT_IN=1.');
  }
  const input = env.BUSOLA_LIVE_TEST_URL;
  if (typeof input !== 'string' || !/^http:\/\/127\.0\.0\.1:(322\d|323\d)\/?$/.test(input)) {
    throw Error('Set BUSOLA_LIVE_TEST_URL to the explicit disposable loopback server origin on a Busola port; there is no default target.');
  }
  const url = new URL(input);
  if (url.port === '3221') throw Error('Live tests refuse shared Busola port 3221. Use a disposable server with its own store.');
  return url.origin;
}

export function assertInventoryProvenance(body) {
  assert.ok(Array.isArray(body?.options), 'chat options must be an array');
  let live = 0;
  for (const option of body.options) {
    const row = option.result;
    assert.equal(typeof row?.isLiveData, 'boolean', 'each row declares provenance');
    if (row.isLiveData) live++;
    if (row.detail?.discoveryOnly === true) {
      assert.equal(row.isLiveData, true);
      assert.equal(row.priceBasis, 'on request');
      assert.equal(row.availabilityStatus, 'on_request');
      const url = new URL(row.detail.sourceUrl);
      assert.ok(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password);
      assert.ok(Number.isFinite(Date.parse(row.sourceTimestamp)), 'discovery has a source timestamp');
    }
  }
  assert.equal(body.dataModeSummary?.live, live);
  assert.equal(body.dataModeSummary?.mock, body.options.length - live);
}

// Restore the captured configuration, including approved supplier modes, even
// when the mutation/assertion fails. Never reset the server to defaults.
export async function withAdminSnapshot(call, exercise) {
  const before = await call('/api/admin');
  assert.equal(before.status, 200, 'capture Admin configuration before any mutation');
  assert.ok(before.json?.agentsEnabled && before.json?.supplierMode, 'Admin snapshot is complete');
  const snapshot = structuredClone(before.json);
  let primaryError;
  try {
    return await exercise(structuredClone(snapshot));
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      const restored = await call('/api/admin', { method: 'POST', body: snapshot });
      assert.equal(restored.status, 200, 'restore captured Admin configuration');
      const verified = await call('/api/admin');
      assert.equal(verified.status, 200);
      assert.deepEqual(verified.json, snapshot, 'Admin configuration must match its captured state');
    } catch (cleanupError) {
      if (primaryError) throw new AggregateError([primaryError, cleanupError], 'Live test and Admin cleanup both failed.');
      throw cleanupError;
    }
  }
}
