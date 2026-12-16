import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {saveSharedBrief} from '../src/lib/busola-brain-memory.mjs';
import ts from 'typescript';

// The actual session, agent, source-report conversion, selection checks and math
// execute together. Only inference, web transport and persistence are injected.
const native=createRequire(import.meta.url),modules=new Map(),rows=new Map();
const memoryStore={
 getConversation:key=>structuredClone(rows.get(key)??null),
 saveConversation:(key,value)=>rows.set(key,structuredClone(value)),
 removeConversation:key=>rows.delete(key),
 listConversations:()=>[...rows].map(([id,value])=>({id,value})),
};
function load(name){
 if(name.startsWith('node:')||name==='parse5')return native(name);
 const short=name.split('/').at(-1);
 if(short.endsWith('.mjs'))return native(new URL('../src/lib/'+short,import.meta.url).pathname);
 if(short==='store')return {store:memoryStore};
 if(short==='firecrawl-key')return {getFirecrawlKey(){throw Error('Live credentials are not used in offline integration tests.');}};
 if(modules.has(short))return modules.get(short);
 const exports={};modules.set(short,exports);
 const code=ts.transpileModule(readFileSync(new URL('../src/lib/'+short+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{module:{exports},exports,require:load,URL,URLSearchParams,Intl,Date,JSON,Math,Number,Set,Map,RegExp,Error,performance,structuredClone,AbortController,AbortSignal,DOMException,setTimeout,clearTimeout,process,Buffer,console},{filename:short+'.ts'});
 return exports;
}
const {plannerTurn,savePlannerState,loadPlannerState,clearPlannerState,cacheAdvisorResearch,mapSourceSlots}=load('./trip-planner-session');
const {toPlannerOffers}=load('./trip-planner-sources');
const signal=()=>new AbortController().signal;
const user=content=>({role:'user',content});
const assistant=content=>({role:'assistant',content});
const provider='offline-integration-injected-model';
const first='We would like to travel from Helsinki to Seville. We eat vegetarian food, prefer quiet rooms and definitely want to keep the food tour.';
const details='Two adults, one room, June 9 to June 12, 2027, with €1300 for the whole trip including flights, hotel, airport travel and a food tour.';
const cut='Cut our budget by €250, but keep the exact same food tour.';
const brief={origin:'Helsinki',destination:'Seville',startDate:'2027-06-09',endDate:'2027-06-12',adults:2,children:0,rooms:1,budget:1300,currency:'EUR',interests:['food tour'],pinnedInterests:['food tour'],preferences:['vegetarian food','quiet room']};
function option(component,title,unitPrice,basis,tags=[]){
 const url='https://supplier.example.org/'+title.toLowerCase().replace(/[^a-z]+/g,'-'),observedAt=new Date().toISOString();
 return {component,title,url,observedAt,sourceHost:'supplier.example.org',
 unitPrice,currency:'EUR',basis,quantity:null,estimatedTotal:null,match:'advertised',assumptions:['Published price; dates, final availability and taxes are unverified.'],
 evidenceText:title+' published source rate.',fromPrice:true,tags,
 // This injected reader result qualifies integration behavior, never live page comprehension.
 semanticProof:{contract:'public-source-semantics-v1',sourceUrl:url,productUrl:url,observedAt,priceRole:'base_product',basis,
  productQuote:title,priceQuote:'EUR '+unitPrice,unitQuote:basis,applicabilityQuote:'Offline fixture adult product.',readerProvider:'offline-injected-source-reader'}
 };}

function sourceReport(){return {components:{
 flight:[option('flight','Helsinki to Seville return fare',225,'roundtrip_per_person')],
 stay:[option('stay','Seville quiet courtyard room',170,'per_room_night'),option('stay','Seville simpler quiet room',110,'per_room_night')],
 transfer:[option('transfer','Seville airport public transport',3,'transfer_oneway_per_person')],
 activity:[option('activity','Seville vegetarian food tour',80,'per_person',['food tour','vegetarian'])],
 },traces:[{kind:'stay',phase:'read',url:'https://supplier.example.org/seville',elapsedMs:3,outcome:'offline fixture'}],elapsedMs:3,cached:false};}
function catalog(report){const offers=toPlannerOffers(report);return Object.fromEntries(offers.map(o=>[o.title,o.id]));}
function itinerary(ids,hotel){return [
 {date:'2027-06-09',description:'Arrive, travel to the hotel and settle in before a relaxed evening.',offerIds:[ids['Helsinki to Seville return fare'],ids[hotel],ids['Seville airport public transport']]},
 {date:'2027-06-10',description:'Enjoy the vegetarian food tour on a full day; confirm its start time with the operator.',offerIds:[ids['Seville vegetarian food tour']]},
 {date:'2027-06-11',description:'Leave time free for a gentle wander and a break in the afternoon.'},
 {date:'2027-06-12',description:'Check out and take airport transport before the return flight.',offerIds:[ids['Helsinki to Seville return fare'],ids['Seville airport public transport']]},
 ];}
function selection(report,hotel='Seville quiet courtyard room',reply='The quieter courtyard room and vegetarian tour suit you. The published-price estimate is {{trip_total}}, leaving {{remaining}}. These rates still need confirmation for your dates.'){
 const ids=catalog(report);return {offerIds:{flight:ids['Helsinki to Seville return fare'],stay:ids[hotel],transfer:ids['Seville airport public transport'],activity:ids['Seville vegetarian food tour']},days:itinerary(ids,hotel),rationale:'A quiet base, the food experience you wanted, and room for unhurried exploring.',reply};
}
function decision(action,extra={}){return {action,briefPatch:{},evidence:{},budgetChange:null,notes:['Vegetarian food','Quiet room','A food tour is a priority'],reply:'I will compare the whole trip around your priorities.',reason:'Keep the traveler’s priorities together.',keepOfferIds:[],...extra};}
function setBriefDecision(){return decision('search',{briefPatch:brief,evidence:{
 origin:'from Helsinki',destination:'to Seville',startDate:'June 9 to June 12, 2027',endDate:'June 9 to June 12, 2027',adults:'Two adults',children:'Two adults',rooms:'one room',budget:'€1300',currency:'€1300',interests:'keep the food tour',pinnedInterests:'keep the food tour',preferences:'eat vegetarian food, prefer quiet rooms',
 }});}
function queueModel(values,observed=[]){return async messages=>{
 observed.push(messages);const value=values.shift();assert.ok(value,'Unexpected extra inference request');
 if(value instanceof Error)throw value;
 if(value?.offerIds&&(messages[1].content.startsWith('DATA\n')||messages[1].content.includes('Trip and sourced options: '))){const text=messages[1].content;const data=JSON.parse(text.startsWith('DATA\n')?text.slice('DATA\n'.length):text.split('Trip and sourced options: ')[1]);const pinned=(data.brief??data.trip)?.pinnedInterests??[];if(pinned.length){const product=(data.executedPublicOffers??data.offers).find(o=>o.id===value.offerIds.activity);assert.equal(product?.title,'Seville vegetarian food tour','This fixture assessment only supports its actual vegetarian food-tour product');value.protectedExperienceMatches=pinned.map(request=>({request,slotId:'activity',offerId:product.id,evidence:product.title}));}}
 if(value&&typeof value==='object'&&'action' in value&&messages[0].content.includes('profileFacts'))value.profileFacts??=[];
 return {content:typeof value==='string'?value:JSON.stringify(value),provider};
 };}
const baseInput=(messages,extra={})=>({messages,userTexts:messages.filter(m=>m.role==='user').map(m=>m.content),priorToken:null,requestId:'offline-ai-session',signal:signal(),savedState:null,...extra});

test('model-led gathering, real tool math, budget revision and follow-up retain trip memory without scripted advice',async()=>{
 const report=sourceReport(),ids=catalog(report),calls=[],sourceArgs=[];
 const question='What dates and total budget would make this escape work for you?';
 const ask=decision('ask',{briefPatch:{origin:'Helsinki',destination:'Seville',interests:['food tour'],preferences:['vegetarian food','quiet room']},evidence:{origin:'from Helsinki',destination:'to Seville',interests:'keep the food tour',preferences:'eat vegetarian food, prefer quiet rooms'},reply:question,reason:'Dates and total budget are still unknown.'});
 const revised='I’ve kept your exact vegetarian food tour and switched to the simpler quiet room. With your {{budget_cut}} reduction, the new cap is {{budget}} and the published-price estimate is {{trip_total}}, leaving {{remaining}}.';
 const model=queueModel([
 ask,setBriefDecision(),selection(report),
 decision('revise',{briefPatch:{pinnedInterests:['food tour']},evidence:{pinnedInterests:'keep the exact same food tour'},budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:'Cut our budget by €250'},keepOfferIds:[ids['Seville vegetarian food tour']],reply:'I’ll protect that exact tour as I revise the other choices.'}),
 selection(report,'Seville simpler quiet room',revised),
 decision('answer',{reply:'Because you prefer quieter rooms, I kept a quiet base and moved the food tour to a full day after arrival.',reason:'Answer the question about the existing choices.'}),
 ],calls);
 const readSources=async(input,options)=>{sourceArgs.push({input,options});return report;};
 let messages=[user(first)];
 const a=await plannerTurn(baseInput(messages,{runModel:model,readSources}));
 assert.equal(a.response.reply,question);assert.equal(a.response.searchStatus,'needs_details');assert.equal(a.traces,null,'no prior evidence and no source execution remains unknown, never a synthetic source receipt');assert.equal(a.response.planner.plan,null);assert.equal(sourceArgs.length,0);assert.equal(a.response.planner.ai.provider,provider);
 messages=[...messages,assistant(a.response.reply),user(details)];
 const b=await plannerTurn(baseInput(messages,{runModel:model,readSources,savedState:{...a.state,token:'a'}}));
 assert.equal(sourceArgs.length,1);assert.equal(sourceArgs[0].input.destination,'Seville');assert.equal(sourceArgs[0].input.origin,'Helsinki');assert.equal(sourceArgs[0].input.travelers,2);assert.deepEqual(Array.from(sourceArgs[0].input.preferences),['vegetarian food','quiet room']);
 assert.equal(b.response.planner.plan.decisionSource,'ai');assert.equal(b.response.planner.plan.subtotal,1132);assert.equal(b.response.planner.plan.remaining,168);assert.match(b.response.reply,/€1,132\.00/);assert.ok(!b.response.reply.includes('{{'));assert.equal(b.response.planner.plan.selectedOfferIds.stay,ids['Seville quiet courtyard room']);
 messages=[...messages,assistant(b.response.reply),user(cut)];
 const c=await plannerTurn(baseInput(messages,{runModel:model,readSources,savedState:{...b.state,token:'b'}}));
 assert.equal(sourceArgs.length,1,'Fresh offers are reused for a budget-only revision.');assert.equal(JSON.stringify(c.traces),JSON.stringify(b.traces),'a no-search rebase must return the retained source evidence, not null diagnostics');assert.equal(c.response.planner.reused,true);assert.equal(c.response.planner.brief.budget,1050);assert.equal(c.response.planner.brief.startDate,'2027-06-09');assert.deepEqual(Array.from(c.response.planner.notes),['Vegetarian food','Quiet room','A food tour is a priority']);
 assert.equal(c.response.planner.plan.subtotal,952);assert.equal(c.response.planner.plan.remaining,98);assert.equal(c.response.planner.plan.selectedOfferIds.activity,b.response.planner.plan.selectedOfferIds.activity);assert.equal(c.response.planner.plan.lines.find(l=>l.kind==='activity').locked,true);assert.equal(c.response.planner.plan.selectedOfferIds.stay,ids['Seville simpler quiet room']);assert.match(c.response.reply,/€250\.00 reduction/);assert.match(c.response.reply,/€952\.00/);
 messages=[...messages,assistant(c.response.reply),user('Why did you arrange the days like that?')];
 const d=await plannerTurn(baseInput(messages,{runModel:model,readSources,savedState:{...c.state,token:'c'}}));
 assert.equal(sourceArgs.length,1);assert.equal(calls.length,6);assert.equal(d.response.searchStatus,'not_run');assert.equal(d.response.reply,'Because you prefer quieter rooms, I kept a quiet base and moved the food tour to a full day after arrival.');assert.equal(d.response.planner.ai.action,'answer');assert.equal(d.response.planner.plan.subtotal,952);
 const revisionData=JSON.parse(calls[3][1].content.slice('DATA\n'.length));assert.equal(revisionData.savedBrief.budget,1300);assert.ok(revisionData.travelerHistory.some(m=>m.content===first));assert.ok(revisionData.travelerHistory.some(m=>m.content===cut));
 const recommendationData=JSON.parse(calls[4][1].content.slice('DATA\n'.length));assert.equal(recommendationData.protectedOfferIds[0],ids['Seville vegetarian food tour']);assert.equal(recommendationData.executedPublicOffers.find(o=>o.kind==='stay').componentTotal,510);
});

test('validator feeds a model over-budget decision back once; the model chooses the correction',async()=>{
 const report=sourceReport(),calls=[];const start=decision('search',{...setBriefDecision(),briefPatch:{...brief,budget:1050},evidence:{...setBriefDecision().evidence,budget:'€1050',currency:'€1050'}});
 const result=await plannerTurn(baseInput([user(first),user(details.replace('€1300','€1050'))],{readSources:async()=>report,runModel:queueModel([start,selection(report),selection(report,'Seville simpler quiet room','The simpler room keeps the same food tour within {{budget}}, at {{trip_total}}.')],calls)}));
 assert.equal(calls.length,3);const feedback=JSON.parse(calls[2][1].content.slice('DATA\n'.length)).toolValidationFeedback;assert.ok(feedback.some(f=>f.code==='budget_exceeded'));assert.equal(result.response.planner.plan.subtotal,952);assert.equal(result.response.planner.plan.selectedOfferIds.stay,catalog(report)['Seville simpler quiet room']);
});

test('down or malformed model cannot produce a successful AI state or invoke public search',async()=>{
 let searches=0;for(const output of [new Error('model unavailable'),'{broken JSON',decision('teleport')]){
  await assert.rejects(plannerTurn(baseInput([user('Hello, can we plan an escape?')],{runModel:queueModel([output]),readSources:async()=>{searches++;return sourceReport();}})),error=>['model_unavailable','model_output_invalid'].includes(error.code));
 }assert.equal(searches,0);
});

test('recommendation failure preserves the prior state rather than replacing it with a rule-generated plan',async()=>{
 const report=sourceReport();const baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const prior={...baseline.state,token:'original'},before=JSON.stringify(prior),id=catalog(report)['Seville vegetarian food tour'];
 const revise=decision('revise',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:'Cut our budget by €250'},keepOfferIds:[id]});
 let searches=0;await assert.rejects(plannerTurn(baseInput([user(first),user(details),user(cut)],{savedState:prior,runModel:queueModel([revise,new Error('model down during selection')]),readSources:async()=>{searches++;return report;}})),e=>e.code==='model_unavailable');
 assert.equal(JSON.stringify(prior),before);assert.equal(searches,0);
});

