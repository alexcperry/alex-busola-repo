import {test as nodeTest} from 'node:test';
const test=(name,fn)=>nodeTest(name,{timeout:2000},fn);
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const transpile=file=>ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const engagement={};vm.runInNewContext(transpile('../src/lib/travel-advisor-engagement.ts'),{exports:engagement,JSON});
const composeCode=transpile('../src/lib/travel-advisor-checkin.ts'),routeCode=transpile('../src/app/api/advisor/route.ts');
const brief=()=>({origin:'London',destination:'Lisbon',startDate:'2027-05-11',endDate:'2027-05-16',adults:3,children:0,rooms:2,budget:5250,currency:'EUR',interests:['Alfama food tour'],pinnedInterests:['Alfama food tour'],preferences:[]});
const team=()=>({jobId:'job',sequence:4,at:Date.now(),stage:'researching',brief:brief(),specialists:[{specialist:'activity',status:'complete',summary:'Alfama food tour with18tastings',offerIds:['alfama'],cautions:['Published price; verify dates with supplier'],elapsedMs:100}],sourcedOptions:[]});
const composeInput=()=>({brief:brief(),team:team(),messages:[{role:'user',content:'We enjoy food and easy mornings'},{role:'assistant',content:'I will keep it relaxed.'}],profileNotes:[],signal:new AbortController().signal});
function composer(){const calendar={};vm.runInNewContext(transpile('../src/lib/travel-calendar.ts'),{exports:calendar,JSON,Date,Set,console});const exports={};vm.runInNewContext(composeCode,{exports,JSON,Error,Set,Date,require:n=>{assert.equal(n,'./travel-calendar');return calendar;}});return exports.composeTeamCheckIn;}
function fixture(){
 const rows=new Map([['advisor-research-lease:general',{id:'job'}]]),saved=[],append=[],composeCalls=[];
 let head='head',generation='gen',active=false,history,latestTeam=team(),lastAssistant='I am keeping the Alfama tour.',compose=async()=> 'Would you enjoy a little free time around Alfama?';
 const state={token:'head',key:'source',view:{brief:brief(),plan:null},offers:[{id:'alfama'}],delegatedDecision:{action:'search'}};
 const context={resume:()=>head?{conversationToken:head,messages:history??[{role:'user',content:'Plan our trip'},{role:'assistant',content:lastAssistant}]}:null,hasActiveTurn:()=>active,captureGeneration:()=>generation,appendFinding:i=>{append.push(i);if(i.expectedToken!==head||i.generation!==generation||active)return null;head='checkin';return head;}};
 const store={getConversation:id=>rows.get(id)??null,saveConversation:(id,value)=>rows.set(id,value),getProfile:()=>({clientProfile:{}})};
 const deps={'@/lib/sandbox-request-context.mjs':{withSandboxRequest:(_id,fn)=>fn()},'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},'@/lib/sandbox-guard.mjs':{sandboxEnabled:()=>true,allowedOrigin:()=>true},'@/lib/traveler-session':{withTravelerSession:(_r,fn)=>fn()},'@/lib/trip-conversation':{conversationForTrip:()=>context},'@/lib/store':{store},'@/lib/trip-planner-session':{loadPlannerState:()=>state,savePlannerState:(...args)=>saved.push(args)},'@/lib/travel-team-state':{currentTeam:()=>latestTeam,compatibleResearch:(a,b)=>JSON.stringify(a)===JSON.stringify(b)},'@/lib/travel-advisor-engagement':engagement,'@/lib/travel-advisor-checkin':{composeTeamCheckIn:async input=>{composeCalls.push(input);return compose(input);}},'@/lib/intent':{parseIntentFromMessages:()=>({})},'@/lib/client-profile-repository.mjs':{activeClientProfileNotes:()=>[]}};
 const exports={};vm.runInNewContext(routeCode,{exports,require:n=>{assert.ok(deps[n],n);return deps[n];},importModuleDynamically:async(specifier)=>{assert.equal(specifier,'@/lib/client-profile-repository.mjs');return import('data:text/javascript,export function activeClientProfileNotes(){return []}');},Response,AbortSignal,Date,JSON,performance,crypto:globalThis.crypto,process:{env:{BUSOLA_SPECIALIST_TEAM:'1'}}});
 const request=(token='head')=>new Request('https://busola.invalid/api/advisor',{method:'POST',body:JSON.stringify({conversationToken:token,jobId:'job'})});
 return {rows,saved,append,composeCalls,POST:exports.POST,request,setHead:v=>head=v,setMessages:v=>history=v,setGeneration:v=>generation=v,setActive:v=>active=v,setQuestion:v=>lastAssistant=v,setCompose:f=>compose=f,setTeam:v=>latestTeam=v};
}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};

