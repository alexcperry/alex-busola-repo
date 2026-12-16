const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),{randomUUID}=require('node:crypto');
const {JSDOM}=require('jsdom'),ts=require('typescript');
const dom=new JSDOM('<!doctype html><body></body>',{url:'https://busola.invalid'});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
const React=require('react'),{act}=React,{createRoot}=require('react-dom/client');
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW='1';process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE='1';
let voice,conversation,controls,fetcher;
function compiled(file,requireHook){
 const loaded=new Module(file);loaded.filename=file;loaded.paths=Module._nodeModulePaths(path.dirname(file));
 if(requireHook)loaded.require=requireHook;
 loaded._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);
 return loaded.exports;
}
const filename=path.resolve(__dirname,'../src/app/page.tsx'),native=Module.createRequire(filename);
const Page=compiled(filename,name=>{
 if(name==='@/lib/travel-advisor-engagement')return native('../lib/travel-advisor-engagement.ts');
 if(name==='@/lib/chat-stream')return native('../lib/chat-stream.ts');
 if(name==='@/lib/contract')return{SANDBOX_NOTICE:'Offline fixture'};
 if(name==='@/components/OptionCard')return{CATEGORY_TEXT:{},optionId:o=>o.result.supplierProductId};
 if(name==='@/components/VoiceAvatarPanel')return{__esModule:true,default:p=>{voice=p;return null}};
 if(name==='@/components/ConversationPanel')return{__esModule:true,default:p=>{conversation=p;return null}};
 if(name==='@/components/LivingTripControls')return{__esModule:true,default:p=>{controls=p;return null}};
 if(name==='@/components/TravelTeamPanel')return{__esModule:true,default:()=>null,travelTeamScope:brief=>JSON.stringify(brief)};
 if(name.startsWith('@/components/'))return{__esModule:true,default:()=>null};
 return native(name);
}).default;
const {createVoiceTurnJournal}=compiled(path.resolve(__dirname,'../src/lib/voice-turn-journal.ts'));
const {createChatEventStream}=compiled(path.resolve(__dirname,'../src/lib/chat-stream.ts'));
globalThis.fetch=(url,init={})=>fetcher(url,init);
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
const response=(body,status=200)=>({ok:status===200,status,statusText:'Offline fixture',headers:new Headers(),text:async()=>JSON.stringify(body)});
const payload=(reply,token)=>({reply,spokenReply:reply,conversationToken:token,options:[],byCategory:{},memoryUsed:[],clarifyingQuestions:[],activeAgents:[],timing:{totalMs:1,phases:{}},intent:{destination:'',origin:'',travelerCount:0,categories:[],missing:[],confidence:0},dataModeSummary:{live:0,mock:0},trip:null});
const userTexts=messages=>messages.filter(m=>m.role==='user').map(m=>m.content);

