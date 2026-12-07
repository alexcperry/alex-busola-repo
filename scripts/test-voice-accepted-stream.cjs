const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),ts=require('typescript');
const root=path.resolve(__dirname,'..');
function load(file,requireHook){const m=new Module(file);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));if(requireHook)m.require=requireHook;m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);return m.exports}
const {createChatEventStream,readChatEventStream}=load(path.join(root,'src/lib/chat-stream.ts'));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
const event=(name,value)=>`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`;
const core=()=>({aiStatus:'ready',conversationToken:'committed-token',reply:'Your budget is recorded.',spokenReply:'Your budget is recorded.',planner:{brief:{budget:5250}},intent:{budget:5250},sharedMemory:{status:'pending'},profileLearning:{status:'pending'}});
const wire=(text,status=200)=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(text));c.close()}}),{status,headers:{'Content-Type':'text/event-stream'}});

test('accepted stream delivers a complete core while the tracked tail remains unresolved',async()=>{
 const tail=deferred(),seen=deferred(),body=core(),received=[];
 const response=createChatEventStream(new AbortController().signal,async(_s,_p,_t,accept)=>{accept(body);await tail.promise;return Response.json({...body,sharedMemory:{status:'saved'},profileLearning:{status:'saved'}})});
 let ended=false;const reading=readChatEventStream(response,{onAcceptedResult:value=>{received.push(value);seen.resolve()}}).then(v=>{ended=true;return v});
 try{await seen.promise;assert.equal(ended,false);assert.equal(received.length,1);tail.resolve();const final=await reading;assert.equal(final.sharedMemory.status,'saved');assert.equal(received.length,1)}finally{tail.resolve();await reading.catch(()=>{})}
});

test('a non-success HTTP stream cannot publish an accepted reply or start speech',async()=>{
 const received=[];
 await assert.rejects(readChatEventStream(wire(event('accepted',core()),503),{onAcceptedResult:value=>received.push(value)}));
 assert.deepEqual(received,[]);
});

test('a post-commit network failure preserves the accepted core, while a pre-commit failure remains a failure',async()=>{
 const accepted=deferred(),body=core();let output;
 const response=new Response(new ReadableStream({start(c){output=c;c.enqueue(new TextEncoder().encode(event('accepted',body)))}}),{headers:{'Content-Type':'text/event-stream'}});
 const reading=readChatEventStream(response,{onAcceptedResult:()=>accepted.resolve()});await accepted.promise;output.error(Error('Injected tail transport failure'));
 assert.deepEqual(await reading,body);
 await assert.rejects(readChatEventStream(new Response(new ReadableStream({start(c){c.error(Error('Before any core'))}}),{headers:{'Content-Type':'text/event-stream'}})),/interrupted/);
});

test('Stop or a new-turn abort after accepted does not masquerade as successful old caller completion',async()=>{
 const seen=deferred(),controller=new AbortController(),body=core();let output;
 const response=new Response(new ReadableStream({start(c){output=c;c.enqueue(new TextEncoder().encode(event('accepted',body)))}}),{headers:{'Content-Type':'text/event-stream'}});
 const reading=readChatEventStream(response,{signal:controller.signal,onAcceptedResult:()=>seen.resolve()});await seen.promise;controller.abort();
 await assert.rejects(reading,{name:'AbortError'});try{output.close()}catch{}
});

test('conflicting final semantic fields cannot replace an already accepted reply, price or plan',async()=>{
 for(const patch of [{conversationToken:'different-token'},{reply:'Changed answer'},{spokenReply:'Different spoken price'},{planner:{brief:{budget:5000}}},{intent:{budget:5000}}]){
  const body=core(),received=[];
  const result=await readChatEventStream(wire(event('accepted',body)+event('result',{status:200,body:{...body,...patch}})),{onAcceptedResult:value=>received.push(value)});
  assert.deepEqual(result,body);assert.equal(received.length,1);
 }
});

test('duplicate accepted frames never dispatch speech twice or reinterpret the committed answer',async()=>{
 const body=core(),received=[];
 const result=await readChatEventStream(wire(event('accepted',body)+event('accepted',{...body,reply:'Second competing answer'})),{onAcceptedResult:value=>received.push(value)});
 assert.deepEqual(result,body);assert.equal(received.length,1);
});

