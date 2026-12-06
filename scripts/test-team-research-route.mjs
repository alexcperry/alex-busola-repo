import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {createChatEventStream,readChatEventStream} from '../src/lib/chat-stream.ts';
const compile=file=>ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const engagement={};vm.runInNewContext(compile('../src/lib/travel-advisor-engagement.ts'),{exports:engagement,JSON});
const routeCode=compile('../src/lib/travel-team-research-route.ts');
const teamStateCode=compile('../src/lib/travel-team-state.ts');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
const brief=()=>({origin:'London',destination:'Lisbon and Madrid',startDate:'2027-05-11',endDate:'2027-05-20',adults:3,children:0,rooms:2,budget:5500,currency:'EUR',interests:['Alfama food tour'],pinnedInterests:['Alfama food tour'],preferences:[],stops:[{city:'Lisbon',checkIn:'2027-05-11'},{city:'Madrid',checkIn:'2027-05-16'}],roomOccupancies:[2,1],categories:['flight','stay','transfer','activity']});
const plannerState=(token,b=brief())=>({token,key:`source-${token}`,delegatedDecision:{action:'search',brief:b,notes:[],keepOfferIds:[],reply:'',reason:'Build the itinerary',provider:'test',modelCallMs:0},priceContract:'public-source-validity-v3',offers:[],view:{brief:b,plan:null,pricesReadAt:null,reused:false,preferences:[],notes:[],researchPending:true,elapsedMs:0},at:Date.now()});
function fixture(){
 const rows=new Map(),states=new Map([['head',plannerState('head')]]),saved=[],cache=[],calls=[],appendCalls=[];
 let head='head',generation='gen',active=false,run,turnText='Plan Portugal and Spain for EUR5500';
 const context={resume:()=>head?{conversationToken:head,acceptedMessages:[{role:'user',content:turnText}],messages:[{role:'user',content:turnText}]}:null,captureGeneration:()=>generation,hasActiveTurn:()=>active,appendFinding:i=>{appendCalls.push(i);if(active||head!==i.expectedToken||generation!==i.generation)return null;head='finding';return head;}};
 const store={getTrip:()=>null,getConversation:id=>rows.get(id),saveConversation:(id,v)=>rows.set(id,v),removeConversation:id=>rows.delete(id)};
 const stateExports={};
 vm.runInNewContext(teamStateCode,{exports:stateExports,require:n=>{if(n==='./store')return {store};if(n==='./trip-conversation')return {conversationForTrip:()=>context};assert.fail('Unexpected state import '+n);},Date,JSON});
 const planner={loadPlannerState:(_id,token)=>states.get(token)??null,savePlannerState:(_id,token,state)=>{states.set(token,{...state,token});saved.push({token,state});},cacheAdvisorResearch:s=>cache.push(s),plannerTurn:async i=>{calls.push(i);return run?run(i,calls.length):result(i.savedState);}};
 const dependencies={'next/server':{NextResponse:{json:(v,init)=>Response.json(v,init)}},'./traveler-session':{withTravelerSession:(_r,fn)=>fn()},'./trip-conversation':{conversationForTrip:()=>context},'./store':{store},'./trip-planner-session':planner,'./chat-stream':{createChatEventStream},'./sandbox-request-context.mjs':{withSandboxRequest:(_id,fn)=>fn()},'./travel-team-state':stateExports,'./travel-advisor-engagement':engagement};
 const exports={};vm.runInNewContext(routeCode,{exports,require:n=>{assert.ok(dependencies[n],n);return dependencies[n];},Response,AbortController,AbortSignal,Date,JSON,crypto:globalThis.crypto,console,setTimeout,clearTimeout,setInterval,clearInterval});
 const request=(token='head',signal)=>new Request('https://busola.invalid/api/research',{method:'POST',body:JSON.stringify({conversationToken:token}),signal});
 return {POST:exports.handleTeamResearch,request,rows,states,saved,cache,calls,appendCalls,stateAPI:stateExports,setRun:fn=>run=fn,setActive:v=>active=v,setHead:(token,change={},text='Reduce by EUR250 to EUR5250; keep Alfama')=>{head=token;turnText=text;if(token){const b={...brief(),...change};states.set(token,plannerState(token,b));}},setGeneration:v=>generation=v,result};
}
function result(saved,offers=[{id:'flight-offer',kind:'flight',sourceSlot:'flight_out'},{id:'alfama-offer',kind:'activity',sourceSlot:'activity_1'}]){return {state:{...saved,offers,view:{...saved.view,researchPending:false,pricesReadAt:Date.now()}},response:{reply:`Itinerary under ${saved.view.brief.budget}`,searchStatus:'results',options:[],intent:{}},traces:[]};}

