import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';

// Compile the actual TS modules into a disposable directory. No server,
// credentials, supplier APIs or model requests are involved in these tests.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = mkdtempSync(path.join(tmpdir(), 'busola-demo-flow-'));
symlinkSync(path.join(root, 'node_modules'), path.join(compiled, 'node_modules'), 'dir');
after(() => rmSync(compiled, { recursive: true, force: true }));
for (const dir of ['lib', 'components', 'hooks']) {
  for (const name of readdirSync(path.join(root, 'src', dir), { recursive: true })) {
    if (!/\.(ts|tsx|mjs)$/.test(name)) continue;
    const source = path.join(root, 'src', dir, name);
    const target = path.join(compiled, dir, name.replace(/\.tsx?$/, '.js'));
    mkdirSync(path.dirname(target), { recursive: true });
    if (name.endsWith('.mjs')) { copyFileSync(source, target); continue; }
    const rewritten = readFileSync(source, 'utf8').replace(/(['"])@\/([^'"]+)\1/g, (_, quote, alias) =>
      JSON.stringify(path.join(compiled, alias)));
    const result = ts.transpileModule(rewritten, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      fileName: source,
    });
    writeFileSync(target, result.outputText);
  }
}
const require = createRequire(import.meta.url);
const { orchestrate } = require(path.join(compiled, 'lib/orchestrator.js'));
const { demoTravelerProfile } = require(path.join(compiled, 'lib/traveler-memory.js'));
const { parseIntent, parseIntentFromMessages, detectPlaces } = require(path.join(compiled, 'lib/intent.js'));
const { generateClarifyingQuestions } = require(path.join(compiled, 'lib/explain.js'));
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const CompareDrawer = require(path.join(compiled, 'components/CompareDrawer.js')).default;
const { ScoreBreakdown } = require(path.join(compiled, 'components/OptionCard.js'));
const VoiceAvatarPanel = require(path.join(compiled, 'components/VoiceAvatarPanel.js')).default;
const ExecutiveDecisionView = require(path.join(compiled, 'components/ExecutiveDecisionView.js')).default;
const ask = text => orchestrate([{ role: 'user', content: text }], demoTravelerProfile(), {});

// Read the shipped starter literals rather than duplicating their wording.
const starters = readFileSync(path.join(root, 'src/app/page.tsx'), 'utf8')
  .match(/const STARTERS = \[([\s\S]*?)\];/)[1]
  .match(/'([^']+)'/g).map(value => value.slice(1, -1));

test('every shipped starter produces mock ranked options without a clarification dead end', async () => {
  for (const prompt of starters) {
    const response = await ask(prompt);
    assert.ok(response.options.length >= 3, `${prompt}: ${JSON.stringify(response.intent.missing)}`);
    assert.equal(response.dataModeSummary.live, 0);
    assert.equal(response.clarifyingQuestions.length, 0, `${prompt}: ${response.clarifyingQuestions.join(' ')}`);
  }
});

test('category recommendation and package price use the same ranked option as the main list', async () => {
  for (const prompt of [starters[0], 'Find hotels and activities in Lisbon for two people in May']) {
    const response = await ask(prompt);
    for (const [category, options] of Object.entries(response.byCategory)) {
      const expected = response.options.filter(option => option.result.category === category);
      assert.deepEqual(options, expected);
      assert.equal(options[0].result.priceAmount, expected[0].result.priceAmount);
    }
  }
});

test('missing travel category produces an actionable clarifying question', () => {
  const intent = parseIntent('Four nights in Lisbon in May for two');
  assert.ok(intent.missing.includes('categories'));
  assert.match(generateClarifyingQuestions(intent).join(' '), /hotel, flight, transfer/);
});