function fixture(initialUsers=['Our budget is EUR 5500.']){
 let stored=null,head='initial-context',serial=0;
 const records=new Map(),accepts=[],chats=[],researches=[],advisers=[],speculations=[];
 function commit(token,texts){
  records.set(token,{conversationToken:token,messages:texts.slice(-8).flatMap(text=>[{role:'user',content:text.length>1800?text.slice(0,1800)+' [truncated]':text},{role:'assistant',content:'Recorded response.'}]),acceptedMessages:texts.map(content=>({role:'user',content})),savedAt:1,offersExpired:false});head=token;
 }
 commit(head,initialUsers);
 const conversationStore={resume:token=>structuredClone(records.get(token??head)??null),captureGeneration:()=> 'generation'};
 const journal=createVoiceTurnJournal({scopeKey:'ui-'+randomUUID(),conversation:conversationStore,persistence:{get:()=>structuredClone(stored),set:v=>{stored=structuredClone(v)},remove:()=>{stored=null}}});
 const f={journal,accepts,chats,researches,advisers,speculations,initialUsers,conversationStore,acceptHook:null,chatHook:null,researchHook:null,cleanup:()=>journal.clear()};
 f.fetch=async(url,init)=>{
  if(String(url).startsWith('/api/trip'))return response(null);
  if(url==='/api/memory')return response({memoryEnabled:false,pendingConsent:[]});
  if(String(url).startsWith('/api/chat')&&!init.method)return response({...conversationStore.resume(),consultationFirst:true,pendingVoice:journal.pending()});
  const body=init.body?JSON.parse(init.body):null;
  if(url==='/api/speculate'){speculations.push({body,signal:init.signal});return response({status:body.cancel?'cancelled':'started'});}
  if(url==='/api/chat'&&init.method==='DELETE'){journal.clear();return response({cleared:true});}
  if(url==='/api/advisor'){advisers.push(body);if(f.advisorHook)return f.advisorHook(body);throw Error('Unexpected adviser request');}
  if(url==='/api/research'){
   researches.push(body);if(f.researchHook)return f.researchHook(body);
   throw Error('Unexpected research request');
  }
  if(url==='/api/voice/turn'){
   accepts.push(body);
   if(f.acceptHook){const result=await f.acceptHook(body,accepts.length);if(result)return result;}
   try{return response(journal.accept(body))}catch(e){return response({error:e.message},e.status??409)}
  }
  if(url==='/api/chat'&&init.method==='POST'){
   chats.push({body,signal:init.signal});
   const work=journal.begin(body.voiceTurn,userTexts(body.messages),init.signal);
   const token='committed-'+(++serial),result=payload('Recorded response.',token);
   // Models and transport are injected, but acceptance and ownership use the
   // actual journal. Commit-before-delivery ordering matches the real route.
   commit(token,userTexts(body.messages));work.applied(token);work.close();
   if(f.chatHook){const overridden=await f.chatHook(body,chats.length,result,init.signal);if(overridden)return overridden;}
   return response(result);
  }
  throw Error('Unstubbed network forbidden: '+url);
 };
 return f;
}
async function mount(f){
 fetcher=f.fetch;const el=document.createElement('div');document.body.appendChild(el);const root=createRoot(el);
 await act(async()=>{root.render(React.createElement(Page));await Promise.resolve()});
 return async()=>{await act(async()=>root.unmount());el.remove();f.cleanup()};
}
async function begin(text,options){let promise;await act(async()=>{promise=voice.onVoiceTurn(text,options);promise.catch(()=>{});await Promise.resolve()});return{promise}}
async function finish(promise){let result;await act(async()=>{result=await promise});return result}
test.after(()=>dom.window.close());

test('voice sends complete exact history beyond eight displayed exchanges and never uses display excerpts as evidence',async()=>{
 const initialUsers=['Origin '+ 'x'.repeat(2000),...Array.from({length:10},(_,i)=>'Saved traveler fact '+i)];
 const f=fixture(initialUsers),close=await mount(f);
 try{
  const request=await begin('Keep our food tour.',{turnId:randomUUID()});await finish(request.promise);
  assert.equal(f.chats.length,1);assert.deepEqual(userTexts(f.chats[0].body.messages),[...initialUsers,'Keep our food tour.']);
  assert.ok(!f.chats[0].body.messages[0].content.includes('[truncated]'));
 }finally{await close()}
});

test('three speech fragments queued behind slow acceptance preserve order and only the latest runs AI',async()=>{
 const f=fixture(),gate=deferred();f.acceptHook=async(_body,n)=>{if(n===1)await gate.promise};
 const close=await mount(f),a=new AbortController(),b=new AbortController(),c=new AbortController(),aid=randomUUID(),bid=randomUUID(),cid=randomUUID();let first,second,third;
 try{
  first=await begin('Cut the budget by EUR 250.',{turnId:aid,signal:a.signal});
  a.abort();second=await begin('Keep the Alfama food tour.',{turnId:bid,signal:b.signal});
  b.abort();third=await begin('And keep both rooms.',{turnId:cid,signal:c.signal});
  await act(async()=>{gate.resolve();await Promise.allSettled([first.promise,second.promise,third.promise])});
  // The middle superseded runner may skip its own acceptance; then the latest
  // runner accepts both still-unsaved fragments together. Either way every
  // word is retained in order and no obsolete runner consumes a later turn.
  assert.equal(f.accepts[0].turnId,aid);assert.equal(f.accepts.at(-1).turnId,cid);
  const middle=f.accepts.find(v=>v.turnId===bid);if(middle)assert.equal(middle.text,'Keep the Alfama food tour.');
  assert.equal(f.accepts.map(v=>v.text).join(' '),'Cut the budget by EUR 250. Keep the Alfama food tour. And keep both rooms.');assert.equal(f.chats.length,1);
  assert.equal(userTexts(f.chats[0].body.messages).at(-1),'Cut the budget by EUR 250. Keep the Alfama food tour. And keep both rooms.');
 }finally{gate.resolve();await close()}
});

