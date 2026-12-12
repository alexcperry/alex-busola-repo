const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const path=require('node:path'),root=path.resolve(__dirname,'..'),ts=require('typescript');
const source=fs.readFileSync(root+'/src/lib/noise-input-client.ts','utf8'),code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const wait=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
function load(fetcher,Room,diagnosticEvents,clock=Date){const exports={};vm.runInNewContext(code,{exports,require:name=>{assert.equal(name,'livekit-client');return {Room,RoomEvent:{DataReceived:'data',Disconnected:'disconnected',ParticipantDisconnected:'left'},ParticipantKind:{AGENT:4},Track:{Source:{Microphone:2}}};},fetch:fetcher,crypto:{randomUUID:()=> 'fixture-attempt-123456'},Date:clock,AbortSignal,TextDecoder,Uint8Array,JSON,Error,setTimeout,clearTimeout,Promise,performance,window:diagnosticEvents?{CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},dispatchEvent:event=>diagnosticEvents.push(event)}:undefined});return exports;}
const grant={url:'wss://fixture.invalid',token:'fixture-token',nonce:'fixture-nonce',sessionId:'fixture-session',identity:'fixture-traveler',room:'fixture-room',expiresAt:Date.now()+60000};
test('independent: cancelling after issuance but before grant delivery cleans the same startup attempt',async()=>{
 let lease,posts=0,deletes=0;const response=wait();
 const api=load(async(_url,init)=>{const body=JSON.parse(init.body);if(init.method==='POST'){posts++;lease={attemptId:body.attemptId,sessionId:grant.sessionId};return response.promise;}deletes++;if(lease&&(lease.attemptId===body.attemptId||lease.sessionId===body.sessionId))lease=null;return Response.json({closed:true});},class{});
 const controller=new AbortController(),opening=api.openNoiseInput({track:{},signal:controller.signal,onMessage(){},onFailure(){}});await Promise.resolve();controller.abort();await Promise.resolve();response.resolve(Response.json(grant));await assert.rejects(opening);
 assert.equal(lease,null);assert.equal(posts,1);assert.equal(deletes,1);
});
test('independent: assigned worker departure fails once and cleans its room without replacement',async()=>{
 let room,failures=0,posts=0,deletes=0;
 class FakeRoom{constructor(){room=this;this.handlers={};this.localParticipant={publishTrack:async()=>{queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent-fixture',kind:4},undefined,'busola-noise-v1'));}};}on(event,fn){this.handlers[event]=fn;}async connect(){}async disconnect(){this.handlers.disconnected?.();}}
 const api=load(async(_url,init)=>{if(init.method==='POST'){posts++;return Response.json(grant);}deletes++;return Response.json({closed:true});},FakeRoom);
 const controller=new AbortController(),connection=await api.openNoiseInput({track:{},signal:controller.signal,onMessage(){},onFailure(){failures++;}});
 room.handlers.left({identity:'agent-fixture',kind:4});await new Promise(r=>setTimeout(r,0));await connection.close();
 assert.equal(failures,1);assert.equal(deletes,1);assert.equal(posts,1);
});


test('independent: an unconfirmed room DELETE is surfaced without opening a replacement',async()=>{
 let room,posts=0,deletes=0;
 class FakeRoom{constructor(){room=this;this.handlers={};this.localParticipant={publishTrack:async()=>{queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent-fixture',kind:4},undefined,'busola-noise-v1'));}};}on(event,fn){this.handlers[event]=fn;}async connect(){}async disconnect(){this.handlers.disconnected?.();}}
 const api=load(async(_url,init)=>{if(init.method==='POST'){posts++;return Response.json(grant);}deletes++;return Response.json({error:'Unknown room outcome'},{status:503});},FakeRoom);
 const connection=await api.openNoiseInput({track:{},signal:new AbortController().signal,onMessage(){},onFailure(){}});
 await assert.rejects(connection.close(),/cleanup is pending/);assert.equal(posts,1);assert.equal(deletes,1);
});
test('independent: event guard rejects foreign senders, stale packets and gaps',()=>{
 const {NoiseEventGuard}=load(()=>{},class{}),guard=new NoiseEventGuard('fixture-nonce');
 const packet=(type,sequence,nonce='fixture-nonce')=>({type,sequence,nonce});
 assert.equal(guard.accept(packet('Ready',1),'traveler',false),null);
 assert.equal(guard.accept(packet('Ready',1,'other-nonce'),'agent-A',true),null);
 assert.ok(guard.accept(packet('Ready',1),'agent-A',true));
 assert.equal(guard.accept(packet('Results',2),'agent-B',true),null);
 assert.equal(guard.accept(packet('Ready',1),'agent-A',true),null);
 assert.throws(()=>guard.accept(packet('Results',3),'agent-A',true),/lost its place/);
});

test('noise failure diagnostics expose only a finite reason and timing, never worker payloads',async()=>{
 let room;const diagnostics=[];
 class FakeRoom{constructor(){room=this;this.handlers={};this.localParticipant={publishTrack:async()=>queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent-fixture',kind:4},undefined,'busola-noise-v1'))};}on(event,fn){this.handlers[event]=fn;}async connect(){}async disconnect(){this.handlers.disconnected?.();}}
 const api=load(async(_url,init)=>Response.json(init.method==='POST'?grant:{closed:true}),FakeRoom,diagnostics);
 const connection=await api.openNoiseInput({track:{},signal:new AbortController().signal,onMessage(){},onFailure(){}});
 room.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Error',nonce:grant.nonce,sequence:2,message:'private-provider-payload'})),{identity:'agent-fixture',kind:4},undefined,'busola-noise-v1');await connection.close();
 assert.equal(diagnostics.length,1);assert.equal(diagnostics[0].detail.reason,'worker_error');assert.equal(diagnostics[0].detail.stage,'noise_input_failed');assert.ok(Number.isFinite(diagnostics[0].detail.at));assert.doesNotMatch(JSON.stringify(diagnostics),/private-provider-payload|fixture-token|fixture-nonce/);
});

test('disconnect diagnostics retain only known numeric protocol values and do not restart',async()=>{
 let room,posts=0,deletes=0,failures=0;const diagnostics=[];
 class FakeRoom{constructor(){room=this;this.handlers={};this.localParticipant={publishTrack:async()=>queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent',kind:4},undefined,'busola-noise-v1'))};}on(e,f){this.handlers[e]=f;}async connect(){}async disconnect(){this.handlers.disconnected?.(1);}}
 const api=load(async(_u,i)=>{if(i.method==='POST'){posts++;return Response.json(grant);}deletes++;return Response.json({closed:true});},FakeRoom,diagnostics);
 for(const bad of [undefined,null,'private-token',NaN,Infinity,-1,17,1.5,{}])assert.equal(api.finiteDisconnectReason(bad),null);
 for(const code of [0,1,5,9,14,16])assert.equal(api.finiteDisconnectReason(code),code);
 const connection=await api.openNoiseInput({track:{},signal:new AbortController().signal,onMessage(){},onFailure(){failures++;}});
 room.handlers.disconnected(5);await connection.close();assert.equal(diagnostics.length,1);assert.equal(diagnostics[0].detail.disconnectReason,5);assert.equal(failures,1);assert.equal(posts,1);assert.equal(deletes,1);assert.doesNotMatch(JSON.stringify(diagnostics),/fixture-token|fixture-nonce/);
});

test('same-room recovery retry decisions are bounded and stop after close',async()=>{
 let room,options,posts=0,deletes=0;const aborter=new AbortController();
 class FakeRoom{constructor(value){room=this;options=value;this.handlers={};this.localParticipant={publishTrack:async()=>queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent',kind:4},undefined,'busola-noise-v1'))};}on(e,f){this.handlers[e]=f;}async connect(){}async disconnect(){}}
 const api=load(async(_u,i)=>{if(i.method==='POST'){posts++;return Response.json({...grant,expiresAt:Date.now()+60000});}deletes++;return Response.json({closed:true});},FakeRoom);
 const connection=await api.openNoiseInput({track:{},signal:aborter.signal,onMessage:()=>{},onFailure:()=>{}});
 const retry=options.reconnectPolicy.nextRetryDelayInMs;
 assert.deepEqual([0,1,2,3,4].map(retryCount=>retry({retryCount,elapsedMs:0})),[0,500,1500,3000,null]);
 assert.equal(retry({retryCount:0,elapsedMs:10000}),null);
 assert.equal(posts,1);assert.equal(deletes,0);
 await connection.close();assert.equal(retry({retryCount:0,elapsedMs:0}),null);assert.equal(deletes,1);
});

for(const reason of ['abort','expiry'])test('same-room retry stops on '+reason+' without replacement lease',async()=>{
 let options,clock=Date.now(),posts=0,deletes=0;const aborter=new AbortController();
 class FakeDate extends Date{static now(){return clock;}}
 class FakeRoom{constructor(value){options=value;this.handlers={};this.localParticipant={publishTrack:async()=>queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent',kind:4},undefined,'busola-noise-v1'))};}on(e,f){this.handlers[e]=f;}async connect(){}async disconnect(){}}
 const api=load(async(_u,i)=>{if(i.method==='POST'){posts++;return Response.json({...grant,expiresAt:clock+60000});}deletes++;return Response.json({closed:true});},FakeRoom,undefined,FakeDate);
 const connection=await api.openNoiseInput({track:{},signal:aborter.signal,onMessage(){},onFailure(){}});
 assert.equal(options.reconnectPolicy.nextRetryDelayInMs({retryCount:0,elapsedMs:0}),0);
 if(reason==='abort')aborter.abort();else clock+=60000;
 assert.equal(options.reconnectPolicy.nextRetryDelayInMs({retryCount:0,elapsedMs:0}),null);
 await connection.close();assert.equal(posts,1);assert.equal(deletes,1);
});

test('resumed same-room packets retain sequence and duplicate prevention',()=>{
 const api=load(()=>{},class{});const guard=new api.NoiseEventGuard('n');
 assert.ok(guard.accept({type:'Ready',nonce:'n',sequence:1},'same-agent',true));
 assert.ok(guard.accept({type:'Results',nonce:'n',sequence:2},'same-agent',true));
 // Signal recovery does not reset the existing guard or replay accepted words.
 assert.equal(guard.accept({type:'Results',nonce:'n',sequence:2},'same-agent',true),null);
 assert.ok(guard.accept({type:'Results',nonce:'n',sequence:3},'same-agent',true));
 assert.throws(()=>guard.accept({type:'Results',nonce:'n',sequence:5},'same-agent',true),/lost its place/);
});