test('model can choose wait without publishing fake filler',async()=>{
 const compose=composer(),reports=[],input=composeInput();input.runModel=async()=>({content:JSON.stringify({action:'wait',text:'',offerIds:[]}),provider:'test',reportQuality:async(...r)=>reports.push(r)});
 assert.equal(await compose(input),null);assert.equal(reports[0][0],true);
});
test('delegation can invite a relevant consultation before any specialist finding',async()=>{
 const compose=composer(),input=composeInput();let calls=0;input.team.specialists[0].status='reasoning';input.team.specialists[0].offerIds=[];input.runModel=async()=>{calls++;return {provider:'test',content:JSON.stringify({action:'say',text:'Would you prefer a relaxed pace or a fuller day?',offerIds:[]})};};assert.match(await compose(input),/relaxed pace/);assert.equal(calls,1);
});
test('grounded useful advisor utterance is accepted and reports quality',async()=>{
 const compose=composer(),input=composeInput(),reports=[];input.runModel=async()=>({content:JSON.stringify({action:'say',text:'Would an unhurried afternoon around Alfama suit you?',offerIds:['alfama']}),provider:'test',reportQuality:async(...v)=>reports.push(v)});assert.equal(await compose(input),'Would an unhurried afternoon around Alfama suit you?');assert.equal(reports[0][0],true);
});
for(const [name,text,offerIds]of[
 ['fabricated evidence','I found a useful tour.',['invented']],
 ['literal currency price','This tour costs EUR20.',['alfama']],
 ['booking confirmation','Your tour is confirmed.',['alfama']],
 ['invented plain price','The price is 100 per person.',['alfama']],
 ['invented written price','It costs fifty per person.',['alfama']],
 ['availability claim','This tour is available for your dates.',['alfama']],
 ['unsourced duration','The drive is only 20 minutes.',['alfama']],
 ['two questions','Do you like food? Do you like wine?',['alfama']],
 ['ID-only feature claim','The hotel is quiet and central.',['alfama']],
])test(`check-in rejects ${name}`,async()=>{const compose=composer(),input=composeInput(),reports=[];input.runModel=async()=>({content:JSON.stringify({action:'say',text,offerIds}),provider:'test',reportQuality:async(...v)=>reports.push(v)});await assert.rejects(()=>compose(input));assert.equal(reports[0][0],false);});

test('unanswered assistant question prevents unsolicited check-in call',async()=>{
 const f=fixture();f.setQuestion('Would you prefer museums?');const out=await(await f.POST(f.request())).json();assert.equal(out.status,'waiting');assert.equal(f.composeCalls.length,0);assert.equal(f.rows.has('advisor-checkin:job'),false);
});
test('active foreground turn prevents competing advisor call',async()=>{
 const f=fixture();f.setActive(true);const out=await(await f.POST(f.request())).json();assert.equal(out.status,'superseded');assert.equal(f.composeCalls.length,0);assert.equal(f.saved.length,0);
});
test('check-in is generated at most once for a job, including model wait',async()=>{
 const f=fixture();f.setCompose(async()=>null);await f.POST(f.request());await f.POST(f.request());assert.equal(f.composeCalls.length,1);assert.equal(f.append.length,0);assert.equal(f.saved.length,0);
});
test('published check-in retains planner state and returns basis token',async()=>{
 const f=fixture();const out=await(await f.POST(f.request())).json();assert.equal(out.status,'published');assert.equal(out.basisToken,'head');assert.equal(f.saved.length,1);assert.equal(f.saved[0][1],'checkin');
});
for(const change of ['head','generation','active'])test(`pending advisor reply is discarded after ${change} changes`,async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setCompose(async()=>{started.resolve();await finish.promise;return 'Would an easy afternoon suit you?';});
 const pending=f.POST(f.request());await started.promise;if(change==='head')f.setHead('new-turn');else if(change==='generation')f.setGeneration('cleared');else f.setActive(true);finish.resolve();const out=await(await pending).json();assert.equal(out.status,'superseded');assert.equal(f.saved.length,0);assert.equal(f.append.length,0);
});
test('job completion while check-in model is pending prevents obsolete interjection',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setCompose(async()=>{started.resolve();await finish.promise;return 'Would an easy afternoon suit you?';});const pending=f.POST(f.request());await started.promise;f.rows.delete('advisor-research-lease:general');f.setTeam({...team(),stage:'complete'});finish.resolve();const out=await(await pending).json();assert.equal(out.status,'superseded');assert.equal(f.saved.length,0);assert.equal(f.append.length,0);
});
for(const text of ['Would you prefer quieter days?','Are you flexible on timing?','Would you like time for 3 museums?'])test(`natural optional question remains allowed: ${text}`,async()=>{const compose=composer(),input=composeInput();input.runModel=async()=>({content:JSON.stringify({action:'say',text,offerIds:['alfama']}),provider:'test'});assert.equal(await compose(input),text);});