test('comparison refuses a cheapest-price claim across currencies, categories and price units', async () => {
  const response = await ask(starters[0]);
  const render = options => renderToStaticMarkup(React.createElement(CompareDrawer, {
    open: true, options, onClose() {}, onClear() {}, onRemove() {}, onAddToTrip() {}, onHandoff() {},
  }));
  const pair = response.options.slice(0, 2);
  assert.match(render(pair), /Cheapest of the compared options/);
  for (const change of [{ currency: 'EUR' }, { category: 'flight' }, { priceBasis: 'per traveler' }]) {
    const mixed = [pair[0], { ...pair[1], result: { ...pair[1].result, ...change } }];
    const html = render(mixed);
    assert.match(html, /no cheapest option is calculated/);
    assert.doesNotMatch(html, /Costs .* more than the baseline/);
  }
});

test('public preview retains its poster unless public voice is explicitly enabled', () => {
  const page = readFileSync(path.join(root, 'src/app/page.tsx'), 'utf8');
  const publicBlock = page.slice(page.indexOf('<div className="bu-stack">'), page.indexOf('<section className="bu-card" aria-label="Sandbox limits">'));
  assert.match(publicBlock, /PUBLIC_PREVIEW && !PUBLIC_VOICE \? \(/);
  assert.match(publicBlock, /Voice and avatar preview/);
  assert.match(publicBlock, /Local preview only/);
  assert.match(publicBlock, /Typed conversation is available here/);
  assert.match(page, /const PUBLIC_VOICE = process\.env\.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE === '1'/);
  assert.match(publicBlock, /VoiceAvatarPanel/);
});

test('public comparison omits unavailable trip and supplier handoff actions', async () => {
  const response = await ask(starters[0]);
  const html = renderToStaticMarkup(React.createElement(CompareDrawer, {
    open: true, options: response.options.slice(0, 2), onClose() {}, onClear() {}, onRemove() {},
  }));
  assert.doesNotMatch(html, /<button[^>]*>\s*(Add to trip|Continue to supplier|Request to book|Request a quote)/);
  assert.match(html, /Remove from comparison/);
  const page = readFileSync(path.join(root, 'src/app/page.tsx'), 'utf8');
  const drawerProps = page.slice(page.indexOf('<CompareDrawer'));
  assert.match(drawerProps, /onAddToTrip=\{PUBLIC_PREVIEW \? undefined/);
  assert.match(drawerProps, /onHandoff=\{PUBLIC_PREVIEW \? undefined/);
});

test('weighted score is displayed on its native zero-to-one-hundred scale', async () => {
  const response = await ask(starters[0]);
  const option = { ...response.options[0], total: 39.74 };
  const breakdown = renderToStaticMarkup(React.createElement(ScoreBreakdown, { option }));
  assert.match(breakdown, /Weighted total 40 of 100/);
  const drawer = renderToStaticMarkup(React.createElement(CompareDrawer, {
    open: true, options: [option], onClose() {}, onClear() {}, onRemove() {},
  }));
  assert.match(drawer, /40<!-- --> of 100|40 of 100/);
  assert.doesNotMatch(drawer + breakdown, /3974/);
});

test('avatar media container has no React-owned children and poster remains a sibling', () => {
  const html = renderToStaticMarkup(React.createElement(VoiceAvatarPanel, {
    onVoiceTurn: async () => 'Test reply', greeting: 'Test greeting',
  }));
  assert.match(html, /<div class="bu-avatar-stage"><\/div><div class="bu-avatar-poster-layer"><img/);
  assert.match(html, /alt="Busola travel concierge"/);
});

const renderExecutive = options => renderToStaticMarkup(React.createElement(ExecutiveDecisionView, {
  options, byCategory: {}, memoryUsed: [], compareIds: [], loading: false,
  onToggleCompare() {}, onOpenCompare() {},
}));

test('executive alternatives stay in the recommended category without dropping other inventory', async () => {
  const { options } = await ask(starters[0]);
  const lead = options[0];
  const otherCategory = { ...options[1], result: { ...options[1].result, category: 'activity', title: 'Lisbon private city tour' } };
  const ranked = [lead, otherCategory, ...options.slice(2)];
  const html = renderExecutive(ranked);
  const alternatives = [...html.matchAll(/<article[^>]+aria-label="Alternative \d+"[\s\S]*?<\/article>/g)].map(match => match[0]);
  assert.equal(alternatives.length, 2);
  assert.ok(alternatives.every(fragment => !fragment.includes('Lisbon private city tour')));
  const remaining = html.slice(html.indexOf('aria-label="Remaining options"'));
  assert.match(remaining, /Lisbon private city tour/);
  for (const option of ranked) {
    // Each supplied option is present exactly once as a recommendation/card heading.
    assert.equal(html.split(`>${option.result.title}</h`).length - 1, 1, option.result.title);
  }
  const onlyOtherCategory = renderExecutive([lead, otherCategory]);
  assert.doesNotMatch(onlyOtherCategory, /aria-label="Alternative 1"/);
  assert.match(onlyOtherCategory, /No other hotel options were returned/);
  assert.match(onlyOtherCategory, /Lisbon private city tour/);
});

test('executive tradeoffs never subtract unlike currencies or quote units', async () => {
  const { options } = await ask(starters[0]);
  assert.match(renderExecutive(options.slice(0, 2)), /(?:Costs|Saves) .* against the recommendation/);
  for (const change of [{ currency: 'EUR' }, { priceBasis: 'per traveler' }]) {
    const pair = [options[0], { ...options[1], result: { ...options[1].result, ...change } }];
    const html = renderExecutive(pair);
    assert.doesNotMatch(html, /(?:Costs|Saves) .* against the recommendation/);
    assert.match(html, /Prices use different currencies or quote units/);
  }
});

test('spoken follow-up respects the text reply stored in actual conversation history', async () => {
  const first = await ask(starters[0]);
  const history = [
    { role: 'user', content: starters[0] },
    { role: 'assistant', content: first.reply },
  ];
  const hint = /refine these by changing the dates, budget, or destination/;
  assert.match(first.spokenReply, hint);
  assert.match(first.reply, hint);
  assert.doesNotMatch(first.reply + first.spokenReply, /lowest cost, best location, or easiest cancellation/);
  for (const content of ['Make it five nights', 'Actually six nights', 'Paris instead']) {
    history.push({ role: 'user', content });
    const response = await orchestrate(history, demoTravelerProfile(), {});
    assert.doesNotMatch(response.spokenReply, hint);
    assert.doesNotMatch(response.reply, hint);
    history.push({ role: 'assistant', content: response.reply });
  }
});

test('conversational refinements preserve the current city and apply the newest duration', () => {
  const settings = { now: new Date('2026-10-25T12:00:00Z') };
  const messages = [{ role: 'user', content: starters[0] }];
  const original = parseIntentFromMessages(messages, settings);
  for (const [content, destination, nights] of [
    ['Make it five nights', 'Lisbon', 5],
    ['Actually six nights', 'Lisbon', 6],
    ['Paris instead', 'Paris', 6],
    ['Keep it under $2000', 'Paris', 6],
    ['Seven nights please', 'Paris', 7],
  ]) {
    messages.push({ role: 'user', content });
    const intent = parseIntentFromMessages(messages, settings);
    assert.equal(intent.destination, destination, content);
    assert.equal(intent.startDate, original.startDate, content);
    assert.equal((Date.parse(intent.endDate) - Date.parse(intent.startDate)) / 86400000, nights, content);
    assert.deepEqual(intent.categories, ['hotel'], content);
  }
});

test('place extraction rejects conversational verbs while retaining explicit and bare place replies', () => {
  for (const text of ['Make it five nights', 'Actually six nights', 'Keep it under $2000', 'Could you make it cheaper', 'Yes', 'Thanks']) {
    assert.equal(detectPlaces(text).destination, '', text);
  }
  for (const [text, destination] of [['Lisbon', 'Lisbon'], ['Dingle', 'Dingle'], ['A hotel in Dingle', 'Dingle'], ['Seven night Mediterranean cruise', 'Mediterranean']]) {
    assert.equal(detectPlaces(text).destination, destination, text);
  }
  assert.deepEqual(detectPlaces('Dingle to London'), { origin: 'Dingle', destination: 'London' });
  assert.deepEqual(detectPlaces('Change to Paris'), { origin: '', destination: 'Paris' });
});
