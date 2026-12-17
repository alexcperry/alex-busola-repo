import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

// Hermetic integration test: the actual four-role team runs against an
// in-memory offer pool and, when driven through plannerTurn, feeds its
// combined coordinator notes to the existing recommendation path.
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
 vm.runInNewContext(code,{module:{exports},exports,require:load,URL,URLSearchParams,Intl,Date,JSON,Math,Number,Set,Map,RegExp,Error,performance,structuredClone,AbortController,AbortSignal,setTimeout,clearTimeout,setImmediate,clearImmediate,queueMicrotask,DOMException,process,Buffer,console},{filename:short+'.ts'});
 return exports;
}
const {runSpecialistTeam}=load('./travel-specialist-team');
const {plannerTurn}=load('./trip-planner-session');
const {toPlannerOffers}=load('./trip-planner-sources');

const signal=()=>new AbortController().signal;
const brief={origin:'Helsinki',destination:'Seville',startDate:'2027-06-09',endDate:'2027-06-12',adults:2,children:0,rooms:1,budget:1300,currency:'EUR',interests:['food tour'],pinnedInterests:[],preferences:['vegetarian food','quiet room']};

function option(component,title,unitPrice,basis,tags=[]){
 const url='https://supplier.example.org/'+title.toLowerCase().replace(/[^a-z]+/g,'-'),observedAt=new Date().toISOString();
 return {component,title,url,observedAt,sourceHost:'supplier.example.org',
  unitPrice,currency:'EUR',basis,quantity:null,estimatedTotal:null,match:'advertised',assumptions:['Published price; dates, final availability and taxes are unverified.'],
  evidenceText:title+' published source rate.',fromPrice:true,tags,
  semanticProof:{contract:'public-source-semantics-v1',sourceUrl:url,productUrl:url,observedAt,priceRole:'base_product',basis,
   productQuote:title,priceQuote:'EUR '+unitPrice,unitQuote:basis,applicabilityQuote:'Offline fixture adult product.',readerProvider:'offline-injected-source-reader'}};
}
function fixtureReport(){return {components:{
 flight:[option('flight','Helsinki to Seville return fare',225,'roundtrip_per_person')],
 stay:[option('stay','Seville quiet courtyard room',170,'per_room_night'),option('stay','Seville simpler quiet room',110,'per_room_night')],
 transfer:[option('transfer','Seville airport public transport',3,'transfer_oneway_per_person')],
 activity:[option('activity','Seville vegetarian food tour',80,'per_person',['food tour','vegetarian'])],
},traces:[],elapsedMs:0,cached:false};}

function fixtureOffers(){return toPlannerOffers(fixtureReport());}

// Build a runModel seam driven by a map keyed by role.
function roleModel(perRole,calls=[],hooks={}){
 return async(messages,cancel,options)=>{
  calls.push({messages,options});
  if(hooks.beforeResolve)await hooks.beforeResolve(messages,options);
  const system=messages.find(m=>m.role==='system')?.content??'';
  const match=/the\s+(Flights|Stays|Transfers|Experiences)\s+specialist/.exec(system);
  const role={Flights:'flight',Stays:'stay',Transfers:'transfer',Experiences:'activity'}[match?.[1]];
  if(!role)throw new Error('specialist system prompt role not detected: '+system.slice(0,120));
  const value=perRole[role];
  if(value instanceof Error)throw value;
  if(typeof value==='function')return value(messages,cancel,options);
  return {content:JSON.stringify(value),provider:'offline-specialist-model'};
 };
}

function defaultRoleOutput(role,ids){
 return {offerIds:[ids[role][0]],rationale:`Best ${role} evidence for this trip.`,cautions:[],crossRoleRequirements:role==='flight'?['Arrival transfer must match the outbound landing day.']:[]};
}

function idsByRole(offers){
 const map={flight:[],stay:[],transfer:[],activity:[]};
 for(const offer of offers)map[offer.kind].push(offer.id);
 return map;
}

test('specialist output budget leaves room for valid JSON after provider reasoning tokens',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers),calls=[];
 const outputs=Object.fromEntries(Object.keys(ids).map(role=>[role,async(_messages,_signal,options)=>{
  calls.push(options);
  // Reproduce the observed provider: 472 reasoning tokens exhausted a 500
  // total-token request, leaving a truncated JSON body rather than a finding.
  const value=JSON.stringify(defaultRoleOutput(role,ids));
  const enough=options.maxTokens-472>=Math.ceil(value.length/3);
  return {content:enough?value:value.slice(0,28),provider:'offline-reasoning-budget'};
 }]));
 const runModel=roleModel(outputs);
 const insufficient=await runSpecialistTeam({jobId:'old-budget',brief,offers,sourcedOptions:[],signal:signal(),runModel,maxOutputTokens:500});
 assert.ok(insufficient.findings.every(f=>f.status==='failed'));
 calls.length=0;
 const result=await runSpecialistTeam({jobId:'default-budget',brief,offers,sourcedOptions:[],signal:signal(),runModel});
 assert.ok(result.findings.every(f=>f.status==='complete'),JSON.stringify(result.findings));
 assert.equal(calls.length,4);
 assert.ok(calls.every(o=>o.reasoningEffort==='low'&&o.model===undefined&&o.provider===undefined));
});

