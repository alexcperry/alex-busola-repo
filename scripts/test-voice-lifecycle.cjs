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
let latestRenderer,pcmNodes,startWait,sendFailureOnce,noiseOptions;
let hook, worklet, socket, track, getMedia, fetcher, playCalls, denyPlay, stopWait, sessionStarts;
class FakeRenderer {
 constructor(_token, video, audio) { latestRenderer=this;this.events={};this.videoElement = video; this.audioElement = audio; }
 on(name,fn) {this.events[name]=fn;} async start() {if(startWait)await startWait.promise;} ClearBuffer() {} sendAudioData() {if(sendFailureOnce){sendFailureOnce=false;throw Error('Unknown packet delivery');}}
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
 currentTime=0;state='running';
 createBuffer(_channels,length,rate){return {duration:length/rate,getChannelData:()=>new Float32Array(length)};}
 createBufferSource(){const node={connect(){},disconnect(){},start(){pcmNodes.push(this);},stop(){this.stopped=true;}};return node;}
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
loaded.require = name => name === '@/lib/noise-input-client' ? {openNoiseInput:async options=>{noiseOptions=options;return {close:async()=>{}}}} : name === 'simli-client' ? { SimliClient: FakeRenderer, LogLevel: { ERROR: 0 } } : native(name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : name);
loaded._compile(compiled.outputText, file);
const useSandboxVoice = loaded.exports.useSandboxVoice;
let turnHandler=async()=>({text:'Fixture answer'}),stopHandler=()=>{},speculationHandler=()=>{};
function Harness() { hook = useSandboxVoice((...args)=>turnHandler(...args), () => 'Fixture greeting', ()=>stopHandler(),true,(...args)=>speculationHandler(...args)); return React.createElement('div', { ref: hook.avatarRef }); }
function setup() {
 turnHandler=async()=>({text:'Fixture answer'});stopHandler=()=>{};speculationHandler=()=>{};
 pcmNodes=[];latestRenderer=null;startWait=null;sendFailureOnce=false;noiseOptions=null;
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
test('continued speech supersedes obsolete foreground work without stopping the voice session',async()=>{
 setup();const pending=deferred(),calls=[],signals=[];let stops=0;turnHandler=(text,_retry,_action,_id,options)=>{calls.push(text);signals.push(options.signal);return calls.length===1?pending.promise:Promise.resolve({text:'Accepted next details.'});};stopHandler=()=>{stops++;};const close=await mount();
 try{await act(async()=>hook.start());const before=stops;await act(async()=>{hook.submit('May 11 to 20, 2027. Three adults, two rooms.');});
 for(const text of ['One double and one single.','Our budget is 5500 euros.','Include flights and hotels.','Include transfers and activities.','Keep a separate meal allowance.'])await act(async()=>{hook.submit(text);});
 assert.equal(calls.length,6,'new accepted words must not wait for the obsolete unresolved callback');assert.equal(signals[0].aborted,true);assert.equal(stops,before,'supersession does not stop microphone, research or renderer');
 assert.deepEqual(calls.slice(1),['One double and one single.','Our budget is 5500 euros.','Include flights and hotels.','Include transfers and activities.','Keep a separate meal allowance.']);
 await act(async()=>{pending.resolve({text:'Accepted earlier details.'});await new Promise(r=>setTimeout(r,0));});assert.equal(calls.length,6,'late old completion never relaunches a turn');
 }finally{pending.resolve({text:'Accepted earlier details.'});await close();}
});
test('long spoken details are sent in bounded pieces without silent truncation',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return {text:'Saved.'};};const close=await mount();
 try{await act(async()=>hook.start());const text=Array.from({length:850},(_,n)=>'detail'+n).join(' ');await act(async()=>{hook.submit(text);await new Promise(r=>setTimeout(r,0));});assert.equal(calls.join(' '),text);assert.ok(calls.every(t=>t.length<=4000));}finally{await close();}
});
test('a superseded failed voice callback never replays or overwrites the newer turn',async()=>{
 setup();const pending=deferred(),calls=[];turnHandler=text=>{calls.push(text);return calls.length===1?pending.promise:Promise.resolve({text:'Accepted the whole request.'});};const close=await mount();
 try{await act(async()=>hook.start());await act(async()=>{hook.submit('Depart London on May 11.');});await act(async()=>{hook.submit('Three adults in two rooms.');});
 assert.equal(calls.length,2,'a new explicit fragment supersedes the old callback');
 await act(async()=>{pending.resolve(undefined);await new Promise(r=>setTimeout(r,0));});assert.equal(calls.length,2,'the obsolete failure must not trigger automatic replay');
 await act(async()=>{hook.submit('Our budget is 5500 euros.');await new Promise(r=>setTimeout(r,0));});assert.equal(calls.length,3);assert.deepEqual(calls,['Depart London on May 11.','Three adults in two rooms.','Our budget is 5500 euros.']);
 }finally{pending.resolve(undefined);await close();}
});
test.after(() => dom.window.close());

