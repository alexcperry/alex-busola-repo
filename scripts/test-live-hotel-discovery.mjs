import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createHash, webcrypto } from 'node:crypto';
import ts from 'typescript';
import { isIP } from 'node:net';

// Actual modules, with only discovery data injected. Runtime disk/network access
// is forbidden, so the Firecrawl vault reader and providers cannot be reached.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function setup(initialRows) {
  let rows = initialRows;
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: file,
    }).outputText;
    const require = name => {
      if (name === '@/lib/firecrawl-search') return { firecrawlSearch: async () => ({ ok: true, results: rows, searchId: 'offline-fixture', creditsUsed: 0 }) };
      if (name === 'node:crypto') return { createHash };
      if (name === 'node:net') return { isIP };
      if (name === '@/lib/firecrawl-key') return { getFirecrawlKey() { throw Error('Credentials forbidden'); } };
      assert.ok(name.startsWith('@/') || name.startsWith('.'), `Runtime dependency forbidden: ${name}`);
      let target = name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : path.resolve(path.dirname(file), name);
      if (!path.extname(target)) target = ['.ts', '.tsx', '/index.ts'].map(suffix => target + suffix).find(candidate => fs.existsSync(candidate));
      assert.ok(target, `Unresolved ${name}`);
      return load(target);
    };
    vm.runInNewContext('(function(require,module,exports){' + code + '\n})', {
      AbortController, AbortSignal, performance, Date, Math, Intl, URL, setTimeout, clearTimeout,
      crypto: webcrypto, fetch() { throw Error('Network forbidden'); },
    }, { filename: file })(require, module, module.exports);
    return module.exports;
  }
  const { orchestrate } = load(path.join(root, 'src/lib/orchestrator.ts'));
  const { demoTravelerProfile } = load(path.join(root, 'src/lib/traveler-memory.ts'));
  return {
    setRows(value) { rows = value; },
    run: (text = 'Find a hotel in Lisbon from 2027-05-10 to 2027-05-13 for two people') => orchestrate(
      [{ role: 'user', content: text }], demoTravelerProfile(),
      { supplierMode: { 'Busola Hotel Mock': 'live' }, placeIntelligenceEnabled: { tripadvisor: true, foursquare: true } },
    ),
  };
}
const row = (url, title = 'Example hotel') => ({ title, url, description: 'A web discovery result; no verified rates or amenities.' });

test('live discovery replies never turn unknown prices into zero quotes', async () => {
  const response = await setup([row('https://hotel.example/lisbon'), row('https://other.example/lisbon')]).run();
  assert.equal(response.options.length, 2);
  assert.match(response.reply, /price on request/i);
  assert.doesNotMatch(response.reply, /USD 0|quoted at.*0|Top quote:.*0/);
  for (const option of response.options) {
    assert.equal(option.result.priceBasis, 'on request');
    assert.equal(option.result.availabilityStatus, 'on_request');
    assert.equal(option.result.rating, null);
  }
});

test('live hotel discoveries do not inherit mock place ratings, addresses or amenities', async () => {
  const response = await setup([row('https://hotel.example/lisbon')]).run();
  assert.equal(response.options[0].place, null);
  assert.equal(response.dataModeSummary.live, 1);
  assert.equal(response.dataModeSummary.mock, 0);
});

test('supplier attribution uses the URL hostname, never text in a path or query', async () => {
  const response = await setup([
    row('https://news.example/article?source=booking.com'),
    row('https://booking.com.evil.example/hotel'),
    row('https://www.booking.com/hotel/example'),
    row('https://www.expedia.com/hotel/example'),
  ]).run();
  const suppliers = Object.fromEntries(response.options.map(o => [o.result.bookingUrl, o.result.supplierName]));
  assert.equal(suppliers['https://news.example/article?source=booking.com'], 'Web search');
  assert.equal(suppliers['https://booking.com.evil.example/hotel'], 'Web search');
  assert.equal(suppliers['https://www.booking.com/hotel/example'], 'Booking.com');
  assert.equal(suppliers['https://www.expedia.com/hotel/example'], 'Expedia');
});

test('discovery identity follows the source and trip, not its current result position', async () => {
  const a = row('https://a.example/hotel');
  const b = row('https://b.example/hotel');
  const fixture = setup([a, b]);
  const first = await fixture.run();
  const idFor = (response, url) => response.options.find(o => o.result.bookingUrl === url).result.supplierProductId;
  fixture.setRows([b, a]);
  const reversed = await fixture.run();
  assert.equal(idFor(first, a.url), idFor(reversed, a.url));
  assert.notEqual(idFor(first, a.url), idFor(first, b.url));
  fixture.setRows([row('https://new.example/hotel')]);
  assert.notEqual((await fixture.run()).options[0].result.supplierProductId, idFor(first, a.url));
  fixture.setRows([a]);
  const changedDates = await fixture.run('Find a hotel in Lisbon from 2027-06-10 to 2027-06-13 for two people');
  assert.notEqual(idFor(changedDates, a.url), idFor(first, a.url));
});

test('discovery pages are not presented as verified hotel or traveler matches', async () => {
  const response = await setup([row('https://news.example/article', 'Article about hotels')]).run();
  assert.match(response.options[0].explanation, /web.search result|source page/i);
  assert.doesNotMatch(response.options[0].explanation, /strong match|with 2 travelers/i);
  assert.doesNotMatch(response.reply, /Best overall fit/i);
  assert.doesNotMatch(response.spokenReply, /My top pick|strong alternative/i);
  assert.match(response.spokenReply, /web page/i);
});