test('a failed pre-acceptance save retains the first fragment for the next spoken turn',async()=>{
 const f=fixture();f.acceptHook=async(_body,n)=>n===1?response({error:'Injected save outage'},503):undefined;
 const close=await mount(f);
 try{
  const first=await begin('Use EUR 5250.',{turnId:randomUUID()});await assert.rejects(first.promise,/save outage/);
  const second=await begin('Keep the Alfama food tour.',{turnId:randomUUID()});await finish(second.promise);
  assert.equal(f.chats.length,1);assert.equal(userTexts(f.chats[0].body.messages).at(-1),'Use EUR 5250. Keep the Alfama food tour.');
 }finally{await close()}
});

test('same-id retry after committed reply delivery fails reuses the receipt without another AI call',async()=>{
 const f=fixture();f.chatHook=async(_body,n)=>{if(n===1)throw Error('Injected reply delivery failure')};
 const close=await mount(f),turnId=randomUUID();
 try{
  const first=await begin('Cut the budget by EUR 250.',{turnId});await assert.rejects(first.promise,/delivery failure/);
  const retry=await begin('Cut the budget by EUR 250.',{turnId});await finish(retry.promise);
  assert.equal(f.chats.length,1,'same relative cut must not run inference twice');
  assert.deepEqual(f.conversationStore.resume().acceptedMessages.map(m=>m.content),[...f.initialUsers,'Cut the budget by EUR 250.']);
 }finally{await close()}
});

test('lost acceptance receipt can recover its durable first fragment before a new continuation',async()=>{
 const f=fixture();f.acceptHook=async(body,n)=>{if(n===1){f.journal.accept(body);throw Error('Injected acceptance delivery failure')}};
 const close=await mount(f);
 try{
  const first=await begin('Use EUR 5250.',{turnId:randomUUID()});await assert.rejects(first.promise,/acceptance delivery failure/);
  const second=await begin('Keep the Alfama food tour.',{turnId:randomUUID()});await finish(second.promise);
  assert.equal(f.chats.length,1);assert.equal(userTexts(f.chats[0].body.messages).at(-1),'Use EUR 5250. Keep the Alfama food tour.');
 }finally{await close()}
});

test('typed continuation resolves pending spoken words and the following voice turn remains usable',async()=>{
 const f=fixture(),gate=deferred();f.acceptHook=async(_body,n)=>{if(n===1)await gate.promise};
 const close=await mount(f),controller=new AbortController();let first;
 try{
  first=await begin('Use EUR 5250.',{turnId:randomUUID(),signal:controller.signal});controller.abort();
  await act(async()=>{gate.resolve();await assert.rejects(first.promise,{name:'AbortError'})});
  assert.equal(f.journal.pending().text,'Use EUR 5250.');assert.equal(f.chats.length,0);
  await act(async()=>conversation.onInputChange('Keep the Alfama food tour.'));
  await act(async()=>{conversation.onSubmit();await Promise.resolve()});
  assert.equal(f.chats.length,1);assert.equal(f.chats[0].body.channel,'typed');
  assert.equal(userTexts(f.chats[0].body.messages).at(-1),'Use EUR 5250. Keep the Alfama food tour.');
  const next=await begin('And keep our two rooms.',{turnId:randomUUID()});await finish(next.promise);
  assert.equal(f.chats.length,2);assert.equal(f.chats[1].body.channel,'voice');assert.equal(userTexts(f.chats[1].body.messages).at(-1),'And keep our two rooms.');
 }finally{gate.resolve();await close()}
});

