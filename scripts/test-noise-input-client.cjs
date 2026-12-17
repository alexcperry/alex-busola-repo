const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const path=require('node:path'),root=path.resolve(__dirname,'..'),ts=require('typescript');
const source=fs.readFileSync(root+'/src/lib/noise-input-client.ts','utf8'),code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const wait=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
function load(fetcher,Room,diagnosticEvents,clock=Date,timers={setTimeout,clearTimeout}){const exports={};vm.runInNewContext(code,{exports,require:name=>{assert.equal(name,'livekit-client');return {Room,RoomEvent:{DataReceived:'data',Reconnecting:'reconnecting',SignalReconnecting:'signalReconnecting',Disconnected:'disconnected',ParticipantDisconnected:'left'},ParticipantKind:{AGENT:4},Track:{Source:{Microphone:2}}};},fetch:fetcher,crypto:{randomUUID:()=> 'fixture-attempt-123456',subtle:require('node:crypto').webcrypto.subtle},Date:clock,AbortSignal,TextDecoder,TextEncoder,Uint8Array,JSON,Error,setTimeout:timers.setTimeout,clearTimeout:timers.clearTimeout,Promise,performance,window:diagnosticEvents?{CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},dispatchEvent:event=>diagnosticEvents.push(event)}:undefined});return exports;}
function fakeClock(start=Date.now()){
 let now=start,next=0;const jobs=new Map();
 class Clock extends Date{static now(){return now;}}
 return {Date:Clock,pending:()=>jobs.size,setTimeout(fn,delay){const id=++next;jobs.set(id,{at:now+delay,fn});return id;},clearTimeout(id){jobs.delete(id);},async advance(ms){const target=now+ms;for(;;){const due=[...jobs].filter(([,job])=>job.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;now=due[1].at;jobs.delete(due[0]);due[1].fn();await Promise.resolve();}now=target;await Promise.resolve();}};
}
const grant={url:'wss://fixture.invalid',token:'fixture-token',nonce:'fixture-nonce',sessionId:'fixture-session',identity:'fixture-traveler',room:'fixture-room',expiresAt:Date.now()+60000};
test('independent: cancelling after issuance but before grant delivery cleans the same startup attempt',async()=>{
 let lease,posts=0,deletes=0;const response=wait();
 const api=load(async(_url,init)=>{const body=JSON.parse(init.body);if(init.method==='POST'){posts++;lease={attemptId:body.attemptId,sessionId:grant.sessionId};return response.promise;}deletes++;if(lease&&(lease.attemptId===body.attemptId||lease.sessionId===body.sessionId))lease=null;return Response.json({closed:true});},class{});
 const controller=new AbortController(),opening=api.openNoiseInput({track:{},signal:controller.signal,onMessage(){},onFailure(){}});await Promise.resolve();controller.abort();await Promise.resolve();response.resolve(Response.json(grant));await assert.rejects(opening);
 assert.equal(lease,null);assert.equal(posts,1);assert.equal(deletes,1);
});
test('independent: permanent assigned worker departure fails once after bounded same-room grace without replacement',async()=>{
 let room,failures=0,posts=0,deletes=0;const clock=fakeClock(),recovery=[];
 class FakeRoom{constructor(){room=this;this.handlers={};this.localParticipant={publishTrack:async()=>{queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent-fixture',kind:4},undefined,'busola-noise-v1'));}};}on(event,fn){this.handlers[event]=fn;}async connect(){}async disconnect(){this.handlers.disconnected?.();}}
 const api=load(async(_url,init)=>{if(init.method==='POST'){posts++;return Response.json({...grant,expiresAt:clock.Date.now()+60000});}deletes++;return Response.json({closed:true});},FakeRoom,undefined,clock.Date,clock);
 const controller=new AbortController(),connection=await api.openNoiseInput({track:{},signal:controller.signal,onMessage(){},onFailure(){failures++;},onRecoveryState:state=>recovery.push(state)});
 room.handlers.left({identity:'agent-fixture',kind:4});assert.equal(failures,0);assert.deepEqual(recovery,['reconnecting']);await clock.advance(9999);assert.equal(failures,0);await clock.advance(1);await connection.close();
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

async function departureFixture({expiresIn=60000,diagnostics,recoveryObserver}={}){
 const clock=fakeClock(),stats={posts:0,deletes:0,connects:0,disconnects:0,failures:0,messages:[],recovery:[]},controller=new AbortController();let room;
 class FakeRoom{constructor(){room=this;this.handlers={};this.localParticipant={publishTrack:async()=>queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent-fixture',kind:4},undefined,'busola-noise-v1'))};}on(event,fn){this.handlers[event]=fn;}async connect(){stats.connects++;}async disconnect(){stats.disconnects++;this.handlers.disconnected?.(1);}}
 const api=load(async(_url,init)=>{if(init.method==='POST'){stats.posts++;return Response.json({...grant,expiresAt:clock.Date.now()+expiresIn});}stats.deletes++;return Response.json({closed:true});},FakeRoom,diagnostics,clock.Date,clock);
 const connection=await api.openNoiseInput({track:{},signal:controller.signal,onMessage:event=>stats.messages.push(JSON.parse(event.data)),onFailure:()=>stats.failures++,onRecoveryState:state=>{stats.recovery.push(state);recoveryObserver?.(state);}});
 const packet=(value,identity='agent-fixture',kind=4)=>room.handlers.data(new TextEncoder().encode(JSON.stringify({nonce:grant.nonce,...value})),{identity,kind},undefined,'busola-noise-v1');
 return {clock,stats,controller,connection,room,packet};
}

test('another agent departure cannot terminate an already assigned microphone worker',async()=>{
 const f=await departureFixture();f.room.handlers.left({identity:'unrelated-agent',kind:4});f.room.handlers.left({identity:'another-traveler',kind:0});
 await f.clock.advance(10001);assert.equal(f.stats.failures,0);assert.equal(f.stats.deletes,0);assert.deepEqual(f.stats.recovery,[]);
 f.packet({type:'Results',sequence:2,text:'A genuine next transcript.'});assert.equal(f.stats.messages.length,1);
 await f.connection.close();assert.equal(f.stats.posts,1);assert.equal(f.stats.connects,1);assert.equal(f.stats.deletes,1);
});

test('assigned worker recovery accepts only continued guarded packets in the same room and lease',async()=>{
 const f=await departureFixture();f.packet({type:'Results',sequence:2,text:'Before departure.'});f.room.handlers.left({identity:'agent-fixture',kind:4});
 await f.clock.advance(5000);assert.equal(f.stats.failures,0);assert.deepEqual(f.stats.recovery,['reconnecting']);
 f.packet({type:'Results',sequence:3,text:'After recovery.'});f.packet({type:'Results',sequence:3,text:'Duplicate must be ignored.'});
 assert.deepEqual(f.stats.recovery,['reconnecting','ready']);assert.equal(f.stats.messages.length,2);assert.equal(f.stats.messages[1].text,'After recovery.');
 await f.clock.advance(10001);assert.equal(f.stats.failures,0);assert.equal(f.stats.deletes,0);assert.equal(f.stats.posts,1);assert.equal(f.stats.connects,1);await f.connection.close();
});

test('foreign, wrong-nonce, replayed and non-agent packets cannot cancel assigned-worker grace',async()=>{
 const f=await departureFixture();f.room.handlers.left({identity:'agent-fixture',kind:4});
 f.packet({type:'Results',sequence:2},'foreign-agent');f.packet({type:'Results',sequence:2,nonce:'wrong-nonce'});f.packet({type:'Ready',sequence:1});f.packet({type:'Results',sequence:2},'agent-fixture',0);
 await f.clock.advance(10000);await f.connection.close();assert.equal(f.stats.failures,1);assert.equal(f.stats.messages.length,0);assert.deepEqual(f.stats.recovery,['reconnecting']);assert.equal(f.stats.posts,1);assert.equal(f.stats.deletes,1);
});

test('repeated assigned-worker departures never extend the original ten-second grace',async()=>{
 const f=await departureFixture();f.room.handlers.left({identity:'agent-fixture',kind:4});await f.clock.advance(9000);f.room.handlers.left({identity:'agent-fixture',kind:4});
 await f.clock.advance(999);assert.equal(f.stats.failures,0);await f.clock.advance(1);await f.connection.close();assert.equal(f.stats.failures,1);assert.deepEqual(f.stats.recovery,['reconnecting']);assert.equal(f.stats.posts,1);assert.equal(f.stats.deletes,1);
});

test('assigned-worker grace cannot outlive the existing session expiry',async()=>{
 const f=await departureFixture({expiresIn:2500});await f.clock.advance(2000);f.room.handlers.left({identity:'agent-fixture',kind:4});
 await f.clock.advance(499);assert.equal(f.stats.failures,0);await f.clock.advance(1);await f.connection.close();assert.equal(f.stats.failures,1);assert.equal(f.stats.posts,1);assert.equal(f.stats.deletes,1);
});

for(const action of ['close','abort'])test(action+' cancels pending worker grace without another failure or lease',async()=>{
 const f=await departureFixture();f.room.handlers.left({identity:'agent-fixture',kind:4});
 if(action==='abort')f.controller.abort();await f.connection.close();await f.clock.advance(20000);
 assert.equal(f.stats.failures,0);assert.equal(f.stats.posts,1);assert.equal(f.stats.deletes,1);assert.equal(f.stats.disconnects,1);assert.deepEqual(f.stats.recovery,['reconnecting']);
});

for(const stoppingState of ['reconnecting','ready'])test('Stop during the '+stoppingState+' callback cancels grace and suppresses resumed transcripts',async()=>{
 let f;f=await departureFixture({recoveryObserver:state=>{if(state===stoppingState)f.controller.abort();}});f.room.handlers.left({identity:'agent-fixture',kind:4});
 if(stoppingState==='ready')f.packet({type:'Results',sequence:2,text:'Must not be delivered after Stop.'});
 await f.connection.close();assert.equal(f.clock.pending(),0);await f.clock.advance(20000);assert.equal(f.stats.failures,0);assert.equal(f.stats.messages.length,0);assert.equal(f.stats.posts,1);assert.equal(f.stats.deletes,1);
});

for(const fault of ['sequence-gap','worker-error'])test(fault+' still fails immediately during worker grace',async()=>{
 const f=await departureFixture();f.room.handlers.left({identity:'agent-fixture',kind:4});
 f.packet(fault==='sequence-gap'?{type:'Results',sequence:3}:{type:'Error',sequence:2,code:'speech_input_unavailable'});
 assert.equal(f.stats.failures,1);await f.connection.close();await f.clock.advance(10000);assert.equal(f.stats.failures,1);assert.equal(f.stats.messages.length,0);assert.equal(f.stats.posts,1);assert.equal(f.stats.deletes,1);
});

test('departure diagnostics contain salted fingerprints, finite kind and timestamps without raw identities',async()=>{
 const diagnostics=[],received=wait();diagnostics.push=function(event){const result=Array.prototype.push.call(this,event);if(this.filter(row=>row.detail.stage==='noise_input_participant_departed').length===2)received.resolve();return result;};
 const f=await departureFixture({diagnostics}),timestamp=f.clock.Date.now();
 f.room.handlers.left({identity:'private-unrelated-worker',kind:4});f.room.handlers.left({identity:'agent-fixture',kind:4});await received.promise;await f.connection.close();
 const departures=diagnostics.filter(event=>event.detail.stage==='noise_input_participant_departed').map(event=>event.detail);assert.equal(departures.length,2);
 for(const event of departures){assert.ok(Number.isFinite(event.at));assert.equal(event.timestamp,timestamp);assert.equal(event.kind,'agent');assert.match(event.identityHash,/^[a-f0-9]{24}$/);}
 assert.deepEqual(departures.map(event=>event.assigned).sort(),[false,true]);
 const expected=require('node:crypto').createHash('sha256').update('fixture-attempt-123456:private-unrelated-worker').digest('hex').slice(0,24);assert.equal(departures.find(event=>!event.assigned).identityHash,expected);
 assert.doesNotMatch(JSON.stringify(diagnostics),/private-unrelated-worker|agent-fixture|fixture-token|fixture-nonce|fixture-session|fixture-room/);
});

test('transport reconnect clears pending speech and resumes only on verified input, without another lease',async()=>{
 let room,posts=0;const states=[],messages=[];
 class FakeRoom{constructor(){room=this;this.handlers={};this.localParticipant={publishTrack:async()=>queueMicrotask(()=>this.handlers.data(new TextEncoder().encode(JSON.stringify({type:'Ready',nonce:grant.nonce,sequence:1})),{identity:'agent',kind:4},undefined,'busola-noise-v1'))};}on(e,f){this.handlers[e]=f;}async connect(){}async disconnect(){}}
 const api=load(async(_u,i)=>{if(i.method==='POST'){posts++;return Response.json(grant);}return Response.json({closed:true});},FakeRoom);
 const connection=await api.openNoiseInput({track:{},signal:new AbortController().signal,onMessage:e=>messages.push(e),onFailure(){assert.fail('unexpected failure');},onRecoveryState:s=>states.push(s)});
 room.handlers.signalReconnecting();room.handlers.reconnecting();room.handlers.reconnecting();assert.deepEqual(states,['reconnecting']);
 const send=(identity,sequence)=>room.handlers.data(new TextEncoder().encode(JSON.stringify({type:'UtteranceEnd',nonce:grant.nonce,sequence})),{identity,kind:4},undefined,'busola-noise-v1');
 send('foreign',2);assert.deepEqual(states,['reconnecting']);send('agent',2);assert.deepEqual(states,['reconnecting','ready']);assert.equal(messages.length,1);assert.equal(posts,1);
 await connection.close();room.handlers.reconnecting();assert.deepEqual(states,['reconnecting','ready']);
});
