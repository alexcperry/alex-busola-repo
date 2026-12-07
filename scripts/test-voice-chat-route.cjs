const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),crypto=require('node:crypto'),vm=require('node:vm'),ts=require('typescript');
const lib=path.resolve(__dirname,'../src/lib'),cache=new Map();
function library(name){
 if(name.startsWith('node:'))return require(name);
 const key=name.replace(/^\.\//,'');if(cache.has(key))return cache.get(key);
 const file=path.join(lib,key+'.ts'),m=new Module(file);m.filename=file;m.paths=Module._nodeModulePaths(lib);cache.set(key,m.exports);m.require=library;
 m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
 return m.exports;
}
const {createVoiceTurnJournal}=library('voice-turn-journal');
const {createDurableConversationContextStore}=library('durable-conversation-context');
const guard=require('../src/lib/sandbox-guard.mjs');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};

function setup(){
 const rows=new Map(),plans=new Map(),logs=[];
 const context=createDurableConversationContextStore({persistence:{get:k=>structuredClone(rows.get(k)??null),set:(k,v)=>rows.set(k,structuredClone(v)),remove:k=>rows.delete(k),list:()=>[...rows].map(([id,value])=>({id,value}))}});
 const initial=['Plan Lisbon and Madrid with EUR 5500.'];
 const originalToken=context.save({userTexts:initial,reply:'I have your trip details.',options:[],searchStatus:'not_run'});
 let raw=null,modelCalls=0;
 const journal=createVoiceTurnJournal({scopeKey:'route-'+crypto.randomUUID(),conversation:context,persistence:{get:()=>structuredClone(raw),set:v=>{raw=structuredClone(v)},remove:()=>{raw=null}}});
 const brief={origin:'London',destination:'Lisbon, Madrid',startDate:'2027-05-11',endDate:'2027-05-20',adults:3,rooms:2,budget:5500,currency:'EUR',pinnedInterests:['Alfama food tour']};
 plans.set(originalToken,{view:{brief:structuredClone(brief)}});
 const learned=[],published=[];let profile={memoryEnabled:false,pendingConsent:[],advisorNotes:[],storageVersion:1};
 const f={context,journal,initial,originalToken,plans,logs,planner:null,learned,published,enableMemory:()=>{profile.memoryEnabled=true}};
 const result=()=>{
  const view={brief:{...brief,budget:5250},plan:null,ai:{provider:'offline-injected',action:'answer',modelCallMs:1}};
  return {response:{requestId:'offline',reply:'I have kept the food tour.',spokenReply:'I have kept the food tour.',intent:{},planner:view,options:[],timing:{totalMs:1,phases:{}},searchStatus:'not_run'},state:{view,key:'fixture',offers:[]},profileFacts:[]};
 };
 const store={getProfile:()=>profile,setProfile:next=>(profile=next),getTrip:()=>null,getConversation:k=>structuredClone(rows.get(k)??null),saveConversation:(k,v)=>rows.set(k,structuredClone(v)),listConversations:()=>[...rows].map(([id,value])=>({id,value})),removeConversation:k=>rows.delete(k)};
 const modules={
  'next/server':{NextResponse:{json:(body,init={})=>new Response(JSON.stringify(body),{...init,headers:{'Content-Type':'application/json',...init.headers}})}},
  '@/lib/chat-stream':library('chat-stream'),
  '@/lib/sandbox-guard.mjs':guard,
  '@/lib/store':{store},
  '@/lib/orchestrator':{orchestrate:()=>{throw Error('Legacy path forbidden')}},
  '@/lib/intent':{parseIntentFromMessages:()=>({})},
  '@/lib/traveler-memory':{readPreferences:()=>null},
  '@/lib/sandbox-request-context.mjs':{withSandboxRequest:(_id,fn)=>fn()},
  '@/lib/price-display':library('price-display'),
  '@/lib/trip-conversation':{conversationForTrip:()=>context},
  '@/lib/traveler-session':{withTravelerSession:(_request,fn)=>fn(),travelerContext:()=>profile.memoryEnabled?{scope:{tenantId:'offline',travelerId:'fixture'},repository:{transaction:fn=>fn(),clientProfiles:()=>({learn:(_scope,input)=>{learned.push(input);return {facts:input.disclosures}}})}}:undefined},
  '@/lib/option-receipts':{issueOptionReceipt:()=>{throw Error('No supplier operation expected')}},
  '@/lib/scoped-voice-turn':{voiceTurnJournal:()=>journal},
  '@/lib/voice-turn-journal':{VoiceTurnConflict:library('voice-turn-journal').VoiceTurnConflict},
  '@/lib/concierge-guidance':{buildConciergeGuidance:()=>({})},
  '@/lib/shared-traveler-profile':{publishTravelerProfile:async value=>{published.push(value);return{status:'saved',recordId:'offline-profile'}}},
  '@/lib/client-profile-repository.mjs':{activeClientProfileNotes:()=>[],currentClientProfileSnapshot:x=>x},
  '@/lib/trip-planner-session':{plannerTurn:async input=>{modelCalls++;return f.planner?f.planner(input,result):result()},savePlannerState:(_trip,token,state)=>plans.set(token,structuredClone(state)),loadPlannerState:(_trip,token)=>plans.get(token)??null},
 };
 const file=path.resolve(__dirname,'../src/app/api/chat/route.ts'),exports={};
 const env=f.env={NODE_ENV:'test',DEMO_ENV:'sandbox',LOCAL_LLM_URL:guard.SANDBOX_GATEWAY,LOCAL_LLM_MODEL:guard.SANDBOX_ROUTE,NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW:'1',SANDBOX_PORT:'3236'};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,{module:{exports},exports,require:name=>{assert.ok(modules[name],`Unexpected route dependency ${name}`);return modules[name]},process:{env},crypto:crypto.webcrypto,URL,Request,Response,Headers,DOMException,AbortSignal,AbortController,performance,structuredClone,Date,Buffer,setTimeout,clearTimeout,console:{info:v=>logs.push(v),warn:v=>logs.push(v),error:v=>logs.push(v)}});
 f.api=exports;f.calls=()=>modelCalls;
 f.accept=(text,supersedes)=>journal.accept({turnId:crypto.randomUUID(),text,...(supersedes?{supersedes}:{})});
 f.run=(receipt,options={})=>exports.POST(new Request('http://127.0.0.1:3236/api/chat',{method:'POST',headers:{'Content-Type':'application/json',...(options.stream?{Accept:'text/event-stream'}:{})},...(options.signal?{signal:options.signal}:{}),body:JSON.stringify({channel:'voice',messages:[...receipt.base.userTexts,receipt.text].map(content=>({role:'user',content})),conversationToken:receipt.base.token,voiceTurn:{turnId:receipt.turnId,revision:receipt.revision}})}));
 f.cleanup=()=>journal.clear();return f;
}