test('a short endpoint pause preserves one complete spoken budget correction',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined;};const close=await mount();
 try{
  await act(async()=>hook.start());
  const result=(transcript,is_final=true,speech_final=true)=>socket.onmessage({data:JSON.stringify({type:'Results',is_final,speech_final,channel:{alternatives:[{transcript,confidence:.99}]}})});
  await act(async()=>{result('Wait, I meant fifteen hundred euros, not twelve hundred.');});
  assert.equal(calls.length,0,'brief endpoint must not launch a partial AI turn');
  await act(async()=>{result('Keep Copenhagen',false,false);result('Keep Copenhagen and do not search yet.');socket.onmessage({data:JSON.stringify({type:'UtteranceEnd'})});});
  assert.equal(calls.length,1);assert.match(calls[0],/fifteen hundred.*Keep Copenhagen and do not search yet/);
 }finally{await close();}
});

test('a research announcement waits for the foreground answer and does not overlap it',async()=>{
 setup();const pending=deferred(),spoken=[];turnHandler=()=>pending.promise;
 const baseFetch=fetcher;fetcher=async(url,init)=>{if(url==='/api/voice/speech')spoken.push(JSON.parse(init.body).text);return baseFetch(url,init);};
 const close=await mount();
 try{
  await act(async()=>hook.start());spoken.length=0;
  await act(async()=>{hook.submit('I prefer quiet hotels');hook.announce('The sourced choices are ready.');await new Promise(r=>setTimeout(r,350));});
  assert.equal(spoken.length,0,'research must not speak over a pending conversational answer');
  await act(async()=>{pending.resolve({text:'Do you prefer a central neighborhood?'});await new Promise(r=>setTimeout(r,700));});
  assert.deepEqual(spoken,['Do you prefer a central neighborhood?','The sourced choices are ready.']);
 }finally{pending.resolve({text:'Done'});await close();}
});
test('Stop discards a queued research announcement',async()=>{
 setup();const spoken=[];const baseFetch=fetcher;fetcher=async(url,init)=>{if(url==='/api/voice/speech')spoken.push(JSON.parse(init.body).text);return baseFetch(url,init);};
 const close=await mount();
 try{await act(async()=>hook.start());spoken.length=0;await act(async()=>{hook.announce('Stale findings');hook.cutOff();await new Promise(r=>setTimeout(r,400));});assert.equal(spoken.length,0);}finally{await close();}
});
test('accepted new traveler words supersede an older queued interjection without dropping newer findings',async()=>{
 setup();const pending=deferred(),spoken=[];turnHandler=()=>pending.promise;
 const baseFetch=fetcher;fetcher=async(url,init)=>{if(url==='/api/voice/speech')spoken.push(JSON.parse(init.body).text);return baseFetch(url,init);};
 const close=await mount();
 try{
  await act(async()=>hook.start());spoken.length=0;
  await act(async()=>{hook.announce('Older question that has been answered.');hook.submit('I always enjoy photography.');});
  await act(async()=>{pending.resolve({text:'I will keep that in mind.'});await new Promise(r=>setTimeout(r,700));});
  assert.deepEqual(spoken,['I will keep that in mind.']);
  await act(async()=>{hook.announce('Your newly reconciled itinerary is ready.');await new Promise(r=>setTimeout(r,400));});
  assert.deepEqual(spoken,['I will keep that in mind.','Your newly reconciled itinerary is ready.']);
 }finally{pending.resolve({text:'Done'});await close();}
});