test('planner storage requires its exact server token and remains scoped by trip',async()=>{
 const ask=decision('ask',{reply:'Where would you like to go?',reason:'Destination is unknown.'});
 const result=await plannerTurn(baseInput([user('Help me plan a break')],{runModel:queueModel([ask])}));
 savePlannerState('offline-one','token-one',result.state);savePlannerState('offline-two','token-two',result.state);
 assert.ok(loadPlannerState('offline-one','token-one'));assert.equal(loadPlannerState('offline-one','token-two'),null);assert.equal(loadPlannerState('offline-two','token-one'),null);assert.equal(loadPlannerState('offline-one',null),null);
 clearPlannerState('offline-one');assert.equal(loadPlannerState('offline-one','token-one'),null);assert.ok(loadPlannerState('offline-two','token-two'));clearPlannerState('offline-two');
});

test('changing the trip scope clears the old displayed itinerary while retaining the new model-understood brief',async()=>{
 const report=sourceReport();const baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 let sources=0;const change='Switch the destination to Vienna; keep our dates and budget.';
 const reply='Would you prefer a museum-focused stay or more time outdoors in Vienna?';
 const result=await plannerTurn(baseInput([user(first),user(details),user(change)],{savedState:{...baseline.state,token:'scope'},runModel:queueModel([decision('ask',{briefPatch:{destination:'Vienna'},evidence:{destination:'destination to Vienna'},reply,reason:'Learn what would make the new destination enjoyable.'})]),readSources:async()=>{sources++;return report;}}));
 assert.equal(result.response.reply,reply);assert.equal(result.response.planner.brief.destination,'Vienna');assert.equal(result.response.planner.brief.startDate,brief.startDate);assert.equal(result.response.planner.plan,null);assert.equal(result.response.planner.pricesReadAt,null);assert.equal(result.state.offers.length,0);assert.equal(sources,0);
});

test('a validated budget answer revises selected prices without a redundant intake call',async()=>{
 const report=sourceReport(),calls=[];const baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const edit={budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:'Cut our budget by €250'},keepOfferIds:[catalog(report)['Seville vegetarian food tour']]};
 const verdicts=[],queued=queueModel([decision('answer',edit),selection(report,'Seville simpler quiet room')],calls);
 const result=await plannerTurn(baseInput([user(first),user(details),user(cut)],{savedState:{...baseline.state,token:'edit'},runModel:async(...args)=>({...await queued(...args),reportQuality:async(...v)=>verdicts.push(v)}),readSources:async()=>{throw Error('A budget-only revision should reuse fresh evidence.');}}));
 assert.deepEqual(verdicts.map(v=>v[0]),[true,true]); assert.equal(calls.length,2);assert.equal(result.response.planner.ai.action,'revise');assert.equal(result.response.planner.brief.budget,1050);assert.equal(result.response.planner.plan.subtotal,952);
});

test('a saved decision checkpoint preserves cumulative budget changes when recommendation inference fails',async()=>{
 const report=sourceReport(),initial=details.replace('€1300','€1800');
 const initialDecision={...setBriefDecision(),briefPatch:{...brief,budget:1800},evidence:{...setBriefDecision().evidence,budget:'€1800',currency:'€1800'}};
 const baseline=await plannerTurn(baseInput([user(first),user(initial)],{runModel:queueModel([initialDecision,selection(report)]),readSources:async()=>report}));
 const tourId=catalog(report)['Seville vegetarian food tour'],edit=amount=>decision('revise',{budgetChange:{kind:'reduce_by',amount,currency:'EUR',evidence:amount===250?'Cut our budget by €250':'Trim another €100'},keepOfferIds:[tourId]});
 let pending=null;await assert.rejects(plannerTurn(baseInput([user(first),user(initial),user(cut)],{savedState:{...baseline.state,token:'checkpoint'},runModel:queueModel([edit(250),new Error('model down after its decision')]),onCheckpoint:state=>{pending=structuredClone(state);},readSources:async()=>{throw Error('Fresh evidence should be reused.');}})),e=>e.code==='model_unavailable');
 assert.ok(pending);assert.equal(pending.view.brief.budget,1550);assert.equal(pending.view.plan,null);assert.equal(pending.previousPlan.lines.find(l=>l.kind==='activity').offer.id,tourId);assert.equal(pending.offers.length,5);
 const middleQuestion='Is that same food tour still the priority?';
 const middle=await plannerTurn(baseInput([user(first),user(initial),user(cut),user(middleQuestion)],{savedState:{...pending,token:'pending'},runModel:queueModel([decision('answer',{reply:'Yes, I have kept your chosen food tour as the priority.',reason:'Retain the traveler’s explicit preference.',keepOfferIds:[tourId]})]),readSources:async()=>{throw Error('An answer should not source again.');}}));
 assert.equal(middle.state.view.plan,null);assert.equal(middle.state.previousPlan.lines.find(l=>l.kind==='activity').offer.id,tourId);assert.equal(middle.state.view.brief.budget,1550);
 const next='Trim another €100 and keep that same food tour.';
 const recovered=await plannerTurn(baseInput([user(first),user(initial),user(cut),user(middleQuestion),user(next)],{savedState:{...middle.state,token:'middle'},runModel:queueModel([edit(100),selection(report)]),readSources:async()=>{throw Error('Checkpoint prices are still fresh.');}}));
 assert.equal(recovered.response.planner.brief.budget,1450);assert.equal(recovered.response.planner.plan.subtotal,1132);assert.equal(recovered.response.planner.plan.selectedOfferIds.activity,tourId);assert.equal(recovered.response.planner.plan.lines.find(l=>l.kind==='activity').locked,true);
});

test('retrying an already applied failed budget edit does not subtract it twice',async()=>{
 const report=sourceReport(),initial=details.replace('€1300','€1800');
 const initialDecision={...setBriefDecision(),briefPatch:{...brief,budget:1800},evidence:{...setBriefDecision().evidence,budget:'€1800',currency:'€1800'}};
 const baseline=await plannerTurn(baseInput([user(first),user(initial)],{runModel:queueModel([initialDecision,selection(report)]),readSources:async()=>report}));
 const id=catalog(report)['Seville vegetarian food tour'];
 const edit=decision('revise',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:'Cut our budget by €250'},keepOfferIds:[id]});
 let pending;await assert.rejects(plannerTurn(baseInput([user(first),user(initial),user(cut)],{savedState:{...baseline.state,token:'before'},runModel:queueModel([edit,Error('selection unavailable')]),onCheckpoint:state=>{pending=structuredClone(state);}})),e=>e.code==='model_unavailable');
 assert.equal(pending.view.brief.budget,1550);assert.equal(pending.pendingOperation.userText,cut);
 const calls=[];const result=await plannerTurn(baseInput([user(first),user(initial),user(cut),user(cut)],{savedState:{...pending,token:'failed'},runModel:queueModel([edit,decision('revise',{budgetChange:null,keepOfferIds:[id]}),selection(report)],calls),readSources:async()=>{throw Error('A retry reuses fresh evidence.');}}));
 assert.equal(result.response.planner.brief.budget,1550);assert.equal(result.state.pendingOperation,undefined);assert.equal(result.response.planner.plan.selectedOfferIds.activity,id);
 const feedback=JSON.parse(calls[1][1].content.slice('DATA\n'.length)).toolValidationFeedback;assert.ok(/already|retry|applied/i.test(feedback));
});

test('upgrading legacy price memory retains traveler facts and selected identities while retiring unsupported totals',async()=>{
 const report=sourceReport();
 const baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const legacy={...structuredClone(baseline.state),token:'legacy-price-token'};delete legacy.priceContract;
 legacy.view.brief.budget=1050;
 legacy.pendingOperation={userText:cut,budgetBefore:1300,budgetAfter:1050};
 const before=JSON.stringify(legacy),key='dialogue:legacy-upgrade:web-plan-v1';
 rows.set(key,structuredClone(legacy));
 const recovered=loadPlannerState('legacy-upgrade','legacy-price-token');
 assert.equal(recovered.priceContract,'public-source-validity-v5');
 assert.deepEqual(recovered.view.brief,legacy.view.brief);assert.deepEqual(recovered.view.notes,legacy.view.notes);
 assert.deepEqual(recovered.pendingOperation,legacy.pendingOperation);
 assert.equal(recovered.view.plan,null);assert.equal(recovered.view.pricesReadAt,null);assert.equal(recovered.offers.length,0);
 assert.deepEqual(recovered.previousPlan.lines.map(l=>l.offer?.id),legacy.view.plan.lines.map(l=>l.offer?.id));
 assert.ok(recovered.previousPlan.lines.every(l=>l.total===null&&(!l.offer||l.offer.amount===null&&l.offer.currency===null&&l.offer.basis==='unknown')));
 assert.equal(recovered.previousPlan.complete,false);assert.equal(recovered.previousPlan.withinBudget,null);assert.equal(recovered.previousPlan.reply,'');
 assert.equal(JSON.stringify(rows.get(key)),before,'reading a legacy checkpoint never rewrites its durable record');
 savePlannerState('legacy-upgrade','new-price-token',recovered);
 const reloaded=loadPlannerState('legacy-upgrade','new-price-token');
 assert.equal(JSON.stringify(reloaded.previousPlan),JSON.stringify(recovered.previousPlan));assert.deepEqual(reloaded.view.brief,legacy.view.brief);
 clearPlannerState('legacy-upgrade');
});

test('an explicit itinerary retry resumes a finished search with one model call and no source reads',async()=>{
 const report=sourceReport();
 const messages=[user(first),user(details)];
 let pending;
 await assert.rejects(plannerTurn(baseInput(messages,{
  runModel:queueModel([setBriefDecision(),new Error('gateway timeout')]),
  readSources:async()=>report,onCheckpoint:state=>{pending=structuredClone(state);}
 })),e=>e.code==='model_unavailable');
 assert.equal(pending.view.canResumeItinerary,true);
 const calls=[];
 const result=await plannerTurn(baseInput([...messages,user(details)],{
  savedState:{...pending,token:'retry'},retryItinerary:true,
  runModel:queueModel([selection(report)],calls),
  readSources:async()=>{throw Error('Resume must not fetch sources again');}
 }));
 assert.equal(calls.length,1);
 assert.equal(result.state.pendingOperation,undefined);
 assert.equal(result.response.planner.brief.budget,1300);
 assert.equal(result.response.planner.plan.days.length,4);
});

test('open-jaw sourcing prices both directions, both occupancies per city, each transfer, and the protected experience',async()=>{
 const request='Travel from London Gatwick to Lisbon and Madrid, May 11 to May 20 2027, 3 adults, one double and one single. Budget €5500; include the Lisbon food tour and all transfers.';
 const b={origin:'London Gatwick',destination:'Lisbon and Madrid',startDate:'2027-05-11',endDate:'2027-05-20',adults:3,children:0,rooms:2,budget:5500,currency:'EUR',interests:['Lisbon food tour'],pinnedInterests:['Lisbon food tour'],stops:[{city:'Lisbon',checkIn:'2027-05-11'},{city:'Madrid',checkIn:'2027-05-15'}],roomOccupancies:[2,1]};
 const seen=[];
 const readSources=async input=>{
  const s=input.slot;seen.push([s.id,input.origin,input.destination,input.startDate,input.endDate,input.travelers]);
  const kind=s.kind, basis={flight:'oneway_per_person',stay:'per_room_night',transfer:'transfer_oneway_per_person',activity:'per_person'}[kind];
  const amount=kind==='stay'?(s.occupancy===2?100:80):kind==='flight'?100:kind==='activity'?50:10;
  return {components:{flight:[],stay:[],transfer:[],activity:[],[kind]:[option(kind,kind==='activity'?'Lisbon food tour':s.label,amount,basis)]},traces:[],cached:false,elapsedMs:3};
 };
 let calls=0;
 const choose=async messages=>{
  if(++calls===1)return {content:JSON.stringify(decision('search',{briefPatch:b,evidence:Object.fromEntries(Object.keys(b).map(k=>[k,request]))})),provider};
  const data=JSON.parse(messages[1].content.slice(5)),offerIds=Object.fromEntries(data.executedPublicOffers.map(o=>[o.sourceSlot,data.requiredSourceSlots.find(slot=>slot.id===o.sourceSlot)?.requiresFlightSlot?null:o.id]));
  const protectedProduct=data.executedPublicOffers.find(o=>o.kind==='activity');assert.match(protectedProduct.title,/Lisbon food tour/);
  return {content:JSON.stringify({protectedExperienceMatches:[{request:'Lisbon food tour',slotId:protectedProduct.sourceSlot,offerId:protectedProduct.id,evidence:protectedProduct.title}],offerIds,days:Array.from({length:10},(_,i)=>({date:`2027-05-${11+i}`,description:i===2&&calls===2?'Take the bus to Madrid and fly home. The confirmed fare is €123.':'Enjoy an unhurried neighborhood walk and time for photography.'})),reply:'Enjoy a week across both cities.',rationale:'I kept the Lisbon food tour you asked for and selected both room types in each city. The short bus ride connects the two cities.'}),provider};
 };
 const result=await plannerTurn(baseInput([user(request)],{runModel:choose,readSources}));
 const plan=result.response.planner.plan;
 assert.equal(calls,3,'invalid monetary prose requires one real AI correction using the saved sources');
 assert.equal(plan.complete,true);
 assert.equal(plan.lines.length,10);
 assert.equal(plan.subtotal,2460);
 assert.match(plan.reply,/4 nights in Lisbon and 5 nights in Madrid/);
 assert.match(plan.reply,/I kept the Lisbon food tour/);
 assert.match(plan.reply,/The bus ride connects the two cities/);
 assert.doesNotMatch(plan.reply,/week|short bus ride/i);

 assert.deepEqual(seen.find(s=>s[0]==='flight_home').slice(1,3),['Madrid','London Gatwick']);
 assert.deepEqual(seen.find(s=>s[0]==='stay_1_2').slice(2),['Lisbon','2027-05-11','2027-05-15',1]);
 assert.deepEqual(seen.find(s=>s[0]==='stay_2_1').slice(2),['Madrid','2027-05-15','2027-05-20',2]);
 assert.equal(plan.lines.find(l=>l.sourceSlot==='transfer_1').total,30);
 const day=date=>plan.days.find(d=>d.date===date).description;
 assert.match(day('2027-05-11'),/Planned flight from London Gatwick to Lisbon.*airport into Lisbon.*Check in/);
 assert.equal(day('2027-05-13'),'Enjoy an unhurried neighborhood walk and time for photography.');
 assert.match(day('2027-05-15'),/Check out.*Travel from Lisbon to Madrid.*Check in/);
 assert.match(day('2027-05-20'),/Check out.*Madrid to the airport.*flight from Madrid to London Gatwick/);
 assert.equal(plan.days.filter(d=>d.description.includes('flight from Madrid')).length,1);

 const {validateAIPlanSelection}=load('./ai-plan-selection');
 const bad={offerIds:{...plan.selectedOfferIds,flight_home:plan.selectedOfferIds.flight_out},days:plan.days,reply:'Invalid split.'};
 assert.equal(validateAIPlanSelection({brief:b,offers:result.state.offers,selection:bad}).ok,false);
});

