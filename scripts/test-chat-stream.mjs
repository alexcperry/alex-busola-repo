import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
const code=ts.transpileModule(readFileSync(new URL('../src/lib/chat-stream.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function load(){
 const callbacks=new Map(),delays=[];let next=0;const exports={};
 vm.runInNewContext(code,{module:{exports},exports,ReadableStream,Response,TextEncoder,TextDecoder,AbortController,DOMException,setInterval:(fn,delay)=>{delays.push(delay);callbacks.set(++next,fn);return next;},clearInterval:id=>callbacks.delete(id)});
 return {...exports,timers:{callbacks,delays,tick:()=>{for(const fn of callbacks.values())fn();}}};
}
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
const decode=bytes=>new TextDecoder().decode(bytes);
const event=(name,value,ending='\n')=>`event: ${name}${ending}data: ${JSON.stringify(value)}${ending}${ending}`;
const wire=chunks=>new Response(new ReadableStream({start(controller){for(const chunk of chunks)controller.enqueue(typeof chunk==='string'?new TextEncoder().encode(chunk):chunk);controller.close();}}),{headers:{'Content-Type':'text/event-stream'}});
function instrument(signal){const listeners=new Set(),add=signal.addEventListener.bind(signal),remove=signal.removeEventListener.bind(signal);signal.addEventListener=(type,fn,...args)=>{if(type==='abort')listeners.add(fn);add(type,fn,...args);};signal.removeEventListener=(type,fn,...args)=>{if(type==='abort')listeners.delete(fn);remove(type,fn,...args);};return listeners;}

test('the server starts before work finishes, sends comment heartbeats and transports only actual progress',async()=>{
 const {createChatEventStream,timers}=load(),request=new AbortController(),listeners=instrument(request.signal),hold=deferred();let progress;
 const response=createChatEventStream(request.signal,async(_signal,emit)=>{progress=emit;return hold.promise;});
 assert.match(response.headers.get('content-type'),/^text\/event-stream/);assert.match(response.headers.get('cache-control'),/no-transform/);
 const reader=response.body.getReader();assert.match(decode((await reader.read()).value),/^event: started\ndata: \{\}/);
 assert.equal(typeof progress,'function');assert.ok(timers.delays.every(ms=>ms<=10000));
 timers.tick();const heartbeat=decode((await reader.read()).value);assert.equal(heartbeat,': keepalive\n\n');assert.doesNotMatch(heartbeat,/data:|progress|reply/);
 progress('searching_sources');assert.match(decode((await reader.read()).value),/event: progress\ndata: \{"stage":"searching_sources"\}/);
 hold.resolve(Response.json({reply:'A sourced proposal.'}));const final=decode((await reader.read()).value);assert.match(final,/event: result/);assert.match(final,/"status":200/);assert.match(final,/A sourced proposal/);assert.equal((await reader.read()).done,true);
 assert.equal(timers.callbacks.size,0);assert.equal(listeners.size,0);
});

test('the browser parser handles byte-split UTF8, CRLF, multiline data and comments without invented content',async()=>{
 const {readChatEventStream}=load(),stages=[];
 const raw=event('started',{},'\r\n')+': keepalive\r\n\r\n'+event('progress',{stage:'building_itinerary'},'\r\n')+'event: result\r\ndata: {"status":200,\r\ndata: "body":{"reply":"Olá — こんにちは 🎉"}}\r\n\r\n';
 const bytes=new TextEncoder().encode(raw),chunks=[...bytes].map(v=>new Uint8Array([v]));
 const result=await readChatEventStream(wire(chunks),{onProgress:stage=>stages.push(stage)});
 assert.equal(result.reply,'Olá — こんにちは 🎉');assert.deepEqual(stages,['building_itinerary']);
});

test('a streamed conflict preserves its public error and never resolves as a successful reply',async()=>{
 const {createChatEventStream,readChatEventStream}=load();
 const response=createChatEventStream(new AbortController().signal,async()=>Response.json({error:'The conversation changed. Reopen it.'},{status:409}));
 await assert.rejects(readChatEventStream(response),/The conversation changed\. Reopen it\./);
 await assert.rejects(readChatEventStream(wire([event('result',{status:200,body:{error:'A public failure.'}})])),/A public failure/);
});

test('thrown work errors become a generic result with no provider text or secrets',async()=>{
 const {createChatEventStream,readChatEventStream}=load();
 const response=createChatEventStream(new AbortController().signal,async()=>{throw Error('provider-secret-do-not-display');});
 const raw=await response.text();assert.match(raw,/"status":503/);assert.doesNotMatch(raw,/provider-secret|do-not-display/);
 await assert.rejects(readChatEventStream(wire([raw])),/temporarily unavailable/);
});

test('malformed, duplicate, incomplete and over-limit event streams fail without JSON or template fallback',async()=>{
 const {readChatEventStream}=load();
 const final=event('result',{status:200,body:{reply:'Valid once.'}});
 for(const raw of [event('started',{}),final+final,'event: result\ndata: not-json\n\n',event('result',{status:'200',body:{}}),event('progress',{stage:'bad\nstage'}),final+event('progress',{stage:'answering'}),final.trimEnd()])await assert.rejects(readChatEventStream(wire([raw])));
 await assert.rejects(readChatEventStream(wire([new Uint8Array([0xc3])])),/stream/);
 await assert.rejects(readChatEventStream(wire([': '+ 'x'.repeat(1_000_001)+'\n\n'])),/too large/);
});

test('cancelling the consumer aborts the work signal, clears resources and suppresses late output and commits',async()=>{
 const {createChatEventStream,timers}=load(),request=new AbortController(),listeners=instrument(request.signal),hold=deferred();let active,commits=0;
 const response=createChatEventStream(request.signal,async(signal,emit)=>{active=signal;await hold.promise;emit('answering');signal.throwIfAborted();commits++;return Response.json({reply:'Late reply.'});});
 const reader=response.body.getReader();await reader.read();await reader.cancel('User stopped');assert.equal(active.aborted,true);assert.equal(request.signal.aborted,false);assert.equal(timers.callbacks.size,0);assert.equal(listeners.size,0);
 hold.resolve();await new Promise(r=>setTimeout(r,0));assert.equal(commits,0);assert.equal((await reader.read()).done,true);
});

test('a browser abort cancels a pending read and propagates to work without saving a late reply',async()=>{
 const {createChatEventStream,readChatEventStream,timers}=load(),request=new AbortController(),browser=new AbortController(),hold=deferred();let active,commits=0;const stages=[];
 const response=createChatEventStream(request.signal,async(signal,emit)=>{active=signal;emit('searching_sources');await hold.promise;emit('answering');signal.throwIfAborted();commits++;return Response.json({reply:'Late reply.'});});
 const read=readChatEventStream(response,{signal:browser.signal,onProgress:stage=>{stages.push(stage);browser.abort();}});
 await assert.rejects(read,error=>error.name==='AbortError');assert.equal(active.aborted,true);assert.equal(timers.callbacks.size,0);
 hold.resolve();await new Promise(r=>setTimeout(r,0));assert.equal(commits,0);assert.deepEqual(stages,['searching_sources']);
});

test('an aborted incoming request does no work, and aborting during work does not emit a final result',async()=>{
 const {createChatEventStream,timers}=load();let calls=0;const stopped=new AbortController();stopped.abort();
 const empty=createChatEventStream(stopped.signal,async()=>{calls++;return Response.json({});});await assert.rejects(empty.text());assert.equal(calls,0);
 const request=new AbortController(),hold=deferred();let active;
 const response=createChatEventStream(request.signal,async signal=>{active=signal;await hold.promise;signal.throwIfAborted();return Response.json({reply:'Not emitted.'});});
 const reader=response.body.getReader();await reader.read();request.abort();await assert.rejects(reader.read());assert.equal(active.aborted,true);assert.equal(timers.callbacks.size,0);hold.resolve();
});

test('ordinary JSON responses preserve their existing success and error behavior',async()=>{
 const {readChatEventStream}=load();assert.equal((await readChatEventStream(Response.json({reply:'JSON response.'}))).reply,'JSON response.');
 await assert.rejects(readChatEventStream(Response.json({error:'JSON conflict.'},{status:409})),/JSON conflict/);
});


test('aborting from progress suppresses later events already buffered in the same network chunk',async()=>{
 const {readChatEventStream}=load(),controller=new AbortController(),seen=[];
 const raw=event('progress',{stage:'understanding_request'})+event('progress',{stage:'answering'})+event('result',{status:200,body:{reply:'Already buffered but cancelled.'}});
 await assert.rejects(readChatEventStream(wire([raw]),{signal:controller.signal,onProgress:stage=>{seen.push(stage);controller.abort();}}),e=>e.name==='AbortError');assert.deepEqual(seen,['understanding_request']);
});

test('consultation transport remains distinct from acceptance and rejects duplicate delivery',async()=>{
 const {readChatEventStream}=load(),q={kind:'consultation',requestId:'req',turnId:'turn',revision:1,deliveryId:'delivery',reply:'What pace do you prefer?',question:true},seen=[];
 const out=await readChatEventStream(wire([event('consultation',q),event('result',{status:200,body:{reply:'Pending extraction failed.',aiStatus:'unavailable',consultationDeliveryId:'delivery',consultationFollowup:'failure'}})]),{onConsultationResult:q=>seen.push(q)});assert.equal(seen.length,1);assert.equal(out.aiStatus,'unavailable');const duplicates=[];await readChatEventStream(wire([event('consultation',q),event('consultation',q),event('result',{status:200,body:{}})]),{onConsultationResult:q=>duplicates.push(q)});assert.equal(duplicates.length,1);await assert.rejects(readChatEventStream(wire([event('consultation',q),event('consultation',{...q,reply:'Different?'}),event('result',{status:200,body:{}})])));
});

test('an HTTP error cannot dispatch a consultation before its terminal failure',async()=>{
 const {readChatEventStream}=load(),q={kind:'consultation',requestId:'req',turnId:'turn',revision:1,deliveryId:'delivery',reply:'What pace do you prefer?',question:true};let calls=0;const source=wire([event('consultation',q),event('result',{status:503,body:{error:'Unavailable'}})]);const bad=new Response(source.body,{status:503,headers:source.headers});await assert.rejects(readChatEventStream(bad,{onConsultationResult:()=>calls++}));assert.equal(calls,0);
});