test('actual chat route commits planner and conversation before marking voice receipt applied',async()=>{
 const f=setup();try{
  const a=f.accept('Cut the budget by EUR 250 and keep Alfama.');
  const response=await f.run(a),body=await response.json();
  assert.equal(response.status,200);assert.equal(body.aiStatus,'ready');assert.equal(f.calls(),1);
  assert.equal(f.journal.pending(),null);assert.equal(f.context.resume().conversationToken,body.conversationToken);
  assert.equal(f.plans.get(body.conversationToken).view.brief.budget,5250);
  const retry=f.journal.accept({turnId:a.turnId,text:a.text});
  assert.equal(retry.appliedReply,'I have kept the food tour.');assert.equal(f.calls(),1);
 }finally{f.cleanup()}
});

test('actual chat route model failure leaves raw words pending and the original budget unmodified',async()=>{
 const f=setup();f.planner=async()=>{const e=Error('Injected gateway timeout');e.code='model_unavailable';e.diagnostic={status:504};throw e};
 try{
  const a=f.accept('Cut the budget by EUR 250 and keep Alfama.');
  const response=await f.run(a),body=await response.json();
  assert.equal(body.aiStatus,'unavailable');assert.equal(body.voicePending,true);
  assert.equal(f.context.resume().conversationToken,f.originalToken);assert.equal(f.plans.get(f.originalToken).view.brief.budget,5500);
  assert.equal(f.journal.pending().text,a.text);
  f.planner=null;
  const retry=f.journal.accept({turnId:a.turnId,text:a.text});const recovered=await f.run(retry);const success=await recovered.json();
  assert.equal(success.aiStatus,'ready');assert.equal(f.plans.get(success.conversationToken).view.brief.budget,5250);
  assert.equal(f.journal.pending(),null);
 }finally{f.cleanup()}
});