test('a committed reply reaches the caller before a held tail and its final frame does not repeat it',async()=>{
 const f=fixture(),tail=deferred(),committed=deferred(),replies=[];
 f.chatHook=async(_body,_n,result,signal)=>createChatEventStream(signal,async(_signal,_progress,_team,emitAccepted)=>{
  emitAccepted({...result,aiStatus:'ready',sharedMemory:{status:'pending'},profileLearning:{status:'pending'}});
  await tail.promise;return Response.json({...result,aiStatus:'ready',sharedMemory:{status:'saved'},profileLearning:{status:'saved'}});
 });
 const close=await mount(f);let call;
 try{
  const originalReplies=conversation.messages.filter(m=>m.role==='assistant'&&m.content==='Recorded response.').length;
  call=await begin('Keep both rooms.',{turnId:randomUUID(),onCommittedReply:text=>{replies.push(text);committed.resolve()}});
  await act(async()=>{await committed.promise});
  assert.deepEqual(replies,['Recorded response.']);assert.equal(f.journal.pending(),null);
  assert.equal(conversation.messages.filter(m=>m.role==='assistant'&&m.content==='Recorded response.').length,originalReplies+1);
  await act(async()=>{tail.resolve();await call.promise});
  assert.deepEqual(replies,['Recorded response.']);assert.equal(conversation.messages.filter(m=>m.role==='assistant'&&m.content==='Recorded response.').length,originalReplies+1);
 }finally{tail.resolve();await call?.promise.catch(()=>{});await close()}
});

test('accepted core starts background research and reconciles its findings while the optional tail stays held',async()=>{
 const f=fixture(),tail=deferred(),research=deferred(),committed=deferred();
 const brief={origin:'London',destination:'Lisbon',startDate:'2027-05-11',endDate:'2027-05-15',adults:3,rooms:2,budget:5500,currency:'EUR',interests:[],pinnedInterests:[],preferences:[]};
 f.chatHook=async(_body,_n,result,signal)=>createChatEventStream(signal,async(_signal,_progress,_team,emitAccepted)=>{
  const core={...result,aiStatus:'ready',planner:{brief,researchPending:true,notes:[]},sharedMemory:{status:'pending'},profileLearning:{status:'pending'}};
  emitAccepted(core);await tail.promise;return Response.json({...core,sharedMemory:{status:'saved'},profileLearning:{status:'saved'}});
 });
 f.researchHook=async body=>{await research.promise;return response({...payload('Research complete.','research-finding-token'),basisToken:body.conversationToken,planner:{brief,researchPending:false,notes:[]},researchStatus:'completed'})};
 const close=await mount(f);let call;
 try{
  call=await begin('Please build the trip.',{turnId:randomUUID(),onCommittedReply:()=>committed.resolve()});
  await act(async()=>{await committed.promise;await Promise.resolve()});
  assert.equal(f.researches.length,1,'research must not wait for optional profile generation');assert.equal(f.researches[0].conversationToken,'committed-1');
  await act(async()=>{research.resolve();await Promise.resolve()});
  assert.ok(conversation.messages.some(m=>m.content==='Research complete.'),'new findings can reconcile after committed core while its tail remains tracked');
  await act(async()=>{tail.resolve();await call.promise});
  assert.ok(conversation.messages.some(m=>m.content==='Research complete.'),'late core tail must not overwrite newer research findings');
  assert.equal(f.researches.length,1);
 }finally{tail.resolve();research.resolve();await call?.promise.catch(()=>{});await close()}
});

test('consultation is visible and spoken before facts without committing planner or duplicating accepted speech',async()=>{
 const f=fixture(),tail=deferred(),preview=deferred();let send;
 f.chatHook=async(body,_n,result,signal)=>createChatEventStream(signal,async(_s,_p,_t,accept,consult)=>{
  send=()=>consult({kind:'consultation',requestId:'consult-request',turnId:body.voiceTurn.turnId,revision:body.voiceTurn.revision,deliveryId:'consult-delivery',reply:'What makes a holiday feel relaxing for you?',question:true});preview.resolve();await tail.promise;
  const core={...result,aiStatus:'ready',consultationDeliveryId:'consult-delivery',reply:'What makes a holiday feel relaxing for you?',pendingClarification:'Travel dates'};accept(core);return Response.json(core);
 });
 const close=await mount(f);let call;const spoken=[];try{
  call=await begin('Help plan a trip',{turnId:randomUUID(),onConsultationReply:text=>spoken.push(text),onCommittedReply:text=>spoken.push('duplicate '+text)});
  await act(async()=>{await preview.promise;send();await Promise.resolve()});
  assert.deepEqual(spoken,['What makes a holiday feel relaxing for you?']);assert.equal(conversation.loading,false,'a real consultation must allow the traveler to answer before final facts');assert.equal(f.researches.length,0);assert.equal(conversation.messages.at(-1).content,spoken[0]);
  await act(async()=>{tail.resolve();await call.promise});assert.equal(spoken.length,1);assert.equal(conversation.messages.filter(m=>m.content===spoken[0]).length,1);assert.match(document.body.textContent,/Still needed for your trip: Travel dates/);
 }finally{tail.resolve();await call?.promise.catch(()=>{});await close()}
});