function fakeSpeechGraceClock(){
 const originalSet=globalThis.setTimeout,originalClear=globalThis.clearTimeout,timers=new Map();let now=0,next=10_000_000;
 globalThis.setTimeout=(fn,delay,...args)=>delay===750?(timers.set(++next,{at:now+delay,fn,args}),next):originalSet(fn,delay,...args);
 globalThis.clearTimeout=id=>{if(timers.has(id))timers.delete(id);else originalClear(id)};
 return{tick(ms){const end=now+ms;for(;;){const nextDue=[...timers.entries()].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!nextDue)break;now=nextDue[1].at;timers.delete(nextDue[0]);nextDue[1].fn(...nextDue[1].args);}now=end;},restore(){globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;timers.clear();}};
}
test('stable chunks wait for a genuine endpoint and duplicate empty endpoints do not postpone it',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{await act(async()=>hook.start());clock=fakeSpeechGraceClock();
 const result=(transcript,speech_final=false)=>socket.onmessage({data:JSON.stringify({type:'Results',is_final:true,speech_final,channel:{alternatives:[{transcript,confidence:.99}]}})});
 await act(async()=>{result('From London, four nights in Lisbon');clock.tick(1500)});assert.equal(calls.length,0);
 await act(async()=>{result('then five nights in Madrid.');clock.tick(1500)});assert.equal(calls.length,0);
 await act(async()=>{result('',true);clock.tick(700);result('',true);clock.tick(49)});assert.equal(calls.length,0);
 await act(async()=>clock.tick(1));assert.deepEqual(calls,['From London, four nights in Lisbon then five nights in Madrid.']);
 await act(async()=>{result('',true);clock.tick(1500)});assert.equal(calls.length,1);
 }finally{await close();clock?.restore()}
});
test('resumed interim and new stable words cancel an old soft boundary until a fresh endpoint',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{await act(async()=>hook.start());clock=fakeSpeechGraceClock();
 const result=(transcript,is_final=true,speech_final=false)=>socket.onmessage({data:JSON.stringify({type:'Results',is_final,speech_final,channel:{alternatives:[{transcript,confidence:.99}]}})});
 await act(async()=>{result('Our budget is twelve hundred euros.');result('',true,true);clock.tick(300);result('Actually fifteen hundred',false);clock.tick(900)});assert.equal(calls.length,0);
 await act(async()=>{result('Actually fifteen hundred euros.');clock.tick(1500)});assert.equal(calls.length,0);
 await act(async()=>{result('',true,true);clock.tick(300);result('Keep Copenhagen and do not search yet.');clock.tick(1500)});assert.equal(calls.length,0);
 await act(async()=>{result('',true,true);clock.tick(750)});assert.deepEqual(calls,['Our budget is twelve hundred euros. Actually fifteen hundred euros. Keep Copenhagen and do not search yet.']);
 }finally{await close();clock?.restore()}
});
test('a genuine utterance end alone flushes buffered stable words once; Stop clears words without an endpoint',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{await act(async()=>hook.start());clock=fakeSpeechGraceClock();
 const stable=transcript=>socket.onmessage({data:JSON.stringify({type:'Results',is_final:true,speech_final:false,channel:{alternatives:[{transcript,confidence:.99}]}})});
 await act(async()=>{stable('Reduce our total budget by two hundred fifty euros.');clock.tick(3000)});assert.equal(calls.length,0);assert.match(hook.interim,/two hundred fifty/);
 await act(async()=>socket.onmessage({data:JSON.stringify({type:'UtteranceEnd'})}));assert.deepEqual(calls,['Reduce our total budget by two hundred fifty euros.']);
 await act(async()=>socket.onmessage({data:JSON.stringify({type:'UtteranceEnd'})}));assert.equal(calls.length,1);
 await act(async()=>{stable('Do not submit this unfinished thought.');clock.tick(3000);const lateEndpoint=socket.onmessage;await hook.stop();lateEndpoint({data:JSON.stringify({type:'UtteranceEnd'})});clock.tick(1500)});assert.equal(calls.length,1);
 }finally{await close();clock?.restore()}
});