test('optional advisor check-in requests foreground SLA without naming a model or changing trip memory',async()=>{
 const compose=composer(),input=composeInput(),before=structuredClone(input.brief);let opts;
 input.runModel=async(_messages,_signal,options)=>{opts=options;return {content:JSON.stringify({action:'wait',text:'',offerIds:[]}),provider:'test'};};
 assert.equal(await compose(input),null);
 assert.equal(opts.taskPurpose,'foreground');assert.equal(opts.reasoningEffort,'low');
 assert.equal(opts.model,undefined);assert.equal(opts.provider,undefined);
 assert.deepEqual(input.brief,before);
});

test('adviser consultation is available immediately with all specialists queued',async()=>{
 const f=fixture();f.setTeam({...team(),specialists:team().specialists.map(agent=>({...agent,status:'queued',offerIds:[]}))});const out=await(await f.POST(f.request())).json();assert.equal(out.status,'published');assert.equal(f.composeCalls[0].engagementReason,'delegation');assert.equal(typeof out.modelMs,'number');assert.equal(typeof out.elapsedMs,'number');assert.ok(out.requestId);
});
test('a model wait consumes only its event and a new traveler answer can continue the consultation',async()=>{
 const f=fixture();f.setCompose(async()=>null);await f.POST(f.request());await f.POST(f.request());assert.equal(f.composeCalls.length,1);
 f.setHead('answer');f.setMessages([{role:'user',content:'Plan our trip'},{role:'assistant',content:'The team is working.'},{role:'user',content:'We enjoy photography.'},{role:'assistant',content:'I will keep that in mind.'}]);await f.POST(f.request('answer'));assert.equal(f.composeCalls.length,2);
});
test('an unanswered invitation blocks new findings and a later quiet decline survives courtesy thanks',async()=>{
 const f=fixture();f.setMessages([{role:'user',content:'Plan our trip'},{role:'assistant',content:'Tell me what makes a holiday special.'}]);assert.equal((await(await f.POST(f.request())).json()).status,'waiting');assert.equal(f.composeCalls.length,0);
 f.setMessages([{role:'user',content:'No more questions, please finish researching.'},{role:'assistant',content:'Of course.'},{role:'user',content:'Thanks'},{role:'assistant',content:'You are welcome.'}]);assert.equal((await(await f.POST(f.request())).json()).status,'waiting');assert.equal(f.composeCalls.length,0);
});
test('a concurrent request for one event cannot start a second adviser inference',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setCompose(async()=>{started.resolve();await finish.promise;return 'What pace would feel right?';});const first=f.POST(f.request());await started.promise;assert.equal((await(await f.POST(f.request())).json()).status,'waiting');assert.equal(f.composeCalls.length,1);finish.resolve();assert.equal((await(await first).json()).status,'published');
});
test('meaningful engagement policy is bounded, honors completion and resumes only on explicit conversational permission',()=>{
 const t=team(),messages=[{role:'user',content:'Plan our trip'},{role:'assistant',content:'The team is working.'}],first=engagement.advisorEngagementEvent(t,messages);assert.ok(first);
 assert.equal(engagement.advisorEngagementEvent(t,messages,{events:[first.key],published:0}),null);assert.equal(engagement.advisorEngagementEvent({...t,stage:'complete'},messages),null);assert.ok(engagement.advisorEngagementEvent({...t,stage:'coordinating'},messages));
 assert.ok(engagement.advisorEngagementEvent(t,messages,{events:[],published:3}),'a new traveler turn remains eligible after three adviser turns');assert.ok(engagement.advisorEngagementEvent(t,messages,{events:Array(6).fill('older'),published:0}));
 const quiet=[...messages,{role:'user',content:'No more questions please.'},{role:'assistant',content:'Of course.'},{role:'user',content:'Thanks'},{role:'assistant',content:'You are welcome.'}];assert.equal(engagement.advisorEngagementEvent(t,quiet),null);assert.ok(engagement.advisorEngagementEvent(t,[...quiet,{role:'user',content:'You can ask me more questions.'},{role:'assistant',content:'Gladly.'}]));
});

