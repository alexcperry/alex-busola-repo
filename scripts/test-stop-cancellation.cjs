const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const root = path.resolve(__dirname, '..');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://busola.invalid' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const React = require('react'), { act } = React, { createRoot } = require('react-dom/client'), ts = require('typescript');
const originalPublic = process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW, originalVoice = process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE;
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW = '1'; process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE = '1';
const baseline = process.env.STOP_TEST_BASELINE;
function compile(relative, resolve, useBaseline = true) {
  const file = path.join(root, relative), source = baseline && useBaseline && !relative.includes('contract') ? path.join(baseline, path.basename(relative)) : file;
  const output = ts.transpileModule(fs.readFileSync(source, 'utf8'), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
  const module = new Module(file); module.filename = file; module.paths = [path.join(root, 'node_modules')];
  const native = Module.createRequire(file);
  module.require = name => name==='@/lib/travel-advisor-engagement' ? native(path.join(root,'src/lib/travel-advisor-engagement.ts')) : name==='@/lib/chat-stream' ? native(path.join(root,'src/lib/chat-stream.ts')) : resolve?.(name) ?? native(name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : name);
  module._compile(output.outputText, file); return module.exports;
}
let conversation, voiceProps, panelCallbacks, hookValue, fakeVoice, adminProps, tripProps, resultProps;
const stub = props => null;
const pageResolver = name => {
  if (name === '@/lib/contract') return { SANDBOX_NOTICE: 'Offline fixture' };
  if (name === '@/components/OptionCard') return { CATEGORY_TEXT: { hotel: 'Hotel' }, optionId: option => option.result.supplierProductId };
  if (name === '@/components/ConversationPanel') return { default: props => { conversation = props; return React.createElement('div', { 'data-testid': 'conversation' }, JSON.stringify({ messages: props.messages, loading: props.loading, error: props.error })); }, __esModule: true };
  if (name === '@/components/VoiceAvatarPanel') return { default: props => { voiceProps = props; return null; }, __esModule: true };
  if (name === '@/components/AdminPanel') return { default: props => { adminProps = props; return null; }, __esModule: true };
  if (name === '@/components/TripWorkspacePanel') return { default: props => { tripProps = props; return null; }, __esModule: true };
  if (name === '@/components/TravelOptionsView') return { default: props => { resultProps = props; return null; }, __esModule: true };
  if (name.startsWith('@/components/')) return { default: stub, __esModule: true };
};
const Page = compile('src/app/page.tsx', pageResolver).default;
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW = '0';
const FullPage = compile('src/app/page.tsx', pageResolver).default;
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW = '1';
const Panel = compile('src/components/VoiceAvatarPanel.tsx', name => name === '@/hooks/useSandboxVoice' ? { useSandboxVoice: (...args) => { panelCallbacks = args; return fakeVoice; } } : undefined).default;
let tracksStopped = 0, socketsClosed = 0, rendererStopped = 0, workletDisconnected = 0, sentPackets = 0, speechRequests = 0, audioContextsClosed = 0, socketInstance;
class FakeRenderer {
 constructor(_token, video, audio) { this.videoElement = video; this.audioElement = audio; }
 on() {} async start() {} async stop() { rendererStopped++; } ClearBuffer() {} sendAudioData() { sentPackets++; }
}
const Hook = compile('src/hooks/useSandboxVoice.ts', name => name === 'simli-client' ? { SimliClient: FakeRenderer, LogLevel: { ERROR: 0 } } : undefined).useSandboxVoice;
Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => { const track = { readyState: 'live', label: 'Fixture mic', stop() { tracksStopped++; } }; return { getTracks: () => [track], getAudioTracks: () => [track] }; } }, configurable: true });
class FakeSocket {
 static OPEN = 1; readyState = 1;
 constructor() { socketInstance = this; queueMicrotask(() => this.onopen?.()); }
 send() {} close() { socketsClosed++; }
}
globalThis.WebSocket = FakeSocket;
globalThis.AudioContext = class { sampleRate = 16000; destination = {}; audioWorklet = { addModule: async () => {} }; async resume() {} async close() { audioContextsClosed++; } createMediaStreamSource() { return { connect() {} }; } createGain() { return { gain: { value: 1 }, connect() {} }; } };
globalThis.AudioWorkletNode = class { port = {}; connect() {} disconnect() { workletDisconnected++; } };
dom.window.HTMLMediaElement.prototype.play = async () => {};
// Acceptance is an explicit, separate endpoint. Exercise its real durable-turn
// factory with an isolated in-memory store; the inference fixtures below still
// control only /api/chat, so Stop is tested on both sides of acceptance.
const { createVoiceTurnJournal } = compile('src/lib/voice-turn-journal.ts', undefined, false);
let fetchImpl, publicPageMounted = true, voiceJournal, acceptVoiceFixture;
function resetVoiceAcceptance() {
 let saved;
 voiceJournal = createVoiceTurnJournal({
  persistence: { get: () => saved, set: value => { saved = structuredClone(value); }, remove: () => { saved = undefined; } },
  conversation: { resume: () => null, captureGeneration: () => 'stop-test-generation' },
  scopeKey: 'stop-test-' + crypto.randomUUID(),
 });
 acceptVoiceFixture = null;
}
globalThis.fetch = (url, init = {}) => {
  if (url === '/api/voice/turn' && init.method === 'POST') {
    const body = JSON.parse(init.body);
    return acceptVoiceFixture ? acceptVoiceFixture(body, init) : Promise.resolve().then(() => response(voiceJournal.accept(body)));
  }
  if (String(url).startsWith('/api/chat') && !init.method) return Promise.resolve(response(null));
  if (String(url).startsWith('/api/chat') && init.method === 'DELETE') return Promise.resolve(response({cleared:true}));
  if (publicPageMounted && !init.method && url === '/api/trip') return Promise.resolve(response(null));
  if (publicPageMounted && !init.method && url === '/api/memory') return Promise.resolve(response({pendingConsent:[],memoryEnabled:false}));
  return fetchImpl(url, init);
};
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const response = data => ({ ok: true, status: 200, headers:new Headers(), text: async () => JSON.stringify(data), json: async () => data });
const chatReply = reply => response({ reply, spokenReply: reply, options: [], byCategory: {}, memoryUsed: [], clarifyingQuestions: [], activeAgents: [], timing: { totalMs: 1, phases: {} }, intent: { destination: '', origin: '', travelerCount: 1, categories: [], missing: [], confidence: 0 }, dataModeSummary: { live: 0, mock: 0 }, trip: null });
async function mount(Component, props = {}) {
 if (Component === Page) publicPageMounted = true;
 if (Component === FullPage) publicPageMounted = false;
 if (Component === Page || Component === FullPage) resetVoiceAcceptance();
 const element = document.createElement('div'); document.body.appendChild(element); const renderer = createRoot(element);
 await act(async () => renderer.render(React.createElement(Component, props)));
 return async () => { await act(async () => renderer.unmount()); element.remove(); };
}
async function beginVoice(text = 'voice request', options) { let pending; await act(async () => { pending = voiceProps.onVoiceTurn(text, options).catch(error => error); }); return { pending }; }
async function beginTyped(text = 'typed request') { await act(async () => conversation.onInputChange(text)); await act(async () => conversation.onSubmit()); }
async function settle(d, value, fail = false) { await act(async () => { fail ? d.reject(value) : d.resolve(value); await Promise.resolve(); }); }
for (const failure of [false, true]) test(`voice Stop aborts request and ignores late ${failure ? 'error' : 'success'}`, async () => {
 const d = deferred(); let init;
 fetchImpl = (url, options) => { assert.equal(url, '/api/chat'); init = options; return d.promise; };
 const close = await mount(Page);
 try {
  const { pending } = await beginVoice(); assert.equal(conversation.loading, true);
  await act(async () => voiceProps.onVoiceStop());
  assert.equal(conversation.loading, false); assert.equal(conversation.error, null);
  await settle(d, failure ? Error('late backend failure') : chatReply('late reply'), failure); await pending;
  assert.equal(conversation.loading, false); assert.equal(conversation.error, null);
  assert.equal(conversation.messages.some(row => row.role === 'assistant'), false); assert.equal(init.signal?.aborted, true);
 } finally { await close(); }
});
for (const failure of [false, true]) test(`Stop before acceptance receipt prevents inference and preserves a newer typed request (${failure ? 'error' : 'success'})`, async () => {
 const accepting = deferred(), requests = [];
 const controller = new AbortController();
 fetchImpl = (url, init) => { assert.equal(url, '/api/chat'); const pending = deferred(); requests.push({ ...pending, init }); return pending.promise; };
 const close = await mount(Page); let receipt,acceptCount=0;
 acceptVoiceFixture = body => { const accepted = voiceJournal.accept(body); if (++acceptCount === 1) { receipt = accepted; return accepting.promise; } return Promise.resolve(response(accepted)); };
 try {
  const { pending } = await beginVoice('Keep my budget at ten thousand dollars.', { signal: controller.signal, turnId: crypto.randomUUID() });
  assert.equal(requests.length, 0, 'inference cannot precede durable acceptance');
  assert.equal(voiceJournal.pending().text, 'Keep my budget at ten thousand dollars.', 'accepted raw words remain saved even if their receipt is delayed');
  let callerSettled=false;pending.then(()=>{callerSettled=true;});
  // Page Stop must also cancel its own caller while acceptance is pending;
  // do not rely on resolving the acceptance or manually aborting the fixture.
  await act(async () => { voiceProps.onVoiceStop(); await Promise.resolve(); });
  assert.equal(callerSettled,true,'Stop releases the obsolete caller without waiting for acceptance HTTP');
  await beginTyped('A separate typed request');
  assert.equal(requests.length,0,'typed continuation waits for raw-word acceptance, not obsolete model work');
  await settle(accepting, failure ? Error('late acceptance response failure') : response(receipt), failure); await pending;
  assert.equal(requests.length, 1, 'late acceptance must never start the obsolete voice inference');
  const typed=requests[0],body=JSON.parse(typed.init.body);
  assert.ok(body.messages.some(row=>row.role==='user'&&row.content.includes('ten thousand dollars')&&row.content.includes('A separate typed request')),'typed continuation keeps previously accepted speech');
  assert.equal(conversation.loading, true, 'obsolete voice acceptance must not clear typed loading');
  assert.equal(conversation.error, null); assert.notEqual(typed.init.signal.aborted, true);
  await act(async () => voiceProps.onVoiceStop());
  assert.notEqual(typed.init.signal.aborted,true,'a later voice Stop cannot cancel the newer typed continuation');
  await settle(typed, chatReply('Typed answer after Stop'));
  assert.equal(conversation.messages.at(-1).content, 'Typed answer after Stop');
  assert.equal(conversation.messages.some(row => row.role === 'assistant' && /voice|obsolete|acceptance/.test(row.content)), false);
 } finally { await close(); }
});
test('voice Stop preserves an unrelated typed request; an old voice completion cannot clear its loading', async () => {
 const requests = []; fetchImpl = (_url, init) => { const d = deferred(); requests.push({ ...d, init }); return d.promise; };
 const close = await mount(Page);
 try {
  const { pending } = await beginVoice('old voice'); await act(async () => voiceProps.onVoiceStop());
  await beginTyped('fresh typed'); const typed = requests[1];
  await act(async () => voiceProps.onVoiceStop());
  assert.notEqual(typed.init.signal?.aborted, true); assert.equal(conversation.loading, true);
  await settle(requests[0], chatReply('obsolete')); await pending;
  assert.equal(conversation.loading, true); assert.equal(conversation.error, null);
  await settle(typed, chatReply('typed answer')); assert.equal(conversation.loading, false);
  assert.equal(conversation.messages.at(-1).content, 'typed answer');
 } finally { await close(); }
});
test('clear aborts pending chat and ignores a body that finishes afterward', async () => {
 const body = deferred(); let init;
 fetchImpl = async (_url, options) => { init = options; return { ok: true, headers:new Headers(), text: () => body.promise }; };
 const close = await mount(Page);
 try {
  await beginTyped(); await act(async () => conversation.onClear());
  await settle(body, JSON.stringify(await chatReply('stale body').json()));
  assert.deepEqual(conversation.messages, []); assert.equal(conversation.error, null); assert.equal(conversation.loading, false); assert.equal(init.signal?.aborted, true);
 } finally { await close(); }
});
test('page unmount aborts its pending request', async () => {
 const d = deferred(); let signal; fetchImpl = (_url, init) => { signal = init.signal; return d.promise; };
 const close = await mount(Page); const { pending } = await beginVoice(); await close();
 assert.equal(signal?.aborted, true); await settle(d, chatReply('after unmount')); await pending;
});
test('normal voice request still returns spoken reply and updates page state', async () => {
 fetchImpl = async () => chatReply('normal spoken reply'); const close = await mount(Page);
 try { const { pending } = await beginVoice(); assert.equal(await pending, 'normal spoken reply'); assert.equal(conversation.messages.at(-1).content, 'normal spoken reply'); assert.equal(conversation.loading, false); }
 finally { await close(); }
});
for (const action of ['Stop session', 'Stop the current reply']) for (const failure of [false, true]) test(`panel ${action} discards a late ${failure ? 'error' : 'reply'}`, async () => {
 const d = deferred(); let stopped = 0;
 fakeVoice = { phase: 'thinking', active: true, muted: false, micLevel: 0, avatarRef: { current: null }, framesReady: false, stop: async () => panelCallbacks[2](), cutOff: () => panelCallbacks[2](), toggleMute() {} };
 const close = await mount(Panel, { onVoiceTurn: () => d.promise, onVoiceStop: () => stopped++, greeting: 'Hello' });
 try {
  let pending; await act(async () => { pending = panelCallbacks[0]('hello'); });
  const button = [...document.querySelectorAll('button')].find(row => row.textContent === action);
  await act(async () => button.click()); assert.equal(stopped, 1);
  await settle(d, failure ? Error('late panel error') : 'late panel reply', failure);
  assert.equal(await pending, undefined); assert.doesNotMatch(document.body.textContent, /late panel (reply|error)/);
 } finally { await close(); }
});
function HookHarness({ onTurn, onStop = () => {} }) { hookValue = Hook(onTurn, () => 'Hello', onStop); return React.createElement('div', { ref: hookValue.avatarRef }); }
function configureVoiceFetch(speech) {
 speechRequests = 0; sentPackets = 0; tracksStopped = 0; socketsClosed = 0; rendererStopped = 0; workletDisconnected = 0; audioContextsClosed = 0;
 fetchImpl = async (url, init) => {
  if (url === '/api/voice/status') return response({ configured: true });
  if (url === '/api/voice/session') return response(init?.method === 'DELETE' ? {} : { session_token: 'fixture', expiresAt: Date.now() + 60000 });
  if (url === '/api/voice/transcription-token') return response({ access_token: 'fixture' });
  if (url === '/api/voice/speech') { speechRequests++; if (speech && speechRequests > 1) return speech(init); return { ok: true, body: { getReader: () => ({ read: async () => ({ done: true }) }) } }; }
  throw Error(`Forbidden fixture request: ${url}`);
 };
}
for (const failure of [false, true]) test(`cutOff keeps STT connected and a fresh turn works before old ${failure ? 'failure' : 'success'} settles`, async () => {
 configureVoiceFetch(); const old = deferred(), fresh = deferred(); let count = 0;
 const close = await mount(HookHarness, { onTurn: () => ++count === 1 ? old.promise : fresh.promise });
 try {
  await act(async () => hookValue.start()); assert.equal(hookValue.phase, 'listening');
  await act(async () => hookValue.submit('old turn')); await act(async () => hookValue.cutOff());
  assert.equal(hookValue.phase, 'listening'); assert.equal(hookValue.active, true); assert.equal(tracksStopped, 0);
  await act(async () => { socketInstance.onmessage({ data: JSON.stringify({ type: 'Results', is_final: true, speech_final: true, channel: { alternatives: [{ transcript: 'fresh turn', confidence: 0.99 }] } }) }); socketInstance.onmessage({data:JSON.stringify({type:'UtteranceEnd'})}); }); assert.equal(count, 2); assert.equal(hookValue.phase, 'thinking');
  await settle(old, failure ? Error('cancelled failure') : { text: 'cancelled answer' }, failure); assert.equal(hookValue.phase, 'thinking'); assert.equal(hookValue.error, ''); assert.equal(speechRequests, 1);
  await settle(fresh, { text: 'fresh answer' });
  await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
  assert.equal(speechRequests, 2); assert.equal(hookValue.phase, 'listening');
 } finally { await close(); }
});
test('full Stop closes media and a late pending answer never requests TTS', async () => {
 configureVoiceFetch(); const old = deferred(); const close = await mount(HookHarness, { onTurn: () => old.promise });
 try {
  await act(async () => hookValue.start()); await act(async () => hookValue.submit('pending turn')); await act(async () => hookValue.stop());
  assert.equal(hookValue.active, false); assert.equal(tracksStopped, 1); assert.equal(socketsClosed, 1); assert.equal(rendererStopped, 1); assert.equal(workletDisconnected, 1); assert.equal(audioContextsClosed, 1);
  await settle(old, { text: 'late answer' }); assert.equal(speechRequests, 1); assert.equal(hookValue.phase, 'off');
 } finally { await close(); }
});