test('complete explicit open-jaw intake starts source lookup without a model call',async()=>{
 const {explicitOpenJawBrief}=load('./trip-planner-intake');
 const prompt='Search now and build an itinerary from London Gatwick to Lisbon, returning from Madrid to London Gatwick, May 11 to May 20, 2027. Three adults, one double and one single room. Our cap is 5500 EUR for flights, hotels, airport and intercity transport, and activities. Keep the Alfama food tour with 18 tastings. Suggest the split of nights between the cities.';
 assert.equal(explicitOpenJawBrief(prompt)?.budget,5500);
 assert.equal(explicitOpenJawBrief(prompt.replace('Suggest the split of nights between the cities.','')),null);
 let sources=0;let checkpoint;
 await assert.rejects(plannerTurn(baseInput([user(prompt)],{readSources:async input=>{
   assert.ok(input.slot);sources++;
   return {components:{flight:[],stay:[],transfer:[],activity:[],[input.slot.kind]:[option(input.slot.kind,input.slot.label,50,{flight:'oneway_per_person',stay:'per_room_night',transfer:'transfer_oneway_per_person',activity:'per_person'}[input.slot.kind])]},traces:[],elapsedMs:0,cached:false};
  },runModel:async()=>{assert.equal(sources,12);throw new Error('Simulated recommendation timeout');},
  onCheckpoint:state=>{checkpoint=state;}
 })),e=>e.code==='model_unavailable');
 assert.equal(sources,12);
 assert.equal(checkpoint.view.canResumeItinerary,true);
 assert.equal(checkpoint.view.sourcedOptions.length,12);
});

test('one explicit itinerary HTTP 404 retries the model with existing sources',async()=>{
 const report=sourceReport();
 const missing=Object.assign(new Error('Route not found'),{code:'gateway_unavailable',diagnostic:{kind:'http',status:404}});
 let searches=0;
 const calls=[];
 const result=await plannerTurn(baseInput([user(first),user(details)],{
  readSources:async()=>{searches++;return report;},
  runModel:queueModel([setBriefDecision(),missing,selection(report)],calls)
 }));
 assert.equal(searches,1);
 assert.equal(calls.length,3);
 assert.equal(result.response.planner.plan.complete,true);
});