test('team research publishes a result only to the expected conversation and clears owned lease',async()=>{
 const f=fixture();const out=await readChatEventStream(await f.POST(f.request()));
 assert.equal(out.researchStatus,'completed');assert.equal(out.reply,'Itinerary under 5500');assert.equal(f.saved.length,1);assert.equal(f.appendCalls[0].expectedToken,'head');assert.equal(f.rows.has('advisor-research-lease:general'),false);
});
test('budget edit rebases source evidence onto latest brief without overwriting correction',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setRun(async(i,n)=>{if(n===1){started.resolve();await finish.promise;}return result(i.savedState);});
 const response=await f.POST(f.request());await started.promise;f.setHead('budget-cut',{budget:5250});finish.resolve();
 const out=await readChatEventStream(response);assert.equal(out.reply,'Itinerary under 5250');assert.equal(f.calls.length,2);assert.equal(f.calls[1].savedState.key,'source-budget-cut');assert.equal(f.calls[1].savedState.offers.length,2);assert.equal(f.calls[1].savedState.view.brief.budget,5250);assert.equal(f.appendCalls.at(-1).expectedToken,'budget-cut');assert.equal(f.saved[0].state.view.brief.budget,5250);
});
test('active foreground turn fences publication until it commits, then uses its budget',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setRun(async(i,n)=>{if(n===1){started.resolve();await finish.promise;}return result(i.savedState);});
 const response=await f.POST(f.request());await started.promise;f.setActive(true);finish.resolve();
 setTimeout(()=>{f.setHead('committed-cut',{budget:5250});f.setActive(false);},700);
 const out=await readChatEventStream(response);assert.equal(out.reply,'Itinerary under 5250');assert.equal(f.saved[0].state.view.brief.budget,5250);assert.equal(f.appendCalls.at(-1).expectedToken,'committed-cut');
});
test('date change retires old job rather than publishing old quotes under new dates',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setRun(async i=>{started.resolve();await finish.promise;return result(i.savedState);});
 const response=await f.POST(f.request());await started.promise;f.setHead('changed-dates',{startDate:'2027-06-11',endDate:'2027-06-20'});finish.resolve();
 await assert.rejects(()=>readChatEventStream(response));assert.equal(f.saved.length,0);assert.equal(f.appendCalls.length,0);assert.equal(f.calls.length,1);
});
test('activity interest change retains flights and invalidates only activity evidence for re-read',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setRun(async(i,n)=>{if(n===1){started.resolve();await finish.promise;}return result(i.savedState);});
 const response=await f.POST(f.request());await started.promise;f.setHead('new-interest',{interests:['Alfama food tour','Prado'],pinnedInterests:['Alfama food tour']});finish.resolve();await readChatEventStream(response);
 assert.deepEqual(Array.from(f.calls[1].savedState.offers,o=>o.id),['flight-offer']);assert.equal(f.calls[1].savedState.view.brief.pinnedInterests[0],'Alfama food tour');assert.equal(f.calls[1].reuseSourcedEvidenceOnly,false,'an explicitly changed requested activity must be looked up, not frozen as missing');
});
test('clear generation suppresses late team snapshots, cache and final plan',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setRun(async i=>{started.resolve();await finish.promise;i.onTeamUpdate({jobId:i.requestId,sequence:1,at:Date.now(),stage:'researching',brief:i.savedState.view.brief,specialists:[],sourcedOptions:[]});return result(i.savedState);});
 const response=await f.POST(f.request());await started.promise;f.setGeneration('cleared-generation');f.setHead(null);finish.resolve();await assert.rejects(()=>readChatEventStream(response));assert.equal(f.saved.length,0);assert.equal(f.cache.length,0);assert.equal(f.stateAPI.currentTeam(),null);assert.equal(f.rows.get('advisor-team:general')?.sequence,1,'only the pre-clear delegation snapshot existed');
});
test('duplicate active request cannot create second specialist team',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setRun(async i=>{started.resolve();await finish.promise;return result(i.savedState);});
 const response=await f.POST(f.request());await started.promise;const duplicate=await f.POST(f.request());assert.equal(duplicate.status,429);assert.equal(f.calls.length,1);finish.resolve();await readChatEventStream(response);
});
test('older job never removes a successor lease',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setRun(async i=>{started.resolve();await finish.promise;return result(i.savedState);});
 const response=await f.POST(f.request());await started.promise;f.rows.set('advisor-research-lease:general',{id:'successor',at:Date.now()});finish.resolve();await assert.rejects(()=>readChatEventStream(response));assert.equal(f.rows.get('advisor-research-lease:general').id,'successor');assert.equal(f.saved.length,0);
});