test('a stale utterance end cannot dispatch an earlier fragment while a correction is still interim',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{
  await act(async()=>hook.start());clock=fakeSpeechGraceClock();
  const result=(transcript,is_final=true)=>socket.onmessage({data:JSON.stringify({type:'Results',is_final,speech_final:is_final,channel:{alternatives:[{transcript,confidence:.99}]}})});
  await act(async()=>result('Business or'));
  await act(async()=>clock.tick(300));
  await act(async()=>{result('premium economy is fine',false);socket.onmessage({data:JSON.stringify({type:'UtteranceEnd'})});clock.tick(800)});
  assert.equal(calls.length,0,'an old endpoint must not cut off resumed speech');
  await act(async()=>{result('premium economy is fine.');clock.tick(750)});
  assert.deepEqual(calls,['Business or premium economy is fine.']);
 }finally{await close();clock?.restore()}
});

test('an unfinished cabin correction gets one bounded continuation window rather than two AI requests',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{
  await act(async()=>hook.start());clock=fakeSpeechGraceClock();
  const result=transcript=>socket.onmessage({data:JSON.stringify({type:'Results',is_final:true,speech_final:true,channel:{alternatives:[{transcript,confidence:.99}]}})});
  await act(async()=>{result('Business or');clock.tick(1000)});assert.equal(calls.length,0,'the unfinished preference must not launch its own AI turn');
  await act(async()=>{result('premium economy is fine.');clock.tick(750)});assert.deepEqual(calls,['Business or premium economy is fine.']);
  await act(async()=>{result('And');clock.tick(1500)});assert.equal(calls.length,2,'an unfinished fragment cannot wait forever');
 }finally{await close();clock?.restore()}
});

test('repeated empty utterance boundaries cannot extend the one continuation grace',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{
  await act(async()=>hook.start());clock=fakeSpeechGraceClock();
  await act(async()=>{socket.onmessage({data:JSON.stringify({type:'Results',is_final:true,speech_final:true,channel:{alternatives:[{transcript:'Business or',confidence:.99}]}})});clock.tick(750)});
  for(let i=0;i<3;i++)await act(async()=>{clock.tick(200);socket.onmessage({data:JSON.stringify({type:'UtteranceEnd'})});});
  assert.equal(calls.length,0);await act(async()=>clock.tick(150));assert.deepEqual(calls,['Business or']);
 }finally{await close();clock?.restore()}
});

test('a late empty Results endpoint cannot rearm a cancelled boundary during resumed interim speech',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{
  await act(async()=>hook.start());clock=fakeSpeechGraceClock();
  const result=(transcript,is_final=true,speech_final=true)=>socket.onmessage({data:JSON.stringify({type:'Results',is_final,speech_final,channel:{alternatives:[{transcript,confidence:.99}]}})});
  await act(async()=>{result('Business or');clock.tick(300);socket.onmessage({data:JSON.stringify({type:'SpeechStarted'})});result('premium economy',false,false);result('',true,true);clock.tick(1600)});
  assert.equal(calls.length,0,'a stale end boundary cannot dispatch the older fragment');
  await act(async()=>{result('premium economy is fine.');clock.tick(750)});assert.deepEqual(calls,['Business or premium economy is fine.']);
 }finally{await close();clock?.restore()}
});

