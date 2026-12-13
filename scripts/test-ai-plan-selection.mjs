import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';import vm from 'node:vm';import ts from 'typescript';
const native=createRequire(import.meta.url),modules=new Map();
function load(name){if(modules.has(name))return modules.get(name);const exports={};modules.set(name,exports);const js=ts.transpileModule(readFileSync(new URL('../src/lib/'+name+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(js,{exports,module:{exports},URL,structuredClone,console,require:id=>id.startsWith('node:')||id==='parse5'?native(id):load(id.split('/').at(-1))});return exports;}
const {validateAIPlanSelection:validate,aiOfferCatalog}=load('ai-plan-selection');
const brief={origin:'Athens',destination:'Tallinn',startDate:'2027-05-13',endDate:'2027-05-16',adults:2,children:0,rooms:1,budget:1000,currency:'EUR',interests:['food tour'],pinnedInterests:[]};
const offer=(id,kind,amount,basis,patch={})=>({id,kind,title:({flight:'Return flight',stay:'Harbor Hotel',transfer:'Airport rail',activity:'Old Town Food Tour'})[kind],url:`https://operator.example.org/products/${id}`,observedAt:'2026-11-06T12:00:00Z',amount,currency:'EUR',basis,matched:false,fromPrice:true,tags:kind==='activity'?['food tour']:[],...patch});
const offers=[offer('f','flight',120,'roundtrip_per_person'),offer('h','stay',60,'per_room_night'),offer('cheap-h','stay',40,'per_room_night',{title:'Basic Hotel'}),offer('t','transfer',15,'transfer_oneway_party'),offer('a','activity',40,'per_person'),offer('different-tour','activity',30,'per_person',{title:'Market Food Tour'})];
const choice=(patch={})=>({offerIds:{flight:'f',stay:'h',transfer:'t',activity:'a'},days:[{date:'2027-05-13',description:'Arrive and settle into Harbor Hotel.',offerIds:['f','h','t']},{date:'2027-05-14',description:'Leave the morning free and enjoy the food tour later.',offerIds:['a']},{date:'2027-05-15',description:'A relaxed day exploring at your own pace.'},{date:'2027-05-16',description:'Return to the airport and fly home.',offerIds:['t','f']}],reply:'I suggest the quieter hotel so the trip feels relaxed.',rationale:'The traveler prefers a relaxed stay; the sourced prices leave budget for the food tour.',...patch});
const run=(selection=choice(),patch={})=>validate({brief,offers,selection,...patch});
const pass=x=>{assert.equal(x.ok,true,JSON.stringify(x.issues));return x.plan;};
const fails=(x,code)=>{assert.equal(x.ok,false);assert.ok(x.issues.some(i=>i.code===code),JSON.stringify(x.issues));};

test('AI chooses a non-cheapest hotel and its own schedule; tool performs only arithmetic',()=>{
 const p=pass(run());assert.equal(p.lines.find(l=>l.kind==='stay').offer.id,'h');assert.equal(p.subtotal,530);assert.equal(p.remaining,470);assert.equal(p.withinBudget,true);assert.equal(p.reply,choice().reply);assert.equal(p.decisionSource,'ai');assert.equal(p.days[1].description,choice().days[1].description);
 const catalog=aiOfferCatalog(brief,offers);assert.equal(catalog.find(o=>o.id==='h').componentTotal,180);assert.equal(catalog.find(o=>o.id==='cheap-h').componentTotal,120);assert.equal(catalog[0].id,offers[0].id);
});
test('unknown IDs, wrong categories, omitted components and fabricated source facts give model feedback',()=>{
 fails(run(choice({offerIds:{flight:'f',stay:'invented',transfer:'t',activity:'a'}})),'unknown_offer_id');
 fails(run(choice({offerIds:{flight:'h',stay:'cheap-h',transfer:'t',activity:'a'}})),'offer_category_mismatch');
 fails(run(choice({offerIds:{flight:'f',stay:'h',activity:'a'}})),'component_missing');
 fails(run(choice(),{offers:offers.map(o=>o.id==='h'?{...o,url:'https://internal.invalid/price'}:o)}),'offer_evidence_invalid');
});
test('budget changes reprice chosen IDs and preserve the exact pinned experience',()=>{
 const previous=pass(run());const b={...brief,budget:750,pinnedInterests:['food tour']};
 const p=pass(run(choice(),{brief:b,previousPlan:previous}));assert.equal(p.subtotal,530);assert.equal(p.budget,750);assert.equal(p.remaining,220);assert.equal(p.lines.find(l=>l.kind==='activity').locked,true);
 fails(run(choice({offerIds:{flight:'f',stay:'h',transfer:'t',activity:'different-tour'}}),{brief:b,previousPlan:previous}),'protected_product_changed');
 const dropped=offers.filter(o=>o.id!=='a');fails(run(choice(),{brief:b,offers:dropped,previousPlan:previous}),'unknown_offer_id');
});
test('a newly read same product can change its price, but old absent prices are never resurrected',()=>{
 const previous=pass(run());const refreshed=offers.filter(o=>o.id!=='a').concat(offer('a-new','activity',46,'per_person',{url:previous.lines.find(l=>l.kind==='activity').offer.url}));
 const p=pass(run(choice({offerIds:{flight:'f',stay:'h',transfer:'t',activity:'a-new'},days:choice().days.map(d=>({...d,offerIds:d.offerIds?.map(id=>id==='a'?'a-new':id)}))}),{brief:{...brief,pinnedInterests:['food tour']},offers:refreshed,previousPlan:previous}));assert.equal(p.lines.find(l=>l.kind==='activity').total,92);assert.equal(p.subtotal,542);
});
test('over-budget choice is rejected without secretly replacing it; model can submit a cheaper choice',()=>{
 const low={...brief,budget:475};fails(run(choice(),{brief:low}),'budget_exceeded');const p=pass(run(choice({offerIds:{flight:'f',stay:'cheap-h',transfer:'t',activity:'a'},days:choice().days.map(d=>({...d,offerIds:d.offerIds?.map(id=>id==='h'?'cheap-h':id)}))}),{brief:low}));assert.equal(p.subtotal,470);assert.equal(p.withinBudget,true);
 const stretch=pass(run(choice(),{brief:low,allowOverBudget:true}));assert.equal(stretch.withinBudget,false);assert.equal(stretch.remaining,-55);
});
test('unknown, one-way and mixed-currency amounts cannot become a complete affordable total',()=>{
 const mixed=offers.map(o=>o.id==='h'?{...o,currency:'GBP'}:o);const p=pass(run(choice(),{offers:mixed}));assert.equal(p.complete,false);assert.equal(p.remaining,null);assert.equal(p.withinBudget,null);assert.equal(p.subtotal,350);
 const single=offers.map(o=>o.id==='f'?{...o,basis:'oneway_per_person'}:o);const q=pass(run(choice(),{offers:single}));assert.equal(q.lines.find(l=>l.kind==='flight').total,null);assert.equal(q.complete,false);
});
test('invented source dates, unrelated schedule references and reservation claims are rejected',()=>{
 fails(run(choice({days:[{date:'2027-05-20',description:'Unrequested extra day.'}]})),'day_outside_dates');
 fails(run(choice({days:[{date:'2027-05-14',description:'A different experience.',offerIds:['different-tour']}]})),'day_offer_not_selected');
 fails(run(choice({days:[{date:'2027-05-14',description:'The tour is confirmed.'}]})),'reservation_claim_unsupported');
 const dated=offers.map(o=>o.id==='a'?{...o,startsAt:'2027-05-15T18:00:00+03:00'}:o);fails(run(choice(),{offers:dated}),'day_source_date_mismatch');
});
test('model-selected optional improvement has transparent premium and keeps selected base unchanged',()=>{
 const upgrade=offer('upgrade-h','stay',70,'per_room_night',{title:'Larger Harbor Room',url:'https://operator.example.org/products/upgrade-h'});
 const p=pass(run(choice({optionalUpgrade:{offerId:'upgrade-h',reason:'A larger room may make the stay more comfortable; its published rate fits the estimate.'}}),{offers:[...offers,upgrade]}));assert.equal(p.lines.find(l=>l.kind==='stay').offer.id,'h');assert.equal(p.optionalUpgrade.premium,30);assert.equal(p.optionalUpgrade.estimatedNewTotal,560);
 fails(run(choice({optionalUpgrade:{offerId:'upgrade-h',reason:'More space.'}}),{offers:[...offers,upgrade],brief:{...brief,noExtras:true}}),'extras_declined');
 fails(run(choice({optionalUpgrade:{offerId:'made-up',reason:'A nice room.'}})),'unknown_upgrade');
});


test('the model must cover every inclusive calendar date, including leap day; the tool never fills missing prose',()=>{
 fails(run(choice({days:[choice().days[0]]})),'missing_calendar_days');
 const leap={...brief,startDate:'2028-02-28',endDate:'2028-03-02'};
 const dates=['2028-02-28','2028-02-29','2028-03-01','2028-03-02'];
 const days=dates.map(date=>({date,description:'The model proposes an unhurried day with room for rest.'}));
 const p=pass(run(choice({days}),{brief:leap}));assert.equal(p.days.length,4);assert.equal(p.days[1].date,'2028-02-29');assert.equal(p.days[0].description,days[0].description);
 fails(run(choice({days:days.filter(d=>d.date!=='2028-02-29')}),{brief:leap}),'missing_calendar_days');
 const partial=pass(run(choice({offerIds:{flight:null,stay:null,transfer:null,activity:null},days} ),{brief:leap}));assert.equal(partial.complete,false);assert.equal(partial.remaining,null);assert.equal(partial.withinBudget,null);assert.equal(partial.subtotal,0);
});

test('duplicate day product references are rejected locally without decoder uniqueItems',()=>{const value=choice();value.days[0].offerIds=['f','f'];fails(run(value),'day_offer_duplicate');});

function transportCase(patch={},productTitle='Coach tickets Berlin to Hamburg'){
 const b={...brief,origin:'London',destination:'Berlin, Hamburg',startDate:'2027-05-13',endDate:'2027-05-17',categories:['transfer'],stops:[{city:'Berlin',checkIn:'2027-05-13'},{city:'Hamburg',checkIn:'2027-05-15'}]};
 const o=offer('intercity','transfer',20,'transfer_oneway_party',{title:productTitle,sourceSlot:'transfer_1'});
 const days=['13','14','15','16','17'].map(day=>({date:'2027-05-'+day,description:'Free time to explore the city.'}));
 return validate({brief:b,offers:[o],selection:{offerIds:{transfer_1:o.id},days,reply:'Travel between the cities by coach.',rationale:'The selected coach connects the two stops.',...patch}});
}
test('an AI reply or rationale cannot call a selected coach a train ride',()=>{
 fails(transportCase({reply:'Enjoy a smooth train ride between the cities.'}),'transport_mode_mismatch');
 fails(transportCase({rationale:'The train journey from Berlin to Hamburg keeps the trip simple.'}),'transport_mode_mismatch');
 pass(transportCase({reply:'Enjoy the coach ride between Berlin and Hamburg.'}));
});
test('the dated intercity day cannot contradict the selected transport mode',()=>{
 const days=['13','14','15','16','17'].map(day=>({date:'2027-05-'+day,description:day==='15'?'Take the train to Hamburg.':'Explore at your own pace.'}));
 fails(transportCase({days}),'transport_mode_mismatch');
});
test('local metro suggestions and explicitly optional alternatives do not change the coach selection',()=>{
 const p=pass(transportCase({reply:'Travel by coach between Berlin and Hamburg. In Berlin, take the metro to a museum.'}));assert.equal(p.lines[0].offer.id,'intercity');
 pass(transportCase({rationale:'As an optional alternative, consider a train from Berlin to Hamburg.'}));
});
test('ambiguous source mode remains unknown rather than being guessed from a provider',()=>{
 pass(transportCase({reply:'A train ride is a possibility.'},'Intercity transfer service'));
});

test('airport rail and intercity bus retain their separate roles in one paragraph',()=>{
 pass(transportCase({rationale:'Keeping the same priced Berlin and Hamburg stays, flights, transfer, and pinned food tour also means the rail transfer to the Berlin airport and bus link to Hamburg keep ground travel simple.'}));
 pass(transportCase({reply:'You fly into Berlin, reach the city by train, continue to Hamburg by bus, and head to the airport by shuttle.'}));
 fails(transportCase({reply:'Take the train from Berlin to Hamburg, then take a bus to the airport.'}),'transport_mode_mismatch');
 fails(transportCase({reply:'Continue to Hamburg by train.'}),'transport_mode_mismatch');
 fails(transportCase({reply:'From Berlin, take the train to Hamburg.'}),'transport_mode_mismatch');
});

test('retaining a plan requires an explicit complete AI choice, a budget-only edit and fresh evidence',()=>{
 const {retainAISelectedPlan:retain}=load('ai-plan-selection');
 const now=Date.parse('2026-11-06T12:01:00Z');const prior=pass(run());
 const input={previousBrief:brief,brief:{...brief,budget:750},previousPlan:prior,offers,keepOfferIds:['f','h','t','a'],reply:'The existing choices still fit {{budget}}.',reason:'Keep the complete itinerary.',pricesReadAt:now-60000,now,priceLifetime:120000};
 const kept=retain(input);assert.ok(kept);assert.equal(kept.budget,750);assert.equal(kept.subtotal,530);
 assert.equal(retain({...input,keepOfferIds:['a']}),null,'A protected tour alone is not permission to retain every choice');
 assert.equal(retain({...input,brief:{...input.brief,budget:500}}),null,'Insufficient cap requires fresh AI selection');
 assert.equal(retain({...input,brief:{...input.brief,startDate:'2027-05-12'}}),null,'Date change requires replanning');
 assert.equal(retain({...input,brief:{...input.brief,preferences:['step-free']}}),null,'New needs require replanning');
 assert.equal(retain({...input,pricesReadAt:now-120001}),null,'Expired evidence cannot be reused');
 assert.equal(retain({...input,offers:offers.map(o=>({...o,observedAt:'2026-10-01T00:00:00Z'}))}),null,'Old observations cannot be made fresh by a new read timestamp');
});

test('dated multi-city tools preserve AI leisure suggestions instead of replacing them with generic free time',()=>{
 const b={...brief,origin:'London',destination:'Tallinn, Helsinki',startDate:'2027-05-13',endDate:'2027-05-17',categories:['stay'],stops:[{city:'Tallinn',checkIn:'2027-05-13'},{city:'Helsinki',checkIn:'2027-05-16'}]};
 const rooms=[offer('tallinn','stay',60,'per_room_night',{sourceSlot:'stay_1_1'}),offer('helsinki','stay',70,'per_room_night',{sourceSlot:'stay_2_1'})];
 const days=['13','14','15','16','17'].map(day=>({date:'2027-05-'+day,description:day==='15'?'Enjoy a relaxed photography walk and leave the afternoon open.':'Suggested leisure time.'}));
 const p=pass(validate({brief:b,offers:rooms,selection:{offerIds:{stay_1_1:'tallinn',stay_2_1:'helsinki'},days,reply:'Here is the proposed route.',rationale:'Time for photography.'}}));
 assert.equal(p.days.find(d=>d.date==='2027-05-15').description,days[2].description);
 const bad=validate({brief:b,offers:rooms,selection:{offerIds:{stay_1_1:'tallinn',stay_2_1:'helsinki'},days:days.map(d=>d.date==='2027-05-15'?{...d,description:'Check out of Tallinn and check into Helsinki today.'}:d),reply:'Proposed route.',rationale:'Sightseeing.'}});fails(bad,'leisure_day_calendar_conflict');
 assert.match(p.days.find(d=>d.date==='2027-05-16').description,/Check out/);
 assert.match(p.days.find(d=>d.date==='2027-05-16').description,/Check in/);
});
test('one paid activity follows its explicit AI day rather than appearing on a default day and again in prose',()=>{
 const b={...brief,destination:'Istanbul, London',startDate:'2027-05-14',endDate:'2027-05-20',budget:5000,categories:['stay','activity'],interests:['Istanbul sightseeing'],pinnedInterests:[],stops:[{city:'Istanbul',checkIn:'2027-05-14'},{city:'London',checkIn:'2027-05-19'}]};
 const pool=[offer('istanbul-room','stay',70,'per_room_night',{sourceSlot:'stay_1_1'}),offer('london-room','stay',90,'per_room_night',{sourceSlot:'stay_2_1'}),offer('paid-cruise','activity',50,'per_person',{sourceSlot:'activity_1',title:'Mega Lufer Dinner Cruise'})];
 const days=Array.from({length:7},(_,n)=>({date:'2027-05-'+String(14+n),description:n===3?'Enjoy your evening dinner cruise.':n===1?'Take a relaxed photography walk.':'Explore at your own pace.',offerIds:n===3?['paid-cruise']:[]}));
 const selection={offerIds:{stay_1_1:'istanbul-room',stay_2_1:'london-room',activity_1:'paid-cruise'},days,reply:'Your trip is ready.',rationale:'A relaxed city break.'};
 const p=pass(validate({brief:b,offers:pool,selection}));assert.equal(p.days.filter(day=>/Mega Lufer Dinner Cruise/.test(day.description)).length,1);assert.match(p.days.find(day=>day.date==='2027-05-17').description,/Mega Lufer/);assert.equal(p.days.find(day=>day.date==='2027-05-15').description,'Take a relaxed photography walk.');assert.match(p.days.find(day=>day.date==='2027-05-19').description,/Check out.*Check in/);
 const duplicate={...selection,days:days.map(day=>day.date==='2027-05-15'?{...day,offerIds:['paid-cruise']}:day)};fails(validate({brief:b,offers:pool,selection:duplicate}),'activity_day_duplicate');
 const outside={...selection,days:days.map(day=>({...day,offerIds:day.date==='2027-05-20'?['paid-cruise']:[]}))};fails(validate({brief:b,offers:pool,selection:outside}),'activity_day_outside_slot');
});
test('intercity flight exposes unpriced airport access rather than a complete trip total',()=>{
 const result=transportCase({reply:'Fly between the cities.',rationale:'The flight links the two stops.'},'Flight Berlin to Hamburg');
 const p=pass(result);assert.equal(p.complete,false);assert.equal(p.withinBudget,null);assert.equal(p.remaining,null);assert.equal(p.lines.filter(l=>l.total===null&&/airport/i.test(l.label)).length,2);assert.equal(p.subtotal,20);
 assert.match(p.reply,/airport/i);
});
test('separately sourced room properties are disclosed without blocking the itinerary',()=>{
 const b={...brief,destination:'Tallinn, Helsinki',adults:3,rooms:2,roomOccupancies:[2,1],categories:['stay'],stops:[{city:'Tallinn',checkIn:'2027-05-13'},{city:'Helsinki',checkIn:'2027-05-15'}]};
 const pool=['stay_1_1','stay_1_2','stay_2_1','stay_2_2'].map((slot,index)=>offer('room'+index,'stay',40,'per_room_night',{title:'Property '+index,sourceSlot:slot}));
 const p=pass(validate({brief:b,offers:pool,selection:{offerIds:Object.fromEntries(pool.map(o=>[o.sourceSlot,o.id])),days:['13','14','15','16'].map(day=>({date:'2027-05-'+day,description:'Explore locally.'})),reply:'Here are your accommodation options.',rationale:'Sourced room rates.'}}));
 assert.equal(p.complete,true);assert.match(p.reply,/Staying together at one property is not verified/);assert.equal(p.changes.length,2);
});
test('saved pre-fix air plan is projected partial idempotently without changing its sourced subtotal',()=>{
 const {projectPlanCoherence}=load('ai-plan-selection');
 const b={...brief,destination:'Berlin, Hamburg',stops:[{city:'Berlin',checkIn:'2027-05-13'},{city:'Hamburg',checkIn:'2027-05-15'}],categories:['transfer']};
 const flight=offer('intercity','transfer',20,'transfer_oneway_party',{title:'Flight Berlin to Hamburg',sourceSlot:'transfer_1'});
 const original={lines:[{sourceSlot:'transfer_1',kind:'transfer',label:'Intercity flight',offer:flight,total:20,locked:false,calculation:'Published estimate'}],complete:true,withinBudget:true,remaining:980,subtotal:20,budget:1000,currency:'EUR',changes:[],reply:'Saved plan.',days:[],optionalUpgrade:null,tripKey:'fixture'};
 const projected=projectPlanCoherence(b,original);assert.equal(projected.complete,false);assert.equal(projected.withinBudget,null);assert.equal(projected.subtotal,20);assert.equal(projected.lines.length,3);assert.equal(original.lines.length,1);assert.deepEqual(JSON.parse(JSON.stringify(projectPlanCoherence(b,projected))),JSON.parse(JSON.stringify(projected)));
});
test('budget-only partial air selection retains fresh sourced IDs without inventing completeness',()=>{
 const {retainAISelectedPlan}=load('ai-plan-selection');
 const previousBrief={...brief,destination:'Berlin, Hamburg',stops:[{city:'Berlin',checkIn:'2027-05-13'},{city:'Hamburg',checkIn:'2027-05-15'}],categories:['transfer']};
 const flight=offer('intercity','transfer',20,'transfer_oneway_party',{title:'Flight Berlin to Hamburg',sourceSlot:'transfer_1'});
 const days=['13','14','15','16'].map(day=>({date:'2027-05-'+day,description:'Explore locally.'}));
 const prior=pass(validate({brief:previousBrief,offers:[flight],selection:{offerIds:{transfer_1:'intercity'},days,reply:'Fly between the cities.',rationale:'Selected flight.'}}));
 const now=Date.parse(flight.observedAt)+1000;
 const retained=retainAISelectedPlan({previousBrief,brief:{...previousBrief,budget:750},previousPlan:prior,offers:[flight],keepOfferIds:['intercity'],reply:'The sourced choices are retained; airport access is still unpriced.',reason:'Preserve the selection.',pricesReadAt:now-100,now,priceLifetime:1200000});
 assert.ok(retained);assert.equal(retained.complete,false);assert.equal(retained.withinBudget,null);assert.equal(retained.lines.length,3);assert.equal(retained.subtotal,20);assert.equal(retained.lines.filter(line=>line.offer).length,1);
});
test('missing intercity airport prices reject an affirmative whole-budget fit claim',()=>{
 fails(transportCase({reply:'The plan fits your budget.',rationale:'Fly between the cities.'},'Flight Berlin to Hamburg'),'partial_budget_claim');
});


test('AI-selected intercity flight activates separately sourced airport journeys and exact arithmetic',()=>{
 const b={...brief,destination:'Berlin, Hamburg',categories:['transfer'],stops:[{city:'Berlin',checkIn:'2027-05-13'},{city:'Hamburg',checkIn:'2027-05-15'}]};
 const flight=offer('air','transfer',20,'transfer_oneway_per_person',{title:'Flight Berlin to Hamburg',sourceSlot:'transfer_1'});
 const grounds=[offer('ground-out','transfer',3,'transfer_oneway_per_person',{sourceSlot:'transfer_1_to_airport'}),offer('ground-in','transfer',5,'transfer_oneway_per_person',{sourceSlot:'transfer_1_from_airport'})];
 const selection={offerIds:{transfer_1:'air',transfer_1_to_airport:'ground-out',transfer_1_from_airport:'ground-in'},days:['13','14','15','16'].map(day=>({date:'2027-05-'+day,description:'Explore locally.'})),reply:'These published estimates fit the budget.',rationale:'Flight and both airport connections are included.'};
 const p=pass(validate({brief:b,offers:[flight,...grounds],selection}));assert.equal(p.complete,true);assert.equal(p.lines.length,3);assert.equal(p.subtotal,56);assert.equal(p.remaining,944);assert.equal(p.lines[1].total,6);assert.equal(p.lines[2].total,10);assert.doesNotMatch(p.reply,/still needs sourcing/);
 const missing={...selection,offerIds:{...selection.offerIds,transfer_1_from_airport:null},reply:'One airport leg is still unpriced.'};const partial=pass(validate({brief:b,offers:[flight,...grounds],selection:missing}));assert.equal(partial.complete,false);assert.equal(partial.subtotal,46);assert.equal(partial.remaining,null);
 fails(validate({brief:b,offers:[flight,...grounds],selection:{...selection,offerIds:{...selection.offerIds,transfer_1_from_airport:'ground-out'}}}),'offer_category_mismatch');
 const mixed=grounds.map(o=>o.id==='ground-in'?{...o,currency:'GBP'}:o);const partialCurrency=pass(validate({brief:b,offers:[flight,...mixed],selection:{...selection,reply:'One airport leg needs comparable pricing.'}}));assert.equal(partialCurrency.complete,false);
 const coach={...flight,title:'Coach Berlin to Hamburg'};const coachPlan=pass(validate({brief:b,offers:[coach,...grounds],selection:{...selection,offerIds:{transfer_1:'air',transfer_1_to_airport:null,transfer_1_from_airport:null}}}));assert.equal(coachPlan.complete,true);assert.equal(coachPlan.lines.length,1);assert.equal(coachPlan.subtotal,40);
 fails(validate({brief:b,offers:[coach,...grounds],selection}),'unexpected_component');
 const slots=load('trip-source-slots').sourceCandidateSlots(b);assert.equal(slots.length,3);assert.equal(slots[1].destination,'Berlin');assert.equal(slots[2].destination,'Hamburg');assert.equal(slots[1].startDate,'2027-05-15');assert.equal(slots[1].requiresFlightSlot,'transfer_1');
});
test('prospective research criteria are not evidence of current budget fit',()=>{
 const {unsupportedBudgetFit:claim}=load('ai-plan-selection');
 for(const text of ["I'll research options within your budget.",'I’ll check the options under your budget.','We will build an itinerary within your budget.','I’m researching options within your budget.'])assert.equal(claim(text),false,text);
 for(const text of ["I'll research options, but the current plan fits your budget.","I’ll check the itinerary; the selected trip is within your budget.",'We will build options and your current total stays under budget.','The itinerary fits your budget.'])assert.equal(claim(text),true,text);
});
test('research introduction never exempts an independent current product-fit assertion',()=>{
 const {unsupportedBudgetFit:claim}=load('ai-plan-selection');
 for(const text of ["I'm building choices, our hotel fits your budget.","I'll research options, the flight is within budget.","I'm checking options and our package falls under budget."])assert.equal(claim(text),true,text);
 for(const text of ["I'll research hotels within your budget.","I'm building options under budget."])assert.equal(claim(text),false,text);
});

test('captured R5 comparison cannot call a smaller sourced trip total above the traveler cap',()=>{
 const captured="This selection comes to {{trip_total}}, which is above your {{budget}} cap, so it doesn't fit as it stands.";
 const actualOffers=offers.map(o=>o.id==='f'?{...o,amount:633.95}:o),actualBrief={...brief,budget:5500};
 const baseline=pass(run(choice(),{offers:actualOffers,brief:actualBrief}));assert.equal(baseline.subtotal,1557.9);assert.equal(baseline.withinBudget,true);
 const rejected=run(choice({reply:captured}),{offers:actualOffers,brief:actualBrief});fails(rejected,'budget_comparison_mismatch');
 const issue=rejected.issues.find(issue=>issue.code==='budget_comparison_mismatch');assert.match(issue.message,/1557\.90/);assert.match(issue.message,/5500\.00/);assert.match(issue.message,/below/);
});

test('budget comparison validation binds operand direction and local negation to tool cents',()=>{
 const valid=['The published estimate {{trip_total}} is below {{budget}}.','At {{trip_total}}, the trip fits within {{budget}}.','{{trip_total}} does not exceed {{budget}}.','Your {{budget}} cap is above the {{trip_total}} estimate.'];
 for(const reply of valid){const plan=pass(run(choice({reply})));assert.equal(plan.reply,reply);assert.equal(plan.subtotal,530);}
 for(const reply of ['{{trip_total}} exceeds {{budget}}.','{{trip_total}} is higher than {{budget}}.','Your {{budget}} cap is lower than {{trip_total}}.','{{trip_total}} is not below {{budget}}.'])fails(run(choice({reply})),'budget_comparison_mismatch');
 fails(run(choice({rationale:'{{trip_total}} is above {{budget}}.'})),'budget_comparison_mismatch');
});

test('stretch permission allows a real over-budget choice but never a reversed budget comparison',()=>{
 const patch={brief:{...brief,budget:475},allowOverBudget:true};
 for(const reply of ['{{trip_total}} is above {{budget}}.','{{trip_total}} is not under {{budget}}.','Your {{budget}} cap is below the {{trip_total}} estimate.'])assert.equal(pass(run(choice({reply}),patch)).withinBudget,false);
 for(const reply of ['{{trip_total}} is under {{budget}}.','{{trip_total}} fits within {{budget}}.','{{trip_total}} does not exceed {{budget}}.'])fails(run(choice({reply}),patch),'budget_comparison_mismatch');
});

test('equal cents permit equality or inclusive budget comparisons without invented spare room',()=>{
 const patch={brief:{...brief,budget:530}};
 for(const reply of ['{{trip_total}} equals {{budget}}.','{{trip_total}} is within {{budget}}.','{{trip_total}} is no more than {{budget}}.'])assert.equal(pass(run(choice({reply}),patch)).remaining,0);
 for(const reply of ['{{trip_total}} is below {{budget}}.','{{trip_total}} is above {{budget}}.'])fails(run(choice({reply}),patch),'budget_comparison_mismatch');
});

test('an unpriced trip total cannot make a numeric cap comparison, while hypothetical questions remain conversation',()=>{
 const partial={offers:offers.map(o=>o.id==='f'?{...o,amount:null}:o)};
 fails(run(choice({reply:'{{trip_total}} is above {{budget}}.'}),partial),'budget_comparison_mismatch');
 for(const reply of ['If {{trip_total}} were above {{budget}}, we would need another option.','Is {{trip_total}} above {{budget}}?','Above all, keep the food tour; compare {{trip_total}} with {{budget}}.'])pass(run(choice({reply})));
});


test('AI-kept canonical product correction reuses evidence but never repoints an existing protected product',()=>{
 const {retainAISelectedPlan:retain,retainedProtectedLabelCorrection:correction}=load('ai-plan-selection');
 const now=Date.parse('2026-11-06T12:01:00Z'),previousBrief={...brief,pinnedInterests:['Old Toun food tour']};
 const prior=pass(validate({brief:previousBrief,offers,selection:choice()}));
 const next={...previousBrief,budget:750,pinnedInterests:['Old Town food tour']};
 const input={previousBrief,brief:next,previousPlan:prior,offers,keepOfferIds:['f','h','t','a'],reply:'Keep your same tour.',reason:'Use the canonical product wording.',pricesReadAt:now-60000,now,priceLifetime:120000};
 assert.ok(retain(input));assert.equal(retain(input).lines.find(l=>l.kind==='activity').offer.id,'a');
 for(const patch of [{keepOfferIds:['a']},{brief:{...next,pinnedInterests:['museum pass']}},{brief:{...next,adults:3}},{brief:{...next,destination:'Riga'}},{brief:{...next,startDate:'2027-05-12'}},{pricesReadAt:now-120001},{brief:{...next,budget:500}}])assert.equal(retain({...input,...patch}),null,JSON.stringify(patch));
 for(const label of ['no Old Town food tour','Old Town food tour no food','vegan Old Town food tour','Old Town food tour UK','Old Town food tour 4'])assert.equal(correction(previousBrief,{...next,pinnedInterests:[label]},prior,input.keepOfferIds),false,'Negation or an unsupported qualifier is not positive product coverage');
 assert.equal(correction({...previousBrief,pinnedInterests:['food tour']},next,prior,input.keepOfferIds),false,'Already bound labels cannot be reassigned');
 assert.equal(correction(previousBrief,{...next,pinnedInterests:['Market food tour']},prior,input.keepOfferIds),false,'A newly named product is not the selected activity');
});