test('newer One Brain budget reconciles local facts and reuses sourced offers',async()=>{
 const report=sourceReport();
 const baseline=await plannerTurn(baseInput([user(first),user(details)],{turnAt:100,runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const result=await plannerTurn(baseInput([user('Please revise using the budget I updated in the other channel.')],{
  savedState:{...baseline.state,token:'local'},turnAt:300,sharedMemoryUpdatedAt:200,sharedMemoryVersion:'remote-2',
  sharedMemory:{brief:{...brief,budget:1050},notes:['Keep the vegetarian food tour'],plan:null,pricesReadAt:null},
  runModel:queueModel([decision('revise'),selection(report,'Seville simpler quiet room')]),
  readSources:async()=>{throw Error('A shared budget-only edit must reuse the local evidence.');}
 }));
 assert.equal(result.state.view.brief.budget,1050);
 assert.equal(result.state.view.plan.budget,1050);
 assert.equal(result.state.briefUpdatedAt,300);
 assert.equal(result.state.sharedMemoryVersion,'remote-2');
});

test('older One Brain facts never overwrite a newer local accepted turn',async()=>{
 const report=sourceReport();
 const baseline=await plannerTurn(baseInput([user(first),user(details)],{turnAt:300,runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const result=await plannerTurn(baseInput([user('Why did you choose this hotel?')],{
  savedState:{...baseline.state,token:'local'},turnAt:400,sharedMemoryUpdatedAt:200,
  sharedMemory:{brief:{...brief,budget:1050},notes:[],plan:null,pricesReadAt:null},
  runModel:queueModel([decision('answer',{reply:'The quiet room fits your preference.'})]),
  readSources:async()=>{throw Error('An answer must not search.');}
 }));
 assert.equal(result.state.view.brief.budget,1300);
});

test('newer One Brain destination invalidates local prices and prior itinerary',async()=>{
 const report=sourceReport();
 const baseline=await plannerTurn(baseInput([user(first),user(details)],{turnAt:100,runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const result=await plannerTurn(baseInput([user('What else do you need for the new city?')],{
  savedState:{...baseline.state,token:'local'},turnAt:300,sharedMemoryUpdatedAt:200,
  sharedMemory:{brief:{...brief,destination:'Vienna'},notes:[],plan:null,pricesReadAt:null},
  runModel:queueModel([decision('ask',{reply:'Which neighbourhood would you prefer?'})]),
  readSources:async()=>{throw Error('Gathering preferences must not search.');}
 }));
 assert.equal(result.state.view.brief.destination,'Vienna');
 assert.equal(result.state.view.plan,null);
 assert.equal(result.state.previousPlan,null);
 assert.equal(result.state.offers.length,0);
 assert.equal(result.state.view.pricesReadAt,null);
});

test('accepted profile preferences reach AI intake, source tools and recommendation without rewriting traveler facts',async()=>{
 const report=sourceReport(),calls=[],sourceInputs=[];
 const acceptedPreferences={dietaryRestrictions:['vegetarian'],tripPace:'relaxed'};
 const result=await plannerTurn(baseInput([user(first),user(details)],{acceptedPreferences,runModel:queueModel([setBriefDecision(),selection(report)],calls),readSources:async input=>{sourceInputs.push(input);return report;}}));
 const payloads=calls.map(call=>call.map(m=>m.content).join('\n'));
 assert.ok(payloads[0].includes('acceptedProfilePreferences'));
 assert.ok(payloads[1].includes('acceptedProfilePreferences'));
 assert.ok(payloads.every(p=>p.includes('vegetarian')));
 assert.ok(sourceInputs[0].preferences.includes('dietaryRestrictions: vegetarian'));
 assert.equal(result.state.view.brief.budget,1300);
 assert.equal(result.state.view.brief.adults,2);
});

test('trusted outbound persona reaches intake and full recommendation while web remains Busola',async()=>{
 const report=sourceReport(),calls=[];
 await plannerTurn(baseInput([user(first),user(details)],{assistantPersona:'Cammy Busola Travel Agent',channelPurpose:'Review Portugal and Spain trip options',runModel:queueModel([setBriefDecision(),selection(report)],calls),readSources:async()=>report}));
 assert.equal(calls.length,2);
 for(const messages of calls){assert.match(messages[0].content,/trusted channel identity is exactly Cammy Busola Travel Agent/);assert.ok(messages.some(m=>m.content.includes('Review Portugal and Spain trip options')));}
 const web=[];await plannerTurn(baseInput([user('Hello')],{channelPurpose:'Unsigned goal must be ignored',runModel:queueModel([decision('ask',{reply:'Where would you like to go?'})],web)}));
 assert.ok(web[0].every(m=>!m.content.includes('Unsigned goal must be ignored')));assert.match(web[0][0].content,/Your assistant name is Busola/);assert.doesNotMatch(web[0][0].content,/trusted channel identity is exactly Cammy Busola Travel Agent/);
});

test('compact itinerary path preserves trusted outbound persona and accepted profile context',async()=>{
 const report=sourceReport(),calls=[];
 await load('./travel-ai-agent').recommendTravelPlan({messages:[user(details)],brief,offers:toPlannerOffers(report),assistantPersona:'Cammy Busola Travel Agent',channelPurpose:'Review outbound holiday options',acceptedPreferences:{dietaryRestrictions:['vegetarian']},compactRequest:true,signal:signal(),runModel:queueModel([selection(report)],calls)});
 assert.match(calls[0][0].content,/trusted channel identity is exactly Cammy Busola Travel Agent/);
 assert.match(calls[0][1].content,/Review outbound holiday options/);assert.match(calls[0][1].content,/acceptedProfilePreferences/);assert.match(calls[0][1].content,/vegetarian/);
});

test('omitted first-turn trip facts trigger one AI correction and retain a no-search request',async()=>{
 for(const [origin,destination,startDate,endDate,adults,budget] of [['Dublin','Oslo','2028-03-02','2028-03-09',3,3450],['Toronto','Halifax','2028-07-11','2028-07-18',2,2800],['Melbourne','Perth','2029-01-06','2029-01-12',4,7600]]){
  const statement=`Remember without searching: ${adults} adults from ${origin} to ${destination}, ${startDate} to ${endDate}, one room, budget €${budget}. Just confirm.`;
  const facts={...brief,origin,destination,startDate,endDate,adults,budget,interests:[],preferences:[]},calls=[];
  const result=await plannerTurn(baseInput([user(statement)],{runModel:queueModel([decision('answer',{reply:'I have remembered it.'}),decision('answer',{briefPatch:facts,evidence:Object.fromEntries(Object.keys(facts).map(k=>[k,statement])),reply:'I have kept your trip details without searching.'})],calls),readSources:async()=>{throw Error('The traveler explicitly declined searching.');}}));
  assert.equal(calls.length,2);assert.equal(result.state.view.brief.origin,origin);assert.equal(result.state.view.brief.adults,adults);assert.equal(result.state.view.brief.budget,budget);assert.equal(result.response.searchStatus,'not_run');assert.ok(calls[1].some(m=>m.content.includes('saved brief omitted')));
 }
});

test('an authorized complete trip deferral gets one AI correction and actually searches',async()=>{
 const report=sourceReport(),calls=[];
 const baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 let searches=0;
 const result=await plannerTurn(baseInput([user('Build the full day-by-day itinerary now.')],{savedState:{...baseline.state,token:'ready'},runModel:queueModel([decision('ask',{reply:'Let me confirm your details before proceeding.'}),decision('search'),selection(report)],calls),readSources:async()=>{searches++;return report;}}));
 assert.equal(calls.length,3);assert.equal(searches,1);assert.ok(result.state.view.plan.complete);assert.ok(calls[1].some(m=>m.content.includes('Do not add a confirmation gate')));
});

test('validated first extraction survives an action correction without requiring repeated field extraction',async()=>{
 const report=sourceReport(),calls=[];
 const result=await plannerTurn(baseInput([user(first),user(details+' Build the full itinerary now.')],{runModel:queueModel([{...setBriefDecision(),action:'ask',reply:'I have the details; let me confirm before proceeding.'},decision('search'),selection(report)],calls),readSources:async()=>report}));
 assert.equal(calls.length,3);const secondData=JSON.parse(calls[1][1].content.slice('DATA\n'.length));assert.equal(secondData.savedBrief.origin,'Helsinki');assert.equal(secondData.savedBrief.destination,'Seville');assert.equal(secondData.savedBrief.budget,1300);assert.equal(secondData.savedBrief.rooms,1);assert.equal(result.state.view.plan.complete,true);
});
test('second AI failure still checkpoints cited facts without inventing searched prices',async()=>{
 let checkpoint;await assert.rejects(plannerTurn(baseInput([user(first),user(details+' Build the full itinerary now.')],{runModel:queueModel([{...setBriefDecision(),action:'ask',reply:'Let me confirm the details.'},new Error('Synthetic second-call failure')]),readSources:async()=>{throw Error('No authorized search decision yet.');},onCheckpoint:state=>{checkpoint=state;}})),e=>e.code==='model_unavailable');
 assert.equal(checkpoint.view.brief.origin,'Helsinki');assert.equal(checkpoint.view.brief.budget,1300);assert.equal(checkpoint.view.brief.startDate,'2027-06-09');assert.equal(checkpoint.offers.length,0);assert.equal(checkpoint.view.pricesReadAt,null);assert.equal(checkpoint.view.plan,null);assert.equal(checkpoint.view.canResumeItinerary,false);
});
test('a retained action correction cannot carry old-city prices or itinerary into a changed destination',async()=>{
 const report=sourceReport();const baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 let checkpoint;await assert.rejects(plannerTurn(baseInput([user('Change the destination to Vienna. Build the full itinerary now.')],{savedState:{...baseline.state,token:'previous'},runModel:queueModel([decision('ask',{briefPatch:{destination:'Vienna'},evidence:{destination:'destination to Vienna'},reply:'Let me confirm that city change.'}),new Error('Synthetic second-call failure')]),onCheckpoint:state=>{checkpoint=state;}})),e=>e.code==='model_unavailable');
 assert.equal(checkpoint.view.brief.destination,'Vienna');assert.equal(checkpoint.offers.length,0);assert.equal(checkpoint.previousPlan,null);assert.equal(checkpoint.view.pricesReadAt,null);
});

test('normalized budget answer checkpoints its applied delta before recommendation failure',async()=>{
 const report=sourceReport();const initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const calls=[];let checkpoint;
 await assert.rejects(plannerTurn(baseInput([user(first),user(details),user(cut)],{savedState:{...initial.state,token:'budget-correction'},runModel:queueModel([decision('answer',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:cut},reply:'Your total is EUR 999.'}),new Error('Synthetic correction failure')],calls),onCheckpoint:s=>{checkpoint=s;}})),e=>e.code==='model_unavailable');
 const data=JSON.parse(calls[1][1].content.slice('DATA\n'.length));assert.equal(data.brief.budget,1050);assert.equal(checkpoint.pendingOperation.budgetBefore,1300);assert.equal(checkpoint.pendingOperation.budgetAfter,1050);
});

test('one incomplete itinerary completion is repaired without repeating the source search',async()=>{
 const report=sourceReport(),incomplete=Object.assign(Error('incomplete completion'),{code:'gateway_shape'});let searches=0;const calls=[];
 const result=await plannerTurn(baseInput([user(first),user(details)],{readSources:async()=>{searches++;return report;},runModel:queueModel([setBriefDecision(),incomplete,selection(report)],calls)}));
 assert.equal(searches,1);assert.equal(calls.length,3);assert.equal(result.response.planner.plan.complete,true);assert.equal(result.response.planner.plan.decisionSource,'ai');
});
test('an incomplete retry preserves prior partial-budget feedback without extending the itinerary retry cap',async()=>{
 for(const corrected of [true,false]){
  const report=sourceReport();report.components.activity[0].basis='unknown';report.components.activity[0].semanticProof.basis='unknown';
  const incomplete=Object.assign(Error('incomplete completion'),{code:'gateway_shape'}),calls=[];let searches=0;
  const unsupported=selection(report,undefined,'This plan fits comfortably within {{budget}}.');
  const safe=selection(report,undefined,'The flight, room and airport-transport estimates are sourced; the food-tour party price still needs checking, so the full trip total is unconfirmed.');
  const attempt=plannerTurn(baseInput([user(first),user(details)],{readSources:async()=>{searches++;return report;},runModel:queueModel([setBriefDecision(),unsupported,incomplete,corrected?safe:unsupported],calls)}));
  if(corrected){const result=await attempt;assert.equal(result.response.planner.plan.complete,false);assert.equal(result.response.planner.plan.withinBudget,null);assert.equal(result.response.planner.plan.remaining,null);assert.equal(result.response.planner.plan.lines.find(line=>line.kind==='activity').total,null);assert.ok(result.response.reply.includes(safe.reply));}
  else await assert.rejects(attempt,error=>error.code==='model_evidence_invalid');
  assert.equal(searches,1);assert.equal(calls.length,4,'One decision and at most three existing itinerary attempts; no extra repair or source search.');
  const finalData=JSON.parse(calls[3][1].content.slice('DATA\n'.length));
  assert.ok(finalData.toolValidationFeedback.some(issue=>issue.code==='partial_budget_claim'),'The substantive price-evidence failure must survive an intervening incomplete completion.');
  assert.ok(finalData.toolValidationFeedback.some(issue=>issue.code==='incomplete_reply'),'The final request also requires complete JSON.');
 }
});
test('repeated incomplete itinerary completions stop after one repair and retain their source checkpoint',async()=>{
 const report=sourceReport(),incomplete=()=>Object.assign(Error('incomplete completion'),{code:'gateway_shape'});let searches=0,checkpoint;const calls=[];
 await assert.rejects(plannerTurn(baseInput([user(first),user(details)],{readSources:async()=>{searches++;return report;},runModel:queueModel([setBriefDecision(),incomplete(),incomplete()],calls),onCheckpoint:state=>checkpoint=state})));
 assert.equal(searches,1);assert.equal(calls.length,3);assert.ok(checkpoint.offers.length);assert.ok(checkpoint.view.canResumeItinerary);
});

test('a null itinerary reply is repaired into a real AI reply without redoing prices',async()=>{
 const report=sourceReport();let searches=0;const actualReply='The quieter base and vegetarian food tour keep your trip relaxed and personal.';const calls=[];
 const result=await plannerTurn(baseInput([user(first),user(details)],{readSources:async()=>{searches++;return report;},runModel:queueModel([setBriefDecision(),selection(report,undefined,null),selection(report,undefined,actualReply)],calls)}));
 assert.equal(searches,1);assert.equal(calls.length,3);assert.equal(result.response.planner.plan.complete,true);assert.ok(result.response.reply.includes(actualReply));
});

test('a transport wording correction preserves the original source choice instead of oscillating bus and rail',async()=>{
 const {sourceSlots}=load('trip-source-slots');
 const b={...brief,destination:'Porto, Braga',startDate:'2027-05-14',endDate:'2027-05-17',budget:1800,categories:['transfer'],stops:[{city:'Porto',checkIn:'2027-05-14'},{city:'Braga',checkIn:'2027-05-16'}],interests:[],pinnedInterests:[]};
 const prompt='Two adults from Helsinki, Porto then Braga, May 14 to May 17, 2027. Budget EUR 1800. Only airport and intercity transfers. Build the itinerary.';const slots=sourceSlots(b);let searches=0,calls=0,originalIds,railId;
 const result=await plannerTurn(baseInput([user(prompt)],{readSources:async(_input)=>{searches++;const slot=_input.slot;return {components:{flight:[],stay:[],activity:[],transfer:[option('transfer',slot.id+' bus',10,'transfer_oneway_per_person'),...(slot.mode==='intercity'?[option('transfer',slot.id+' train',20,'transfer_oneway_per_person')]:[])]},traces:[],elapsedMs:1,cached:false};},runModel:async messages=>{
  if(calls++===0)return {provider,content:JSON.stringify(decision('search',{briefPatch:b,evidence:Object.fromEntries(Object.keys(b).map(key=>[key,prompt]))}))};
  const data=JSON.parse(messages[1].content.slice('DATA\n'.length));const pool=data.executedPublicOffers;const intercity=slots.find(slot=>slot.mode==='intercity');
  if(!originalIds){originalIds=Object.fromEntries(slots.map(slot=>[slot.id,pool.find(o=>o.sourceSlot===slot.id&&o.title.endsWith('bus')).id]));railId=pool.find(o=>o.sourceSlot===intercity.id&&o.title.endsWith('train')).id;}
  const mode=calls===2?'train':'bus';const days=['2027-05-14','2027-05-15','2027-05-16','2027-05-17'].map(date=>({date,description:date==='2027-05-16'?'Take the '+mode+' from Porto to Braga.':'Explore the city at a relaxed pace.'}));
  return {provider,content:JSON.stringify({offerIds:calls===2?originalIds:{...originalIds,[intercity.id]:railId},days,reply:'Enjoy the city views and a relaxed itinerary.',rationale:'Leave room to rest between cities.',optionalUpgrade:null})};
 }}));
 assert.equal(searches,load('trip-source-slots').sourceCandidateSlots(b).length);assert.equal(calls,3);assert.equal(result.response.planner.plan.complete,true);assert.equal(result.response.planner.plan.selectedOfferIds[slots.find(slot=>slot.mode==='intercity').id],originalIds[slots.find(slot=>slot.mode==='intercity').id]);
});

test('AI may retain all validated choices on a budget-only increase without another writer or search',async()=>{
 const report=sourceReport(),calls=[];
 const initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const text='Increase the budget by €250, keep everything else exactly the same.';
 const retained=await plannerTurn(baseInput([user(first),user(details),assistant(initial.response.reply),user(text)],{savedState:{...initial.state,token:'retain'},runModel:queueModel([decision('revise',{budgetChange:{kind:'increase_by',amount:250,currency:'EUR',evidence:text},keepOfferIds:initial.response.planner.plan.lines.map(line=>line.offer.id),reply:'Your existing choices still fit {{budget}}, with {{remaining}} left.',reason:'Keep the whole existing itinerary.'})],calls),readSources:async()=>{throw Error('Must not search again');}}));
 assert.equal(calls.length,1);assert.equal(retained.response.planner.plan.budget,1550);assert.equal(retained.response.planner.plan.subtotal,1132);assert.equal(retained.response.planner.plan.remaining,418);assert.equal(JSON.stringify(retained.response.planner.plan.days),JSON.stringify(initial.response.planner.plan.days));
});

test('multi-city source failure after verified evidence retains partial prices instead of discarding the whole leg',async()=>{
 const b={...brief,destination:'Seville, Granada',budget:3000,stops:[{city:'Seville',checkIn:'2027-06-09'},{city:'Granada',checkIn:'2027-06-11'}],categories:['flight','stay','transfer','activity']};
 const statement='Two adults from Helsinki to Seville and Granada June 9–12 2027, one room, EUR 3000, a food tour and quiet vegetarian preferences. Two nights Seville then one night Granada; plan everything.';
 const initial=decision('search',{briefPatch:b,evidence:Object.fromEntries(Object.keys(b).map(k=>[k,statement]))});let reads=0;
 const model=async messages=>{
  const data=JSON.parse(messages[1].content.slice('DATA\n'.length));
  if(data.executedPublicOffers){const ids=Object.fromEntries(data.requiredSourceSlots.map(slot=>[slot.id,slot.requiresFlightSlot?null:data.executedPublicOffers.find(o=>o.sourceSlot===slot.id&&o.kind===slot.kind).id]));const protectedExperienceMatches=(data.brief.pinnedInterests??[]).map(request=>{const selected=data.executedPublicOffers.find(offer=>offer.id===ids[offer.sourceSlot]&&offer.kind==='activity');return {request,slotId:selected.sourceSlot,offerId:selected.id,evidence:selected.title};});return {content:JSON.stringify({protectedExperienceMatches,offerIds:ids,days:['2027-06-09','2027-06-10','2027-06-11','2027-06-12'].map(date=>({date,description:'Leave time to explore and rest.'})),rationale:'Keep the traveler priorities.',reply:'Here is the proposed trip with sourced choices.'}),provider};}
  return {content:JSON.stringify(initial),provider};
 };
 const result=await plannerTurn(baseInput([user(statement)],{runModel:model,readSources:async(i,options)=>{reads++;const report=sourceReport();for(const kind of Object.keys(report.components))if(kind!==i.slot.kind)report.components[kind]=[];options.onPartial(report);throw Error('Injected interruption after evidence');}}));
 assert.ok(reads>4);assert.equal(result.response.planner.plan.complete,true);assert.ok(result.state.offers.every(o=>o.semanticProof));assert.ok(result.traces.some(t=>t.outcome==='Public source unavailable'));
});


test('advisor delegates research without making the traveler wait for any source or itinerary writer',async()=>{
 const calls=[];
 const result=await plannerTurn(baseInput([user(first),user(details)],{
  deferResearch:true,runModel:queueModel([setBriefDecision()],calls),
  readSources:async()=>{throw Error('Foreground advisor must never wait for research');}
 }));
 assert.equal(calls.length,1);assert.equal(result.response.planner.researchPending,true);
 assert.equal(result.response.planner.plan,null);assert.equal(result.state.delegatedDecision.action,'search');
 assert.equal(result.state.view.brief.budget,1300);
});

test('research resumes its delegated AI decision without another intake call',async()=>{
 const report=sourceReport();
 const advisor=await plannerTurn(baseInput([user(first),user(details)],{deferResearch:true,runModel:queueModel([setBriefDecision()]),readSources:async()=>{throw Error('No foreground source reads');}}));
 const calls=[];
 const researched=await plannerTurn(baseInput([user(first),user(details)],{
  resumeResearch:true,savedState:{...advisor.state,token:'delegation'},runModel:queueModel([selection(report)],calls),readSources:async()=>report
 }));
 assert.equal(calls.length,1);assert.equal(researched.response.planner.plan.complete,true);
 assert.equal(researched.state.delegatedDecision,undefined);assert.equal(researched.response.planner.researchPending,false);
});

test('advisor can answer while its delegated research remains pending, retaining notes and budget',async()=>{
 const advisor=await plannerTurn(baseInput([user(first),user(details)],{deferResearch:true,runModel:queueModel([setBriefDecision()])}));
 const text='I also love photography.';
 const response=await plannerTurn(baseInput([user(first),user(details),assistant(advisor.response.reply),user(text)],{
  deferResearch:true,savedState:{...advisor.state,token:'delegation'},
  runModel:queueModel([decision('answer',{notes:['vegetarian food','quiet room','Loves photography'],reply:'What do you most enjoy photographing?',reason:'Learn the traveler interests.'})]),
  readSources:async()=>{throw Error('The traveler must remain free to converse');}
 }));
 assert.equal(response.response.planner.brief.budget,1300);
 assert.equal(response.response.planner.researchPending,true);
 assert.ok(response.state.view.notes.includes('Loves photography'));assert.ok(response.state.delegatedDecision);
});


test('advisor learns only verbatim traveler profile disclosures',async()=>{
 const text='I love photography and my partner prefers an unhurried pace.';
 const result=await plannerTurn(baseInput([user(text)],{deferResearch:true,
  runModel:queueModel([decision('answer',{profileFacts:[{quote:'I love photography',evidence:0},{quote:'my partner prefers an unhurried pace',evidence:0}],reply:'What do you most enjoy photographing?',reason:'Understand the traveler.'})])}));
 assert.deepEqual(Array.from(result.profileFacts,f=>f.quote),['I love photography','my partner prefers an unhurried pace']);
});
test('an assistant-authored or invented preference cannot enter the lasting profile',async()=>{
 const response=decision('answer',{profileFacts:[{quote:'My mother cannot use stairs',evidence:0}],reply:'I understand.',reason:'Learn the traveler.'});
 const result=await plannerTurn(baseInput([user('Hello')],{deferResearch:true,runModel:queueModel([response])}));
 assert.equal(result.profileFacts.length,0);assert.equal(result.response.reply,'I understand.');
});
test('a fresh trip receives lasting traveler profile notes without assuming its dates or budget',async()=>{
 const calls=[];
 await plannerTurn(baseInput([user('Help me choose a new destination')],{deferResearch:true,advisorNotes:['I love photography'],runModel:queueModel([decision('ask',{reply:'What time of year would you like to travel?',reason:'Learn the new trip.'})],calls)}));
 const data=JSON.parse(calls[0][1].content.slice('DATA\n'.length));
 assert.ok(data.advisoryContext.includes('I love photography'));assert.equal(data.savedNotes.includes('I love photography'),false,'existing profile summaries are read-only context, not newly saved trip notes');assert.equal(data.savedBrief.budget,null);assert.equal(data.savedBrief.startDate,null);
});


test('research cache carries matching source evidence but never a stale selected plan or budget',()=>{
 rows.clear();const at=Date.now();
 const current={priceContract:'public-source-validity-v5',key:'scope',offers:[],at,view:{brief:{...brief,budget:1050},plan:null,pricesReadAt:null,preferences:[],reused:false,elapsedMs:0}};
 savePlannerState(undefined,'current',current);
 cacheAdvisorResearch({...current,offers:[{id:'source-evidence'}],view:{...current.view,brief:{...brief,budget:9999},plan:{budget:9999},pricesReadAt:at}});
 const loaded=loadPlannerState(undefined,'current');assert.equal(loaded.view.brief.budget,1050);assert.equal(loaded.view.plan,null);assert.equal(loaded.previousPlan,undefined);assert.equal(loaded.offers[0].id,'source-evidence');
});
test('source worker queue bounds simultaneous retrieval and stops dispatching after abort',async()=>{
 const abort=new AbortController();let active=0,maximum=0,started=0;
 await assert.rejects(()=>mapSourceSlots([1,2,3,4,5,6],abort.signal,async item=>{started++;active++;maximum=Math.max(maximum,active);await new Promise(r=>setTimeout(r,5));active--;if(item===1)abort.abort();return item;}));
 assert.equal(maximum,3);assert.equal(started,3);
});

test('deferred budget revision preserves the original cap through research and renders the real reduction',async()=>{
 const report=sourceReport(),initialText=details.replace('€1300','€5500');
 const initial=await plannerTurn(baseInput([user(first),user(initialText)],{runModel:queueModel([decision('search',{briefPatch:{...brief,budget:5500},evidence:{...setBriefDecision().evidence,budget:'€5500',currency:'€5500'}}),selection(report)]),readSources:async()=>report}));
 const originalPlan=structuredClone(initial.state.view.plan);
 const messages=[user(first),user(initialText),assistant(initial.response.reply),user(cut)];
 const deferred=await plannerTurn(baseInput(messages,{deferResearch:true,savedState:{...initial.state,token:'initial'},runModel:queueModel([decision('revise',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:'Cut our budget by €250'},keepOfferIds:[catalog(report)['Seville vegetarian food tour']],reply:'I will preserve your tour while adjusting the plan.'})]),readSources:async()=>{throw Error('No foreground searches');}}));
 assert.equal(deferred.response.planner.plan.budget,5250);
 assert.equal(deferred.response.planner.plan.remaining,Math.round((5250-originalPlan.subtotal)*100)/100);
 assert.equal(deferred.response.planner.plan.withinBudget,true);
 assert.deepEqual(structuredClone(deferred.response.planner.plan.lines),originalPlan.lines);
 assert.deepEqual(structuredClone(deferred.response.planner.plan.days),originalPlan.days);
 assert.deepEqual(structuredClone(initial.state.view.plan),originalPlan,'Foreground projection must not mutate the saved plan');
 assert.equal(deferred.state.pendingOperation.currencyBefore,'EUR');assert.equal(deferred.state.pendingOperation.budgetBefore,5500);assert.equal(deferred.state.pendingOperation.budgetAfter,5250);
 const resumed=await plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...deferred.state,token:'deferred'},runModel:queueModel([selection(report,undefined,'After the {{budget_cut}} cut, your cap is {{budget}}. I kept your exact food tour.')]),readSources:async()=>{throw Error('Reuse fresh sources');}}));
 assert.equal(resumed.response.planner.brief.budget,5250);assert.match(resumed.response.reply,/€250\.00 cut/);assert.match(resumed.response.reply,/€5,250\.00/);assert.ok(!resumed.response.reply.includes('€0.00'));assert.equal(resumed.response.planner.plan.selectedOfferIds.activity,initial.response.planner.plan.selectedOfferIds.activity);
 const legacy={...deferred.state,pendingOperation:{...deferred.state.pendingOperation}};delete legacy.pendingOperation.currencyBefore;
 const legacyResult=await plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...legacy,token:'legacy'},runModel:queueModel([selection(report,undefined,'Your recorded cut is {{budget_cut}} and cap {{budget}}.')]),readSources:async()=>{throw Error('Reuse fresh sources');}}));
 assert.match(legacyResult.response.reply,/cut is not yet priced/);assert.equal(legacyResult.response.planner.brief.budget,5250);
});