test('native abort rejection is quiet, leaves no pending loading, and allows a fresh typed answer', async () => {
 const requests = [];
 fetchImpl = (_url, init) => { const d = deferred(); requests.push({ ...d, init }); init.signal?.addEventListener('abort', () => d.reject(new DOMException('Aborted by user', 'AbortError')), { once: true }); return d.promise; };
 const close = await mount(Page);
 try {
  const { pending } = await beginVoice(); await act(async () => voiceProps.onVoiceStop());
  // Settle the fixture even on the unfixed baseline, where no signal exists.
  if (!requests[0].init.signal) requests[0].reject(new DOMException('Aborted by user', 'AbortError'));
  await act(async () => pending);
  assert.equal(conversation.loading, false); assert.equal(conversation.error, null);
  await beginTyped('next typed turn'); await settle(requests[1], chatReply('next typed answer'));
  assert.equal(conversation.messages.at(-1).content, 'next typed answer');
 } finally { await close(); }
});
for (const lateFailure of [false, true]) test(`cancelled response body does not change results, trip, or diagnostics (${lateFailure ? 'error' : 'success'})`, async () => {
 const body = deferred(); let signal;
 const originalTrip = { tripId: 'original', components: [], events: [] };
 fetchImpl = async (url, init) => {
  if (url === '/api/chat') { signal = init.signal; return { ok: !lateFailure, status: lateFailure ? 500 : 200, headers:new Headers(), text: () => body.promise }; }
  const data = { '/api/memory': { pendingConsent: [] }, '/api/trip': originalTrip, '/api/admin': { agentsEnabled: {} }, '/api/monitor': [] };
  assert.ok(Object.hasOwn(data, url), `Unexpected fixture request: ${url}`); return response(data[url]);
 };
 const close = await mount(FullPage);
 try {
  const { pending } = await beginVoice(); await act(async () => voiceProps.onVoiceStop());
  await settle(body, JSON.stringify(lateFailure ? { error: 'late backend failure' } : { ...(await chatReply('late response').json()), trip: { tripId: 'stale', components: [], events: [] } })); await pending;
  assert.equal(conversation.error, null); assert.deepEqual(resultProps.options, []);
  assert.equal(conversation.messages.some(row => row.role === 'assistant'), false);
  assert.equal(tripProps.trip.tripId, 'original');
  await act(async () => document.querySelector('#tab-admin').click());
  assert.deepEqual(adminProps.errorLog, []); assert.equal(adminProps.health.find(row => row.name === '/api/chat').status, 'unknown'); assert.equal(signal?.aborted, true);
 } finally { await close(); }
});
test('panel ignores a cancelled parent request and unmounted pending turn', async () => {
 const aborted = deferred(), late = deferred(); let count = 0;
 fakeVoice = { phase: 'listening', active: true, avatarRef: { current: null }, stop() {}, cutOff() {}, toggleMute() {} };
 const close = await mount(Panel, { onVoiceTurn: () => ++count === 1 ? aborted.promise : late.promise, greeting: 'Hello' });
 let first, second, closed = false;
 try {
 await act(async () => { first = panelCallbacks[0]('first'); });
 await settle(aborted, new DOMException('Request cancelled.', 'AbortError'), true);
 assert.equal(await first, undefined); assert.doesNotMatch(document.body.textContent, /Request cancelled|Session:/);
 await act(async () => { second = panelCallbacks[0]('second'); }); await close(); closed = true;
 await settle(late, 'after unmount'); assert.equal(await second, undefined);
 } finally { if (!closed) await close(); }
});
test('starting and stopping the actual voice hook preserves a pending typed request', async () => {
 configureVoiceFetch(); const voiceFetch = fetchImpl, d = deferred(); let signal;
 fetchImpl = (url, init) => { if (url === '/api/chat') { signal = init.signal; return d.promise; } return voiceFetch(url, init); };
 const closePage = await mount(Page); await beginTyped();
 const closeHook = await mount(HookHarness, { onTurn: async () => undefined, onStop: () => voiceProps.onVoiceStop() });
 try {
  await act(async () => hookValue.start()); assert.notEqual(signal?.aborted, true); assert.equal(conversation.loading, true);
  await act(async () => hookValue.stop()); assert.notEqual(signal?.aborted, true); assert.equal(conversation.loading, true);
  await settle(d, chatReply('typed survived')); assert.equal(conversation.messages.at(-1).content, 'typed survived');
 } finally { await closeHook(); await closePage(); }
});
test('full Stop aborts pending speech and closes media without forwarding late PCM', async () => {
 const pcm = deferred(); let signal, readerCancelled = 0;
 configureVoiceFetch(init => { signal = init.signal; return { ok: true, body: { getReader: () => ({ read: () => pcm.promise, cancel: async () => { readerCancelled++; } }) } }; });
 const close = await mount(HookHarness, { onTurn: async () => ({ text: 'answer to speak' }) });
 try {
  await act(async () => hookValue.start()); await act(async () => hookValue.submit('hello'));
  assert.equal(hookValue.phase, 'speaking'); assert.equal(signal.aborted, false);
  await act(async () => hookValue.stop()); assert.equal(signal.aborted, true);
  assert.equal(tracksStopped, 1); assert.equal(socketsClosed, 1); assert.equal(rendererStopped, 1); assert.equal(workletDisconnected, 1); assert.equal(audioContextsClosed, 1);
  await settle(pcm, { done: false, value: new Uint8Array([1, 0, 2, 0]) });
  assert.equal(sentPackets, 0); assert.equal(readerCancelled, 1); assert.equal(hookValue.phase, 'off');
 } finally { await close(); }
});


test('unmounting the actual hook invalidates a pending turn and closes its media', async () => {
 configureVoiceFetch(); const d = deferred(); const close = await mount(HookHarness, { onTurn: () => d.promise });
 await act(async () => hookValue.start()); await act(async () => hookValue.submit('pending before unmount')); await close();
 await settle(d, { text: 'after unmount' });
 assert.equal(speechRequests, 1); assert.equal(sentPackets, 0); assert.equal(tracksStopped, 1); assert.equal(socketsClosed, 1); assert.equal(rendererStopped, 1); assert.equal(workletDisconnected, 1); assert.equal(audioContextsClosed, 1);
});

test.after(() => { dom.window.close(); if (originalPublic === undefined) delete process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW; else process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW = originalPublic; if (originalVoice === undefined) delete process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE; else process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE = originalVoice; });