test('specialists run with bounded parallelism and later roles see peer findings',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers),updates=[];
 let active=0,peakActive=0;const started=new Set();
 const gate={resolve:null};const barrier=new Promise(resolve=>{gate.resolve=resolve;});
 const runModel=roleModel({
  flight:defaultRoleOutput('flight',ids),
  stay:defaultRoleOutput('stay',ids),
  transfer:defaultRoleOutput('transfer',ids),
  activity:defaultRoleOutput('activity',ids),
 },[],{async beforeResolve(messages){
  active++;peakActive=Math.max(peakActive,active);
  const match=/the\s+(Flights|Stays|Transfers|Experiences)\s+specialist/.exec(messages.find(m=>m.role==='system').content);
  started.add(match[1]);
  if(started.size>=2)gate.resolve();
  await barrier;
  active--;
 }});
 const result=await runSpecialistTeam({jobId:'req-parallel',brief,offers,sourcedOptions:[],signal:signal(),runModel,onUpdate:update=>updates.push(update)});
 assert.equal(peakActive,2,'Two background model calls may overlap; foreground keeps capacity.');
 assert.equal(result.findings.length,4);
 assert.ok(result.findings.every(f=>f.status==='complete'),JSON.stringify(result.findings));
 assert.ok(result.coordinatorNotes.length===4);
 assert.ok(result.coordinatorNotes.some(note=>/Flights specialist/.test(note)));
 // Each update is monotonic and job-scoped.
 const sequences=updates.map(u=>u.sequence);
 assert.deepEqual(sequences,[...sequences].sort((a,b)=>a-b));
 assert.equal(new Set(sequences).size,sequences.length);
 assert.ok(updates.every(u=>u.jobId==='req-parallel'));
 // Stages end with coordinating then complete.
 assert.equal(updates.at(-1).stage,'coordinating');
 assert.ok(!updates.some(u=>u.stage==='complete'));
});

test('an offer ID the role did not receive is rejected; the role fails without poisoning peers',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers),updates=[];
 const runModel=roleModel({
  flight:{offerIds:['not-a-real-id'],rationale:'Pretending to choose.',cautions:[],crossRoleRequirements:[]},
  stay:defaultRoleOutput('stay',ids),
  transfer:defaultRoleOutput('transfer',ids),
  activity:defaultRoleOutput('activity',ids),
 });
 const result=await runSpecialistTeam({jobId:'req-reject',brief,offers,sourcedOptions:[],signal:signal(),runModel,onUpdate:update=>updates.push(update)});
 const flight=result.findings.find(f=>f.specialist==='flight');
 assert.equal(flight.status,'failed');
 assert.equal(flight.offerIds.length,0);
 assert.ok(flight.cautions.length>0);
 assert.ok(result.findings.filter(f=>f.specialist!=='flight').every(f=>f.status==='complete'));
 // No specialist leaks a provider identifier that contains a secret token.
 assert.ok(result.findings.every(f=>!f.provider||!/bearer|token|secret|api/i.test(f.provider)));
});

test('a partial model failure for one role does not stop its peers; others complete',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers);
 const runModel=roleModel({
  flight:new Error('simulated upstream model failure'),
  stay:defaultRoleOutput('stay',ids),
  transfer:defaultRoleOutput('transfer',ids),
  activity:defaultRoleOutput('activity',ids),
 });
 const result=await runSpecialistTeam({jobId:'req-partial',brief,offers,sourcedOptions:[],signal:signal(),runModel});
 const byRole=Object.fromEntries(result.findings.map(f=>[f.specialist,f]));
 assert.equal(byRole.flight.status,'failed');
 assert.ok(/simulated upstream model failure/.test(byRole.flight.summary));
 assert.equal(byRole.stay.status,'complete');
 assert.equal(byRole.transfer.status,'complete');
 assert.equal(byRole.activity.status,'complete');
 // Coordinator notes still include an explicit unavailable line for flight.
 assert.ok(result.coordinatorNotes.some(note=>/Flights specialist \(team\) unavailable/.test(note)));
});