test('explicit no-search budget edit updates memory conversationally without research or correction inference',async()=>{
 const report=sourceReport(),initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const calls=[],text='Cut our budget by €250, keep the exact same food tour, but do not replan yet.';
 const result=await plannerTurn(baseInput([user(first),user(details),user(text)],{savedState:{...initial.state,token:'hold'},deferResearch:true,runModel:queueModel([decision('answer',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:text},reply:'I understand the new cap is {{budget}}; I will wait before adjusting your itinerary.'})],calls),readSources:async()=>{throw Error('Explicitly held');}}));
 assert.equal(calls.length,1);assert.equal(result.response.planner.brief.budget,1050);assert.equal(result.response.planner.researchPending,false);assert.equal(result.state.delegatedDecision,undefined);assert.match(result.response.reply,/€1,050\.00/);
});
test('repeating the existing budget is an answer rather than a spurious research revision',async()=>{
 const report=sourceReport(),initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const calls=[],text='Our budget is still €1300.';
 const result=await plannerTurn(baseInput([user(first),user(details),user(text)],{savedState:{...initial.state,token:'same'},deferResearch:true,runModel:queueModel([decision('answer',{budgetChange:{kind:'set',amount:1300,currency:'EUR',evidence:text},reply:'Yes, the cap remains {{budget}}.'})],calls),readSources:async()=>{throw Error('No edit');}}));
 assert.equal(calls.length,1);assert.equal(result.response.planner.brief.budget,1300);assert.equal(result.response.planner.researchPending,false);
});

test('same-amount currency edit invalidates the old currency prices and delegates a fresh revision',async()=>{
 const report=sourceReport(),initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const calls=[],text='Set our budget to USD 1300 instead of euros.';
 const changed=await plannerTurn(baseInput([user(first),user(details),user(text)],{savedState:{...initial.state,token:'currency'},deferResearch:true,runModel:queueModel([decision('answer',{budgetChange:{kind:'set',amount:1300,currency:'USD',evidence:text},reply:'I will check the trip against {{budget}}.'})],calls),readSources:async()=>{throw Error('Foreground must delegate');}}));
 assert.equal(calls.length,1);assert.equal(changed.response.planner.brief.budget,1300);assert.equal(changed.response.planner.brief.currency,'USD');assert.equal(changed.response.planner.plan,null);assert.equal(changed.state.offers.length,0);assert.notEqual(changed.state.key,initial.state.key);assert.equal(changed.state.delegatedDecision.action,'revise');assert.equal(changed.response.planner.researchPending,true);
 const heldText=text+' Do not replan yet.';
 const held=await plannerTurn(baseInput([user(first),user(details),user(heldText)],{savedState:{...initial.state,token:'currency-held'},deferResearch:true,runModel:queueModel([decision('answer',{budgetChange:{kind:'set',amount:1300,currency:'USD',evidence:heldText},reply:'Your new cap is {{budget}}. I will wait before revising.'})]),readSources:async()=>{throw Error('Held');}}));
 assert.equal(held.response.planner.brief.currency,'USD');assert.equal(held.response.planner.plan,null);assert.equal(held.state.offers.length,0);assert.equal(held.response.planner.researchPending,false);
});


test('absolute currency changes never describe cross-currency subtraction as a budget cut',async()=>{
 const report=sourceReport();
 const initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const text='Set my budget to 1050 US dollars, do not search yet.';
 for(const hasPlan of [true,false]){
  const saved={...initial.state,token:'currency',previousPlan:null,view:{...initial.state.view,plan:hasPlan?initial.state.view.plan:null}};
  const result=await plannerTurn(baseInput([user(first),user(details),user(text)],{savedState:saved,deferResearch:true,
   runModel:queueModel([decision('answer',{budgetChange:{kind:'set',amount:1050,currency:'USD',evidence:text},reply:'Cap {{budget}}; cut {{budget_cut}}.'})]),
   readSources:async()=>{throw Error('No currency conversion or search');}}));
  assert.equal(result.response.planner.brief.currency,'USD');
  assert.match(result.response.reply,/cut not yet priced/);
  assert.ok(!result.response.reply.includes('$250'));
 }
});


test('foreground constraint projection keeps sourced selections but removes unaffordable upgrades',async()=>{
 const report=sourceReport(),initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 for(const budget of [1300,1000,500]){
  const text='Set the budget to EUR '+budget+'; do not replan yet.';
  const oldPlan={...initial.state.view.plan,optionalUpgrade:{title:'Existing AI option',url:'https://supplier.example.org/option',premium:100,estimatedNewTotal:initial.state.view.plan.subtotal+100,benefit:'Existing comparison',text:'Existing comparison'}};
  const before=structuredClone(oldPlan),saved={...initial.state,token:'projection',view:{...initial.state.view,plan:oldPlan}};
  const result=await plannerTurn(baseInput([user(first),user(details),user(text)],{savedState:saved,deferResearch:true,runModel:queueModel([decision('answer',{budgetChange:{kind:'set',amount:budget,currency:'EUR',evidence:text},reply:'Your cap is {{budget}}, with {{remaining}} remaining.'})]),readSources:async()=>{throw Error('No new selection or prices');}}));
  const projected=result.response.planner.plan;
  assert.equal(projected.budget,budget);assert.equal(projected.remaining,Math.round((budget-before.subtotal)*100)/100);
  assert.equal(projected.withinBudget,projected.remaining>=0);
  assert.deepEqual(structuredClone(projected.lines),before.lines);assert.deepEqual(structuredClone(projected.days),before.days);
  if(before.optionalUpgrade.estimatedNewTotal>budget)assert.equal(projected.optionalUpgrade,null);
  else assert.deepEqual(structuredClone(projected.optionalUpgrade),before.optionalUpgrade);
  assert.deepEqual(structuredClone(oldPlan),before);
 }
});

test('every itinerary slot gets coverage before any missing-price refinement and initial concurrency is bounded',async()=>{
 const b={origin:'Boston',destination:'Istanbul, Cappadocia, Antalya, London',startDate:'2027-05-14',endDate:'2027-05-24',adults:2,children:0,rooms:1,budget:10000,currency:'USD',interests:[],pinnedInterests:[],preferences:[],stops:[{city:'Istanbul',checkIn:'2027-05-14'},{city:'Cappadocia',checkIn:'2027-05-18'},{city:'Antalya',checkIn:'2027-05-21'},{city:'London',checkIn:'2027-05-23'}],categories:['flight','stay','transfer','activity']};
 const slots=load('./trip-source-slots').sourceCandidateSlots(b),calls=[],coverageDone=new Set();let active=0,maximum=0;
 const readSources=async(i,options)=>{
  calls.push({id:i.slot.id,phase:options.phase});active++;maximum=Math.max(maximum,active);
  try{
   if(options.phase==='coverage'){
    await new Promise(resolve=>setTimeout(resolve,i.slot.kind==='stay'?8:2));coverageDone.add(i.slot.id);
   }else assert.equal(coverageDone.size,slots.length,'a slow early room cannot start refinement before later legs receive coverage');
   const row=option(i.slot.kind,i.slot.id,100,'party_total');row.currency='USD';row.semanticProof.currency='USD';
   return {components:{flight:[],stay:[],transfer:[],activity:[],[i.slot.kind]:options.phase==='coverage'&&i.slot.kind==='stay'?[]:[row]},traces:[],elapsedMs:2,cached:false};
  }finally{active--;}
 };
 const runModel=async messages=>{
  const data=JSON.parse(messages[1].content.slice('DATA\n'.length));
  const offerIds=Object.fromEntries(data.executedPublicOffers.map(o=>[o.sourceSlot,data.requiredSourceSlots.find(slot=>slot.id===o.sourceSlot)?.requiresFlightSlot?null:o.id]));
  const days=Array.from({length:11},(_,n)=>({date:new Date(Date.UTC(2027,4,14+n)).toISOString().slice(0,10),description:'Suggested time to explore and rest.',offerIds:[]}));
  return {content:JSON.stringify({offerIds,days,rationale:'The sourced choices preserve the requested route.',reply:'Here is the sourced planning estimate.',optionalUpgrade:null}),provider};
 };
 const saved={token:'coverage',key:'old-key',delegatedDecision:{action:'search',brief:b,notes:[],keepOfferIds:[],reply:'',reason:'Research the trip',provider,modelCallMs:0},offers:[],view:{brief:b,preferences:[],plan:null,pricesReadAt:null,reused:false,elapsedMs:0},at:Date.now()};
 const out=await plannerTurn(baseInput([user('Build the trip.')],{savedState:saved,resumeResearch:true,readSources,runModel}));
 assert.equal(out.response.planner.plan.complete,true);assert.equal(out.response.planner.brief.budget,10000);assert.equal(out.response.planner.plan.lines.length,slots.filter(slot=>!slot.requiresFlightSlot).length);
 assert.equal(coverageDone.size,slots.length);assert.ok(maximum<=6);assert.equal(calls.filter(c=>c.phase==='coverage').length,slots.length);assert.equal(calls.filter(c=>c.phase==='refinement').length,4);
 assert.ok(calls.slice(0,slots.length).every(c=>c.phase==='coverage'));
});
test('a casual might preference cannot clear an already delegated research job from planner state',async()=>{
 const initial=await plannerTurn(baseInput([user(first),user(details)],{deferResearch:true,runModel:queueModel([{...setBriefDecision(),profileFacts:[]}]),readSources:async()=>{throw Error('Delegation must not run sources inline.');}}));
 assert.equal(initial.state.view.researchPending,true);assert.ok(initial.state.delegatedDecision);
 const text='One double room. Transfers and activities. Keep the budget unchanged. We like comfortable travel. While your team works, help me think about what we might enjoy.';
 const turn=await plannerTurn(baseInput([user(first),user(details),user(text)],{savedState:{...initial.state,token:'delegated'},deferResearch:true,runModel:queueModel([{action:'answer',briefPatch:{},budgetChange:null,notes:[],profileFacts:[],reply:'The team can keep working while we explore your preferences.',reason:'Continue consultation.',keepOfferIds:[]}]),readSources:async()=>{throw Error('A preference answer does not restart sources.');}}));
 assert.equal(turn.state.view.researchPending,true);assert.ok(turn.state.delegatedDecision);assert.equal(turn.state.view.brief.budget,initial.state.view.brief.budget);
 const stopped=await plannerTurn(baseInput([user(first),user(details),user('Pause the research.')],{savedState:{...turn.state,token:'continued'},deferResearch:true,runModel:queueModel([{action:'answer',briefPatch:{},budgetChange:null,notes:[],profileFacts:[],reply:'I will pause the research.',reason:'The traveler requested a pause.',keepOfferIds:[],researchControl:{action:'pause',evidence:2}}])}));
 assert.equal(stopped.state.view.researchPending,false);assert.equal(stopped.state.delegatedDecision,undefined);
});

test('current source contract retires v3/v4 pricing pools without erasing traveler facts or product identity',async()=>{
 const report=sourceReport(),base=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 for(const legacyContract of ['public-source-validity-v3','public-source-validity-v4']){
 const legacy={...structuredClone(base.state),token:'v3-unit-proof',priceContract:legacyContract};legacy.view.brief.budget=1050;legacy.view.notes=['Vegetarian food','Quiet rooms'];const activity=legacy.view.plan.lines.find(line=>line.kind==='activity');activity.offer.semanticProof.unitQuote='{"@type":"Offer","price":"80","priceCurrency":"EUR"}';
 const key='dialogue:v3-unit-migration:web-plan-v1';rows.set(key,structuredClone(legacy));const before=JSON.stringify(legacy),migrated=loadPlannerState('v3-unit-migration',legacy.token);
 assert.equal(migrated.priceContract,'public-source-validity-v5');assert.equal(migrated.view.brief.budget,1050);assert.equal(migrated.view.brief.startDate,brief.startDate);assert.equal(migrated.view.brief.endDate,brief.endDate);assert.deepEqual(Array.from(migrated.view.notes),['Vegetarian food','Quiet rooms']);assert.equal(migrated.offers.length,0);assert.equal(migrated.view.sourcedOptions.length,0);assert.equal(migrated.view.pricesReadAt,null);assert.equal(migrated.view.plan,null);
 const retained=migrated.previousPlan.lines.find(line=>line.kind==='activity');assert.equal(retained.offer.id,activity.offer.id);assert.equal(retained.offer.url,activity.offer.url);assert.equal(retained.offer.amount,null);assert.equal(retained.total,null);assert.equal(migrated.previousPlan.complete,false);assert.equal(JSON.stringify(legacy),before);
 }
});
test('deferred all-ID budget retention preserves original brief and avoids every background call',async()=>{
 const report=sourceReport(),initialText=details.replace('€1300','€5500');
 const initial=await plannerTurn(baseInput([user(first),user(initialText)],{runModel:queueModel([decision('search',{briefPatch:{...brief,budget:5500},evidence:{...setBriefDecision().evidence,budget:'€5500',currency:'€5500'}}),selection(report)]),readSources:async()=>report}));
 const original=structuredClone(initial.state.view.plan),allIds=original.lines.map(line=>line.offer.id),messages=[user(first),user(initialText),user('Cut our budget by €250 and keep all the existing choices.')];
 const deferred=await plannerTurn(baseInput(messages,{deferResearch:true,savedState:{...initial.state,token:'before-cut'},runModel:queueModel([decision('revise',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:2},keepOfferIds:allIds,reply:'After the {{budget_cut}} cut, all your current choices still fit {{budget}}.',reason:'Retain the same sourced choices.'})]),readSources:async()=>{throw Error('No foreground source calls');}}));
 assert.equal(deferred.state.previousBrief.budget,5500);assert.equal(deferred.state.previousPlan.budget,5500);assert.equal(deferred.state.view.brief.budget,5250);
 let checkpoints=[];const forbidden=async()=>{throw Error('No source, specialist or recommendation inference permitted');};
 const completed=await plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...deferred.state,token:'after-cut'},runModel:forbidden,readSources:forbidden,runSpecialistTeam:forbidden,onCheckpoint:s=>checkpoints.push(structuredClone(s))}));
 assert.equal(completed.response.researchPresentation,'silent_update');assert.equal(initial.response.researchPresentation,undefined);assert.equal(completed.response.planner.plan.budget,5250);assert.equal(completed.response.planner.plan.complete,true);assert.deepEqual(structuredClone(completed.response.planner.plan.lines).map(({locked,...line})=>line),original.lines.map(({locked,...line})=>line));assert.deepEqual(structuredClone(completed.response.planner.plan.days),original.days);assert.equal(completed.state.previousBrief,undefined);assert.equal(checkpoints[0].previousBrief.budget,5500);
 const echoed=await plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...deferred.state,token:'shared-echo'},sharedMemory:{brief:structuredClone(deferred.state.view.brief),notes:deferred.state.view.notes},sharedMemoryUpdatedAt:deferred.state.briefUpdatedAt+1000,runModel:forbidden,readSources:forbidden,runSpecialistTeam:forbidden}));assert.equal(echoed.state.view.plan.budget,5250);assert.match(echoed.response.reply,/€5,250/);assert.match(echoed.response.reply,/€250\.00 cut/);assert.equal(echoed.state.view.plan.subtotal,original.subtotal);

 const legacy=structuredClone(deferred.state);delete legacy.previousBrief;await assert.rejects(plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...legacy,token:'legacy-no-original-brief'},runModel:forbidden,readSources:forbidden,runSpecialistTeam:forbidden})),error=>error.code==='model_unavailable');
 const againMessages=[...messages,user('Cut another €250 and retain every current choice.')];const again=await plannerTurn(baseInput(againMessages,{deferResearch:true,savedState:{...completed.state,token:'completed-cut'},runModel:queueModel([decision('revise',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:3},keepOfferIds:allIds,reply:'Your same choices fit {{budget}}.'})]),readSources:forbidden}));assert.equal(again.state.previousBrief.budget,5250);assert.equal(again.state.view.brief.budget,5000);const againDone=await plannerTurn(baseInput(againMessages,{resumeResearch:true,savedState:{...again.state,token:'second-cut'},runModel:forbidden,readSources:forbidden,runSpecialistTeam:forbidden}));assert.equal(againDone.state.view.plan.budget,5000);
});

