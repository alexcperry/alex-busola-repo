import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source=readFileSync(new URL('../src/app/api/speculate/route.ts',import.meta.url),'utf8').replace(/import\((['"][^'"]+['"])\)/g,'require($1)');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({enabled=true,origin=true,memory=false}={}){
 let preview=()=>['inherited clarification: What travel dates?'];let head='head',active=false,owner='owner-a',generation='generation',shared=async()=>null;const calls=[],events=[];
 const context={resume:()=>head?{conversationToken:head,messages:[{role:'user',content:'Plan Lisbon'}]}:null,captureGeneration:()=>generation,hasActiveTurn:()=>active,load:()=>null,tokenFor:()=>null};
 const deps={
 'next/server':{NextResponse:{json:(x,o)=>Response.json(x,o)}},
 '@/lib/sandbox-guard.mjs':{sandboxEnabled:()=>true,allowedOrigin:()=>origin},
 '@/lib/traveler-session':{withTravelerSession:(_r,f)=>f(),travelerContext:()=>({scope:owner})},
 '@/lib/trip-conversation':{conversationForTrip:()=>context},
 '@/lib/store':{store:{getTrip:id=>id==='known'?{}:null,getProfile:()=>({memoryEnabled:memory,clientProfile:{}})}},
 '@/lib/traveler-memory':{readPreferences:()=>({})},
 '@/lib/trip-planner-session':{reserveSpeculation:scope=>{events.push(['reserve',scope]);return 'reservation'},cancelSpeculation:scope=>events.push(['cancel',scope]),loadPlannerState:()=>null,speculatePlannerDecision:async(i,s)=>{events.push(['model',s]);calls.push(i)}},
 '@/lib/speculation-scope':{speculationScope:(trip,token,g)=>JSON.stringify([owner,trip,token,g])},
 '@/lib/sandbox-request-context.mjs':{withSandboxRequest:(_id,f)=>f()},
 '@/lib/busola-brain-memory.mjs':{readSharedBrief:async()=>{events.push(['read']);return shared()}},
 '@/lib/client-profile-repository.mjs':{activeClientProfileNotes:()=>[]},
 '@/lib/scoped-voice-turn':{voiceTurnJournal:()=>({previewContextNotes:(...args)=>{events.push(['preview',...args]);return preview(...args)}})},
 '@/lib/travel-team-state':{teamAdvisorNotes:()=>[]}
 };
 const exports={};vm.runInNewContext(code,{exports,require:n=>{assert.ok(deps[n],n);return deps[n]},Response,AbortSignal,crypto:globalThis.crypto,process:{env:{BUSOLA_SPECULATIVE_ADVISER:enabled?'1':'0'}}});
 const request=(body={text:'We like gardens',conversationToken:'head'},signal)=>new Request('https://busola.invalid/api/speculate',{method:'POST',body:typeof body==='string'?body:JSON.stringify(body),signal});
 return{POST:exports.POST,request,calls,events,setHead:x=>head=x,setActive:x=>active=x,setOwner:x=>owner=x,setShared:x=>shared=x,setPreview:x=>preview=x};
}
for(const [name,opts,status]of[['disabled',{enabled:false},404],['origin blocked',{origin:false},403]])test(name,async()=>{const f=fixture(opts);assert.equal((await f.POST(f.request())).status,status);assert.equal(f.calls.length,0);assert.equal(f.events.length,0)});
for(const [name,body,status]of[['malformed','{',200],['wrong text type',{text:12},400],['wrong token type',{text:'x',conversationToken:12},400],['oversize','x'.repeat(20001),413],['unknown trip',{text:'x',tripId:'missing'},404]])test(name,async()=>{const f=fixture();assert.equal((await f.POST(f.request(body))).status,status);assert.equal(f.calls.length,0);assert.equal(f.events.length,0)});
test('mismatched token and active foreground suppress speculation',async()=>{const f=fixture();assert.equal((await(await f.POST(f.request({text:'x',conversationToken:'stale'}))).json()).status,'superseded');f.setActive(true);assert.equal((await(await f.POST(f.request())).json()).status,'superseded');assert.equal(f.events.length,0)});
test('cancel never reads shared memory or starts model',async()=>{const f=fixture({memory:true});assert.equal((await(await f.POST(f.request({text:'',conversationToken:'head',cancel:true}))).json()).status,'cancelled');assert.deepEqual(f.events.map(x=>x[0]),['cancel']);assert.equal(f.calls.length,0)});
test('blank text is ignored',async()=>{const f=fixture();assert.equal((await(await f.POST(f.request({text:' ',conversationToken:'head'}))).json()).status,'ignored');assert.equal(f.events.length,0)});
test('prefetch only invokes speculative decision and never persistence or research APIs',async()=>{const f=fixture();assert.equal((await(await f.POST(f.request())).json()).status,'started');assert.deepEqual(f.events.map(x=>x[0]),['reserve','preview','model']);assert.equal(f.calls.length,1);assert.equal(f.calls[0].speculationReservation,'reservation');assert.equal(f.calls[0].messages.at(-1).content,'We like gardens');assert.equal(f.calls[0].assistantPersona,'Busola')});
test('reservation precedes asynchronous memory read; cancellation can supersede it while read is held',async()=>{const f=fixture({memory:true});let release;f.setShared(()=>new Promise(r=>release=r));const pending=f.POST(f.request());await new Promise(r=>setImmediate(r));assert.deepEqual(f.events.map(x=>x[0]),['reserve','read']);await f.POST(f.request({text:'',conversationToken:'head',cancel:true}));assert.equal(f.events.at(-1)[0],'cancel');release(null);await pending;assert.equal(f.calls[0].speculationReservation,'reservation','session layer must reject this now-invalid reservation')});
test('owner scope separates identical trip/token/generation',async()=>{const f=fixture();await f.POST(f.request());f.setOwner('owner-b');await f.POST(f.request());assert.notEqual(f.events[0][1],f.events[3][1])});
test('aborted request never invokes model after shared read',async()=>{const f=fixture({memory:true}),c=new AbortController();c.abort();await f.POST(f.request(undefined,c.signal));assert.equal(f.calls.length,0)});

test('inherited pending clarification reaches speculative model even without supersedes',async()=>{const f=fixture();await f.POST(f.request());assert.ok(f.calls[0].advisorNotes.includes('inherited clarification: What travel dates?'));assert.deepEqual(f.events.find(x=>x[0]==='preview').slice(1),['We like gardens',undefined])});
test('preview context rejection prevents speculative provider dispatch',async()=>{const f=fixture();f.setPreview(()=>{throw Error('changed history')});assert.equal((await(await f.POST(f.request())).json()).status,'unavailable');assert.equal(f.calls.length,0)});
test('explicit supersedes is forwarded to journal preview',async()=>{const f=fixture();await f.POST(f.request({text:'May please',conversationToken:'head',supersedes:'parent'}));assert.deepEqual(f.events.find(x=>x[0]==='preview').slice(1),['May please','parent'])});