test('a completed earlier AI turn waits for continued dictation and does not speak its stale question',async()=>{
 setup();const pending=deferred(),calls=[],spoken=[];turnHandler=async text=>{calls.push(text);return calls.length===1?pending.promise:{text:'I have the complete trip details.'}};
 const baseFetch=fetcher;fetcher=async(url,init)=>{if(url==='/api/voice/speech')spoken.push(JSON.parse(init.body).text);return baseFetch(url,init);};const close=await mount();let clock;
 try{
  await act(async()=>hook.start());spoken.length=0;clock=fakeSpeechGraceClock();
  await act(async()=>hook.submit('Our budget is ten thousand dollars.'));
  await act(async()=>socket.onmessage({data:JSON.stringify({type:'Results',is_final:false,speech_final:false,channel:{alternatives:[{transcript:'We are traveling from Boston',confidence:.99}]}})}));
  await act(async()=>{pending.resolve({text:'Where are you traveling?'});await new Promise(r=>setTimeout(r,70))});assert.equal(spoken.length,0,'do not speak an obsolete question over continuing speech');
  await act(async()=>{socket.onmessage({data:JSON.stringify({type:'Results',is_final:true,speech_final:true,channel:{alternatives:[{transcript:'We are traveling from Boston to Turkey.',confidence:.99}]}})});clock.tick(750);await new Promise(r=>setTimeout(r,80))});
  assert.equal(calls.length,2);assert.deepEqual(spoken,['I have the complete trip details.']);
 }finally{pending.resolve(undefined);await close();clock?.restore()}
});

test('an unclear final endpoint releases empty VAD busy state without submitting uncertain words',async()=>{
 setup();const pending=deferred(),calls=[],spoken=[];turnHandler=async text=>{calls.push(text);return pending.promise};const baseFetch=fetcher;fetcher=async(url,init)=>{if(url==='/api/voice/speech')spoken.push(JSON.parse(init.body).text);return baseFetch(url,init)};const close=await mount();
 try{
  await act(async()=>hook.start());spoken.length=0;await act(async()=>hook.submit('Remember our budget.'));
  const result=(transcript,is_final,confidence,speech_final=false)=>socket.onmessage({data:JSON.stringify({type:'Results',is_final,speech_final,channel:{alternatives:[{transcript,confidence}]}})});
  await act(async()=>result('indistinct background sound',false,.3));await act(async()=>{pending.resolve({text:'Your budget is unchanged.'});await new Promise(r=>setTimeout(r,70))});assert.equal(spoken.length,0);
  await act(async()=>{result('uncertain words',true,.3,true);socket.onmessage({data:JSON.stringify({type:'UtteranceEnd'})});await new Promise(r=>setTimeout(r,80))});
  assert.deepEqual(calls,['Remember our budget.']);assert.deepEqual(spoken,['Your budget is unchanged.']);
 }finally{pending.resolve(undefined);await close()}
});

test('consultation speech starts while facts are pending and final acknowledgement cannot speak twice',async()=>{
 setup();const pending=deferred(),spoken=[];let consult;
 turnHandler=(_text,_retry,_action,_turn,options)=>{consult=text=>options.onConsultationReply({text});return pending.promise};
 const baseFetch=fetcher;fetcher=async(url,init)=>{if(url==='/api/voice/speech')spoken.push(JSON.parse(init.body).text);return baseFetch(url,init)};
 const close=await mount();try{
  await act(async()=>hook.start());spoken.length=0;await act(async()=>hook.submit('A relaxed trip please'));
  await act(async()=>{consult('What do you enjoy doing on holiday?');consult('Duplicate question?');await new Promise(r=>setTimeout(r,20))});
  assert.deepEqual(spoken,['What do you enjoy doing on holiday?']);
  await act(async()=>{pending.resolve({text:'Silent final acknowledgement'});await new Promise(r=>setTimeout(r,20))});
  assert.equal(hook.phase,'listening');assert.equal(spoken.length,1);
 }finally{pending.resolve({text:'Done'});await close()}
});

