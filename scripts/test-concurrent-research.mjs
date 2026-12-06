import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {createChatEventStream,readChatEventStream} from '../src/lib/chat-stream.ts';
const code=ts.transpileModule(readFileSync(new URL('../src/app/api/research/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){
 const rows=new Map(),saved=[],cache=[];let head='head',generation='generation',run,active=false;
 const context={resume:()=>head?{conversationToken:head,acceptedMessages:[{role:'user',content:'Plan our trip'}],messages:[{role:'user',content:'Plan our trip'}]}:null,captureGeneration:()=>generation,hasActiveTurn:()=>active,appendFinding:()=>head==='head'?(head='finding-head'):null};
 const store={getTrip:()=>null,getConversation:id=>rows.get(id),saveConversation:(id,v)=>rows.set(id,v),removeConversation:id=>rows.delete(id)};
 const planner={loadPlannerState:()=>({delegatedDecision:{action:'search'}}),savePlannerState:(...v)=>saved.push(v),cacheAdvisorResearch:s=>cache.push(s),plannerTurn:async i=>run?run(i):({state:{view:{brief:{budget:5250}}},response:{reply:'The sourced itinerary is ready.'},traces:[]})};
 const exports={};
 const dependencies={'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},'@/lib/sandbox-guard.mjs':{sandboxEnabled:()=>true,allowedOrigin:()=>true},'@/lib/traveler-session':{withTravelerSession:(_r,fn)=>fn()},'@/lib/trip-conversation':{conversationForTrip:()=>context},'@/lib/store':{store},'@/lib/trip-planner-session':planner,'@/lib/sandbox-request-context.mjs':{withSandboxRequest:(_id,fn)=>fn()},'@/lib/chat-stream':{createChatEventStream}};
 vm.runInNewContext(code,{exports,require:name=>{assert.ok(dependencies[name],name);return dependencies[name];},Response,AbortSignal,Date,JSON,crypto:globalThis.crypto,process:{env:{BUSOLA_CONCURRENT_ADVISOR:'1'}},console});
 const request=()=>new Request('https://busola.invalid/api/research',{method:'POST',body:JSON.stringify({conversationToken:'head'})});
 return {rows,saved,cache,request,POST:exports.POST,setHead:v=>head=v,setActive:v=>active=v,setGeneration:v=>generation=v,setRun:fn=>run=fn};
}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
test('research runs separately and publishes only to its current conversation token',async()=>{
 const f=fixture(),result=await readChatEventStream(await f.POST(f.request()));
 assert.equal(result.researchResult,true);assert.equal(result.reply,'The sourced itinerary is ready.');assert.equal(f.saved.length,1);assert.equal(f.cache.length,1);assert.equal(f.rows.size,0);
});
test('new foreground message supersedes publication without discarding completed source work',async()=>{
 const f=fixture(),wait=deferred();f.setRun(async()=>{await wait.promise;return {state:{},response:{reply:'Old result'},traces:[]};});
 const response=await f.POST(f.request());f.setHead('newer-foreground-token');wait.resolve();
 await assert.rejects(()=>readChatEventStream(response));assert.equal(f.saved.length,0);assert.equal(f.cache.length,1);assert.equal(f.rows.size,0);
});
test('clear conversation fences both late source cache and late plan publication',async()=>{
 const f=fixture(),wait=deferred();f.setRun(async()=>{await wait.promise;return {state:{},response:{reply:'Old result'},traces:[]};});
 const response=await f.POST(f.request());f.setGeneration('cleared');f.setHead(null);wait.resolve();
 await assert.rejects(()=>readChatEventStream(response));assert.equal(f.saved.length,0);assert.equal(f.cache.length,0);
});
test('duplicate research request does not launch a second research task',async()=>{
 const f=fixture(),wait=deferred();let calls=0;f.setRun(async()=>{calls++;await wait.promise;return {state:{},response:{reply:'Done'},traces:[]};});
 const response=await f.POST(f.request());const duplicate=await f.POST(f.request());assert.equal(duplicate.status,429);assert.equal(calls,1);wait.resolve();await readChatEventStream(response);
});
test('a cancelled research request never publishes late evidence',async()=>{
 const f=fixture(),wait=deferred(),controller=new AbortController();f.setRun(async()=>{await wait.promise;return {state:{},response:{reply:'Old result'},traces:[]};});
 const request=new Request(f.request(),{signal:controller.signal});const response=await f.POST(request);controller.abort();wait.resolve();await assert.rejects(()=>readChatEventStream(response));assert.equal(f.saved.length,0);assert.equal(f.cache.length,0);
});


test('a writer timeout retains completed source checkpoints for explicit resume',async()=>{
 const f=fixture();f.setRun(async input=>{input.onCheckpoint({offers:[{id:'verified-source'}],view:{pricesReadAt:Date.now(),brief:{budget:5250}}});throw Error('Injected writer timeout');});
 await assert.rejects(async()=>readChatEventStream(await f.POST(f.request())));assert.equal(f.cache.length,1);assert.equal(f.saved.length,1);assert.equal(f.saved[0][2].view.researchPending,true);assert.equal(f.saved[0][2].delegatedDecision.action,'search');
});

test('retained plan completion preserves the existing conversation receipt',async()=>{
 const f=fixture();f.setRun(async()=>({state:{view:{brief:{budget:5250}}},response:{reply:'Already acknowledged.',researchPresentation:'silent_update'},traces:[]}));
 const out=await readChatEventStream(await f.POST(f.request()));assert.equal(out.conversationToken,'head');assert.equal(f.saved[0][1],'head');
});

test('silent retained completion cannot bypass an active foreground writer',async()=>{
 const f=fixture();f.setActive(true);f.setRun(async()=>({state:{},response:{researchPresentation:'silent_update',reply:'Already acknowledged.'},traces:[]}));
 await assert.rejects(()=>f.POST(f.request()).then(readChatEventStream));assert.equal(f.saved.length,0);
});