function update(briefValue=brief()){return {jobId:'owned-job',sequence:1,at:Date.now(),stage:'researching',brief:briefValue,specialists:[],sourcedOptions:[]};}
test('team memory read is fenced by conversation generation after clear',()=>{
 const f=fixture();f.rows.set('advisor-research-lease:general',{id:'owned-job',at:Date.now()});assert.equal(f.stateAPI.saveTeamUpdate(update()),true);assert.ok(f.stateAPI.currentTeam());f.setGeneration('cleared-generation');assert.equal(f.stateAPI.currentTeam(),null);
});
test('advisor receives no incompatible-date team summary',()=>{
 const f=fixture();f.rows.set('advisor-research-lease:general',{id:'owned-job',at:Date.now()});f.stateAPI.saveTeamUpdate(update());assert.equal(f.stateAPI.teamAdvisorNotes(undefined,{...brief(),startDate:'2027-06-11'}).length,0);assert.ok(f.stateAPI.teamAdvisorNotes(undefined,brief()).length>0);
});
test('team persistence refuses out-of-order sequence and a foreign lease owner',()=>{
 const f=fixture();f.rows.set('advisor-research-lease:general',{id:'owned-job',at:Date.now()});assert.equal(f.stateAPI.saveTeamUpdate(update()),true);assert.equal(f.stateAPI.saveTeamUpdate(update()),false);assert.equal(f.stateAPI.saveTeamUpdate({...update(),jobId:'foreign-job',sequence:2}),false);assert.equal(f.stateAPI.currentTeam().sequence,1);
});
test('specialist pass completion is coordinating until final itinerary is committed',async()=>{
 const f=fixture(),started=deferred(),finish=deferred(),updates=[];
 f.setRun(async i=>{i.onTeamUpdate({jobId:i.requestId,sequence:1,at:Date.now(),stage:'complete',brief:i.savedState.view.brief,specialists:[],sourcedOptions:[]});started.resolve();await finish.promise;return result(i.savedState);});
 const pending=readChatEventStream(await f.POST(f.request()),{onTeamUpdate:u=>updates.push(u)});await started.promise;await new Promise(r=>setImmediate(r));assert.equal(updates[0].stage,'researching');assert.equal(updates[1].stage,'coordinating');assert.equal(updates.some(u=>u.stage==='complete'),false);finish.resolve();await pending;assert.equal(updates.at(-1).stage,'complete');assert.equal(f.saved.length,1);
});
test('verified source checkpoint becomes a visible candidate before research finishes',async()=>{
 const f=fixture(),started=deferred(),finish=deferred(),updates=[];
 const line={kind:'flight',label:'Outbound candidate',total:100,locked:false,calculation:'test estimate',offer:null};
 f.setRun(async i=>{i.onCheckpoint({...i.savedState,offers:[{id:'source-candidate',kind:'flight'}],view:{...i.savedState.view,sourcedOptions:[line],pricesReadAt:Date.now()}});started.resolve();await finish.promise;return result(i.savedState);});
 const pending=readChatEventStream(await f.POST(f.request()),{onTeamUpdate:u=>updates.push(u)});await started.promise;await new Promise(r=>setImmediate(r));assert.equal(updates.find(update=>update.sourcedOptions.length).sourcedOptions[0].label,'Outbound candidate');assert.equal(updates[0].stage,'researching');assert.equal(f.saved.length,0);finish.resolve();await pending;
});

