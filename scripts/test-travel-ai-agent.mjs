import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';import vm from 'node:vm';import ts from 'typescript';
const native=createRequire(import.meta.url),cache=new Map();
function load(name){if(cache.has(name))return cache.get(name);const exports={};cache.set(name,exports);const code=ts.transpileModule(readFileSync(new URL('../src/lib/'+name+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(code,{module:{exports},exports,require:id=>id.startsWith('node:')?native(id):load(id.split('/').at(-1)),URL,Intl,Date,JSON,Math,Number,Set,Map,RegExp,Error,performance,structuredClone,AbortController,AbortSignal,setTimeout,clearTimeout});return exports;}
const {decideTravelTurn,recommendTravelPlan,renderTravelReply,emptyAITravelBrief}=load('travel-ai-agent');
const {plannerLine}=load('trip-planner-plan');
const signal=()=>new AbortController().signal;
const model=value=>async()=>({content:JSON.stringify(value),provider:'offline-injected-model'});
const msg=content=>({role:'user',content});
const brief={origin:'Zurich',destination:'Porto',startDate:'2027-05-14',endDate:'2027-05-17',adults:2,children:0,rooms:1,budget:1800,currency:'EUR',interests:['food tour'],pinnedInterests:[],preferences:['quiet room']};
const offer=(id,kind,amount,basis,note='Published source evidence')=>({id,kind,title:id,url:'https://supplier.example.org/'+id,observedAt:'2026-11-06T14:00:00Z',amount,currency:'EUR',basis,matched:false,fromPrice:true,note,tags:kind==='activity'?['food tour']:[]});
const offers=[offer('flight-a','flight',160,'roundtrip_per_person'),offer('quiet-hotel','stay',140,'per_room_night','Quiet rooms are explicitly advertised.'),offer('cheapest-hotel','stay',70,'per_room_night'),offer('metro-a','transfer',2,'transfer_oneway_per_person'),offer('food-a','activity',65,'per_person')];
const selection={offerIds:{flight:'flight-a',stay:'quiet-hotel',transfer:'metro-a',activity:'food-a'},days:[{date:'2027-05-14',description:'Arrive and settle into the hotel.',offerIds:['flight-a','quiet-hotel']},{date:'2027-05-15',description:'Take the sourced food tour; exact start time still needs checking.',offerIds:['food-a']},{date:'2027-05-16',description:'Keep a relaxed day free for exploring.'},{date:'2027-05-17',description:'Return to the airport before flying home.',offerIds:['metro-a','flight-a']}],rationale:'The quieter room suits your preference while protecting the food tour.',reply:'I would choose the quieter hotel and keep your food tour on a full day. The estimated total is {{trip_total}}, leaving {{remaining}}.'};
test('the model chooses the question and updates only traveler-evidenced fields',async()=>{
 let sent;const reply='Would you like a lively base or somewhere peaceful to return to?';
 const r=await decideTravelTurn({messages:[msg('We would love to go to Porto.')],signal:signal(),runModel:async m=>{sent=m;return {content:JSON.stringify({action:'ask',briefPatch:{destination:'Porto'},evidence:{destination:'go to Porto'},notes:['Destination: Porto'],reply,reason:'Understanding the atmosphere you want will help shape the trip.',keepOfferIds:[]}),provider:'offline-injected-model'};}});
 assert.equal(r.action,'ask');assert.equal(r.reply,reply);assert.equal(r.brief.destination,'Porto');assert.equal(r.brief.origin,null);assert.equal(r.provider,'offline-injected-model');assert.ok(sent[0].content.includes('You decide what to say'));assert.ok(sent[1].content.includes('travelerHistory'));
});
test('relative budget arithmetic is executed once over saved memory; unchanged fields remain',async()=>{
 const previous={brief,notes:['Quiet room'],plan:{lines:[{kind:'activity',offer:offers[4]}]}};
 const proposal={action:'revise',briefPatch:{pinnedInterests:['food tour']},evidence:{pinnedInterests:'keep the same food tour'},budgetChange:{kind:'reduce_by',amount:250,currency:'EUR',evidence:'Cut our budget by €250'},notes:['Quiet room','Keep the same food tour'],reply:'I’ll keep your food tour and compare the rest against {{budget}}.',reason:'Preserve your priority while revising the cap.',keepOfferIds:['food-a']};
 const r=await decideTravelTurn({messages:[msg('Cut our budget by €250 and keep the same food tour.')],savedState:previous,signal:signal(),runModel:model(proposal)});
 assert.equal(r.brief.budget,1550);assert.equal(r.brief.origin,brief.origin);assert.equal(r.brief.startDate,brief.startDate);assert.deepEqual(Array.from(r.keepOfferIds),['food-a']);assert.equal(r.notes[0],'Quiet room');
});
test('ungrounded brief changes and unexecuted purchases cannot become accepted facts',async()=>{
 const common={action:'answer',briefPatch:{destination:'Tokyo'},evidence:{destination:'Tokyo'},reply:'I have updated your trip.',reason:'Changed the destination.',notes:[],keepOfferIds:[]};
 await assert.rejects(decideTravelTurn({messages:[msg('Thanks')],savedState:{brief},signal:signal(),runModel:model(common)}),e=>e.code==='model_evidence_invalid');
 await assert.rejects(decideTravelTurn({messages:[msg('Thanks')],savedState:{brief},signal:signal(),runModel:model({...common,briefPatch:{},evidence:{},reply:'I have booked your flight.'})}),e=>e.code==='model_evidence_invalid');
});
test('search is not allowed to invent missing tool arguments, but the model can ask naturally',async()=>{
 const p={action:'search',briefPatch:{},evidence:{},reply:'Let me look.',reason:'Search requested.',notes:[],keepOfferIds:[]};
 await assert.rejects(decideTravelTurn({messages:[msg('Take us somewhere nice')],signal:signal(),runModel:model(p)}),e=>e.code==='tool_arguments_invalid');
 const r=await decideTravelTurn({messages:[msg('Take us somewhere nice')],signal:signal(),runModel:model({...p,action:'ask',reply:'What kind of escape would make this feel special for you?'})});assert.equal(r.action,'ask');assert.equal(r.brief.destination,null);
});
test('a model-selected comfort option is preserved instead of replaced by the cheapest option',async()=>{
 const r=await recommendTravelPlan({messages:[msg('I value a quiet room and still want the food tour.')],brief,offers,signal:signal(),runModel:model(selection)});
 assert.equal(r.selection.offerIds.stay,'quiet-hotel');assert.equal(r.selection.rationale,selection.rationale);assert.equal(r.selection.days[2].description,selection.days[2].description);assert.equal(r.selection.reply,selection.reply);
});
test('fabricated source IDs and invented monetary claims are rejected rather than rewritten',async()=>{
 await assert.rejects(recommendTravelPlan({messages:[msg('Plan the trip')],brief,offers,signal:signal(),runModel:model({...selection,offerIds:{...selection.offerIds,stay:'invented-hotel'}})}),e=>e.code==='model_evidence_invalid');
 await assert.rejects(recommendTravelPlan({messages:[msg('Plan the trip')],brief,offers,signal:signal(),runModel:model({...selection,reply:'Your trip costs €1.23.'})}),e=>e.code==='model_price_invalid');
 await assert.rejects(recommendTravelPlan({messages:[msg('Plan the trip')],brief,offers,signal:signal(),runModel:model({...selection,days:[{date:'2027-05-14',description:'I have reserved your room.'}]})}),e=>e.code==='model_evidence_invalid');
 await assert.rejects(recommendTravelPlan({messages:[msg('Plan the trip')],brief,offers,signal:signal(),runModel:model({...selection,optionalUpgrade:{offerId:'quiet-hotel',reason:'A quieter room for just €1.23 more.'}})}),e=>e.code==='model_price_invalid');
});
test('model failure or prose in place of an action cannot become a template success',async()=>{
 let calls=0;await assert.rejects(decideTravelTurn({messages:[msg('Hello')],signal:signal(),runModel:async()=>{calls++;throw Error('gateway unavailable');}}),e=>e.code==='model_unavailable');assert.equal(calls,1);
 await assert.rejects(decideTravelTurn({messages:[msg('Hello')],signal:signal(),runModel:async()=>({content:'What trip can I plan for you?',provider:'offline-injected-model'})}),e=>e.code==='model_output_invalid');
});
test('only actual tool totals populate the model’s natural language placeholders',()=>{
 const lines=offers.filter(o=>o.id!=='cheapest-hotel').map(o=>plannerLine(brief,o.kind,o));const subtotal=lines.reduce((s,l)=>s+l.total,0);const plan={complete:true,subtotal,remaining:brief.budget-subtotal,currency:'EUR',lines};
 const rendered=renderTravelReply(selection.reply,plan,brief,2050);assert.ok(rendered.includes('€878.00'));assert.ok(rendered.includes('€922.00'));assert.ok(!rendered.includes('{{'));
 const partial=renderTravelReply('Your total is {{trip_total}}.',{...plan,complete:false},brief);assert.ok(partial.includes('not yet priced'));assert.ok(!partial.includes('€878'));
});
test('grounded follow-ups may quote fresh saved prices; expired prices require historical wording or a new lookup',async()=>{
 const lines=offers.filter(o=>o.id!=='cheapest-hotel').map(o=>plannerLine(brief,o.kind,o));const subtotal=lines.reduce((s,l)=>s+l.total,0);const plan={complete:true,subtotal,remaining:brief.budget-subtotal,currency:'EUR',lines};
 const now=new Date('2026-11-06T15:00:00Z');const savedState={brief,plan,pricesReadAt:now.valueOf()-60_000};
 const answer={action:'answer',briefPatch:{},evidence:{},reply:'The sourced nightly room rate is €140; the whole published-price estimate is {{trip_total}}.',reason:'Answer the question using the saved public-source prices.',notes:[],keepOfferIds:[]};
 const input={messages:[msg('What is the hotel’s nightly rate?')],savedState,now,signal:signal(),runModel:model(answer)};
 assert.equal((await decideTravelTurn(input)).reply,answer.reply);
 const stale={...savedState,pricesReadAt:now.valueOf()-21*60_000};
 await assert.rejects(decideTravelTurn({...input,savedState:stale}),e=>e.code==='model_price_invalid');
 await assert.rejects(decideTravelTurn({...input,savedState:stale,runModel:model({...answer,reply:'The current trip estimate is {{trip_total}}.'})}),e=>e.code==='model_price_invalid');
 const historical='The earlier published room rate was €140 per night; that old quote needs a fresh check.';
 assert.equal((await decideTravelTurn({...input,savedState:stale,runModel:model({...answer,reply:historical})})).reply,historical);
 await assert.rejects(decideTravelTurn({...input,runModel:model({...answer,reply:'The nightly rate is €144.'})}),e=>e.code==='model_price_invalid');
});