test('reload restores a pending consultation once without autoplay and next answer keeps its journal context',async()=>{
 const f=fixture(),turnId=randomUUID(),receipt=f.journal.accept({turnId,text:'Plan a relaxed trip'});
 const work=f.journal.begin({turnId,revision:receipt.revision},[...receipt.base.userTexts,receipt.text],new AbortController().signal);
 work.recordConsultation({kind:'consultation',requestId:'restore-request',turnId,revision:receipt.revision,deliveryId:'restore-delivery',reply:'Do you enjoy local food?',question:true});work.close();
 const close=await mount(f);try{
  assert.equal(conversation.messages.filter(m=>m.content==='Do you enjoy local food?').length,1);assert.equal(voice.announcement,null);assert.equal(f.chats.length,0);
  const call=await begin('Yes, especially markets',{turnId:randomUUID()});await finish(call.promise);
  assert.equal(f.accepts[0].supersedes,turnId);assert.match(f.chats[0].body.messages.at(-1).content,/Plan a relaxed trip Yes, especially markets/);
 }finally{await close()}
});

test('a new typed turn uses durable journal acceptance and keeps its typed channel',async()=>{
 const f=fixture(),close=await mount(f);try{
  await act(async()=>conversation.onInputChange('Please keep EUR5500'));await act(async()=>conversation.onSubmit());
  assert.equal(f.accepts.length,1);assert.equal(f.chats.length,1);assert.equal(f.chats[0].body.channel,'typed');assert.equal(f.chats[0].body.voiceTurn.turnId,f.accepts[0].turnId);assert.ok(f.chats[0].body.voiceTurn.revision>0);
 }finally{await close()}
});

test('a traveler can type an answer during the consultation tail and supersede its late final state',async()=>{
 const f=fixture(),tail=deferred(),preview=deferred();let send;
 f.chatHook=async(body,n,result,signal)=>n===1?createChatEventStream(signal,async(_s,_p,_t,_a,consult)=>{
  send=()=>consult({kind:'consultation',requestId:'supersede-request',turnId:body.voiceTurn.turnId,revision:body.voiceTurn.revision,deliveryId:'supersede-delivery',reply:'Would you enjoy local markets?',question:true});preview.resolve();await tail.promise;return Response.json({...result,reply:'Obsolete final',consultationDeliveryId:'supersede-delivery'});
 }):response(result);
 const close=await mount(f);let call;try{
  call=await begin('Help plan a trip',{turnId:randomUUID()});await act(async()=>{await preview.promise;send();await Promise.resolve()});assert.equal(conversation.loading,false);
  await act(async()=>conversation.onInputChange('Yes, local markets please'));await act(async()=>conversation.onSubmit());
  assert.equal(f.chats.length,2);assert.equal(f.chats[1].body.channel,'typed');assert.equal(f.chats[0].signal.aborted,true);
  await act(async()=>{tail.resolve();await call.promise.catch(()=>{})});assert.ok(!conversation.messages.some(m=>m.content==='Obsolete final'));assert.equal(conversation.messages.at(-1).content,'Recorded response.');
 }finally{tail.resolve();await call?.promise.catch(()=>{});await close()}
});

test('reload preserves a deferred essential detail even after its consultation turn committed',async()=>{
 const f=fixture(),base=f.fetch;f.fetch=async(url,init)=>url==='/api/chat'&&!init.method?response({...f.conversationStore.resume(),consultationFirst:true,pendingVoice:null,pendingClarification:'Departure dates'}):base(url,init);
 const close=await mount(f);try{assert.match(document.body.textContent,/Still needed for your trip: Departure dates/);assert.equal(voice.announcement,null);assert.equal(f.chats.length,0)}finally{await close()}
});

