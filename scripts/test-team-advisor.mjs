import {test as nodeTest} from 'node:test';
const test=(name,fn)=>nodeTest(name,{timeout:2000},fn);
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const transpile=file=>ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const composeCode=transpile('../src/lib/travel-advisor-checkin.ts'),routeCode=transpile('../src/app/api/advisor/route.ts');
const brief=()=>({origin:'London',destination:'Lisbon',startDate:'2027-05-11',endDate:'2027-05-16',adults:3,children:0,rooms:2,budget:5250,currency:'EUR',interests:['Alfama food tour'],pinnedInterests:['Alfama food tour'],preferences:[]});
const team=()=>({jobId:'job',sequence:4,at:Date.now(),stage:'researching',brief:brief(),specialists:[{specialist:'activity',status:'complete',summary:'Alfama food tour with18tastings',offerIds:['alfama'],cautions:['Published price; verify dates with supplier'],elapsedMs:100}],sourcedOptions:[]});
const composeInput=()=>({brief:brief(),team:team(),messages:[{role:'user',content:'We enjoy food and easy mornings'},{role:'assistant',content:'I will keep it relaxed.'}],profileNotes:[],signal:new AbortController().signal});
function composer(){const exports={};vm.runInNewContext(composeCode,{exports,JSON,Error,Set});return exports.composeTeamCheckIn;}
function fixture(){
 const rows=new Map([['advisor-research-lease:general',{id:'job'}]]),saved=[],append=[],composeCalls=[];
 let head='head',generation='gen',active=false,latestTeam=team(),lastAssistant='I am keeping the Alfama tour.',compose=async()=> 'Would you enjoy a little free time around Alfama?';
 const state={token:'head',key:'source',view:{brief:brief(),plan:null},offers:[{id:'alfama'}],delegatedDecision:{action:'search'}};
 const context={resume:()=>head?{conversationToken:head,messages:[{role:'user',content:'Plan our trip'},{role:'assistant',content:lastAssistant}]}:null,hasActiveTurn:()=>active,captureGeneration:()=>generation,appendFinding:i=>{append.push(i);if(i.expectedToken!==head||i.generation!==generation||active)return null;head='checkin';return head;}};
 const store={getConversation:id=>rows.get(id)??null,saveConversation:(id,value)=>rows.set(id,value),getProfile:()=>({clientProfile:{}})};
 const deps={'next/server':{NextResponse:{json:(body,init)=>Response.json(body,init)}},'@/lib/sandbox-guard.mjs':{sandboxEnabled:()=>true,allowedOrigin:()=>true},'@/lib/traveler-session':{withTravelerSession:(_r,fn)=>fn()},'@/lib/trip-conversation':{conversationForTrip:()=>context},'@/lib/store':{store},'@/lib/trip-planner-session':{loadPlannerState:()=>state,savePlannerState:(...args)=>saved.push(args)},'@/lib/travel-team-state':{currentTeam:()=>latestTeam,compatibleResearch:(a,b)=>JSON.stringify(a)===JSON.stringify(b)},'@/lib/travel-advisor-checkin':{composeTeamCheckIn:async input=>{composeCalls.push(input);return compose(input);}},'@/lib/intent':{parseIntentFromMessages:()=>({})},'@/lib/client-profile-repository.mjs':{activeClientProfileNotes:()=>[]}};
 const exports={};vm.runInNewContext(routeCode,{exports,require:n=>{assert.ok(deps[n],n);return deps[n];},importModuleDynamically:async(specifier)=>{assert.equal(specifier,'@/lib/client-profile-repository.mjs');return import('data:text/javascript,export function activeClientProfileNotes(){return []}');},Response,AbortSignal,Date,JSON,crypto:globalThis.crypto,process:{env:{BUSOLA_SPECIALIST_TEAM:'1'}}});
 const request=()=>new Request('https://busola.invalid/api/advisor',{method:'POST',body:JSON.stringify({conversationToken:'head',jobId:'job'})});
 return {rows,saved,append,composeCalls,POST:exports.POST,request,setHead:v=>head=v,setGeneration:v=>generation=v,setActive:v=>active=v,setQuestion:v=>lastAssistant=v,setCompose:f=>compose=f,setTeam:v=>latestTeam=v};
}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};

test('model can choose wait without publishing fake filler',async()=>{
 const compose=composer(),reports=[],input=composeInput();input.runModel=async()=>({content:JSON.stringify({action:'wait',text:'',offerIds:[]}),provider:'test',reportQuality:async(...r)=>reports.push(r)});
 assert.equal(await compose(input),null);assert.equal(reports[0][0],true);
});
test('no completed sourced finding means no extra check-in inference',async()=>{
 const compose=composer(),input=composeInput();let calls=0;input.team.specialists[0].status='reasoning';input.runModel=async()=>{calls++;throw Error('must not call');};assert.equal(await compose(input),null);assert.equal(calls,0);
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