test('Stop invalidates a late consultation callback and its final reply',async()=>{
 setup();const pending=deferred(),spoken=[];let consult;
 turnHandler=(_text,_retry,_action,_turn,options)=>{consult=text=>options.onConsultationReply({text});return pending.promise};
 const baseFetch=fetcher;fetcher=async(url,init)=>{if(url==='/api/voice/speech')spoken.push(JSON.parse(init.body).text);return baseFetch(url,init)};
 const close=await mount();try{
  await act(async()=>hook.start());spoken.length=0;await act(async()=>hook.submit('Plan please'));await act(async()=>hook.cutOff());
  await act(async()=>{consult('Stale consultation');pending.resolve({text:'Stale final'});await new Promise(r=>setTimeout(r,20))});assert.deepEqual(spoken,[]);
 }finally{pending.resolve({text:'Done'});await close()}
});


test('SpeechStarted blocks a delayed old hard endpoint until new stable words arrive',async()=>{
 setup();const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{await act(async()=>hook.start());clock=fakeSpeechGraceClock();const receive=msg=>socket.onmessage({data:JSON.stringify(msg)});const stable=transcript=>receive({type:'Results',is_final:true,speech_final:false,channel:{alternatives:[{transcript,confidence:.99}]}});
 await act(async()=>{stable('Our budget is twelve hundred euros.');receive({type:'Results',is_final:true,speech_final:true,channel:{alternatives:[{transcript:'',confidence:1}]}});clock.tick(300);receive({type:'SpeechStarted'});receive({type:'UtteranceEnd'});clock.tick(1500)});assert.equal(calls.length,0,'resumption with no interim yet must still block an old endpoint');
 await act(async()=>{stable('Actually fifteen hundred euros.');receive({type:'UtteranceEnd'})});assert.deepEqual(calls,['Our budget is twelve hundred euros. Actually fifteen hundred euros.']);
 }finally{await close();clock?.restore()}
});

test('avatar failure preserves microphone and conversation, plays same ElevenLabs PCM locally, Stop clears it',async()=>{
 setup();const close=await mount();let tts=0;const old=fetcher;
 try{
  await act(async()=>hook.start());const renderer=latestRenderer;const starts=sessionStarts;
  await act(async()=>{renderer.events.error('fixture outage');renderer.events.error('repeat outage');});
  assert.equal(hook.avatarUnavailable,true);assert.equal(hook.active,true);assert.equal(hook.connected,true);assert.equal(track.stops,0);assert.equal(sessionStarts,starts);
  fetcher=async(url,init)=>{if(url!=='/api/voice/speech')return old(url,init);tts++;let sent=false;return {ok:true,body:{getReader:()=>({read:async()=>sent?{done:true}:(sent=true,{done:false,value:new Uint8Array([0,32,0,224])}),cancel:async()=>{}})}};};
  await act(async()=>{hook.submit('I enjoy art galleries.');await new Promise(r=>setTimeout(r,150));});
  assert.equal(tts,1);assert.equal(pcmNodes.length,1);assert.equal(sessionStarts,starts);assert.equal(track.stops,0);
  await act(async()=>hook.stop());assert.equal(track.stops,1);assert.ok(pcmNodes.every(n=>n.stopped));assert.equal(hook.active,false);
 }finally{await close();}
});

test('startup avatar failure releases pending renderer start and continues microphone setup immediately',async()=>{
 setup();const close=await mount();startWait=deferred();let starting;
 try{
  await act(async()=>{starting=hook.start();await new Promise(r=>setImmediate(r));});
  assert.ok(latestRenderer);await act(async()=>{latestRenderer.events.startup_error('Fixture startup failure');await starting;});
  assert.equal(hook.avatarUnavailable,true);assert.equal(hook.connected,true);assert.equal(track.stops,0);assert.equal(sessionStarts,1);
 }finally{startWait?.resolve();startWait=null;await close();}
});