test('actual chat route superseded model completion cannot overwrite newer accepted words or old budget',async()=>{
 const f=setup(),gate=deferred(),entered=deferred();f.planner=async(_input,result)=>{entered.resolve();await gate.promise;return result()};
 let responsePromise;
 try{
  const a=f.accept('Cut the budget by EUR 250.');responsePromise=f.run(a);await entered.promise;
  const b=f.accept('And keep the Alfama tour.',a.turnId);gate.resolve();
  await responsePromise.catch(()=>undefined);
  assert.equal(f.context.resume().conversationToken,f.originalToken);assert.equal(f.plans.get(f.originalToken).view.brief.budget,5500);
  assert.equal(f.journal.pending().turnId,b.turnId);assert.equal(f.journal.pending().text,'Cut the budget by EUR 250. And keep the Alfama tour.');
 }finally{gate.resolve();await responsePromise?.catch(()=>undefined);f.cleanup()}
});

test('actual route emits committed core before a held optional profile tail and never before atomic state saves',async()=>{
 const f=setup(),tail=deferred(),accepted=deferred(),seen=[];f.env.BUSOLA_INCREMENTAL_DECISION='1';
 f.planner=async(_input,result)=>({...result(),profileTail:tail.promise});let reading;
 try{
  const a=f.accept('Cut the budget by EUR 250 and keep Alfama.');
  const response=await f.run(a,{stream:true});let settled=false;
  reading=library('chat-stream').readChatEventStream(response,{onAcceptedResult:body=>{
   assert.equal(f.journal.pending(),null);assert.equal(f.context.resume().conversationToken,body.conversationToken);
   assert.equal(f.plans.get(body.conversationToken).view.brief.budget,5250);
   assert.equal(body.sharedMemory.status,'pending');assert.equal(body.profileLearning.status,'pending');
   seen.push(body);accepted.resolve(body);
  }}).then(body=>{settled=true;return body});
  const core=await accepted.promise;assert.equal(settled,false,'reply must be usable while the optional profile tail is held');
  assert.equal(f.context.hasActiveTurn(),false,'optional profile work must not keep the foreground/research lock');
  tail.resolve({status:'complete',facts:[]});const final=await reading;
  assert.equal(seen.length,1);assert.equal(final.reply,core.reply);assert.equal(final.conversationToken,core.conversationToken);
 }finally{tail.resolve({status:'complete',facts:[]});await reading?.catch(()=>{});f.cleanup()}
});

test('a failed optional tail cannot turn a committed core into an unavailable reply or apply a budget twice',async()=>{
 const f=setup(),tail=deferred(),accepted=deferred();f.env.BUSOLA_INCREMENTAL_DECISION='1';
 f.planner=async(_input,result)=>({...result(),profileTail:tail.promise});let reading;
 try{
  const a=f.accept('Cut the budget by EUR 250 and keep Alfama.');
  reading=library('chat-stream').readChatEventStream(await f.run(a,{stream:true}),{onAcceptedResult:body=>accepted.resolve(body)});
  const core=await accepted.promise;tail.reject(Error('Injected optional profile failure'));const final=await reading;
  assert.equal(final.aiStatus,'ready');assert.equal(final.reply,core.reply);assert.equal(final.conversationToken,core.conversationToken);
  assert.equal(f.journal.pending(),null);assert.equal(f.plans.get(core.conversationToken).view.brief.budget,5250);assert.equal(f.calls(),1);
 }finally{tail.resolve({status:'complete',facts:[]});await reading?.catch(()=>{});f.cleanup()}
});

test('explicit cancellation after an accepted core suppresses the caller while preserving committed facts',async()=>{
 const f=setup(),tail=deferred(),accepted=deferred(),controller=new AbortController();f.env.BUSOLA_INCREMENTAL_DECISION='1';
 f.planner=async(_input,result)=>({...result(),profileTail:tail.promise});let reading;
 try{
  const a=f.accept('Keep the Alfama tour.');
  reading=library('chat-stream').readChatEventStream(await f.run(a,{stream:true,signal:controller.signal}),{signal:controller.signal,onAcceptedResult:body=>accepted.resolve(body)});
  const core=await accepted.promise;controller.abort();await assert.rejects(reading,{name:'AbortError'});
  assert.equal(f.context.resume().conversationToken,core.conversationToken);assert.equal(f.journal.pending(),null);
 }finally{tail.resolve({status:'complete',facts:[]});await reading?.catch(()=>{});f.cleanup()}
});