test('first typed submission waits for server capability discovery before choosing consultation journal',async()=>{
 const f=fixture(),base=f.fetch,recovery=deferred();f.fetch=(url,init)=>url==='/api/chat'&&!init.method?recovery.promise:base(url,init);
 const close=await mount(f);try{
  await act(async()=>conversation.onInputChange('Keep my budget'));await act(async()=>conversation.onSubmit());assert.equal(f.accepts.length,0);assert.equal(f.chats.length,0);
  await act(async()=>{recovery.resolve(response({...f.conversationStore.resume(),consultationFirst:true,pendingVoice:null}));await Promise.resolve()});
  assert.equal(f.accepts.length,1);assert.equal(f.chats[0].body.channel,'typed');assert.equal(f.chats[0].body.voiceTurn.turnId,f.accepts[0].turnId);
 }finally{recovery.resolve(response(null));await close()}
});


test('adviser speaks while actual research stream and committed profile tail remain pending',async()=>{
 const f=fixture(),tail=deferred(),research=deferred(),committed=deferred(),published=deferred();
 const brief={origin:'Edinburgh',destination:'Prague, Vienna',startDate:'2027-09-04',endDate:'2027-09-11',adults:2,rooms:1,budget:3200,currency:'EUR',interests:[],pinnedInterests:[],preferences:[]};
 f.chatHook=async(_body,_n,result,signal)=>createChatEventStream(signal,async(_s,_p,_t,accept)=>{const core={...result,aiStatus:'ready',planner:{brief,researchPending:true,notes:[]}};accept(core);await tail.promise;return Response.json(core)});
 f.researchHook=async()=>createChatEventStream(new AbortController().signal,async(_s,_p,team)=>{team({jobId:'active-job',sequence:1,at:Date.now(),stage:'researching',brief,sourcedOptions:[],specialists:['flight','stay','transfer','activity'].map(specialist=>({specialist,status:'queued',summary:'Research delegated.',offerIds:[],cautions:[],elapsedMs:0}))});await research.promise;return Response.json({...payload('Complete.','finding'),basisToken:'adviser-token',planner:{brief,researchPending:false}})});
 f.advisorHook=async body=>{published.resolve();return response({status:'published',basisToken:body.conversationToken,conversationToken:'adviser-token',reply:'Would you enjoy exploring local markets?',requestId:'adviser-request'})};
 const close=await mount(f);let call;
 try{
  call=await begin('Please research while we talk.',{turnId:randomUUID(),onCommittedReply:()=>committed.resolve()});
  await act(async()=>{await committed.promise;await Promise.resolve()});
  for(let i=0;i<20&&!voice.announcement;i++)await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5))});
  assert.equal(f.researches.length,1);assert.equal(f.advisers.length,1);
  assert.equal(voice.announcement.text,'Would you enjoy exploring local markets?','committed bookkeeping must not discard a valid adviser turn');
  assert.ok(conversation.messages.some(m=>m.content==='Would you enjoy exploring local markets?'));
  await act(async()=>{tail.resolve();research.resolve();await call.promise});
 }finally{tail.resolve();research.resolve();await call?.promise.catch(()=>{});await close()}
});


for(const question of [false,true])for(const failure of [false,true])test(`early ${question?'question':'statement'} queues ${failure?'failure explanation':'essential clarification'} without losing the spoken prefix`,async()=>{
 const f=fixture();f.chatHook=async(body,_n,result,signal)=>createChatEventStream(signal,async(_s,_p,_t,accept,consult)=>{
  consult({kind:'consultation',requestId:'statement',turnId:body.voiceTurn.turnId,revision:body.voiceTurn.revision,deliveryId:'early-statement',reply:question?'Would you enjoy sketching buildings?':'Sketching buildings sounds like a lovely way to explore.',question});
  if(failure)return Response.json({...result,voicePending:true,consultationDeliveryId:'early-statement',consultationFollowup:'failure',reply:'I could not apply that change. Your words are saved.'});
  const core={...result,aiStatus:'ready',consultationDeliveryId:'early-statement',pendingClarification:'Which travel dates should I use?'};accept(core);return Response.json(core);
 });
 const close=await mount(f);const spoken=[];try{
  const call=await begin('I love sketching buildings.',{turnId:randomUUID(),onConsultationReply:text=>spoken.push(text),onCommittedReply:text=>spoken.push(text)});await finish(call.promise);
  assert.deepEqual(spoken,[question?'Would you enjoy sketching buildings?':'Sketching buildings sounds like a lovely way to explore.']);assert.equal(voice.announcement.required,true);assert.equal(voice.announcement.text,failure?'I could not apply that change. Your words are saved.':'Which travel dates should I use?');
 }finally{await close()}
});