test('explicit no-search revokes an active compatible job without publishing',async()=>{
 const f=fixture(),started=deferred();let cancelled=false;
 f.setRun(async i=>{started.resolve();await new Promise((_resolve,reject)=>i.signal.addEventListener('abort',()=>{cancelled=true;reject(i.signal.reason);},{once:true}));});
 const response=await f.POST(f.request());await started.promise;f.setHead('declined');f.states.get('declined').delegatedDecision=undefined;f.states.get('declined').view.researchPending=false;
 await assert.rejects(()=>readChatEventStream(response));assert.equal(cancelled,true);assert.equal(f.saved.length,0);assert.equal(f.rows.has('advisor-research-lease:general'),false);
});
test('a public team snapshot cannot expose raw unvalidated specialist price claims',()=>{
 const f=fixture();const u={jobId:'job',sequence:1,at:Date.now(),stage:'researching',brief:brief(),sourcedOptions:[],specialists:[{specialist:'stay',status:'complete',summary:'This room is available on your dates for EUR20.',offerIds:['real-source-id'],cautions:['Guaranteed booking'],elapsedMs:10}]};
 const wire=f.stateAPI.teamWireUpdate(u);assert.ok(!JSON.stringify(wire).includes('EUR20'));assert.ok(!JSON.stringify(wire).includes('Guaranteed booking'));assert.ok(wire.specialists[0].summary.includes('coordinator'));
});
test('failed coordinator retains current compatible quote cards without resurrecting invalidated activity',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();
 const sourcedOptions=['flight','activity'].map(kind=>({kind,label:kind+' candidate',total:100,locked:false,calculation:'Offline estimate',offer:{id:kind==='flight'?'flight-offer':'alfama-offer',kind,title:kind+' source',url:'https://supplier.example/'+kind,observedAt:new Date().toISOString(),amount:100,currency:'EUR',basis:'party_total',matched:false,fromPrice:true}}));
 f.setRun(async i=>{i.onCheckpoint({...i.savedState,offers:result(i.savedState).state.offers,view:{...i.savedState.view,sourcedOptions,pricesReadAt:Date.now()}});started.resolve();await finish.promise;throw Error('Coordinator unavailable');});
 const response=await f.POST(f.request());await started.promise;f.setHead('new-interest',{interests:['Alfama food tour','Prado']});finish.resolve();await assert.rejects(()=>readChatEventStream(response));
 assert.equal(f.saved.length,1);const saved=f.saved[0].state;assert.equal(saved.view.brief.interests.includes('Prado'),true);assert.deepEqual(Array.from(saved.offers,o=>o.id),['flight-offer']);assert.deepEqual(Array.from(saved.view.sourcedOptions,l=>l.offer.id),['flight-offer']);assert.equal(saved.view.researchPending,true);
});

test('pre-coordinator revision restart keeps gathered evidence and assessment but never calls a stale coordinator',async()=>{
 const f=fixture(),prepared=deferred(),continueToHook=deferred();let sourceCalls=0,specialistCalls=0,coordinatorCalls=0;
 f.setRun(async(i,n)=>{
  const inherited=i.savedState.offers.length>0;const offers=inherited?i.savedState.offers:result(i.savedState).state.offers;if(!inherited)sourceCalls++;
  const teamAssessment=i.savedState.teamAssessment??{evidenceKey:'same-evidence',notes:['Flight and experience evidence checked.'],findings:[],at:Date.now()};if(!i.savedState.teamAssessment)specialistCalls++;
  i.onCheckpoint({...i.savedState,offers,teamAssessment,view:{...i.savedState.view,pricesReadAt:Date.now()}});
  i.onProgress('building_itinerary');
  if(n===1){prepared.resolve();await continueToHook.promise;}
  await i.beforeRecommendation();coordinatorCalls++;return result({...i.savedState,offers,teamAssessment});
 });
 const response=await f.POST(f.request());await prepared.promise;f.setHead('photography',{},'We enjoy street photography and relaxed cafe mornings.');f.states.get('photography').view.ai={action:'answer'};f.states.get('photography').view.notes=['street photography','relaxed cafe mornings'];continueToHook.resolve();
 const out=await readChatEventStream(response);assert.equal(sourceCalls,1);assert.equal(specialistCalls,1);assert.equal(coordinatorCalls,1);assert.equal(f.calls.length,2);assert.equal(f.calls[1].reuseSourcedEvidenceOnly,true,'a same-job rebase must not start a second missing-price search');assert.equal(f.calls[1].messages.at(-1).content,'We enjoy street photography and relaxed cafe mornings.');assert.deepEqual(Array.from(f.calls[1].savedState.view.notes),['street photography','relaxed cafe mornings']);assert.equal(f.calls[1].savedState.teamAssessment.evidenceKey,'same-evidence');assert.equal(out.basisToken,'photography');assert.equal(f.appendCalls.at(-1).expectedToken,'photography');
});
test('a budget edit during the coordinator still uses post-result CAS rebase',async()=>{
 const f=fixture(),coordinatorStarted=deferred(),finishCoordinator=deferred();let coordinatorCalls=0;
 f.setRun(async(i,n)=>{i.onCheckpoint({...i.savedState,offers:result(i.savedState).state.offers,view:{...i.savedState.view,pricesReadAt:Date.now()}});await i.beforeRecommendation();coordinatorCalls++;if(n===1){coordinatorStarted.resolve();await finishCoordinator.promise;}return result(i.savedState);});
 const response=await f.POST(f.request());await coordinatorStarted.promise;f.setHead('late-budget',{budget:5250});finishCoordinator.resolve();const out=await readChatEventStream(response);assert.equal(coordinatorCalls,2);assert.equal(f.calls[1].reuseSourcedEvidenceOnly,true,'a post-result CAS rebase must also retain the completed source pass');assert.equal(out.reply,'Itinerary under 5250');assert.equal(out.basisToken,'late-budget');assert.equal(f.saved[0].state.view.brief.budget,5250);
});
test('a no-search committed before coordination prevents any coordinator call',async()=>{
 const f=fixture(),prepared=deferred(),release=deferred();let coordinatorCalls=0;
 f.setRun(async i=>{i.onCheckpoint({...i.savedState,offers:result(i.savedState).state.offers,view:{...i.savedState.view,pricesReadAt:Date.now()}});prepared.resolve();await release.promise;await i.beforeRecommendation();coordinatorCalls++;return result(i.savedState);});
 const response=await f.POST(f.request());await prepared.promise;f.setHead('declined',{},'Do not search or build a plan yet.');f.states.get('declined').delegatedDecision=undefined;f.states.get('declined').view.researchPending=false;release.resolve();await assert.rejects(()=>readChatEventStream(response));assert.equal(coordinatorCalls,0);assert.equal(f.saved.length,0);assert.equal(f.calls.length,1);
});


