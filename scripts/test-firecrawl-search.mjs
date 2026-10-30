import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const code = ts.transpileModule(readFileSync(new URL('../src/lib/firecrawl-search.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function setup(fetch) {
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, exports: module.exports, fetch, URL, AbortController, AbortSignal, setTimeout, clearTimeout,
    require(name) {
      assert.equal(name, '@/lib/firecrawl-key');
      return { getFirecrawlKey: () => 'fictional-offline-fixture' };
    },
  });
  return module.exports.firecrawlSearch;
}
const response = payload => ({ ok: true, status: 200, json: async () => payload });

test('search validates the documented response envelope instead of claiming a successful empty search', async () => {
  for (const payload of [null, [], 'bad', {}, { success: true }, { success: true, data: { web: {} } }]) {
    const result = await setup(async () => response(payload))('hotels');
    assert.equal(result.ok, false, JSON.stringify(payload));
    assert.equal(result.code, 'parse_error');
  }
  const failed = await setup(async () => response({ success: false, error: 'Search unavailable' }))('hotels');
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'api_error');
});

test('an explicit successful empty web array remains a genuine no-results response', async () => {
  const result = await setup(async () => response({ success: true, data: { web: [] }, id: 'real-response-id', creditsUsed: 2 }))('hotels');
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 0);
  assert.equal(result.searchId, 'real-response-id');
});

test('discovery admits only ordinary HTTP(S) source links without embedded credentials', async () => {
  const urls = ['javascript:alert(1)', 'file:///tmp/private', 'data:text/html,hello', 'https://user:secret@example.com/hotel', 'https://example.com/hotel', 'http://example.org/hotel'];
  const result = await setup(async () => response({ success: true, data: { web: urls.map(url => ({ title: 'Hotel', url })) } }))('hotels');
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.results, row => row.url), urls.slice(-2));
});

test('the deadline covers response-body consumption after headers arrive', async () => {
  let signal;
  const search = setup(async (_, options) => {
    signal = options.signal;
    return { ok: true, status: 200, json: () => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }) };
  });
  let watchdog;
  try {
    const result = await Promise.race([
      search('hotels', { timeoutMs: 15 }),
      new Promise(resolve => { watchdog = setTimeout(() => resolve('deadline-not-enforced'), 150); }),
    ]);
    assert.notEqual(result, 'deadline-not-enforced');
    assert.equal(signal.aborted, true);
    assert.equal(result.ok, false);
    assert.match(result.message, /timed out|cancelled/);
  } finally { clearTimeout(watchdog); }
});