test('a role whose source lane returned no priced evidence fails explicitly without a model call',async()=>{
 const offers=fixtureOffers().filter(o=>o.kind!=='transfer');
 const ids=idsByRole(offers);
 const calls=[];
 const runModel=roleModel({
  flight:defaultRoleOutput('flight',ids),
  stay:defaultRoleOutput('stay',ids),
  activity:defaultRoleOutput('activity',ids),
 },calls);
 const result=await runSpecialistTeam({jobId:'req-nosource',brief,offers,sourcedOptions:[],signal:signal(),runModel});
 const transfer=result.findings.find(f=>f.specialist==='transfer');
 assert.equal(transfer.status,'failed');
 assert.match(transfer.cautions.join(' '),/explicitly unavailable/);
 assert.equal(calls.filter(call=>/the\s+Transfers\s+specialist/.test(call.messages[0].content)).length,0);
});

test('aborted signal cancels mid-run and surfaces the abort to the caller',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers);
 const controller=new AbortController();
 const runModel=async(messages,cancel)=>{
  controller.abort();
  cancel.throwIfAborted();
  return {content:JSON.stringify(defaultRoleOutput('flight',ids)),provider:'offline-specialist-model'};
 };
 await assert.rejects(runSpecialistTeam({jobId:'req-abort',brief,offers,sourcedOptions:[],signal:controller.signal,runModel}));
});

test('no offers at all means no model calls and no updates — the team is skipped',async()=>{
 const calls=[],updates=[];
 const runModel=async(messages,_cancel,options)=>{calls.push({messages,options});return {content:'{}'};};
 const result=await runSpecialistTeam({jobId:'req-empty',brief,offers:[],sourcedOptions:[],signal:signal(),runModel,onUpdate:update=>updates.push(update)});
 assert.equal(result.findings.length,0);
 assert.equal(result.coordinatorNotes.length,0);
 assert.equal(calls.length,0);
 assert.equal(updates.length,0);
});

test('the coordinator receives combined specialist findings as additional notes on the plan call',async()=>{
 const provider='offline-integration-injected-model';
 const report=fixtureReport();const readSources=async()=>report;
 const offers=toPlannerOffers(report),ids=idsByRole(offers);
 // Minimal legacy intake decision: set the whole brief, choose search.
 const intakeDecision={action:'search',briefPatch:brief,evidence:{
  origin:'from Helsinki',destination:'to Seville',startDate:'June 9 to June 12, 2027',endDate:'June 9 to June 12, 2027',
  adults:'Two adults',children:'Two adults',rooms:'one room',budget:'€1300',currency:'€1300',
  interests:'want a food tour',preferences:'eat vegetarian food, prefer quiet rooms',
 },budgetChange:null,notes:['Vegetarian food','Quiet room'],reply:'I will compare the whole trip around your priorities.',reason:'Lock the trip essentials and search.',keepOfferIds:[]};
 const stayId=offers.find(o=>o.title==='Seville quiet courtyard room').id;
 const recommendation={
  offerIds:{flight:offers.find(o=>o.kind==='flight').id,stay:stayId,transfer:offers.find(o=>o.kind==='transfer').id,activity:offers.find(o=>o.kind==='activity').id},
  days:[
   {date:'2027-06-09',description:'Arrive, settle in.',offerIds:[offers.find(o=>o.kind==='flight').id,stayId]},
   {date:'2027-06-10',description:'Vegetarian food tour.',offerIds:[offers.find(o=>o.kind==='activity').id]},
   {date:'2027-06-11',description:'Explore at an easy pace.'},
   {date:'2027-06-12',description:'Return home.',offerIds:[offers.find(o=>o.kind==='flight').id]},
  ],
  rationale:'Quiet base, requested food experience, within the cap.',
  reply:'Your quieter courtyard and vegetarian tour fit the plan. The estimate is {{trip_total}}, leaving {{remaining}}.'
 };
 const queue=[intakeDecision,recommendation];
 const runModel=async(messages,_cancel,options)=>{
  const system=messages.find(m=>m.role==='system')?.content??'';
  // Specialist team requests carry the role prompt; route them to role-specific
  // fixtures and leave the intake/recommend queue for the rest of the flow.
  const roleMatch=/the\s+(Flights|Stays|Transfers|Experiences)\s+specialist/.exec(system);
  if(roleMatch){
   const role={Flights:'flight',Stays:'stay',Transfers:'transfer',Experiences:'activity'}[roleMatch[1]];
   const output=defaultRoleOutput(role,ids);
   return {content:JSON.stringify(output),provider:'offline-specialist-model'};
  }
  const value=queue.shift();
  if(!value)throw new Error('Unexpected extra inference request');
  if(value instanceof Error)throw value;
  return {content:typeof value==='string'?value:JSON.stringify(value),provider};
 };
 const teamUpdates=[];
 process.env.BUSOLA_SPECIALIST_TEAM='1';
 let planResult;
 try{
  planResult=await plannerTurn({
   userTexts:['We would like to travel from Helsinki to Seville. We eat vegetarian food, prefer quiet rooms and definitely want a food tour.','Two adults, one room, June 9 to June 12, 2027, with €1300 for the whole trip including flights, hotel, airport travel and a food tour.'],
   messages:[{role:'user',content:'We would like to travel from Helsinki to Seville. We eat vegetarian food, prefer quiet rooms and definitely want a food tour.'},{role:'user',content:'Two adults, one room, June 9 to June 12, 2027, with €1300 for the whole trip including flights, hotel, airport travel and a food tour.'}],
   priorToken:null,requestId:'req-coordinator',signal:signal(),savedState:null,runModel,readSources,onTeamUpdate:update=>teamUpdates.push(update),
  });
 } finally {
  delete process.env.BUSOLA_SPECIALIST_TEAM;
 }
 // The coordinator call must have observed the combined specialist notes.
 assert.ok(teamUpdates.length>0,'onTeamUpdate must receive at least one monotonic update when the team runs.');
 assert.equal(teamUpdates[0].jobId,'req-coordinator');
 assert.ok(teamUpdates.some(u=>u.stage==='coordinating'));
 assert.ok(teamUpdates.at(-1).stage==='coordinating');
 // The planner still returned a validated priced plan.
 assert.equal(planResult.response.planner.plan.decisionSource,'ai');
 assert.equal(planResult.response.planner.plan.selectedOfferIds.stay,stayId);
 // A compatible route restart carries the checkpointed assessment. It must
 // show the real completed roles immediately without another source/team call.
 const cachedUpdates=[];let coordinatorCalls=0;
 const saved={...planResult.state,view:{...planResult.state.view,plan:null},previousPlan:null,
  delegatedDecision:{...intakeDecision,brief:planResult.state.view.brief,provider,modelCallMs:0}};
 const cached=await plannerTurn({userTexts:['Build the trip'],messages:[{role:'user',content:'Build the trip'}],
  priorToken:null,requestId:'req-cached',signal:signal(),savedState:saved,resumeResearch:true,
  readSources:async()=>{throw Error('Cached evidence must not search again');},
  runSpecialistTeam:async()=>{throw Error('Cached specialist assessment must not rerun');},
  runModel:async(messages)=>{coordinatorCalls++;assert.match(messages[1].content,/Previous specialist comparisons/);return {content:JSON.stringify(recommendation),provider};},
  onTeamUpdate:update=>cachedUpdates.push(update)});
 assert.equal(coordinatorCalls,1);
 assert.equal(cachedUpdates.length,1);
 assert.equal(cachedUpdates[0].stage,'coordinating');
 assert.ok(cachedUpdates[0].specialists.every(f=>f.status==='complete'&&/Reusing/.test(f.summary)));
 assert.equal(cachedUpdates[0].sourcedOptions.length,planResult.response.planner.sourcedOptions.length);
 assert.equal(cached.response.planner.plan.decisionSource,'ai');
});