// Exercise the real voice hook with synthetic browser/media adapters. It is
// proof of speech scheduling and cancellation, not real audio/provider latency.
const {JSDOM}=require('jsdom'),dom=new JSDOM('<!doctype html><body></body>',{url:'https://busola.invalid'});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
const React=require('react'),{act}=React,{createRoot}=require('react-dom/client');
let hook,turnHandler,spoken=[];
class Renderer{constructor(_t,video,audio){this.videoElement=video;this.audioElement=audio}on(){}async start(){}async stop(){}ClearBuffer(){}sendAudioData(){}}
class Socket{static OPEN=1;readyState=1;constructor(){queueMicrotask(()=>this.onopen?.())}send(){}close(){this.readyState=3}}
globalThis.WebSocket=Socket;
globalThis.AudioContext=class{sampleRate=16000;destination={};audioWorklet={addModule:async()=>{}};async resume(){}async close(){}createMediaStreamSource(){return{connect(){}}}createGain(){return{gain:{value:1},connect(){}}}};
globalThis.AudioWorkletNode=class{port={};connect(){}disconnect(){}};
Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{const track={enabled:true,readyState:'live',label:'Synthetic',stop(){this.readyState='ended'}};return{getTracks:()=>[track],getAudioTracks:()=>[track]}}},configurable:true});
dom.window.HTMLMediaElement.prototype.play=async()=>{};
globalThis.fetch=async(url,init={})=>{
 const json=value=>({ok:true,status:200,text:async()=>JSON.stringify(value),json:async()=>value});
 if(url==='/api/voice/status')return json({configured:true});
 if(url==='/api/voice/session')return json(init.method==='DELETE'?{}:{session_token:'fixture',expiresAt:Date.now()+60000});
 if(url==='/api/voice/transcription-token')return json({access_token:'fixture'});
 if(url==='/api/voice/speech'){spoken.push(JSON.parse(init.body).text);return{ok:true,body:{getReader:()=>({read:async()=>({done:true}),cancel:async()=>{}})}}}
 throw Error('Unstubbed provider request forbidden: '+url);
};
const hookFile=path.join(root,'src/hooks/useSandboxVoice.ts'),native=Module.createRequire(hookFile);
const {useSandboxVoice}=load(hookFile,name=>name==='simli-client'?{SimliClient:Renderer,LogLevel:{ERROR:0}}:native(name.startsWith('@/')?path.join(root,'src',name.slice(2)):name));
function Harness(){hook=useSandboxVoice((...args)=>turnHandler(...args),()=> 'Fixture greeting',()=>{});return React.createElement('div',{ref:hook.avatarRef})}
async function mount(){const element=document.createElement('div');document.body.appendChild(element);const renderer=createRoot(element);await act(async()=>renderer.render(React.createElement(Harness)));await act(async()=>hook.start());spoken=[];return async()=>{await act(async()=>renderer.unmount());element.remove()}}
const flush=()=>new Promise(resolve=>setTimeout(resolve,1));
async function expectListening(){const deadline=Date.now()+1000;while(hook.phase!=='listening'&&Date.now()<deadline)await act(async()=>{await flush()});assert.equal(hook.phase,'listening');}
test.after(()=>dom.window.close());

test('voice starts the committed sentence before tail completion and does not speak it again at final completion',async()=>{
 const tail=deferred();let accept;turnHandler=(_t,_r,_a,_id,options)=>{accept=options.onCommittedReply;return tail.promise};const close=await mount();
 try{
  await act(async()=>hook.submit('Keep the food tour.'));
  await act(async()=>{accept({text:'Your food tour is kept.'});await flush()});assert.deepEqual(spoken,['Your food tour is kept.']);
  await act(async()=>{tail.resolve({text:'Your food tour is kept.'});await flush()});assert.deepEqual(spoken,['Your food tour is kept.']);
 }finally{tail.resolve({text:'Done'});await close()}
});

test('Stop cancels the held tail and prevents a late accepted callback or final result from speaking',async()=>{
 const tail=deferred();let accept,signal;turnHandler=(_t,_r,_a,_id,options)=>{accept=options.onCommittedReply;signal=options.signal;return tail.promise};const close=await mount();
 try{
  await act(async()=>hook.submit('Use the revised budget.'));
  await act(async()=>{accept({text:'Your revised budget is recorded.'});await flush()});
  await act(async()=>hook.cutOff());assert.equal(signal.aborted,true);
  await act(async()=>{accept({text:'Obsolete competing reply.'});tail.resolve({text:'Obsolete late reply.'});await flush()});
  assert.deepEqual(spoken,['Your revised budget is recorded.']);await expectListening();
 }finally{tail.resolve({text:'Done'});await close()}
});