test('consultation is journaled before delivery and an extraction failure leaves exact words and question pending',async()=>{
 const f=setup();try{f.env.BUSOLA_CONSULTATION_FIRST='1';f.env.BUSOLA_INCREMENTAL_DECISION='1';const a=f.accept('Help us plan.');f.planner=async input=>{assert.equal(input.consultationFirst,true);assert.equal(await input.onConsultation('Do you prefer a relaxed pace?'),true);throw Error('Controlled extraction failure');};const seen=[];const out=await library('chat-stream').readChatEventStream(await f.run(a,{stream:true}),{onConsultationResult:q=>{assert.equal(f.journal.pending().consultation.deliveryId,q.deliveryId);seen.push(q);}});assert.equal(seen.length,1);assert.equal(out.voicePending,true);assert.equal(out.consultationFollowup,'failure');assert.equal(f.context.resume().conversationToken,f.originalToken);assert.equal(f.journal.pending().text,a.text);assert.equal(f.calls(),1);}finally{f.cleanup();}
});
test('successful decision saves actual consultation question while applying facts exactly once',async()=>{
 const f=setup();try{f.env.BUSOLA_CONSULTATION_FIRST='1';f.env.BUSOLA_INCREMENTAL_DECISION='1';const a=f.accept('Cut the budget by EUR250.');f.planner=async(input,result)=>{await input.onConsultation('Do you prefer a relaxed pace?');return result();};const out=await library('chat-stream').readChatEventStream(await f.run(a,{stream:true}));assert.ok(out.consultationDeliveryId);assert.equal(f.context.resume().messages.at(-1).content,'Do you prefer a relaxed pace?');assert.equal(f.plans.get(out.conversationToken).view.brief.budget,5250);assert.equal(f.journal.pending(),null);}finally{f.cleanup();}
});

test('a retried pending consultation is not emitted again and required clarification survives to the next turn',async()=>{
 const f=setup();try{f.env.BUSOLA_CONSULTATION_FIRST='1';f.env.BUSOLA_INCREMENTAL_DECISION='1';const a=f.accept('Help us plan.');let first=true;f.planner=async(input,result)=>{await input.onConsultation('Do you prefer a relaxed pace?');if(first){first=false;throw Error('First extraction failed');}const r=result();r.response.reply='What departure airport should I use?';r.response.planner.ai.action='ask';return r;};let delivered=0;await library('chat-stream').readChatEventStream(await f.run(a,{stream:true}),{onConsultationResult:()=>delivered++});const out=await library('chat-stream').readChatEventStream(await f.run(a,{stream:true}),{onConsultationResult:()=>delivered++});assert.equal(delivered,1);assert.equal(out.pendingClarification,'What departure airport should I use?');const reloaded=await(await f.api.GET(new Request('http://127.0.0.1:3236/api/chat'))).json();assert.equal(reloaded.pendingVoice,null);assert.equal(reloaded.pendingClarification,out.pendingClarification);assert.equal(f.context.resume().messages.at(-1).content,'Do you prefer a relaxed pace?');const b=f.accept('Relaxed please.',a.turnId),next=f.journal.begin(b,[...b.base.userTexts,b.text],new AbortController().signal);assert.match(next.contextNotes().join(' '),/Required trip clarification remains unresolved/);assert.match(next.contextNotes().join(' '),/departure airport/);}finally{f.cleanup();}
});
test('consultation stays disabled without the explicit staging flag',async()=>{
 const f=setup();try{const a=f.accept('Help us plan.');f.planner=async(input,result)=>{assert.equal(input.consultationFirst,false);return result();};const out=await library('chat-stream').readChatEventStream(await f.run(a,{stream:true}));assert.equal(out.consultationDeliveryId,undefined);}finally{f.cleanup();}
});