test('an explicit activity change before coordination permits refresh of retired activity evidence',async()=>{
 const f=fixture(),prepared=deferred(),continueToHook=deferred();
 f.setRun(async(i,n)=>{
  i.onCheckpoint({...i.savedState,offers:result(i.savedState).state.offers,view:{...i.savedState.view,pricesReadAt:Date.now()}});i.onProgress('building_itinerary');
  if(n===1){prepared.resolve();await continueToHook.promise;}
  await i.beforeRecommendation();return result(i.savedState);
 });
 const response=await f.POST(f.request());await prepared.promise;
 f.setHead('new-experience',{interests:['Alfama food tour','Prado'],pinnedInterests:['Alfama food tour']},'Please add the Prado visit and revise the itinerary.');f.states.get('new-experience').view.ai={action:'revise'};
 continueToHook.resolve();await readChatEventStream(response);
 assert.equal(f.calls.length,2);assert.equal(f.calls[1].reuseSourcedEvidenceOnly,false);assert.deepEqual(Array.from(f.calls[1].savedState.offers,o=>o.id),['flight-offer']);
});

test('assistant-only consultation advances the commit basis without restarting sources or using a recommendation rebase',async()=>{
 const f=fixture();f.setRun(async i=>{i.onCheckpoint(result(i.savedState).state);f.setHead('adviser-token',{},'Plan Portugal and Spain for EUR5500');await i.beforeRecommendation();return result(i.savedState);});
 const out=await readChatEventStream(await f.POST(f.request()));assert.equal(f.calls.length,1);assert.equal(out.basisToken,'adviser-token');assert.deepEqual(Array.from(out.assistantBasisTokens),['head','adviser-token']);assert.equal(f.saved.length,1);
});
test('an assistant-only append while final assembly runs retains the completed plan and attests its prior browser basis',async()=>{
 const f=fixture();f.setRun(async i=>{await i.beforeRecommendation();f.setHead('adviser-token',{},'Plan Portugal and Spain for EUR5500');return result(i.savedState);});
 const out=await readChatEventStream(await f.POST(f.request()));assert.equal(f.calls.length,1);assert.equal(out.researchStatus,'completed');assert.equal(out.basisToken,'adviser-token');assert.ok(out.assistantBasisTokens.includes('head'));
});

test('retained budget research saves the plan without appending another assistant finding',async()=>{
 const f=fixture();f.setRun(async i=>{const r=result(i.savedState);r.response.researchPresentation='silent_update';return r;});
 const out=await readChatEventStream(await f.POST(f.request()));assert.equal(out.researchStatus,'completed');assert.equal(out.conversationToken,'head');assert.equal(f.appendCalls.length,0);assert.equal(f.saved.length,1);assert.equal(f.saved[0].token,'head');
});