test('a new traveler turn supersedes an old held tail immediately and late old cleanup cannot replace the new reply',async()=>{
 const old=deferred(),latest=deferred(),callbacks=[],signals=[];turnHandler=(_t,_r,_a,_id,options)=>{callbacks.push(options.onCommittedReply);signals.push(options.signal);return callbacks.length===1?old.promise:latest.promise};const close=await mount();
 try{
  await act(async()=>hook.submit('Use EUR 5500.'));
  await act(async()=>{callbacks[0]({text:'The original budget is recorded.'});await flush()});
  await act(async()=>hook.submit('Actually EUR 5250.'));
  assert.equal(callbacks.length,2);assert.equal(signals[0].aborted,true);assert.equal(signals[1].aborted,false);
  await act(async()=>{callbacks[1]({text:'The corrected budget is recorded.'});latest.resolve({text:'The corrected budget is recorded.'});await flush()});
  await act(async()=>{old.resolve({text:'Obsolete original budget.'});await flush()});
  assert.deepEqual(spoken,['The original budget is recorded.','The corrected budget is recorded.']);await expectListening();
 }finally{old.resolve({text:'Done'});latest.resolve({text:'Done'});await close()}
});

test('committed speech releases listening and queued research announcements while receipt tail stays pending',async()=>{
 const tail=deferred();let accept;turnHandler=(_t,_r,_a,_id,options)=>{accept=options.onCommittedReply;return tail.promise};const close=await mount();
 try{
  await act(async()=>hook.submit('Keep our current choices.'));
  await act(async()=>{accept({text:'Your choices are retained.'});await flush()});
  await expectListening();
  await act(async()=>{hook.announce('The research team found a relevant option.');await new Promise(resolve=>setTimeout(resolve,350))});
  assert.deepEqual(spoken,['Your choices are retained.','The research team found a relevant option.']);
  await act(async()=>{tail.resolve({text:'Your choices are retained.'});await flush()});assert.equal(spoken.length,2);
 }finally{tail.resolve({text:'Done'});await close()}
});
test('consultation speech alone does not release scheduling before authoritative commit',async()=>{
 const tail=deferred();let consult;turnHandler=(_t,_r,_a,_id,options)=>{consult=options.onConsultationReply;return tail.promise};const close=await mount();
 try{
  await act(async()=>hook.submit('Plan a new trip.'));
  await act(async()=>{consult({text:'What pace would you enjoy?'});await flush()});
  assert.notEqual(hook.phase,'listening');
  await act(async()=>{tail.resolve({text:'What pace would you enjoy?'});await flush()});await expectListening();assert.equal(spoken.length,1);
 }finally{tail.resolve({text:'Done'});await close()}
});
test('a failed detached receipt tail is observed without replaying or interrupting the committed reply',async()=>{
 const tail=deferred();let accept;turnHandler=(_t,_r,_a,_id,options)=>{accept=options.onCommittedReply;return tail.promise};const close=await mount();
 try{
  await act(async()=>hook.submit('Keep the same itinerary.'));
  await act(async()=>{accept({text:'Your itinerary is retained.'});await flush()});await expectListening();
  await act(async()=>{tail.reject(Error('Synthetic receipt tail failure'));await flush()});
  assert.deepEqual(spoken,['Your itinerary is retained.']);await expectListening();assert.ok(hook.events().some(e=>e.stage==='brain_tail_failed'));
 }finally{tail.resolve({text:'Done'});await close()}
});
test('consultation can release only after its later authoritative commit and never speaks twice',async()=>{
 const tail=deferred();let consult,accept;turnHandler=(_t,_r,_a,_id,options)=>{consult=options.onConsultationReply;accept=options.onCommittedReply;return tail.promise};const close=await mount();
 try{
  await act(async()=>hook.submit('Start planning our holiday.'));
  await act(async()=>{consult({text:'Would you enjoy a relaxed pace?'});await flush()});assert.notEqual(hook.phase,'listening');
  await act(async()=>{accept({text:'The trip details are recorded.'});await flush()});await expectListening();assert.deepEqual(spoken,['Would you enjoy a relaxed pace?']);
 }finally{tail.resolve({text:'Done'});await close()}
});


test('a required clarification cannot be overwritten by ordinary research chatter',async()=>{
 turnHandler=async()=>({text:'Ready'});const close=await mount();try{
  await act(async()=>{hook.announce('Which travel dates should I use?',true);hook.announce('The research team has another finding.');await new Promise(resolve=>setTimeout(resolve,350))});
  assert.deepEqual(spoken,['Which travel dates should I use?']);
 }finally{await close()}
});
