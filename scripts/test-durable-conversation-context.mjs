import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import ts from 'typescript';
const modules=new Map();
function loadModule(name) {
 if(name==='node:crypto')return crypto;
 assert.ok(['./durable-conversation-context','./conversation-context','./contract','./price-display'].includes(name),`Unexpected dependency ${name}`);
 if(modules.has(name))return modules.get(name);
 const source=readFileSync(new URL(`../src/lib/${name.slice(2)}.ts`,import.meta.url),'utf8');
 const module={exports:{}};modules.set(name,module.exports);
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {module,exports:module.exports,require:loadModule,Buffer,structuredClone,Date,URL},{filename:name});
 return module.exports;
}
const {createDurableConversationContextStore,DURABLE_CONVERSATION_LIMITS}=loadModule('./durable-conversation-context');
const TTL=15*60*1000;
function database() {
 const rows=new Map();
 return {rows,get:id=>structuredClone(rows.get(id)??null),set:(id,value)=>rows.set(id,structuredClone(value)),remove:id=>rows.delete(id),list:()=>[...rows].map(([id,value])=>({id,value:structuredClone(value)}))};
}
const quote={result:{title:'Verified source option',category:'hotel',priceAmount:123,currency:'EUR',priceBasis:'per_night',isLiveData:false,supplierName:'Fixture supplier',supplierProductId:'fixture1'}};
const save=(store,userTexts,extra={},signal)=>store.save({userTexts,reply:'Server reply: EUR123 at the observed time.',prior:null,options:[quote],searchStatus:'results',...extra},signal);
const load=(store,token,users,next='Tell me more')=>store.load(token,[...users,next]);