test('later specialists receive completed peer requirements',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers),calls=[];
 await runSpecialistTeam({jobId:'peer-board',brief,offers,sourcedOptions:[],signal:signal(),runModel:roleModel(Object.fromEntries(Object.keys(ids).map(k=>[k,defaultRoleOutput(k,ids)])),calls)});
 const payloads=calls.map(c=>JSON.parse(c.messages.find(m=>m.content.startsWith('DATA\n')).content.slice(5)));
 assert.ok(payloads.some(p=>p.peerFindings.length>0),'At least one role must actually consume another completed role finding.');
});
test('a slow role times out without blocking peers or declaring final completion',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers),updates=[];
 const runModel=roleModel({...Object.fromEntries(Object.keys(ids).map(k=>[k,defaultRoleOutput(k,ids)])),flight:async()=>{await new Promise(r=>setTimeout(r,80));return {content:JSON.stringify(defaultRoleOutput('flight',ids)),provider:'offline'};}});
 const result=await runSpecialistTeam({jobId:'timeout',brief,offers,sourcedOptions:[],signal:signal(),runModel,roleTimeoutMs:5,onUpdate:u=>updates.push(u)});
 assert.equal(result.findings.find(f=>f.specialist==='flight').status,'failed');
 assert.ok(result.findings.filter(f=>f.specialist!=='flight').every(f=>f.status==='complete'));
 assert.ok(!updates.some(u=>u.stage==='complete'));
});
test('missing required cross-role arrays are rejected',async()=>{
 const offers=fixtureOffers(),ids=idsByRole(offers);
 const result=await runSpecialistTeam({jobId:'invalid-shape',brief,offers,sourcedOptions:[],signal:signal(),runModel:roleModel({...Object.fromEntries(Object.keys(ids).map(k=>[k,defaultRoleOutput(k,ids)])),flight:{offerIds:[ids.flight[0]],rationale:'No arrays'}})});
 assert.equal(result.findings.find(f=>f.specialist==='flight').status,'failed');
});