test('sparse consultation never persists read-only profile or runtime team context into trip notes',async()=>{
 const initial=await plannerTurn(baseInput([user(first),user(details)],{deferResearch:true,runModel:queueModel([setBriefDecision()])}));
 const genuineNotes=Array.from(initial.state.view.notes),history=[user(first),user(details)];
 let state={...initial.state,token:'initial-advisor'},brainRecord=null,brainVersion=0;
 const sent=[];
 const brainOptions={authorize:()=> 'offline-fixture',fetcher:async(url,options)=>{
  const body=JSON.parse(options.body);sent.push({url,body});
  if(url.endsWith('/get'))return Response.json({source:'local',match:brainRecord});
  const vector=body.vectors[0];brainRecord={id:vector.id,version:`fixture-${++brainVersion}`,metadata:vector.metadata};
  return Response.json({status:'ok',succeeded:1,acknowledged:[{id:vector.id,version:brainRecord.version}]});
 }};
 const at=Date.now();
 for(let turn=0;turn<4;turn++){
  const text=turn===3?'Cut our budget by EUR 250 and keep the food tour.':turn===2?'Please remember: avoid early starts.':'Yes, that sounds lovely.';
  history.push(user(text));
  const runtime='Current team state: '+JSON.stringify({jobId:'team-'+turn,stage:'researching',findings:Array.from({length:8},(_,i)=>({specialist:'stay',summary:`Ephemeral finding ${turn}-${i}: `+'runtime detail '.repeat(30)}))});
  assert.ok(runtime.length>500,'this recreates the captured overlong runtime note');
  const advisory=['Existing profile: I love photography.',runtime],calls=[];
  const output=turn===3?{action:'revise',reply:'I’ll retain your food tour and use the revised cap {{budget}}.',budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:history.length-1}}:{action:'answer',reply:'That gives us a useful sense of the pace you enjoy.',...(turn===2?{addNotes:['Avoid early starts']}:{} )};
  const result=await plannerTurn(baseInput(history,{deferResearch:true,savedState:state,advisorNotes:advisory,runModel:queueModel([output],calls),readSources:async()=>{throw Error('Consultation cannot restart sources.');}}));
  const data=JSON.parse(calls[0][1].content.slice('DATA\n'.length));
  assert.deepEqual(data.advisoryContext,advisory);assert.deepEqual(data.savedNotes,Array.from(state.view.notes));
  const expected=turn>=2?[...genuineNotes,'Avoid early starts']:genuineNotes;
  assert.deepEqual(Array.from(result.state.view.notes),expected,'unchanged output cannot copy the advisory context into durable state');
  assert.equal(JSON.stringify(result.state.view.notes).includes('Ephemeral finding'),false);assert.equal(JSON.stringify(result.state.view.notes).includes('Existing profile'),false);
  const save=await saveSharedBrief({tenantId:'offline',travelerId:'context-separation'}, {brief:result.state.view.brief,notes:result.state.view.notes,updatedAt:at+turn},brainOptions);
  assert.equal(save.status,'saved');assert.equal(save.exactReadback,true,'the actual One Brain adapter accepts and reads back the uncontaminated payload');
  state={...result.state,token:'after-'+turn};
 }
 assert.equal(state.view.brief.budget,1050);assert.ok(state.view.brief.pinnedInterests.some(value=>/food tour/i.test(value)));
 for(const call of sent.filter(call=>call.url.endsWith('/upsert'))){const memory=JSON.parse(call.body.vectors[0].metadata.text);assert.equal(memory.notes.some(note=>note.length>500),false);assert.equal(JSON.stringify(memory).includes('Ephemeral finding'),false);}
});

test('incremental planner returns tail separately from serializable state and cancels it on later failure',{timeout:2000},async()=>{
 const initial=await plannerTurn(baseInput([user(first),user(details)],{deferResearch:true,runModel:queueModel([setBriefDecision()])}));
 for(const failAfterCore of [false,true]){
  let release,observedAbort=false,calls=0;
  const tail=new Promise(resolve=>{release=resolve;});
  const core={action:'answer',reply:'Photography can fit naturally around the quieter moments.'};
  const runModel=async(_messages,signal,options)=>{
   calls++;
   const cancelled=new Promise((_,reject)=>signal.addEventListener('abort',()=>{observedAbort=true;reject(signal.reason);},{once:true}));
   await options.onContentSnapshot({content:'{"decision":'+JSON.stringify(core),provider,model:'fixture-model'});
   await Promise.race([tail,cancelled]);return {content:JSON.stringify({decision:core,profileFacts:[]}),provider};
  };
  const input=baseInput([user(first),user(details),user('I enjoy photography.')],{deferResearch:true,incrementalDecision:true,savedState:{...initial.state,token:'incremental-parent'},runModel,...(failAfterCore?{onCheckpoint:()=>{throw Error('Injected failure after validated core');}}:{})});
  if(failAfterCore){await assert.rejects(plannerTurn(input),/Injected failure after validated core/);assert.equal(observedAbort,true);}
  else {const result=await plannerTurn(input);assert.ok(result.profileTail);assert.equal(result.state.delegatedDecision.profileTail,undefined);assert.doesNotThrow(()=>structuredClone(result.state),'no Promise or transient transport work belongs in durable state');release();assert.equal((await result.profileTail).status,'complete');}
  assert.equal(calls,1);
 }
});

test('passive preference learning retains the complete priced itinerary under its original evidence key',async()=>{
 const report=sourceReport(),initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const text='I enjoy street photography and relaxed mornings.';
 const result=await plannerTurn(baseInput([user(first),user(details),assistant(initial.response.reply),user(text)],{savedState:{...initial.state,token:'complete-before-profile'},runModel:queueModel([decision('answer',{briefPatch:{interests:['food tour','street photography','relaxed mornings']},evidence:{interests:text},reply:'That sounds lovely; I’ll keep those interests in mind.'})]),readSources:async()=>{throw Error('A casual preference must not start a search');}}));
 assert.equal(result.state.key,initial.state.key);assert.equal(result.response.planner.preferenceReviewPending,true);
 assert.equal(result.response.planner.pricesReadAt,initial.response.planner.pricesReadAt);
 assert.equal(result.response.planner.plan.complete,true);assert.equal(result.response.dataModeSummary.live,initial.response.dataModeSummary.live);
 assert.deepEqual(structuredClone(result.response.planner.plan.lines),structuredClone(initial.response.planner.plan.lines));
 assert.deepEqual(structuredClone(result.response.planner.plan.days),structuredClone(initial.response.planner.plan.days));
 assert.deepEqual(structuredClone(result.state.offers),structuredClone(initial.state.offers));
 // The evidence key deliberately stays stale relative to the new preference:
 // an explicit replan must review sources instead of pretending a fresh match.
 let searches=0;
 const revised=await plannerTurn(baseInput([user(first),user(details),user(text),user('Please replan with those interests now.')],{savedState:{...result.state,token:'profile-kept-plan'},runModel:queueModel([decision('search',{reply:'I’ll review the options for those interests.'}),selection(report)]),readSources:async()=>{searches++;return report;}}));
 assert.ok(searches>0);assert.notEqual(revised.state.key,initial.state.key);assert.equal(revised.response.planner.preferenceReviewPending,false);
});

test('wrong calendar claim retries through existing feedback and correct answer preserves itinerary',async()=>{
 const report=sourceReport(),initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const calls=[];
 const result=await plannerTurn(baseInput([user(first),user(details),assistant(initial.response.reply),user('What weekday is June 10?')],{savedState:{...initial.state,token:'calendar-before'},runModel:queueModel([decision('answer',{reply:'June 10 is Tuesday.',reason:'Explain the calendar.'}),decision('answer',{reply:'June 10, 2027 is Thursday.',reason:'Use the server calendar.'})],calls),readSources:async()=>{throw Error('Calendar correction must not repeat research');}}));
 assert.equal(calls.length,2);const correction=JSON.parse(calls[1][1].content.slice('DATA\n'.length));assert.match(correction.toolValidationFeedback,/June 10, 2027 is a Thursday, not a Tuesday/);
 assert.equal(result.response.reply,'June 10, 2027 is Thursday.');assert.equal(result.response.planner.brief.budget,1300);assert.deepEqual(structuredClone(result.response.planner.plan.lines),structuredClone(initial.response.planner.plan.lines));assert.deepEqual(structuredClone(result.response.planner.plan.days),structuredClone(initial.response.planner.plan.days));
});

test('a rejected ordinary reply preserves the complete unchanged itinerary checkpoint without accepting the reply',async()=>{
 const report=sourceReport(),initial=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 for(const changedBudget of [false,true]){
  const checkpoints=[],retainedBrief={...initial.state.view.brief,...(changedBudget?{budget:1050}:{})};
  await assert.rejects(plannerTurn(baseInput([user(first),user(details),user(changedBudget?'My budget is now €1050. Are these estimates or confirmed quotes?':'Are these estimates or confirmed quotes?')],{savedState:{...initial.state,token:'current-plan'},runModel:queueModel([0,1].map(()=>decision('answer',{...(changedBudget?{briefPatch:{budget:1050},evidence:{budget:'€1050'}}:{}),reply:'Your hotel costs €987654.32.'}))),readSources:async()=>{throw Error('No search on failed answer');},onCheckpoint:s=>checkpoints.push(structuredClone(s))})),e=>e.code==='model_price_invalid');
  assert.equal(checkpoints.length,2);const saved=checkpoints.at(-1);
  if(changedBudget){assert.equal(saved.view.plan,null);assert.equal(saved.view.brief.budget,1050);}
  else{assert.deepEqual(saved.view.plan,structuredClone(initial.state.view.plan));assert.equal(saved.view.researchPending,initial.state.view.researchPending);assert.equal(saved.view.pricesReadAt,initial.state.view.pricesReadAt);assert.equal(saved.view.plan.reply,initial.state.view.plan.reply);}
 }
});

test('pre-core transient stream failure retries central inference once on the same bounded signal and contract',async()=>{
 const seen=[];let calls=0;const output=queueModel([decision('answer',{reply:'I can help with that.'})]);
 const result=await plannerTurn(baseInput([user('Hello there')],{deferResearch:true,runModel:async(m,s,o)=>{seen.push({m,s,o});if(++calls===1)throw Object.assign(Error('gateway_stream_retryable'),{code:'gateway_stream_retryable',diagnostic:{kind:'http',status:503}});return output(m);},readSources:async()=>{throw Error('No search');}}));
 assert.equal(result.response.planner.ai.status,'ready');assert.equal(calls,2);assert.equal(seen[0].s,seen[1].s);assert.deepEqual(seen[0].o,seen[1].o);assert.deepEqual(seen[0].m,seen[1].m);assert.equal(seen[1].o.taskPurpose,'foreground');
});
test('stream retry cannot multiply the two-call bound or replay after caller cancellation',async()=>{
 for(const cancel of [false,true]){let calls=0;const outer=new AbortController();await assert.rejects(plannerTurn(baseInput([user('Hello there')],{signal:outer.signal,deferResearch:true,runModel:async()=>{calls++;if(cancel)outer.abort();throw Object.assign(Error('gateway_stream_retryable'),{code:'gateway_stream_retryable',diagnostic:{kind:'http',status:503}});}})));assert.equal(calls,cancel?1:2);}
});

test('captured partial UNAVAILABLE stream recovers via the same central contract and cancels its failed reader',async()=>{
 const {requestSandboxLLM}=await import('../src/lib/busola-omniroute.mjs');let calls=0,cancelled=0;const wires=[];
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:'http://127.0.0.1:8791/v1/chat/completions',LOCAL_LLM_MODEL:'busola-ai-local-zero-cost'};
 const fetcher=async(url,options)=>{
  wires.push({url,body:JSON.parse(options.body)});const firstCall=++calls===1,model=firstCall?'fixture-first':'fixture-reselected';
  const content=JSON.stringify({decision:{action:'answer',reply:'Your saved preferences are here.'},profileFacts:[]});
  const frames=firstCall?[{model,choices:[{delta:{content:'{"decision":'}}]},{error:{status:503,code:'UNAVAILABLE',message:'private high demand'}}]:[{model,choices:[{delta:{content}}]},{model,choices:[{delta:{},finish_reason:'stop'}]}];
  const bytes=new TextEncoder().encode(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+(firstCall?'':'data: [DONE]\n\n'));
  return new Response(new ReadableStream({start(c){c.enqueue(bytes);if(!firstCall)c.close();},cancel(){cancelled++;}}),{headers:{'Content-Type':'text/event-stream','x-omniroute-provider':'fixture','x-omniroute-model':model}});
 };
 const runModel=(m,s,o)=>requestSandboxLLM(m,s,{...o,env,fetcher,authorize:()=> 'offline-only'});
 const out=await plannerTurn(baseInput([user('Hello there')],{incrementalDecision:true,deferResearch:true,runModel,readSources:async()=>{throw Error('No search');}}));
 assert.equal(out.response.reply,'Your saved preferences are here.');assert.equal(calls,2);assert.equal(cancelled,1);assert.deepEqual(wires[0],wires[1]);assert.equal(wires[0].body.model,'busola-ai-foreground-zero-cost');assert.equal(wires[0].body.max_tokens,1600);await out.profileTail;
});
test('a spent shared intake deadline forbids a second transient attempt',async()=>{
 const nativeTimeout=AbortSignal.timeout,deadline=new AbortController();let calls=0;
 AbortSignal.timeout=ms=>{assert.equal(ms,31000);return deadline.signal;};
 try{
  await assert.rejects(plannerTurn(baseInput([user('Hello there')],{deferResearch:true,runModel:async()=>{calls++;deadline.abort(new DOMException('Deadline','TimeoutError'));throw Object.assign(Error('gateway_stream_retryable'),{code:'gateway_stream_retryable',diagnostic:{kind:'http',status:503}});}})),e=>e.name==='TimeoutError');assert.equal(calls,1);
 }finally{AbortSignal.timeout=nativeTimeout;}
});

test('accepted foreground core is not replayed when its optional tail reports an upstream outage',async()=>{
 let calls=0;const result=await plannerTurn(baseInput([user('Hello there')],{deferResearch:true,incrementalDecision:true,runModel:async(_m,_s,o)=>{calls++;assert.equal(await o.onContentSnapshot({content:'{"decision":{"action":"answer","reply":"I am here to help."}',provider,model:'fixture-model'}),true);throw Object.assign(Error('upstream failure'),{code:'gateway_stream_retryable',diagnostic:{kind:'http',status:503}});}}));
 assert.equal(result.response.reply,'I am here to help.');assert.equal(calls,1);assert.equal((await result.profileTail).status,'unavailable');
});