test('different meaningful events cannot create concurrent adviser calls for the same job',async()=>{
 const f=fixture(),started=deferred(),finish=deferred();f.setCompose(async()=>{started.resolve();await finish.promise;return null;});const first=f.POST(f.request());await started.promise;
 f.setTeam({...team(),specialists:[...team().specialists,{specialist:'stay',status:'complete',summary:'Compared stays.',offerIds:['room'],cautions:[],elapsedMs:10}]});assert.equal((await(await f.POST(f.request())).json()).status,'waiting');assert.equal(f.composeCalls.length,1);finish.resolve();await first;
 f.setCompose(async()=>null);await f.POST(f.request());assert.equal(f.composeCalls.length,2,'the new finding is eligible after the pending inference ends');
});

test('proactive consultation respects actual four-plus-five nights and avoids unsourced rail claims',async()=>{
 const b={...brief(),destination:'Lisbon, Madrid',endDate:'2027-05-20',stops:[{city:'Lisbon',checkIn:'2027-05-11'},{city:'Madrid',checkIn:'2027-05-15'}]};
 const cases=[['With five nights in each city, you can keep a relaxed pace.',false],['With four nights in Lisbon and five nights in Madrid, you can leave space to explore.',true],['Your relaxed rail journey gives you time to enjoy the scenery.',false],['Would you prefer the faster rail journey?',false],['Rail is easier than flying for this trip.',false],['Would you like the team to compare rail with other options?',true],['Would you prefer a relaxed pace or more exploring?',true],['Tuesday May 16, 2027 is your first full morning in Madrid.',false],['Sunday May 16, 2027 is your first full morning in Madrid.',true]];
 for(const [text,valid]of cases){let sent;const call=composer()({...composeInput(),brief:b,team:{...team(),brief:b},runModel:async m=>{sent=m;return {content:JSON.stringify({action:'say',text,offerIds:[]}),provider:'offline'};}});if(valid){assert.equal(await call.catch(e=>{throw Error(text+': '+e.message)}),text);assert.match(sent[1].content,/serverTripCalendar/);assert.match(sent[1].content,/"nights":4/);assert.match(sent[1].content,/"nights":5/);}else await assert.rejects(call,/Unverified/);}
});

test('single-city accepted night count remains a truthful warm planning observation',async()=>{
 const text='With five nights in Lisbon, you can keep some time flexible.';assert.equal(await composer()({...composeInput(),runModel:async()=>({content:JSON.stringify({action:'say',text,offerIds:[]}),provider:'offline'})}),text);
});


test('proactive adviser keeps a short conversational turn rather than a long spoken recap',async()=>{
 const input=composeInput();let options;
 input.runModel=async(_messages,_signal,opts)=>{options=opts;return {provider:'test',content:JSON.stringify({action:'say',text:'Would you prefer exploring local markets or spending more time photographing the streets?',offerIds:[]})}};
 assert.match(await composer()(input),/local markets/);assert.ok(options.maxTokens<=200);
 input.runModel=async()=>({provider:'test',content:JSON.stringify({action:'say',text:'I understand your travel preferences and am thinking about what would suit you. '.repeat(4),offerIds:[]})});
 await assert.rejects(()=>composer()(input),/Invalid advisor check-in/);
});


test('long research offers paced consultation without findings, but waits for an unanswered question',()=>{
 const t=team(),messages=[{role:'user',content:'Plan our trip'},{role:'assistant',content:'I will keep those interests in mind.'}],event=engagement.advisorEngagementEvent(t,messages);
 const ledger={events:[event.key],published:4,lastAttemptAt:Date.now()-13000};
 assert.equal(engagement.advisorEngagementEvent(t,messages,{...ledger,lastAttemptAt:Date.now()}),null);
 assert.equal(engagement.advisorEngagementEvent(t,messages,ledger).reason,'research_continues');
 assert.equal(engagement.advisorEngagementEvent(t,[...messages,{role:'assistant',content:'What pace feels right?'}],ledger),null);
 assert.equal(engagement.advisorEngagementEvent(t,messages,{...ledger,idleAttempts:{turn:1,count:2}}),null,'no unbounded idle chatter or paid polling');
 assert.ok(engagement.advisorEngagementEvent(t,[...messages,{role:'user',content:'We prefer slow mornings.'},{role:'assistant',content:'I will plan around that.'}],{...ledger,idleAttempts:{turn:1,count:2}}),'new answer renews consultation');
});
test('failed adviser inference can recover on a paced continuity opportunity without new findings',async()=>{
 const f=fixture();f.setCompose(async()=>{throw Error('temporary upstream failure')});await f.POST(f.request());
 const key='advisor-engagement:job',ledger=f.rows.get(key);assert.equal(ledger.published,0);assert.equal(ledger.pendingEvent,undefined);
 f.rows.set(key,{...ledger,lastAttemptAt:Date.now()-13000});f.setCompose(async()=> 'What would make this trip special?');
 assert.equal((await(await f.POST(f.request())).json()).status,'published');assert.equal(f.composeCalls.length,2);
});