test('uncertain renderer send is dropped and only later PCM uses browser without another TTS call',async()=>{
 setup();const close=await mount();let tts=0;const old=fetcher;
 try{
  await act(async()=>hook.start());sendFailureOnce=true;
  fetcher=async(url,init)=>{if(url!=='/api/voice/speech')return old(url,init);tts++;let count=0;return {ok:true,body:{getReader:()=>({read:async()=>count++<2?{done:false,value:new Uint8Array([0,32,0,224])}:{done:true},cancel:async()=>{}})}};};
  await act(async()=>{hook.submit('I enjoy museums.');await new Promise(r=>setTimeout(r,150));});
  assert.equal(tts,1);assert.equal(pcmNodes.length,1,'first uncertain packet must not be replayed');assert.equal(hook.avatarUnavailable,true);assert.equal(track.stops,0);assert.equal(sessionStarts,1);
 }finally{await close();}
});

test('microphone recovery discards uncommitted fragments instead of stitching them onto the next utterance',async()=>{
 setup();const ordinary=fetcher;fetcher=(url,init)=>url==='/api/voice/status'?Promise.resolve({ok:true,status:200,text:async()=>JSON.stringify({configured:true,inputTransport:'livekit-noise'}),json:async()=>({configured:true,inputTransport:'livekit-noise'})}):ordinary(url,init);
 const calls=[];turnHandler=async text=>{calls.push(text);return undefined};const close=await mount();let clock;
 try{await act(async()=>hook.start());assert.ok(noiseOptions);clock=fakeSpeechGraceClock();
  const result=text=>noiseOptions.onMessage({data:JSON.stringify({type:'Results',is_final:true,speech_final:true,channel:{alternatives:[{transcript:text,confidence:.99}]}})});
  await act(async()=>result('An unfinished change before the connection break'));
  await act(async()=>{noiseOptions.onRecoveryState('reconnecting');clock.tick(1500)});assert.equal(hook.inputRecovering,true);assert.deepEqual(calls,[]);
  await act(async()=>{noiseOptions.onRecoveryState('ready');result('Keep my existing budget.');clock.tick(750)});assert.equal(hook.inputRecovering,false);assert.deepEqual(calls,['Keep my existing budget.']);
  const late=noiseOptions.onRecoveryState;await act(async()=>hook.stop());await act(async()=>late('reconnecting'));assert.equal(hook.inputRecovering,false);
 }finally{clock?.restore();await close();}
});


test('speculative work starts on soft endpoint without submitting unfinished speech and invalidates on resumption',async()=>{
 setup();const draft=[],commits=[];speculationHandler=text=>draft.push(text);turnHandler=async text=>{commits.push(text);return undefined};const close=await mount();let clock;
 try{await act(async()=>hook.start());clock=fakeSpeechGraceClock();const receive=m=>socket.onmessage({data:JSON.stringify(m)});const stable=text=>receive({type:'Results',is_final:true,speech_final:true,channel:{alternatives:[{transcript:text,confidence:.99}]}});
 await act(async()=>stable('Our budget is five thousand five hundred euros.'));assert.equal(draft.at(-1),'Our budget is five thousand five hundred euros.');assert.deepEqual(commits,[]);
 await act(async()=>{clock.tick(300);receive({type:'SpeechStarted'});receive({type:'Results',is_final:false,channel:{alternatives:[{transcript:'actually',confidence:.99}]}})});assert.equal(draft.at(-1),undefined);assert.deepEqual(commits,[]);
 await act(async()=>{stable('Actually five thousand two hundred fifty euros.');clock.tick(750)});assert.equal(commits.length,1);assert.match(commits[0],/five thousand five hundred.*five thousand two hundred fifty/);
 await act(async()=>hook.toggleMute());assert.equal(draft.at(-1),undefined);await act(async()=>hook.stop());assert.equal(draft.at(-1),undefined);
 }finally{clock?.restore();await close()}
});