test('resume rechecks a protected missing product despite a fresh priced replacement in its slot',async()=>{
 const prompt='Search now and build an itinerary from London to Lisbon, returning from Madrid to London, May 11 to May 20, 2027. Three adults, one double and one single room. Our cap is 5500 EUR for flights, hotels, airport and intercity transport, and activities. Keep the Alfama food tour. Suggest the split of nights between the cities.';let checkpoint;
 await assert.rejects(plannerTurn(baseInput([user(prompt)],{readSources:async i=>({components:{flight:[],stay:[],transfer:[],activity:[],[i.slot.kind]:[option(i.slot.kind,i.slot.label,50,{flight:'oneway_per_person',stay:'per_room_night',transfer:'transfer_oneway_per_person',activity:'per_person'}[i.slot.kind])]},traces:[],elapsedMs:0,cached:false}),runModel:async()=>{throw Error('Stop before recommendation');},onCheckpoint:s=>checkpoint=structuredClone(s)})));
 const prior=checkpoint.view.sourcedOptions.map(line=>structuredClone(line)),metro=prior.find(l=>l.sourceSlot==='airport_departure').offer;
 checkpoint.previousPlan={complete:true,lines:prior,days:[],subtotal:1,budget:5500,currency:'EUR'};checkpoint.previousBrief=structuredClone(checkpoint.view.brief);
 checkpoint.delegatedDecision={action:'revise',brief:checkpoint.view.brief,notes:[],keepOfferIds:prior.map(l=>l.offer.id),reply:'Retain the selected products.',reason:'Same products requested.',provider,modelCallMs:0};
 checkpoint.offers=checkpoint.offers.map(o=>o.sourceSlot==='airport_departure'?{...o,id:'different-bus',title:'Different airport bus',url:'https://bus.example.org/airport',amount:5}:o);checkpoint.view.pricesReadAt=Date.now();
 const reads=[];let recovered;
 await assert.rejects(plannerTurn(baseInput([user(prompt)],{savedState:{...checkpoint,token:'failed-refresh'},resumeResearch:true,reuseSourcedEvidenceOnly:true,readSources:async i=>{reads.push(i);assert.equal(i.slot.id,'airport_departure');assert.equal(i.protectedProducts[0].url,metro.url);assert.equal(i.protectedProducts[0].title,metro.title);return {components:{flight:[],stay:[],activity:[],transfer:[option('transfer',metro.title,6,'transfer_oneway_per_person')]},traces:[],elapsedMs:0,cached:false};},runModel:async()=>{throw Error('Stop after protected read');},onCheckpoint:s=>recovered=structuredClone(s)})));
 assert.equal(reads.length,1);assert.equal(recovered.offers.find(o=>o.sourceSlot==='airport_departure').amount,6);assert.equal(recovered.previousPlan.lines.find(l=>l.sourceSlot==='airport_departure').offer.amount,50,'historical selection must stay unchanged');
});

test('a delivered consultation forbids the existing model retry loop replaying a failed extraction',async()=>{
 let calls=0,delivered=0;const consultation={mode:'consult',reply:'Would you prefer a relaxed pace?'};
 await assert.rejects(plannerTurn(baseInput([user('Help us plan an enjoyable break.')],{deferResearch:true,incrementalDecision:true,consultationFirst:true,onConsultation:async()=>{delivered++;return true;},runModel:async(_m,_s,o)=>{calls++;await o.onContentSnapshot({content:'{"consultation":'+JSON.stringify(consultation),provider,model:'fixture'});throw Object.assign(Error('gateway_stream_retryable'),{code:'gateway_stream_retryable',diagnostic:{kind:'http',status:503}});}})),e=>e.code==='model_unavailable');assert.equal(calls,1);assert.equal(delivered,1);
});


test('intercity flight airport candidates are researched independently and retained on a budget cut',async()=>{
 const b={...brief,destination:'Seville, Granada',budget:1800,stops:[{city:'Seville',checkIn:'2027-06-09'},{city:'Granada',checkIn:'2027-06-11'}],categories:['transfer'],interests:[],pinnedInterests:[]};
 const reads=[];const saved={token:'air-access',key:'old-key',delegatedDecision:{action:'search',brief:b,notes:[],keepOfferIds:[],reply:'',reason:'Research the trip',provider,modelCallMs:0},offers:[],view:{brief:b,preferences:[],plan:null,pricesReadAt:null,reused:false,elapsedMs:0},at:Date.now()};
 const out=await plannerTurn(baseInput([user('Build the trip.')],{savedState:saved,resumeResearch:true,readSources:async input=>{reads.push(input.slot);const slot=input.slot,row=option('transfer',slot.mode==='intercity'?'Flight Seville to Granada':slot.label,slot.mode==='intercity'?40:5,'transfer_oneway_per_person');return {components:{flight:[],stay:[],activity:[],transfer:[row]},traces:[],elapsedMs:0,cached:false};},runModel:async messages=>{const data=JSON.parse(messages[1].content.slice(5));return {provider,content:JSON.stringify({offerIds:Object.fromEntries(data.executedPublicOffers.map(o=>[o.sourceSlot,o.id])),days:['09','10','11','12'].map(day=>({date:'2027-06-'+day,description:'Explore at a relaxed pace.'})),reply:'Published estimates include both airport journeys.',rationale:'All the selected travel legs are priced.'})};}}));
 assert.equal(reads.length,3);assert.equal(reads.find(slot=>slot.id==='transfer_1_to_airport').destination,'Seville');assert.equal(reads.find(slot=>slot.id==='transfer_1_from_airport').destination,'Granada');const p=out.response.planner.plan;assert.equal(p.complete,true);assert.equal(p.subtotal,100);assert.equal(p.lines.length,3);assert.equal(p.lines.find(line=>line.sourceSlot==='transfer_1_to_airport').total,10);assert.match(p.days.find(day=>day.date==='2027-06-11').description,/Seville to the airport.*Seville to Granada.*airport into Granada/);
 const text='Cut the budget by EUR250 and keep all the same choices.';const revised=await plannerTurn(baseInput([user(text)],{savedState:{...out.state,token:'air-access'},readSources:async()=>{throw Error('Must not repeat search on budget-only edit');},runModel:queueModel([decision('revise',{budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:0},keepOfferIds:p.lines.map(line=>line.offer.id),reply:'The same sourced travel choices remain within your budget.'})])}));assert.equal(revised.response.planner.brief.budget,1550);assert.equal(revised.response.planner.plan.complete,true);assert.equal(revised.response.planner.plan.subtotal,100);assert.equal(revised.response.planner.plan.lines.length,3);
});

test('airport refinement receives only fresh verified same-city sibling URLs, never sibling prices',async()=>{
 for(const stale of [false,true,'invalid']){
  const b={...brief,destination:'Seville, Granada',budget:1800,stops:[{city:'Seville',checkIn:'2027-06-09'},{city:'Granada',checkIn:'2027-06-11'}],categories:['flight','transfer'],interests:[],pinnedInterests:[]},seen=[];
  const saved={token:'hint-source-'+stale,key:'old-key',delegatedDecision:{action:'search',brief:b,notes:[],keepOfferIds:[],reply:'',reason:'Research',provider,modelCallMs:0},offers:[],view:{brief:b,preferences:[],plan:null,pricesReadAt:null,reused:false,elapsedMs:0},at:Date.now()};
  const out=await plannerTurn(baseInput([user('Build the trip.')],{savedState:saved,resumeResearch:true,readSources:async(i,o)=>{
   const slot=i.slot;seen.push({id:slot.id,phase:o.phase,hints:i.discoveryHints});let rows=[];
   if(slot.id!=='transfer_1_to_airport'||o.phase==='refinement'){
    const kind=slot.kind,title=slot.mode==='intercity'?'Flight Seville to Granada':slot.label,row=option(kind,title,slot.id==='transfer_1_to_airport'?7:5,kind==='flight'?'oneway_per_person':'transfer_oneway_per_person');
    if(stale&&slot.id==='airport_arrival')row.observedAt=stale==='invalid'?'not-an-observation-time':new Date(Date.now()-21*60_000).toISOString();rows=[row];
   }
   return {components:{flight:[],stay:[],activity:[],transfer:[],[slot.kind]:rows},traces:[],elapsedMs:0,cached:false};
  },runModel:async messages=>{const data=JSON.parse(messages[1].content.slice(5));return {provider,content:JSON.stringify({offerIds:Object.fromEntries(data.executedPublicOffers.map(o=>[o.sourceSlot,o.id])),days:['09','10','11','12'].map(day=>({date:'2027-06-'+day,description:'Explore at a relaxed pace.'})),reply:'Each journey has its own published estimate.',rationale:'All legs are included.'})};}})).catch(error=>{if(stale!=='invalid')throw error;assert.equal(error.code,'model_evidence_invalid');return null;});
  const retry=seen.find(row=>row.id==='transfer_1_to_airport'&&row.phase==='refinement');assert.ok(retry);assert.equal(retry.hints.length,stale?0:1);if(!stale){assert.equal(retry.hints[0].city,'Seville');assert.match(retry.hints[0].url,/seville-airport-city/);assert.deepEqual(Object.keys(retry.hints[0]).sort(),['city','title','url']);}
  if(stale==='invalid'){assert.equal(out,null);continue;}
  assert.equal(out.response.planner.plan.complete,true);assert.equal(out.response.planner.plan.lines.find(line=>line.sourceSlot==='transfer_1_to_airport').offer.amount,7);assert.equal(out.response.planner.plan.lines.find(line=>line.sourceSlot==='airport_arrival').offer.amount,5);
 }
});
test('pre-specialist reconciliation skips an obsolete team and rebases retained source evidence',async()=>{
 const priorEnv=process.env.BUSOLA_SPECIALIST_TEAM;process.env.BUSOLA_SPECIALIST_TEAM='1';
 try{
 const report=sourceReport(),messages=[user(first),user(details)];
 const deferred=await plannerTurn(baseInput(messages,{deferResearch:true,runModel:queueModel([setBriefDecision()]),readSources:async()=>{throw Error('No foreground sources');}}));
 let reads=0,teams=0,checkpoint;const rebase=new Error('new accepted traveler preference');
 await assert.rejects(plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...deferred.state,token:'source-basis'},readSources:async()=>{reads++;return report;},runSpecialistTeam:async()=>{teams++;throw Error('Obsolete team must not run');},beforeRecommendation:async()=>{throw rebase;},onCheckpoint:s=>checkpoint=structuredClone(s),runModel:async()=>{throw Error('No obsolete final inference');}})),e=>e===rebase);
 assert.equal(reads,1);assert.equal(teams,0);assert.ok(checkpoint.offers.length);
 const rebased={...checkpoint,token:'accepted-preference',view:{...checkpoint.view,notes:[...checkpoint.view.notes,'Enjoys photography']}};
 let reconciliations=0;const result=await plannerTurn(baseInput([...messages,user('I also enjoy photography.')],{resumeResearch:true,reuseSourcedEvidenceOnly:true,savedState:rebased,readSources:async()=>{throw Error('Do not repeat source pass');},runSpecialistTeam:async input=>{teams++;assert.ok(input.offers.length);return {findings:[],coordinatorNotes:[]};},beforeRecommendation:async()=>{reconciliations++;},runModel:queueModel([selection(report)])}));
 assert.equal(teams,1);assert.equal(reconciliations,2,'keep the after-team race check');assert.equal(result.response.planner.plan.complete,true);assert.ok(result.response.planner.notes.includes('Enjoys photography'));
 }finally{if(priorEnv===undefined)delete process.env.BUSOLA_SPECIALIST_TEAM;else process.env.BUSOLA_SPECIALIST_TEAM=priorEnv;}
});
test('a new turn after specialist completion still rebases before final inference and Stop prevents team dispatch',async()=>{
 const priorEnv=process.env.BUSOLA_SPECIALIST_TEAM;process.env.BUSOLA_SPECIALIST_TEAM='1';
 try{
 const report=sourceReport(),messages=[user(first),user(details)];let checks=0,teams=0,models=0;
 const race=new Error('post-team traveler turn');await assert.rejects(plannerTurn(baseInput(messages,{runModel:queueModel([setBriefDecision()]),readSources:async()=>report,runSpecialistTeam:async()=>{teams++;return {findings:[],coordinatorNotes:[]};},beforeRecommendation:async()=>{if(++checks===2)throw race;}})),e=>e===race);assert.equal(teams,1);assert.equal(checks,2);
 const controller=new AbortController();await assert.rejects(plannerTurn(baseInput(messages,{signal:controller.signal,runModel:queueModel([setBriefDecision()]),readSources:async()=>report,runSpecialistTeam:async()=>{models++;throw Error('Team must not dispatch after Stop');},beforeRecommendation:async()=>{controller.abort(new Error('Stop'));}})),/Stop/);assert.equal(models,0);
 }finally{if(priorEnv===undefined)delete process.env.BUSOLA_SPECIALIST_TEAM;else process.env.BUSOLA_SPECIALIST_TEAM=priorEnv;}
});
test('null decision reply after one consultation gets one bounded schema correction with merged preferences intact',async()=>{
 const text='I enjoy botanical gardens and independent art galleries. Please keep researching while we talk.';let calls=0,delivered=0;const signals=[],preview='Would you prefer a relaxed pace or a packed schedule?';
 const parent=new AbortController();const saved={token:'null-reply',key:'fixture',offers:[],delegatedDecision:{action:'search',brief,notes:[],keepOfferIds:[],reply:'Researching',reason:'Requested',provider,modelCallMs:0},view:{brief,notes:[],preferences:brief.preferences,plan:null,pricesReadAt:null,reused:false,researchPending:true,elapsedMs:0},at:Date.now()};
 const result=await plannerTurn(baseInput([user(text)],{savedState:saved,signal:parent.signal,deferResearch:true,incrementalDecision:true,consultationFirst:true,onConsultation:async()=>{delivered++;return true;},readSources:async()=>{throw Error('Foreground correction must not restart source research');},runModel:async(messages,signal,options)=>{
 calls++;signals.push(signal);const data=JSON.parse(messages[1].content.slice(5));assert.equal(data.travelerHistory.at(-1).content??data.travelerHistory.at(-1),text);
 if(calls===2){assert.ok(messages[0].content.includes('wait_for_decision'));assert.ok(JSON.stringify(data).includes(preview));}
 const decision=calls===1?{action:'answer',reply:null}:{action:'answer',reply:'Botanical gardens and independent art galleries sound like a lovely combination.',briefPatch:{interests:{value:[...brief.interests,'botanical gardens','independent art galleries'],evidence:0}}};
 const content=JSON.stringify({consultation:{mode:'consult',reply:preview},decision});await options.onContentSnapshot({content,provider,model:'fixture'});return {content,provider};
 }}));
 assert.equal(calls,2);assert.equal(delivered,1);assert.ok(signals.every(signal=>!signal.aborted));parent.abort();assert.ok(signals.every(signal=>signal.aborted));assert.deepEqual(Array.from(result.response.planner.brief.interests),[...brief.interests,'botanical gardens','independent art galleries']);assert.equal(result.response.planner.brief.budget,brief.budget);assert.equal(result.response.planner.brief.startDate,brief.startDate);assert.equal(result.response.planner.brief.endDate,brief.endDate);assert.equal(result.response.planner.brief.adults,brief.adults);assert.equal(result.response.planner.brief.rooms,brief.rooms);assert.equal(result.response.searchStatus,'not_run');
});
test('null decision correction never exceeds two calls or retries after Stop',async()=>{
 for(const stop of [false,true]){
 let calls=0,delivered=0;const parent=new AbortController();const input=baseInput([user('I enjoy botanical gardens.')],{signal:parent.signal,deferResearch:true,incrementalDecision:true,consultationFirst:true,onConsultation:async()=>{delivered++;return true;},runModel:async(_m,_s,o)=>{calls++;const content=JSON.stringify({consultation:{mode:'consult',reply:'Would you enjoy local gardens?'},decision:{action:'answer',reply:null}});await o.onContentSnapshot({content,provider,model:'fixture'});if(stop)parent.abort();return {content,provider};}});
 await assert.rejects(plannerTurn(input));assert.equal(calls,stop?1:2);assert.equal(delivered,1);
 }
});
test('a changed protected identity invalidates priced source reuse even when general interests are unchanged',async()=>{
 const report=sourceReport(),baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([setBriefDecision(),selection(report)]),readSources:async()=>report}));
 const correction='I mean the Seville private vegetarian food tour. Finish the itinerary.';let reads=0,calls=0;
 await assert.rejects(plannerTurn(baseInput([user(first),user(details),user(correction)],{savedState:{...baseline.state,token:'protected-correction'},readSources:async()=>{reads++;return report;},runModel:async()=>{if(++calls===1)return {content:JSON.stringify(decision('revise',{briefPatch:{pinnedInterests:['Seville private vegetarian food tour']},evidence:{pinnedInterests:correction},reply:'I’ll recheck that exact experience.'})),provider};throw Error('Stop after observing source invalidation');}})));
 assert.equal(reads,1,'A newly clarified protected identity cannot reuse the old already-priced activity unchanged.');
 let passiveReads=0;
 const passive=await plannerTurn(baseInput([user(first),user(details),user(correction+' Do not search yet.')],{savedState:{...baseline.state,token:'no-search-correction'},readSources:async()=>{passiveReads++;throw Error('No search authorized');},runModel:queueModel([decision('answer',{briefPatch:{pinnedInterests:['Seville private vegetarian food tour']},evidence:{pinnedInterests:correction},reply:'I understand the corrected experience; research remains paused.'})])}));assert.equal(passiveReads,0);assert.equal(passive.response.searchStatus,'not_run');assert.equal(passive.response.planner.brief.pinnedInterests[0],'Seville private vegetarian food tour');
});
test('protecting an existing interest and removing protection each invalidate the separate protected-source key',async()=>{
 for(const promote of [true,false]){
 const report=sourceReport(),initial=setBriefDecision();initial.briefPatch={...initial.briefPatch,pinnedInterests:promote?[]:['food tour']};
 const baseline=await plannerTurn(baseInput([user(first),user(details)],{runModel:queueModel([initial,selection(report)]),readSources:async()=>report}));
 const text=promote?'Protect the food tour while revising the trip.':'Remove protection from the food tour and revise the trip.';let reads=0,calls=0;
 await assert.rejects(plannerTurn(baseInput([user(first),user(details),user(text)],{savedState:{...baseline.state,token:'pin-promotion-'+promote},readSources:async()=>{reads++;return report;},runModel:async()=>{if(++calls===1)return {provider,content:JSON.stringify(decision('revise',{briefPatch:{pinnedInterests:promote?['food tour']:[]},evidence:{pinnedInterests:text},reply:'I’ll review the revised protection.'}))};throw Error('Stop after source invalidation proof');}})));
 assert.equal(reads,1,promote?'Promoting an existing interest to protected is a source-scope change.':'Removing protection changes the source-scope key.');
 }
});


