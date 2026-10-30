const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://busola.invalid' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const React = require('react'), { act } = React, { createRoot } = require('react-dom/client');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
let hook, worklet, socket, track, getMedia, fetcher, playCalls, denyPlay, stopWait, sessionStarts;
class FakeRenderer {
 constructor(_token, video, audio) { this.videoElement = video; this.audioElement = audio; }
 on() {} async start() {} ClearBuffer() {} sendAudioData() {}
 async stop() { const pending = stopWait; stopWait = null; if (pending) await pending.promise; }
}
class FakeSocket {
 static OPEN = 1;
 readyState = 1;
 sent = [];
 constructor() { socket = this; queueMicrotask(() => this.onopen?.()); }
 send(data) { this.sent.push(data); }
 close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeSocket;
globalThis.AudioContext = class {
 sampleRate = 16000; destination = {}; audioWorklet = { addModule: async () => {} };
 async resume() {} async close() {}
 createMediaStreamSource() { return { connect() {} }; }
 createGain() { return { gain: { value: 1 }, connect() {} }; }
};
globalThis.AudioWorkletNode = class { port = {}; constructor() { worklet = this; } connect() {} disconnect() {} };
Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: (...args) => getMedia(...args) }, configurable: true });
dom.window.HTMLMediaElement.prototype.play = async () => { playCalls++; if (denyPlay) throw Error('Synthetic autoplay denial'); };
globalThis.fetch = (...args) => fetcher(...args);
const file = path.join(root, 'src/hooks/useSandboxVoice.ts');
// The override supports a frozen preimage negative control. It never writes source.
const source = fs.readFileSync(process.env.VOICE_LIFECYCLE_SOURCE || file, 'utf8');
const compiled = ts.transpileModule(source, { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
const loaded = new Module(file); loaded.filename = file; loaded.paths = Module._nodeModulePaths(path.dirname(file));
const native = Module.createRequire(file);
loaded.require = name => name === 'simli-client' ? { SimliClient: FakeRenderer, LogLevel: { ERROR: 0 } } : native(name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : name);
loaded._compile(compiled.outputText, file);
const useSandboxVoice = loaded.exports.useSandboxVoice;
function Harness() { hook = useSandboxVoice(async () => ({ text: 'Fixture answer' }), () => 'Fixture greeting', () => {}); return React.createElement('div', { ref: hook.avatarRef }); }
function setup() {
 worklet = null; socket = null; playCalls = 0; denyPlay = false; stopWait = null; sessionStarts = 0;
 getMedia = async () => {
  const acquired = { readyState: 'live', enabled: true, label: 'Synthetic microphone', stops: 0, stop() { this.stops++; this.readyState = 'ended'; } };
  track = acquired;
  return { getTracks: () => [acquired], getAudioTracks: () => [acquired] };
 };
 const response = data => ({ ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => data });
 fetcher = async (url, init) => {
  if (url === '/api/voice/status') return response({ configured: true });
  if (url === '/api/voice/session') { if (init.method === 'DELETE') return response({}); sessionStarts++; return response({ session_token: 'synthetic-session', expiresAt: Date.now() + 60000 }); }
  if (url === '/api/voice/transcription-token') return response({ access_token: 'synthetic-stt-grant' });
  if (url === '/api/voice/speech') return { ok: true, body: { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => {} }) } };
  throw Error(`Unstubbed network request forbidden: ${url}`);
 };
}
async function mount() {
 const element = document.createElement('div'); document.body.appendChild(element); const renderer = createRoot(element);
 await act(async () => renderer.render(React.createElement(Harness)));
 return async () => { stopWait?.resolve(); stopWait = null; await act(async () => renderer.unmount()); element.remove(); };
}
async function emitPcm() { await act(async () => worklet.port.onmessage({ data: new Int16Array([1000, -1000]).buffer })); }

test('mute selected before microphone acquisition disables the acquired track and blocks PCM until unmuted', async () => {
 setup(); const media = deferred(); const stream = await getMedia(); getMedia = () => media.promise;
 const close = await mount(); let starting;
 try {
  await act(async () => { starting = hook.start(); await Promise.resolve(); });
  assert.equal(hook.phase, 'connecting'); await act(async () => hook.toggleMute()); assert.equal(hook.muted, true);
  await act(async () => { media.resolve(stream); await starting; });
  assert.equal(hook.phase, 'listening'); assert.equal(track.enabled, false, 'late-acquired microphone must inherit selected mute');
  await emitPcm(); assert.equal(socket.sent.length, 0, 'no queued PCM may leave while muted');
  await act(async () => hook.toggleMute()); assert.equal(track.enabled, true); assert.equal(hook.muted, false);
  await emitPcm(); assert.equal(socket.sent.length, 1, 'normal capture resumes after explicit unmute');
 } finally { media.resolve(stream); await close(); }
});
test('muting an active microphone blocks worklet PCM, including queued pre-mute samples', async () => {
 setup(); const close = await mount();
 try {
  await act(async () => hook.start()); await emitPcm(); assert.equal(socket.sent.length, 1);
  await act(async () => hook.toggleMute()); assert.equal(track.enabled, false);
  await emitPcm(); assert.equal(socket.sent.length, 1, 'muted worklet messages must not be forwarded');
  await act(async () => hook.toggleMute()); await emitPcm(); assert.equal(socket.sent.length, 2);
 } finally { await close(); }
});
test('a slow old Stop cannot clear the restarted session audio reference used by Enable sound', async () => {
 setup(); const close = await mount(); const pending = deferred(); let stopping;
 try {
  await act(async () => hook.start()); stopWait = pending;
  await act(async () => { stopping = hook.stop(); }); assert.equal(hook.phase, 'off');
  denyPlay = true; await act(async () => hook.start()); assert.equal(hook.soundBlocked, true);
  await act(async () => { pending.resolve(); await stopping; });
  denyPlay = false; const before = playCalls; await act(async () => hook.enableSound());
  assert.equal(playCalls, before + 1, 'Enable sound must call the current player after old cleanup finishes');
  assert.equal(hook.soundBlocked, false); assert.equal(hook.phase, 'listening');
 } finally { pending.resolve(); await close(); }
});
test('Stop during microphone acquisition stops the late track without creating a renderer session', async () => {
 setup(); const media = deferred(); const stream = await getMedia(); getMedia = () => media.promise;
 const close = await mount(); let starting;
 try {
  await act(async () => { starting = hook.start(); await Promise.resolve(); });
  await act(async () => hook.stop());
  await act(async () => { media.resolve(stream); await starting; });
  assert.equal(track.stops, 1); assert.equal(sessionStarts, 0); assert.equal(hook.phase, 'off'); assert.equal(worklet, null);
 } finally { media.resolve(stream); await close(); }
});
test('ordinary playback recovery still invokes the current audio element after autoplay denial', async () => {
 setup(); denyPlay = true; const close = await mount();
 try {
  await act(async () => hook.start()); assert.equal(hook.soundBlocked, true);
  denyPlay = false; const before = playCalls; await act(async () => hook.enableSound());
  assert.equal(playCalls, before + 1); assert.equal(hook.soundBlocked, false);
 } finally { await close(); }
});
test.after(() => dom.window.close());
