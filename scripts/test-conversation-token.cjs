const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://busola.invalid' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
for (const method of ['getItem', 'setItem', 'removeItem']) dom.window.Storage.prototype[method] = () => { throw Error('Conversation tokens must stay in memory'); };
const React = require('react'), { act } = React, { createRoot } = require('react-dom/client'), ts = require('typescript');
const root = path.resolve(__dirname, '..');
const saved = { preview: process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW, voice: process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE };
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW = '1';
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE = '1';
let conversation, voice, requests, acceptedServer, serverTokens, journalState, voiceJournal;
const file = path.join(root, 'src/app/page.tsx');
// An explicit frozen preimage can run the identical regression suite without changing source.
const source = fs.readFileSync(process.env.CONVERSATION_TOKEN_SOURCE || file, 'utf8');
const output = ts.transpileModule(source, { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
const compiled = new Module(file); compiled.filename = file; compiled.paths = [path.join(root, 'node_modules')];
const native = Module.createRequire(file);
compiled.require = name => {
  if(name==='@/lib/travel-advisor-engagement')return native('../lib/travel-advisor-engagement.ts');
  if(name==='@/lib/chat-stream') return native('../lib/chat-stream.ts');
  if (name === '@/lib/contract') return { SANDBOX_NOTICE: 'Offline fixture' };
  if (name === '@/components/OptionCard') return { CATEGORY_TEXT: { hotel: 'Hotel' }, optionId: option => option.result.supplierProductId };
  if (name === '@/components/ConversationPanel') return { default: props => { conversation = props; return React.createElement('div', { 'data-testid': 'conversation' }, JSON.stringify({ messages: props.messages, loading: props.loading, error: props.error })); }, __esModule: true };
  if (name === '@/components/VoiceAvatarPanel') return { default: props => { voice = props; return null; }, __esModule: true };
  if (name.startsWith('@/components/')) return { default: () => null, __esModule: true };
  return native(name);
};
compiled._compile(output.outputText, file);
const Page = compiled.exports.default;
const cacheModules = new Map();
function loadCacheModule(name) {
  if (name === 'node:crypto') return require(name);
  assert.ok(['./conversation-context', './voice-turn-journal', './contract', './price-display'].includes(name), `Unexpected cache dependency ${name}`);
  if (cacheModules.has(name)) return cacheModules.get(name);
  const cacheFile = path.join(root, 'src/lib', `${name.slice(2)}.ts`);
  const loaded = new Module(cacheFile); loaded.filename = cacheFile; loaded.require = loadCacheModule;
  cacheModules.set(name, loaded.exports);
  loaded._compile(ts.transpileModule(fs.readFileSync(cacheFile, 'utf8'), { fileName: cacheFile, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, cacheFile);
  return loaded.exports;
}
const { createConversationContextStore } = loadCacheModule('./conversation-context');
const { createVoiceTurnJournal } = loadCacheModule('./voice-turn-journal');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const payload = (reply, token) => ({ reply, spokenReply: reply, options: [], byCategory: {}, memoryUsed: [], clarifyingQuestions: [], activeAgents: [], timing: { totalMs: 1, phases: {} }, intent: { destination: '', origin: '', travelerCount: 1, categories: [], missing: [], confidence: 0 }, dataModeSummary: { live: 0, mock: 0 }, trip: null, ...(token === undefined ? {} : { conversationToken: token }) });
const response = (data, status = 200) => ({ fixtureData:data,ok: status === 200, status, statusText: 'Fixture response', headers:new Headers(), text: async () => JSON.stringify(data) });
globalThis.fetch = (url, init = {}) => {
  if (!init.method && url === '/api/trip') return Promise.resolve(response(null));
  if (!init.method && url === '/api/memory') return Promise.resolve(response({pendingConsent:[],memoryEnabled:false}));
  if (String(url).startsWith('/api/chat') && !init.method) return Promise.resolve(response(null));
  if (String(url).startsWith('/api/chat') && init.method === 'DELETE') { voiceJournal.clear();acceptedServer=null;serverTokens.clear();return Promise.resolve(response({cleared:true})); }
  if (url === '/api/voice/turn' && init.method === 'POST') return Promise.resolve().then(()=>response(voiceJournal.accept(JSON.parse(init.body))));
  assert.equal(url, '/api/chat', 'Only the stubbed chat transport is allowed');
  const pending = deferred(),body=JSON.parse(init.body);
  const voiceWork=body.voiceTurn?voiceJournal.begin(body.voiceTurn,body.messages.filter(row=>row.role==='user').map(row=>row.content),init.signal):undefined;
  requests.push({ ...pending, init, body,voiceWork }); return pending.promise;
};
async function mount() {
  requests = [];
  acceptedServer=null;serverTokens=new Map();journalState=null;
  voiceJournal=createVoiceTurnJournal({scopeKey:'token-test-'+crypto.randomUUID(),conversation:{resume:token=>token?serverTokens.get(token)??null:acceptedServer,captureGeneration:()=> 'token-test-generation'},persistence:{get:()=>journalState,set:value=>{journalState=structuredClone(value);},remove:()=>{journalState=null;}}});
  const element = document.createElement('div'); document.body.appendChild(element); const renderer = createRoot(element);
  await act(async () => renderer.render(React.createElement(Page)));
  return async () => { await act(async () => renderer.unmount()); element.remove(); };
}
async function typed(text) { await act(async () => conversation.onInputChange(text)); await act(async () => conversation.onSubmit()); return requests.at(-1); }
async function voiceTurn(text) { let result; await act(async () => { result = voice.onVoiceTurn(text).catch(error => error); }); return { request: requests.at(-1), result }; }
function recordAcceptedResponse(request,value) {
  const data=value?.fixtureData;
  if(!request.body||request.init.signal?.aborted||!value?.ok||typeof data?.reply!=='string')return;
  request.voiceWork?.assertBasis();
  const token=typeof data.conversationToken==='string'&&data.conversationToken?data.conversationToken:undefined;
  const userTexts=request.body.messages.filter(row=>row.role==='user').map(row=>row.content);
  const prior=serverTokens.get(request.body.conversationToken);
  const messages=[...(prior?.messages??userTexts.slice(0,-1).map(content=>({role:'user',content}))),{role:'user',content:userTexts.at(-1)},{role:'assistant',content:data.reply}];
  acceptedServer=token?{conversationToken:token,acceptedMessages:userTexts.map(content=>({role:'user',content})),messages}:null;
  if(token){serverTokens.set(token,acceptedServer);request.voiceWork?.applied(token);}
}
async function settle(request, value, reject = false) { await act(async () => {
  if(!reject)recordAcceptedResponse(request,value);
  request.voiceWork?.close();
  reject ? request.reject(value) : request.resolve(value); await Promise.resolve();
}); }
async function adopted(token = 'accepted-a') { const request = await typed('Find hotels in Lisbon'); await settle(request, response(payload('Lisbon options', token))); return request; }
function tokenIs(request, token) { assert.equal(request.body.conversationToken, token); if (token === undefined) assert.equal(Object.hasOwn(request.body, 'conversationToken'), false, 'No token field should be sent for a fresh conversation'); }
const userTexts = request => request.body.messages.filter(row => row.role === 'user').map(row => row.content);
const contextFor = (store, request) => store.load(request.body.conversationToken, userTexts(request));
async function cachedReply(store, request, reply) {
  const token = store.save({ userTexts: userTexts(request), reply, prior: contextFor(store, request), options: [], searchStatus: 'not_run' });
  assert.ok(token, 'The actual context store must accept the completed response');
  await settle(request, response(payload(reply, token)));
}

test('accepted tokens carry across typed and voice turns and rotate only with adopted replies', async () => {
  const close = await mount();
  try {
    const first = await adopted(); tokenIs(first, undefined);
    const second = await typed('Which is quieter?'); tokenIs(second, 'accepted-a'); await settle(second, response(payload('The riverside option', 'accepted-b')));
    const third = await voiceTurn('What is nearby?'); tokenIs(third.request, 'accepted-b'); await settle(third.request, response(payload('The gardens', 'accepted-c'))); assert.equal(await third.result, 'The gardens');
    const fourth = await typed('Keep that option'); tokenIs(fourth, 'accepted-c'); await settle(fourth, response(payload('Kept', 'accepted-d')));
  } finally { await close(); }
});

for (const token of [undefined, '']) test(`an accepted ${token === undefined ? 'legacy reply without a token' : 'empty token'} clears older context`, async () => {
  const close = await mount();
  try {
    await adopted(); const legacy = await typed('Tell me more'); await settle(legacy, response(payload('Legacy answer', token)));
    const next = await typed('Continue'); tokenIs(next, undefined); await settle(next, response(payload('Next answer')));
    assert.equal(conversation.messages.at(-1).content, 'Next answer');
  } finally { await close(); }
});

test('a failed response cannot poison context and retry uses the last accepted token', async () => {
  const close = await mount();
  try {
    await adopted(); const failed = await typed('Compare them'); tokenIs(failed, 'accepted-a'); await settle(failed, response({ error: 'Synthetic backend failure', conversationToken: 'rejected-token' }, 500));
    assert.match(conversation.error, /Synthetic backend failure/);
    await act(async () => conversation.onRetry()); const retry = requests.at(-1); tokenIs(retry, 'accepted-a');
    assert.equal(retry.body.messages.filter(row => row.role === 'user' && row.content === 'Compare them').length, 1, 'Retry must not duplicate the last user turn');
    await settle(retry, response(payload('Comparison', 'accepted-b')));
    const next = await typed('Choose one'); tokenIs(next, 'accepted-b'); await settle(next, response(payload('Chosen')));
  } finally { await close(); }
});

for (const rejected of [false, true]) test(`voice Stop preserves accepted context after ignored-abort late ${rejected ? 'error' : 'body'}`, async () => {
  const close = await mount();
  try {
    await adopted(); const old = await voiceTurn('Pending voice'); tokenIs(old.request, 'accepted-a');
    const body = deferred(); await settle(old.request, { ok: true, status: 200, headers:new Headers(), text: () => body.promise });
    await act(async () => voice.onVoiceStop()); assert.equal(old.request.init.signal.aborted, true);
    await settle(body, rejected ? Error('Late canceled body') : JSON.stringify(payload('Obsolete answer', 'poison-token')), rejected); await old.result;
    assert.equal(conversation.error, null); assert.equal(conversation.loading, false);
    const next = await typed('Continue the previous choice'); tokenIs(next, 'accepted-a'); await settle(next, response(payload('Accepted continuation')));
  } finally { await close(); }
});

test('a superseded response cannot replace the token adopted by a newer request', async () => {
  const close = await mount();
  try {
    await adopted(); const old = await typed('Old pending request'); tokenIs(old, 'accepted-a');
    const fresh = await typed('Actually choose the quiet one'); tokenIs(fresh, 'accepted-a'); assert.equal(old.init.signal.aborted, true);
    await settle(fresh, response(payload('Fresh answer', 'fresh-token')));
    await settle(old, response(payload('Obsolete answer', 'poison-token')));
    assert.equal(conversation.messages.at(-1).content, 'Fresh answer');
    const next = await typed('Confirm it'); tokenIs(next, 'fresh-token'); await settle(next, response(payload('Confirmed')));
  } finally { await close(); }
});

test('Clear removes accepted context and an outstanding reply cannot restore it', async () => {
  const close = await mount();
  try {
    await adopted(); const old = await typed('Pending before Clear');
    await act(async () => conversation.onClear()); assert.equal(old.init.signal.aborted, true); assert.deepEqual(conversation.messages, []);
    await settle(old, response(payload('Obsolete answer', 'poison-token')));
    const next = await typed('Start a different trip'); tokenIs(next, undefined); assert.equal(next.body.messages.length, 1); await settle(next, response(payload('Fresh trip', 'new-trip-token')));
    const followup = await typed('For two people'); tokenIs(followup, 'new-trip-token'); await settle(followup, response(payload('For two')));
  } finally { await close(); }
});

test('unmount discards tokens and an old completion cannot seed a new page instance', async () => {
  let close = await mount();
  try {
    await adopted(); const old = await typed('Pending before navigation'); await close(); assert.equal(old.init.signal.aborted, true);
    close = await mount(); await settle(old, response(payload('Obsolete answer', 'poison-token')));
    const next = await typed('New page'); tokenIs(next, undefined); await settle(next, response(payload('Fresh page')));
  } finally { await close(); }
});

for (const cancel of ['Stop', 'supersede']) test(`actual cache accepts the follow-up prefix after ${cancel} and rejects a late branch`, async () => {
  const store = createConversationContextStore(); const close = await mount();
  try {
    const first = await typed('Find hotels in Lisbon'); await cachedReply(store, first, 'Accepted Lisbon options');
    const old = await voiceTurn('Abandoned request'); assert.ok(contextFor(store, old.request));
    if (cancel === 'Stop') await act(async () => voice.onVoiceStop());
    const fresh = await typed('Tell me about the second one');
    assert.equal(old.request.init.signal.aborted, true);
    const context = contextFor(store, fresh);
    assert.ok(context, 'The real store must recognize the accepted prefix, not the abandoned visible turn');
    assert.deepEqual(context.exchanges, [{ user: 'Find hotels in Lisbon', assistant: 'Accepted Lisbon options' }]);
    assert.deepEqual(userTexts(fresh), ['Find hotels in Lisbon', 'Abandoned request Tell me about the second one'],'new typing retains uncommitted spoken words as the current user turn without changing the accepted prefix');
    assert.ok(conversation.messages.some(row => row.content.includes('Abandoned request')), 'Visible user work is preserved');
    await cachedReply(store, fresh, 'Accepted second option details');
    // A hostile transport can still deliver a valid separately cached old branch.
    await cachedReply(store, old.request, 'Obsolete branch answer'); await old.result;
    const next = await typed('Keep that one'); const adoptedContext = contextFor(store, next);
    assert.ok(adoptedContext, 'The fresh branch token and prefix must advance together');
    assert.deepEqual(adoptedContext.exchanges.map(row => row.assistant), ['Accepted Lisbon options', 'Accepted second option details']);
    assert.deepEqual(userTexts(next), ['Find hotels in Lisbon', 'Abandoned request Tell me about the second one', 'Keep that one']);
    assert.equal(conversation.messages.some(row => row.content === 'Obsolete branch answer'), false);
    await cachedReply(store, next, 'Accepted selection');
  } finally { await close(); }
});

for (const continuation of ['retry', 'different turn']) test(`actual cache keeps accepted context after a failed request and ${continuation}`, async () => {
  const store = createConversationContextStore(); const close = await mount();
  try {
    const first = await typed('Find hotels in Lisbon'); await cachedReply(store, first, 'Accepted options');
    const failed = await typed('Compare prices'); await settle(failed, response({ error: 'Synthetic failure' }, 500));
    let next;
    if (continuation === 'retry') { await act(async () => conversation.onRetry()); next = requests.at(-1); }
    else next = await typed('Which is quietest?');
    const context = contextFor(store, next); assert.ok(context, 'Failed visible turns must not alter the accepted API prefix');
    assert.deepEqual(context.exchanges, [{ user: 'Find hotels in Lisbon', assistant: 'Accepted options' }]);
    assert.deepEqual(userTexts(next), ['Find hotels in Lisbon', continuation === 'retry' ? 'Compare prices' : 'Which is quietest?']);
    assert.equal(conversation.messages.filter(row => row.role === 'user' && row.content === 'Compare prices').length, 1);
    await cachedReply(store, next, 'Accepted continuation');
  } finally { await close(); }
});

test.after(() => {
  dom.window.close();
  for (const [name, value] of [['NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW', saved.preview], ['NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE', saved.voice]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
});