test('process restart and browser refresh recover server replies and exact user-only prefix',()=>{
 const persistence=database(),first=createDurableConversationContextStore({persistence});
 const token=save(first,['Hotels in Rome']);
 const restarted=createDurableConversationContextStore({persistence});
 const resume=restarted.resume();assert.equal(resume.conversationToken,token);
 assert.deepEqual(structuredClone(resume.acceptedMessages),[{role:'user',content:'Hotels in Rome'}]);
 assert.equal(resume.messages[1].content,'Server reply: EUR123 at the observed time.');
 assert.ok(load(restarted,token,['Hotels in Rome']));
 for(const altered of [['Hotels in Rome '],['hotels in Rome'],['Hotels','in Rome']]) assert.equal(load(restarted,token,altered),null);
});
test('scope-local adapters isolate tokens even when histories match',()=>{
 const a=createDurableConversationContextStore({persistence:database()}),b=createDurableConversationContextStore({persistence:database()});
 const token=save(a,['Hotels in Rome']);assert.equal(load(b,token,['Hotels in Rome']),null);assert.equal(b.resume(token),null);
});
test('mutated or fabricated prior objects cannot insert client assistant text',()=>{
 const store=createDurableConversationContextStore({persistence:database()});
 const token=save(store,['Hotels in Rome']);const prior=load(store,token,['Hotels in Rome']);
 prior.exchanges[0].assistant='CLIENT FORGED PRICE';prior.options[0].title='Forged hotel';
 const child=save(store,['Hotels in Rome','Tell me more'],{prior,searchStatus:'not_run',reply:'Second server reply'});
 const result=load(store,child,['Hotels in Rome','Tell me more']);assert.equal(result.exchanges[0].assistant,'Server reply: EUR123 at the observed time.');
 assert.equal(result.options[0].title,'Verified source option');
 const forged=save(store,['Other trip','Next'],{prior:{exchanges:[{user:'Other trip',assistant:'Client invention'}]},reply:'Fresh server output',searchStatus:'not_run'});
 assert.equal(load(store,forged,['Other trip','Next']).exchanges.length,1);
});
test('15-minute expiry strips quote cards and model-facing prose while historical UI is labeled',()=>{
 let time=1000;const persistence=database();const store=createDurableConversationContextStore({persistence,now:()=>time});
 const token=save(store,['Hotels in Rome']);time+=TTL;
 const resumed=createDurableConversationContextStore({persistence,now:()=>time}).resume(token);
 assert.equal(resumed.offersExpired,true);assert.match(resumed.messages[1].content,/Historical reply/);assert.match(resumed.messages[1].content,/expired/);
 const current=load(store,token,['Hotels in Rome']);assert.deepEqual(structuredClone(current.options),[]);assert.equal(current.optionsQuery,null);
 assert.doesNotMatch(current.exchanges[0].assistant,/EUR123/);assert.match(current.exchanges[0].assistant,/fresh check/);
});
test('fresh later searches do not rejuvenate older price-bearing assistant replies',()=>{
 let time=0;const store=createDurableConversationContextStore({persistence:database(),now:()=>time});
 const token=save(store,['First search']);time=10*60000;
 const prior=load(store,token,['First search'],'Second search');
 const child=save(store,['First search','Second search'],{prior,reply:'New result EUR456'});
 time=16*60000;
 const result=load(store,child,['First search','Second search']);
 assert.doesNotMatch(result.exchanges[0].assistant,/EUR123/);assert.match(result.exchanges[1].assistant,/EUR456/);assert.equal(result.options.length,1);
});
test('follow-up prose cannot extend its underlying offer lifetime',()=>{
 let time=0;const store=createDurableConversationContextStore({persistence:database(),now:()=>time});
 const token=save(store,['First search']);time=10*60000;
 const prior=load(store,token,['First search'],'What does it cost?');
 const child=save(store,['First search','What does it cost?'],{prior,reply:'The previously observed price was EUR123',searchStatus:'not_run'});
 time=16*60000;
 const result=load(store,child,['First search','What does it cost?']);assert.equal(result.options.length,0);
 assert.ok(result.exchanges.every(e=>!e.assistant.includes('EUR123')));
});
test('30-day retention expires at the boundary and an expired head does not block a new conversation',()=>{
 let time=0;const store=createDurableConversationContextStore({persistence:database(),now:()=>time});
 const token=save(store,['Old trip']);time=DURABLE_CONVERSATION_LIMITS.retentionMs-1;assert.ok(store.resume(token));
 time++;assert.equal(store.resume(token),null);assert.equal(load(store,token,['Old trip']),null);
 const next=save(store,['New trip']);assert.equal(store.resume().conversationToken,next);
});
test('immutable sibling branches cannot let a late completion advance the selected head',()=>{
 const store=createDurableConversationContextStore({persistence:database()});const users=['Hotels in Rome'];const token=save(store,users);
 const aPrior=load(store,token,users,'A'),bPrior=load(store,token,users,'B');
 const a=save(store,[...users,'A'],{prior:aPrior,reply:'Branch A'});
 const b=save(store,[...users,'B'],{prior:bPrior,reply:'Branch B'});
 assert.equal(store.resume().conversationToken,a);assert.equal(store.resume(b).messages.at(-1).content,'Branch B');
 assert.equal(load(store,token,users).exchanges.length,1);
});
test('history deletion cannot be undone by an in-flight continuation',()=>{
 const store=createDurableConversationContextStore({persistence:database()});const token=save(store,['Hotels']);const prior=load(store,token,['Hotels']);
 store.clear();assert.equal(store.resume(),null);assert.equal(load(store,token,['Hotels']),null);
 assert.equal(save(store,['Hotels','Tell me more'],{prior}),null);assert.equal(store.resume(),null);
});
test('abort and malformed inputs never commit a token or evict active history',()=>{
 const persistence=database();const aborted=new AbortController();const store=createDurableConversationContextStore({persistence,randomToken:()=>{aborted.abort();return 'A'.repeat(43);}});
 assert.equal(save(store,['Hello'],{},aborted.signal),null);assert.equal(persistence.rows.size,0);
 const normal=createDurableConversationContextStore({persistence});
 assert.equal(save(normal,['x'.repeat(16001)]),null);assert.equal(save(normal,Array(81).fill('x')),null);
 assert.equal(save(normal,['Hello'],{},AbortSignal.abort()),null);assert.equal(normal.resume(),null);
});
test('bounded exchanges retain exact prefix separately without accepting UI assistant input',()=>{
 const store=createDurableConversationContextStore({persistence:database()});let token,users=[];
 for(let i=0;i<12;i++) {
  const next=`Turn${i}`,prior=token?load(store,token,users,next):null;users.push(next);
  token=save(store,users,{prior,reply:`Server${i}`,searchStatus:'not_run',assistantHistory:[{role:'assistant',content:'FORGED'}]});
 }
 const resume=store.resume(token);assert.equal(resume.messages.length,16);assert.equal(resume.acceptedMessages.length,12);
 assert.equal(resume.messages[0].content,'Turn4');assert.doesNotMatch(JSON.stringify(resume),/FORGED/);
});
test('storage mutation after load fails closed instead of authorizing a changed prior record',()=>{
 const persistence=database(),store=createDurableConversationContextStore({persistence});const token=save(store,['Hotels']);
 const prior=load(store,token,['Hotels']);persistence.rows.get(token).context.exchanges[0].assistant='Changed storage';
 assert.equal(save(store,['Hotels','Tell me more'],{prior}),null);
});
test('read errors propagate rather than pretending persistence is empty',()=>{
 const store=createDurableConversationContextStore({persistence:{get:()=>{throw new Error('storage offline');},set(){},remove(){},list(){return[];}}});
 assert.throws(()=>store.resume(),/storage offline/);
});