test('partial multi-city clarification retains raw nights and never reads sources before dates',async()=>{
 const raw='From London, four nights in Lisbon then five nights in Madrid. Do not search yet.';let reads=0;const calls=[];
 const stays={stays:[{city:'Lisbon',nights:4},{city:'Madrid',nights:5}]};
 const a=await plannerTurn(baseInput([user(raw)],{readSources:async()=>{reads++;throw Error('No source calls permitted');},runModel:queueModel([decision('ask',{briefPatch:{origin:'London',destination:'Lisbon, Madrid'},evidence:{origin:'From London',destination:'Lisbon then five nights in Madrid'},stayAllocation:stays,reply:'What dates would you like to travel?'})],calls)}));
 assert.equal(calls.length,1);assert.equal(reads,0);assert.equal(a.response.planner.brief.startDate,null);assert.equal(a.response.planner.brief.stops,undefined);
 const dateText='May 11 to May 20, 2027. Do not search yet.';
 const b=await plannerTurn(baseInput([user(raw),assistant(a.response.reply),user(dateText)],{savedState:{...a.state,token:'partial-dates'},readSources:async()=>{reads++;throw Error('No source calls permitted');},runModel:queueModel([decision('answer',{briefPatch:{startDate:'2027-05-11',endDate:'2027-05-20'},evidence:{startDate:'May 11 to May 20, 2027',endDate:'May 11 to May 20, 2027'},stayAllocation:stays,reply:'I have the dates; research remains paused.'})],calls)}));
 assert.equal(calls.length,2);assert.equal(reads,0);assert.ok(calls[1].some(m=>m.content.includes(raw)));assert.equal(b.response.searchStatus,'not_run');assert.deepEqual(JSON.parse(JSON.stringify(b.response.planner.brief.stops)),[{city:'Lisbon',checkIn:'2027-05-11'},{city:'Madrid',checkIn:'2027-05-15'}]);
});

test('AI canonical correction retains exact sourced product across deferred budget cut without any research',async()=>{
 const report=sourceReport(),initialText=details.replace('€1300','€5500')+' Keep the Sevile vegetarian food tour.';
 const initial=await plannerTurn(baseInput([user(first),user(initialText)],{runModel:queueModel([decision('search',{briefPatch:{...brief,budget:5500,pinnedInterests:['Sevile vegetarian food tour']},evidence:{...setBriefDecision().evidence,budget:'€5500',currency:'€5500',pinnedInterests:'keep the Sevile vegetarian food tour'}}),selection(report)]),readSources:async()=>report}));
 const original=structuredClone(initial.state.view.plan),allIds=original.lines.map(line=>line.offer.id),messages=[user(first),user(initialText),user('Cut our budget by €250 and keep the Seville vegetarian food tour and all the existing choices.')];
 for(const staleKey of [false,true]){
  const rejected=await plannerTurn(baseInput(messages,{deferResearch:true,savedState:{...initial.state,token:'unproven-label-'+staleKey,...staleKey?{view:{...initial.state.view,brief:{...initial.state.view.brief,preferences:[...initial.state.view.brief.preferences,'step-free access']},preferences:[...initial.state.view.preferences,'step-free access']}}:{}},runModel:queueModel([decision('revise',{briefPatch:{pinnedInterests:['Seville vegetarian food tour']},evidence:{pinnedInterests:messages.at(-1).content},budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:2},keepOfferIds:staleKey?allIds:[],reply:'I’ll review those choices against the revised cap.'})]),readSources:async()=>{throw Error('No foreground source calls');}}));
  assert.equal(rejected.state.offers.length,0,'Missing explicit IDs or an unreconciled source key must invalidate coverage');assert.equal(rejected.state.view.pricesReadAt,null);
 }
 const deferred=await plannerTurn(baseInput(messages,{deferResearch:true,savedState:{...initial.state,token:'before-cut'},runModel:queueModel([decision('revise',{briefPatch:{pinnedInterests:['Seville vegetarian food tour']},evidence:{pinnedInterests:messages.at(-1).content},budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:2},keepOfferIds:allIds,reply:'I’ll keep your selected tour while reviewing the {{budget_cut}} cut to {{budget}}.',reason:'Retain the same sourced choices.'})]),readSources:async()=>{throw Error('No foreground source calls');}}));
 assert.equal(deferred.state.view.pricesReadAt,initial.state.view.pricesReadAt);assert.equal(deferred.state.offers.length,initial.state.offers.length);assert.equal(deferred.state.previousBrief.budget,5500);assert.equal(deferred.state.previousPlan.budget,5500);assert.equal(deferred.state.view.brief.budget,5250);
 let checkpoints=[];const forbidden=async()=>{throw Error('No source, specialist or recommendation inference permitted');};
 const completed=await plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...deferred.state,token:'after-cut'},runModel:forbidden,readSources:forbidden,runSpecialistTeam:forbidden,onCheckpoint:s=>checkpoints.push(structuredClone(s))}));
 assert.equal(completed.response.researchPresentation,'silent_update');assert.equal(initial.response.researchPresentation,undefined);assert.equal(completed.response.planner.plan.budget,5250);assert.equal(completed.response.planner.plan.complete,true);assert.deepEqual(structuredClone(completed.response.planner.plan.lines).map(({locked,...line})=>line),original.lines.map(({locked,...line})=>line));assert.deepEqual(structuredClone(completed.response.planner.plan.days),original.days);assert.equal(completed.state.previousBrief,undefined);assert.equal(checkpoints[0].previousBrief.budget,5500);
 const echoed=await plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...deferred.state,token:'shared-echo'},sharedMemory:{brief:structuredClone(deferred.state.view.brief),notes:deferred.state.view.notes},sharedMemoryUpdatedAt:deferred.state.briefUpdatedAt+1000,runModel:forbidden,readSources:forbidden,runSpecialistTeam:forbidden}));assert.equal(echoed.state.view.plan.budget,5250);assert.match(echoed.response.reply,/€5,250/);assert.match(echoed.response.reply,/€250\.00 cut/);assert.equal(echoed.state.view.plan.subtotal,original.subtotal);

 const legacy=structuredClone(deferred.state);delete legacy.previousBrief;await assert.rejects(plannerTurn(baseInput(messages,{resumeResearch:true,savedState:{...legacy,token:'legacy-no-original-brief'},runModel:forbidden,readSources:forbidden,runSpecialistTeam:forbidden})),error=>error.code==='model_unavailable');

});


test('speculation is unpublished and exact final context reuses one model decision',async()=>{
 const {speculatePlannerDecision}=load('./trip-planner-session');const calls=[];
 const input=baseInput([user('Hello, please do not research yet.')],{runModel:queueModel([decision('answer',{notes:[],reply:'What sort of trip are you thinking about?'})],calls),deferResearch:true,speculationScope:'owned-final-basis'});
 const before=JSON.stringify([...rows]);await speculatePlannerDecision(input,'owned-final-basis');assert.equal(JSON.stringify([...rows]),before);
 const result=await plannerTurn(input);assert.match(result.response.reply,/sort of trip/);assert.equal(calls.length,1);
});
test('speculative result is discarded when the final traveler text changes',async()=>{
 const {speculatePlannerDecision,cancelSpeculation}=load('./trip-planner-session');const calls=[];
 const options={runModel:queueModel([decision('answer',{notes:[],reply:'What sort of trip?' }),decision('answer',{notes:[],reply:'I will wait.'})],calls),deferResearch:true,speculationScope:'owned-changed-basis'};
 await speculatePlannerDecision(baseInput([user('Hello.')],options),'owned-changed-basis');await new Promise(r=>setTimeout(r,0));
 await plannerTurn(baseInput([user('Please wait, do not research.')],options));assert.equal(calls.length,2);cancelSpeculation('owned-changed-basis');
});

test('Stop releases a pending speculation immediately even if upstream ignores abort',async()=>{
 const {createSpeculativeDecisionStore}=load('./speculative-decision-store');const cache=createSpeculativeDecisionStore();let finish,disposed=0;
 cache.begin('owner','exact',()=>new Promise(resolve=>finish=resolve),()=>disposed++);await Promise.resolve();
 const controller=new AbortController(),pending=cache.take('owner','exact',controller.signal);controller.abort();await assert.rejects(pending);finish('unused');await new Promise(resolve=>setTimeout(resolve,0));assert.equal(disposed,1);
});
test('cancelled and differently owned speculation can never be adopted',async()=>{
 const {createSpeculativeDecisionStore}=load('./speculative-decision-store');const cache=createSpeculativeDecisionStore();cache.begin('traveler-a','exact',async()=> 'a');
 assert.equal(await cache.take('traveler-b','exact',signal()),undefined);cache.cancel('traveler-a');assert.equal(await cache.take('traveler-a','exact',signal()),undefined);
});

test('cancellation fences preparation that was delayed before model launch',async()=>{
 const {reserveSpeculation,cancelSpeculation,speculatePlannerDecision}=load('./trip-planner-session');const scope='preparation-race',reservation=reserveSpeculation(scope),calls=[];cancelSpeculation(scope);
 await speculatePlannerDecision(baseInput([user('Hello.')],{speculationReservation:reservation,runModel:queueModel([decision('answer',{notes:[],reply:'Hello.'})],calls)}),scope);assert.equal(calls.length,0);
});

test('exact final admission releases a buffered consultation before the decision finishes',async()=>{
 const {createSpeculativeDecisionStore}=load('./speculative-decision-store');const cache=createSpeculativeDecisionStore();let finish,publish;const heard=[];
 cache.begin('owner','same',async(_signal,emit)=>{publish=emit;emit('A useful question?');return new Promise(resolve=>finish=resolve)});await Promise.resolve();assert.deepEqual(heard,[]);
 const pending=cache.take('owner','same',signal(),async text=>heard.push(text));await Promise.resolve();assert.deepEqual(heard,['A useful question?']);publish('One more observation.');await new Promise(resolve=>setTimeout(resolve,0));assert.deepEqual(heard,['A useful question?','One more observation.']);finish('complete decision');assert.equal(await pending,'complete decision');
});

test('a rejected buffered consultation cannot authorize adopting its shaped decision',async()=>{
 const {createSpeculativeDecisionStore,SpeculativeObservationRejected}=load('./speculative-decision-store');const cache=createSpeculativeDecisionStore();let disposed=0;
 cache.begin('owner','same',async(_signal,emit)=>{emit('A proposed question?');return 'decision that omits that question';},()=>disposed++);await Promise.resolve();
 await assert.rejects(cache.take('owner','same',signal(),async()=>false),error=>error instanceof SpeculativeObservationRejected);await new Promise(resolve=>setTimeout(resolve,0));assert.equal(disposed,1);
});

test('a three-city destination/allocation contradiction gets actionable feedback and a strict evidenced repair',async()=>{
 const statement='Plan Gdansk for three nights, Torun for two nights and Poznan for two nights, May 11 to May 18, 2027. Two adults, one room, EUR1800 total. Please research now.';
 const facts={destination:'Gdansk',startDate:'2027-05-11',endDate:'2027-05-18',adults:2,children:0,rooms:1,budget:1800,currency:'EUR',categories:['stay','activity']};
 const make=destination=>decision('search',{notes:[],briefPatch:{...facts,destination},evidence:Object.fromEntries(Object.keys(facts).map(key=>[key,statement])),stayAllocation:{stays:[{city:'Gdansk',nights:3},{city:'Torun',nights:2},{city:'Poznan',nights:2}]},reply:'I will compare those stays.'});
 let calls=0,feedback;
 const result=await plannerTurn(baseInput([user(statement)],{deferResearch:true,runModel:async messages=>{calls++;if(calls===2)feedback=JSON.stringify(messages);return {provider,content:JSON.stringify(make(calls===1?'Gdansk':'Gdansk, Torun, Poznan'))};},readSources:async()=>{throw Error('Deferred research must not dispatch tools during repair');}}));
 assert.equal(calls,2);assert.match(feedback,/validated destination cities/);assert.match(feedback,/allocated cities/);assert.match(feedback,/complete ordered traveler-evidenced city list/);assert.deepEqual(Array.from(result.response.planner.brief.stops,s=>s.city),['Gdansk','Torun','Poznan']);assert.equal(result.response.planner.brief.budget,1800);
});