for(const reset of ['new-turn','stop'])test(`same-tick research completion cannot replace a required clarification; ${reset} clears it`,async()=>{
 const f=fixture(),tail=deferred(),coreReady=deferred();let first=true;
 const brief={origin:'Edinburgh',destination:'Prague, Vienna',startDate:'2027-09-04',endDate:'2027-09-11',adults:2,rooms:1,budget:3200,currency:'EUR',interests:[],pinnedInterests:[],preferences:[]};
 f.chatHook=async(body,_n,result,signal)=>{
  if(!first)return response(result);first=false;
  return createChatEventStream(signal,async(_s,_p,_t,accept,consult)=>{
   consult({kind:'consultation',requestId:'priority-statement',turnId:body.voiceTurn.turnId,revision:body.voiceTurn.revision,deliveryId:'priority-prefix',reply:'Sketching buildings sounds like a lovely way to explore.',question:false});
   const core={...result,aiStatus:'ready',consultationDeliveryId:'priority-prefix',pendingClarification:'Which travel dates should I use?',planner:{brief,researchPending:true,notes:[]}};
   accept(core);coreReady.resolve();await tail.promise;return Response.json(core);
  });
 };
 // Resolve immediately in the same React batch as the accepted-core effect.
 // The actual page must reconcile the matching token while the chat tail is held.
 f.researchHook=async body=>response({...payload('The research results are ready.','priority-research'),basisToken:body.conversationToken,planner:{brief,researchPending:false,notes:[]}});
 const close=await mount(f);let call;
 try{
  call=await begin('I love sketching buildings.',{turnId:randomUUID()});
  for(let i=0;i<30&&!conversation.messages.some(m=>m.content==='The research results are ready.');i++)await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5))});
  assert.equal(f.researches.length,1,'real page delegated and reconciled the research response');
  assert.ok(conversation.messages.some(m=>m.content==='The research results are ready.'));
  assert.equal(voice.announcement?.required,true);
  assert.equal(voice.announcement.text,'Which travel dates should I use?','ordinary completion must not erase queued essential speech');
  if(reset==='stop')await act(async()=>voice.onVoiceStop());
  else {const next=await begin('September fourth to eleventh.',{turnId:randomUUID()});await finish(next.promise);}
  assert.equal(voice.announcement,null,'explicit stop or a new traveler turn clears stale required speech');
 }finally{tail.resolve();await act(async()=>{await call?.promise.catch(()=>{})});await close()}
});


for(const mode of ['matching voice','changed voice','typed turn','clear','scope change'])test(`actual page speculation adoption and invalidation: ${mode}`,async()=>{
 const previous=process.env.NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER;process.env.NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER='1';
 const f=fixture(),close=await mount(f);try{
  const text='Keep our food tour.';await act(async()=>{voice.onSpeculate(text);await Promise.resolve();});
  assert.equal(f.speculations.length,1);const started=f.speculations[0];assert.equal(started.body.text,text);assert.equal(started.signal.aborted,false);
  if(mode==='clear')await act(async()=>{conversation.onClear();await Promise.resolve()});
  else if(mode==='scope change')await act(async()=>{controls.onChange({tripId:'another-trip',title:'Another trip',destination:'Oslo',components:[],events:[],version:1});await Promise.resolve()});
  else {const request=await begin(mode==='changed voice'?'Change our food tour.':text,{turnId:randomUUID(),source:mode==='typed turn'?'typed':'voice'});await finish(request.promise);}
  if(mode==='matching voice'){
   assert.equal(f.speculations.length,1,'normal exact voice admission must not POST cancel');assert.equal(started.signal.aborted,false,'matching normal voice must preserve the prefetch request');assert.equal(f.chats.length,1);
  }else{
   assert.equal(started.signal.aborted,true,'mismatched input or lifecycle change aborts the owned prefetch');assert.equal(f.speculations.filter(x=>x.body.cancel===true).length,1,'server cancellation is sent once');assert.equal(f.speculations.find(x=>x.body.cancel).body.conversationToken,started.body.conversationToken,'cancel preserves original basis');
  }
 }finally{await close();if(previous===undefined)delete process.env.NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER;else process.env.NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER=previous;}
});
