import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
const exports={};vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/lib/travel-conversation-adviser.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,module:{exports},performance,JSON,RegExp});
const {adviseTravelTurn}=exports;
const brief={origin:'London',destination:'Lisbon, Madrid',startDate:'2027-05-11',endDate:'2027-05-20',adults:3,children:0,rooms:2,budget:5250,currency:'EUR',interests:['food tour'],pinnedInterests:['Alfama tour'],preferences:['vegetarian food']};
const base={latestTravelerText:'We enjoy street photography and relaxed mornings.',acceptedBrief:brief,turnId:'test-turn',revision:7,signal:new AbortController().signal};
const fixture=(reply,speechAct='statement')=>({kind:'advice',reply,speechAct});
for(const [label,value,expected]of [
 ['safe contextual advice',fixture('A relaxed morning leaves room for spontaneous discoveries.'),'advice'],
 ['safe relevant question',fixture('Do you prefer browsing local markets or wandering with your camera?','question'),'advice'],
 ['unsafe budget confirmation',fixture('I’ve applied your budget of €5250.'),'wait_for_planner'],
 ['unsafe implied saved preference',fixture('Your vegetarian preference is saved.'),'wait_for_planner'],
 ['unsafe supplier promise',fixture('I’ll contact the hotel to secure that room.'),'wait_for_planner'],
 ['unsafe new availability',fixture('The hotel is available for your dates.'),'wait_for_planner'],
])test(label,async()=>{let calls=0,options;const before=JSON.stringify(brief);const r=await adviseTravelTurn({...base,runModel:async(_m,_s,o)=>{calls++;options=o;return{content:JSON.stringify(value),provider:'offline-fixture'};}});assert.equal(r.kind,expected);assert.equal(calls,1);assert.equal(options.maxTokens,1600);assert.equal(options.taskPurpose,'foreground');assert.equal(options.model,undefined);assert.equal(options.provider,undefined);assert.equal(JSON.stringify(brief),before);});
test('running claims need an exact active worker receipt; quiet and no-search are preserved',async()=>{
 let calls=0;const runModel=async()=>{calls++;return {content:JSON.stringify(fixture('The team is checking suitable options.')),provider:'offline-fixture'};};
 for(const receipt of [undefined,{turnId:'other',revision:7,status:'running'},{turnId:'test-turn',revision:6,status:'running'}])assert.equal((await adviseTravelTurn({...base,workerReceipt:receipt,runModel})).kind,'wait_for_planner');
 const workerReceipt={turnId:'test-turn',revision:7,status:'running'};assert.equal((await adviseTravelTurn({...base,workerReceipt,runModel})).kind,'advice');
 assert.equal((await adviseTravelTurn({...base,workerReceipt,latestTravelerText:'Do not search yet.',runModel})).kind,'wait_for_planner');
 const before=calls;assert.equal((await adviseTravelTurn({...base,controls:{quiet:true},runModel})).reason,'quiet');assert.equal(calls,before);
});
test('strict output rejects dates, spelled counts, mutations and duplicated questions',async()=>{
 for(const value of [fixture('We can travel on Tuesday.'),fixture('The stay is three nights.'),{...fixture('That sounds lovely.'),briefPatch:{budget:1}},fixture('Do you like markets? Or museums?','question'),fixture('Do you enjoy markets?','statement'),{kind:'wait_for_planner',reply:'Ignored'}]){
  assert.equal((await adviseTravelTurn({...base,runModel:async()=>({content:JSON.stringify(value),provider:'offline-fixture'})})).kind,'wait_for_planner');
 }
});
test('cancellation propagates and unavailable model never triggers another inference',async()=>{
 let calls=0;const r=await adviseTravelTurn({...base,runModel:async()=>{calls++;throw Error('offline failure');}});assert.equal(r.reason,'unavailable');assert.equal(calls,1);
 const controller=new AbortController();await assert.rejects(adviseTravelTurn({...base,signal:controller.signal,runModel:async()=>{controller.abort();throw Error('cancelled');}}),e=>e.name==='AbortError');
});

test('no-search preserves ordinary consultation and modal may is not treated as a date',async()=>{
 const value=fixture('You may enjoy wandering local markets. Do quieter mornings appeal to you?','question');
 for(const extra of [{latestTravelerText:'Do not search yet; let us discuss preferences first.'},{controls:{researchAllowed:false}}]){
  const result=await adviseTravelTurn({...base,...extra,runModel:async()=>({content:JSON.stringify(value),provider:'offline-fixture'})});assert.equal(result.kind,'advice');assert.equal(result.reply,value.reply);
 }
 let calls=0;const quiet=await adviseTravelTurn({...base,latestTravelerText:'Please stop asking questions.',runModel:async()=>{calls++;throw Error('Should not call');}});assert.equal(quiet.reason,'quiet');assert.equal(calls,0);
});
test('implied make-sure and arrangement supplier promises fail closed',async()=>{
 for(const reply of ['I’ll make sure the hotel accommodates you.','We can arrange that room for you.','I will ensure the operator keeps your booking.']){
  assert.equal((await adviseTravelTurn({...base,runModel:async()=>({content:JSON.stringify(fixture(reply)),provider:'offline-fixture'})})).kind,'wait_for_planner');
 }
});

test('unsupported nonnumeric feasibility and product selections are not lightweight advice',async()=>{
 for(const reply of ['That budget works perfectly.','Your itinerary fits comfortably within your budget.','The hotel can accommodate your needs.','Your food tour is included.','I recommend the Grand Example Hotel.'])assert.equal((await adviseTravelTurn({...base,runModel:async()=>({content:JSON.stringify(fixture(reply)),provider:'offline-fixture'})})).kind,'wait_for_planner');
 for(const reply of ['We can explore at a relaxed pace.','May I ask what you most enjoy about travel?'])assert.equal((await adviseTravelTurn({...base,runModel:async()=>({content:JSON.stringify(fixture(reply,reply.endsWith('?')?'question':'statement')),provider:'offline-fixture'})})).kind,'advice');
});