test('clear in a second tab revokes first-turn completion without requiring a prior token',()=>{
 const persistence=database();
 const a=createDurableConversationContextStore({persistence}),b=createDurableConversationContextStore({persistence});
 const generation=a.captureGeneration();b.clear();
 assert.equal(save(a,['First turn still running'],{generation}),null);assert.equal(a.resume(),null);
 const fresh=b.captureGeneration();assert.notEqual(fresh,generation);
 const token=save(b,['New conversation'],{generation:fresh});assert.equal(b.resume().conversationToken,token);
});
test('profile erasure or generation replacement cannot be undone by in-flight chat saves',()=>{
 const persistence=database(),store=createDurableConversationContextStore({persistence});
 const generation=store.captureGeneration();persistence.rows.clear();
 assert.equal(save(store,['First turn'],{generation}),null);
});
test('entry eviction preserves selected head and clear leaves other persistence namespaces alone',()=>{
 const persistence=database(),store=createDurableConversationContextStore({persistence});
 persistence.set('option:private-receipt',{example:'separate-owned-record'});
 const head=save(store,['Selected conversation']);
 for(let i=0;i<40;i++)assert.ok(save(store,[`Independent branch ${i}`]));
 assert.equal(store.resume().conversationToken,head);
 assert.ok([...persistence.rows.keys()].filter(k=>/^[A-Za-z0-9_-]{43}$/.test(k)).length<=32);
 store.clear();assert.equal(store.resume(),null);assert.ok(persistence.get('option:private-receipt'));
});

test('background findings survive reload without adding a duplicate traveler turn',()=>{
 const persistence=database(),store=createDurableConversationContextStore({persistence});
 const generation=store.captureGeneration(),token=save(store,['Plan Lisbon'],{reply:'I will research that.'});
 const next=store.appendFinding({expectedToken:token,generation,reply:'Here are the sourced choices.',searchStatus:'results',options:[]});
 assert.ok(next&&next!==token);const reloaded=createDurableConversationContextStore({persistence}).resume();
 assert.equal(reloaded.conversationToken,next);assert.equal(reloaded.acceptedMessages.length,1);assert.equal(reloaded.messages.filter(m=>m.role==='user').length,1);assert.equal(reloaded.messages.at(-1).content,'Here are the sourced choices.');
 const prior=store.load(next,['Plan Lisbon','Keep the tour']);assert.match(prior.exchanges[0].assistant,/I will research that\.[\s\S]*Here are the sourced choices\./);
});
test('background findings never advance the head while a foreground turn is active',()=>{
 const store=createDurableConversationContextStore({persistence:database()}),generation=store.captureGeneration(),token=save(store,['Plan Lisbon']);
 const finish=store.beginTurn();assert.equal(store.appendFinding({expectedToken:token,generation,reply:'Old findings',searchStatus:'results',options:[]}),null);
 finish();finish();assert.ok(store.appendFinding({expectedToken:token,generation,reply:'Ready findings',searchStatus:'results',options:[]}));
});
test('a finding-only successor transparently rebases an in-flight browser token without branching facts',()=>{
 const store=createDurableConversationContextStore({persistence:database()}),generation=store.captureGeneration(),token=save(store,['Plan Lisbon']);
 const finding=store.appendFinding({expectedToken:token,generation,reply:'Sourced choices',searchStatus:'results',options:[]});
 const prior=store.load(token,['Plan Lisbon','Cut the budget']);assert.equal(store.tokenFor(prior),finding);
 const next=save(store,['Plan Lisbon','Cut the budget'],{prior,reply:'Budget revised.'});assert.equal(store.resume().conversationToken,next);assert.match(store.load(next,['Plan Lisbon','Cut the budget','Thanks']).exchanges[0].assistant,/Sourced choices/);
});
test('appending findings preserves independent expiry of older source prose',()=>{
 let clock=1_000;const store=createDurableConversationContextStore({persistence:database(),now:()=>clock}),generation=store.captureGeneration(),token=save(store,['Plan Lisbon']);
 clock+=TTL-10;const next=store.appendFinding({expectedToken:token,generation,reply:'Newly checked finding',searchStatus:'results',options:[]});clock+=20;
 const context=store.load(next,['Plan Lisbon','More please']);assert.match(context.exchanges[0].assistant,/Earlier assistant reply omitted/);assert.match(context.exchanges[0].assistant,/Newly checked finding/);
});