test('consultation capability is explicit only when enabled and preserves default-off empty history',async()=>{
 const f=setup();try{const get=async()=> (await f.api.GET(new Request('http://127.0.0.1:3236/api/chat'))).json();assert.equal((await get()).consultationFirst,undefined);f.context.clear();assert.equal(await get(),null);f.env.BUSOLA_CONSULTATION_FIRST='1';const fresh=await get();assert.equal(fresh.consultationFirst,true);assert.deepEqual(fresh.messages,[]);assert.deepEqual(fresh.acceptedMessages,[]);assert.equal(fresh.planner,null);f.env.BUSOLA_CONSULTATION_FIRST='0';assert.equal(await get(),null);}finally{f.cleanup();}
});
test('trusted pending essential clarification suppresses an optional preview even when the model requests one',async()=>{
 const f=setup();try{f.env.BUSOLA_CONSULTATION_FIRST='1';f.env.BUSOLA_INCREMENTAL_DECISION='1';const a=f.accept('Help us plan.');f.planner=async(input,result)=>{assert.equal(await input.onConsultation('Would you prefer a relaxed pace?'),true);const r=result();r.response.reply='What departure airport should I use?';r.response.planner.ai.action='ask';return r;};await library('chat-stream').readChatEventStream(await f.run(a,{stream:true}));assert.equal(f.journal.requiredClarification(),'What departure airport should I use?');const b=f.accept('Yes.',a.turnId);let delivered=0;f.planner=async(input,result)=>{assert.equal(await input.onConsultation('Would you prefer lively exploring?'),false);assert.equal(f.journal.pending().consultation,undefined);return result();};await library('chat-stream').readChatEventStream(await f.run(b,{stream:true}),{onConsultationResult:()=>delivered++});assert.equal(delivered,0);}finally{f.cleanup();}
});

for(const change of ['assistant','clear','user','pending_voice','active_user'])test(`profile tail lineage handles ${change} while extraction is delayed`,async()=>{
 const f=setup(),tail=deferred(),accepted=deferred();f.enableMemory();f.env.BUSOLA_INCREMENTAL_DECISION='1';
 f.planner=async(_input,result)=>({...result(),profileTail:tail.promise});let reading;
 try{
  const a=f.accept('We love photography.');
  reading=library('chat-stream').readChatEventStream(await f.run(a,{stream:true}),{onAcceptedResult:body=>accepted.resolve(body)});
  const core=await accepted.promise;
  if(change==='assistant')assert.ok(f.context.appendFinding({expectedToken:core.conversationToken,generation:f.context.captureGeneration(),reply:'Would you enjoy a relaxed afternoon?',searchStatus:'not_run',options:[],intent:{}}));
  if(change==='clear')f.context.clear();
  if(change==='user')assert.ok(f.context.save({userTexts:[...f.initial,a.text,'Actually that preference is my friend’s.'],reply:'Noted.',prior:f.context.load(core.conversationToken,[...f.initial,a.text,'Actually that preference is my friend’s.']),generation:f.context.captureGeneration(),options:[],searchStatus:'not_run'}));
  if(change==='active_user')f.context.beginTurn();
  if(change==='pending_voice')f.accept('Actually that preference is my friend’s.');
  tail.resolve({status:'complete',facts:[{scope:'traveler',field:'interests',value:'photography',evidence:'We love photography.'}]});
  await reading;
  assert.equal(f.learned.length,change==='assistant'?1:0);
  assert.equal(f.published.length,change==='assistant'?1:0);
  if(change==='assistant')assert.equal(f.learned[0].disclosures[0].value,'photography');
 }finally{tail.resolve({status:'complete',facts:[]});await reading?.catch(()=>{});f.cleanup()}
});

test('non-streaming profile learning retains its own foreground lease',async()=>{
 const f=setup();f.enableMemory();f.planner=async(_input,result)=>({...result(),profileFacts:[{scope:'traveler',field:'interests',value:'photography',evidence:'We love photography.'}]});
 try{await(await f.run(f.accept('We love photography.'))).json();assert.equal(f.learned.length,1);assert.equal(f.published.length,1);}finally{f.cleanup()}
});


for(const [reply,question]of [['Sketching buildings sounds like a lovely way to explore.',false],['Would you enjoy sketching buildings？',true]])test(`consultation journals the actual speech act: ${question?'question':'statement'}`,async()=>{
 const f=setup();try{f.env.BUSOLA_CONSULTATION_FIRST='1';f.env.BUSOLA_INCREMENTAL_DECISION='1';const a=f.accept('I love sketching buildings.');f.planner=async input=>{await input.onConsultation(reply);throw Error('Controlled incomplete facts')};let seen;
 const out=await library('chat-stream').readChatEventStream(await f.run(a,{stream:true}),{onConsultationResult:v=>seen=v});assert.equal(seen.question,question);assert.equal(f.journal.pending().consultation.question,question);assert.equal(out.voicePending,true);assert.equal(f.context.resume().conversationToken,f.originalToken);
 }finally{f.cleanup()}
});
