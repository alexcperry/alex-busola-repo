const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const {JSDOM}=require('jsdom');const dom=new JSDOM('<!doctype html><body></body>',{url:'https://busola.invalid'});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
const React=require('react'),{act}=React,{createRoot}=require('react-dom/client'),ts=require('typescript');
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW='1';process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE='1';
let conversation,voice,team,details,controls,fetcher;
function load(file,custom){const mod=new Module(file),native=Module.createRequire(file);mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));mod.require=name=>custom?.(name,native)??native(name);mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);return mod.exports;}
const teamModule=load(path.resolve(__dirname,'../src/components/TravelTeamPanel.tsx'));
const Page=load(path.resolve(__dirname,'../src/app/page.tsx'),(name,native)=>{
 if(name==='@/lib/travel-advisor-engagement')return load(path.resolve(__dirname,'../src/lib/travel-advisor-engagement.ts'));
 if(name==='@/lib/chat-stream')return native('../lib/chat-stream.ts');
 if(name==='@/lib/contract')return{SANDBOX_NOTICE:'Offline test'};
 if(name==='@/components/OptionCard')return{CATEGORY_TEXT:{hotel:'Hotel'},optionId:o=>o.result.supplierProductId};
 if(name==='@/components/TravelTeamPanel')return{...teamModule,__esModule:true,default:p=>{team=p;return React.createElement(teamModule.default,p)}};
 const capture={'@/components/ConversationPanel':p=>conversation=p,'@/components/VoiceAvatarPanel':p=>voice=p,'@/components/TripDetailsPanel':p=>details=p,'@/components/LivingTripControls':p=>controls=p};
 if(capture[name])return{__esModule:true,default:p=>{capture[name](p);return null}};
 if(name.startsWith('@/components/'))return{__esModule:true,default:()=>null};
}).default;
const brief={origin:'London',destination:'Lisbon',startDate:'2027-05-11',endDate:'2027-05-20',adults:3,children:0,rooms:2,budget:5500,currency:'EUR',interests:[],pinnedInterests:[],preferences:[]};
const payload=(reply,token,b=brief)=>({requestId:'request',reply,spokenReply:reply,conversationToken:token,options:[],byCategory:{},memoryUsed:[],clarifyingQuestions:[],activeAgents:[],timing:{totalMs:1,phases:{}},intent:{destination:'',origin:'',travelerCount:0,categories:[],missing:[],confidence:0},dataModeSummary:{live:0,mock:0},trip:null,planner:{brief:b,plan:null,pricesReadAt:null,reused:false,preferences:[],elapsedMs:1,researchPending:true}});
const response=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
const update=(sequence,more={})=>({jobId:'job-a',sequence,at:1700000000000,stage:'researching',specialists:[{specialist:'stay',status:'researching',summary:'Checking room sources.',offerIds:[],cautions:[],elapsedMs:0}],brief,sourcedOptions:[],...more});
function stream(){let out;return{response:new Response(new ReadableStream({start(c){out=c}}),{headers:{'Content-Type':'text/event-stream'}}),emit:(event,value)=>out.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`)),close:()=>out.close()};}
globalThis.fetch=(url,init={})=>url==='/api/memory'&&!init.method?Promise.resolve(response({pendingConsent:[],memoryEnabled:true})):fetcher(url,init);
async function mount(){team=undefined;const element=document.createElement('div');document.body.appendChild(element);const renderer=createRoot(element);await act(async()=>renderer.render(React.createElement(Page)));return async()=>{await act(async()=>renderer.unmount());element.remove()};}
async function typed(text){await act(async()=>conversation.onInputChange(text));await act(async()=>conversation.onSubmit());}
async function emit(s,event,data){await act(async()=>{s.emit(event,data);await Promise.resolve()});}
function setup({followupBrief={...brief,budget:5250},firstReply='I will work on the trip while we talk.',advisorHandler=()=>Promise.resolve(response({status:'waiting'})),foregroundHandler}={}){const research=stream(),requests=[];let count=0;fetcher=(url,init)=>{if(url==='/api/trip'||String(url).startsWith('/api/chat')&&!init.method)return Promise.resolve(response(null));if(url==='/api/advisor'){requests.push({url,init});return advisorHandler(init)}if(url==='/api/research'){requests.push({url,init});return Promise.resolve(research.response)}if(url==='/api/chat'&&init.method==='POST'){count++;requests.push({url,init});const handled=foregroundHandler?.(count,init);if(handled)return handled;return Promise.resolve(response(payload(count===1?firstReply:'I have kept your new budget.','token-'+count,count===1?brief:followupBrief)));}if(init.method==='DELETE')return Promise.resolve(response({cleared:true}));throw Error(url)};return{research,requests};}

test('specialist findings render before final itinerary while the conversation remains available',async()=>{
 const {research}=setup(),close=await mount();try{
  await typed('Plan my trip');await emit(research,'team',update(1));assert.equal(conversation.loading,false);assert.equal(team.update.sequence,1);assert.match(document.body.textContent,/Checking sources/);
  const line={kind:'stay',label:'Lisbon room',total:450,calculation:'Published room estimate.',locked:false,offer:{id:'stay-1',title:'Courtyard room',url:'https://hotel.example/room',amount:90,currency:'EUR',matched:false,fromPrice:true}};
  await emit(research,'team',update(2,{sourcedOptions:[line]}));assert.match(document.body.textContent,/Courtyard room/);assert.match(document.body.textContent,/€450.00/);assert.equal(conversation.loading,false);assert.equal(voice.onVoiceTurn instanceof Function,true);
  await typed('Cut the budget by EUR250');assert.equal(conversation.loading,false);assert.equal(details.brief.budget,5250);assert.equal(team.update.sequence,2);assert.match(conversation.messages.at(-1).content,/new budget/);
 }finally{await close()}
});
test('older sequences, other jobs and changed source scopes cannot overwrite progressive findings',async()=>{
 const {research}=setup(),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(3));assert.equal(team.update.sequence,3);
  await emit(research,'team',update(2));assert.equal(team.update.sequence,3);
  await emit(research,'team',update(4,{jobId:'unrelated-job'}));assert.equal(team.update.jobId,'job-a');assert.equal(team.update.sequence,3);
  await emit(research,'team',update(5,{brief:{...brief,destination:'Prague'}}));assert.equal(team.update.sequence,3);assert.equal(details.brief.destination,'Lisbon');
 }finally{await close()}
});
test('a background result rebased to the latest token retains the travelers budget correction',async()=>{
 const {research}=setup(),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));await typed('Cut by EUR250');assert.equal(details.brief.budget,5250);
  const final={...payload('Your revised itinerary is ready.','final-token',{...brief,budget:5250}),basisToken:'token-2',planner:{...payload('','').planner,brief:{...brief,budget:5250},researchPending:false}};
  await act(async()=>{research.emit('result',{status:200,body:final});research.close();await Promise.resolve()});
  assert.equal(conversation.messages.at(-1).content,'Your revised itinerary is ready.');assert.equal(details.brief.budget,5250);assert.equal(voice.announcement.text,'Your revised itinerary is ready.');
 }finally{await close()}
});
test('clearing the owned conversation aborts research and removes old specialist findings',async()=>{
 const {research,requests}=setup(),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));assert.ok(document.querySelector('[aria-label="Your collaborating travel team"]'));
  await act(async()=>conversation.onClear());assert.equal(requests.find(x=>x.url==='/api/research').init.signal.aborted,true);assert.equal(document.querySelector('[aria-label="Your collaborating travel team"]'),null);
 }finally{await close()}
});

test('a committed date change immediately removes old research cards and ignores more old-scope evidence',async()=>{
 const changed={...brief,startDate:'2027-06-01',endDate:'2027-06-10'}, {research}=setup({followupBrief:changed}),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));assert.ok(document.querySelector('[aria-label="Your collaborating travel team"]'));
  await typed('Move it to June');assert.equal(details.brief.startDate,'2027-06-01');assert.equal(document.querySelector('[aria-label="Your collaborating travel team"]'),null);
  await emit(research,'team',update(2));assert.equal(document.querySelector('[aria-label="Your collaborating travel team"]'),null);assert.equal(details.brief.startDate,'2027-06-01');
 }finally{await close()}
});
test('an old-basis completed plan cannot replace a newer accepted budget',async()=>{
 const {research}=setup(),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));await typed('Cut by EUR250');
  const stale={...payload('Old EUR5500 plan','stale-token'),basisToken:'token-1'};
  await act(async()=>{research.emit('result',{status:200,body:stale});research.close();await Promise.resolve()});
  assert.equal(details.brief.budget,5250);assert.ok(!conversation.messages.some(m=>m.content==='Old EUR5500 plan'));assert.equal(voice.announcement,null);
 }finally{await close()}
});

const milestone=(sequence=2)=>update(sequence,{specialists:[{specialist:'stay',status:'complete',summary:'Quiet-room evidence shared.',offerIds:['stay-1'],cautions:[],elapsedMs:1000},{specialist:'flight',status:'researching',summary:'Checking flight sources.',offerIds:[],cautions:[],elapsedMs:0}]});
test('a genuine milestone publishes one server-written advisor message without a fake traveler turn',async()=>{
 const {research,requests}=setup({advisorHandler:()=>Promise.resolve(response({status:'published',basisToken:'token-1',conversationToken:'checkin-token',reply:'The quiet-room choices are coming together. What makes a neighborhood feel right to you?',requestId:'checkin-1'}))}),close=await mount();try{
  await typed('Plan');await emit(research,'team',milestone());assert.equal(requests.filter(x=>x.url==='/api/advisor').length,1);assert.equal(requests.filter(x=>x.url==='/api/chat').length,1);
  assert.equal(conversation.messages.at(-1).role,'assistant');assert.match(conversation.messages.at(-1).content,/neighborhood/);assert.match(voice.announcement.text,/neighborhood/);
  assert.deepEqual(JSON.parse(requests.find(x=>x.url==='/api/advisor').init.body),{conversationToken:'token-1',jobId:'job-a'});
  await emit(research,'team',milestone(3));assert.equal(requests.filter(x=>x.url==='/api/advisor').length,1);
 }finally{await close()}
});
test('an unanswered advisor question suppresses milestone chatter until the traveler answers',async()=>{
 const {research,requests}=setup({firstReply:'What interests you most?'}),close=await mount();try{
  await typed('Plan');await emit(research,'team',milestone());assert.equal(requests.filter(x=>x.url==='/api/advisor').length,0);
  await typed('Photography');assert.equal(requests.filter(x=>x.url==='/api/advisor').length,1);assert.equal(JSON.parse(requests.find(x=>x.url==='/api/advisor').init.body).conversationToken,'token-2');
 }finally{await close()}
});
test('speech readiness and interim text defer a milestone without polling or consuming its attempt',async()=>{
 const {research,requests}=setup(),close=await mount();try{
  await typed('Plan');await act(async()=>voice.onEngagementReadyChange(false));await emit(research,'team',milestone());assert.equal(requests.filter(x=>x.url==='/api/advisor').length,0);
  await act(async()=>{voice.onInterim('still speaking');voice.onEngagementReadyChange(true)});assert.equal(requests.filter(x=>x.url==='/api/advisor').length,0);
  await act(async()=>voice.onInterim(''));assert.equal(requests.filter(x=>x.url==='/api/advisor').length,1);
 }finally{await close()}
});
test('a new foreground turn cancels an optional check-in and ignores its late result',async()=>{
 let resolve;const hold=new Promise(r=>resolve=r),{research,requests}=setup({advisorHandler:()=>hold}),close=await mount();try{
  await typed('Plan');await emit(research,'team',milestone());const request=requests.find(x=>x.url==='/api/advisor');assert.ok(request);
  await typed('Cut the budget');assert.equal(request.init.signal.aborted,true);
  await act(async()=>{resolve(response({status:'published',basisToken:'token-1',conversationToken:'late-checkin',reply:'Obsolete check-in'}));await Promise.resolve()});
  assert.equal(details.brief.budget,5250);assert.ok(!conversation.messages.some(m=>m.content==='Obsolete check-in'));await emit(research,'team',milestone(3));assert.equal(requests.filter(x=>x.url==='/api/advisor').length,2,'the accepted traveler answer permits a new event, while the stale prior result was ignored');
 }finally{await close()}
});
test('stopping voice preserves the independent helper job and its progressive findings',async()=>{
 const {research,requests}=setup(),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));const active=requests.find(x=>x.url==='/api/research');
  await act(async()=>voice.onVoiceStop());assert.equal(active.init.signal.aborted,false);assert.ok(document.querySelector('[aria-label="Your collaborating travel team"]'));
  await emit(research,'team',update(2));assert.equal(team.update.sequence,2);
 }finally{await close()}
});

function foregroundBodyHold(){let resolve;const body=new Promise(r=>resolve=r);return{response:{ok:true,status:200,statusText:'Offline held foreground',headers:new Headers({'Content-Type':'application/json'}),text:()=>body},release:value=>resolve(JSON.stringify(value))};}
function finishedResearch(basisToken='token-2'){return{...payload('The coherent revised itinerary is ready.','finished-token',{...brief,budget:5250}),basisToken,planner:{...payload('','').planner,brief:{...brief,budget:5250},researchPending:false}};}
test('committed research waits for local foreground completion then adopts the final plan and token once',async()=>{
 const foreground=foregroundBodyHold(),{research,requests}=setup({foregroundHandler:count=>count===2?Promise.resolve(foreground.response):count===3?Promise.resolve(response({...payload('Thanks noted.','third-token',{...brief,budget:5250}),planner:{...payload('','').planner,brief:{...brief,budget:5250},researchPending:false}})):undefined}),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));await typed('Reduce the budget');assert.equal(conversation.loading,true);
  await act(async()=>{research.emit('result',{status:200,body:finishedResearch()});research.close();await Promise.resolve()});
  assert.ok(!conversation.messages.some(m=>m.content==='The coherent revised itinerary is ready.'));assert.equal(requests.filter(x=>x.url==='/api/research').length,1);
  await act(async()=>{foreground.release(payload('Your budget is now EUR5250.','token-2',{...brief,budget:5250}));await Promise.resolve()});
  assert.equal(conversation.loading,false);assert.equal(conversation.messages.at(-1).content,'The coherent revised itinerary is ready.');assert.equal(details.brief.budget,5250);assert.equal(voice.announcement.text,'The coherent revised itinerary is ready.');assert.equal(requests.filter(x=>x.url==='/api/research').length,1);
  await typed('Thank you');assert.equal(JSON.parse(requests.filter(x=>x.url==='/api/chat').at(-1).init.body).conversationToken,'finished-token');assert.equal(conversation.messages.filter(m=>m.content==='The coherent revised itinerary is ready.').length,1);
 }finally{await close()}
});
for(const action of ['Clear','scope change'])test(`${action} drops pending research completion before a delayed foreground response finishes`,async()=>{
 const foreground=foregroundBodyHold(),{research,requests}=setup({foregroundHandler:count=>count===2?Promise.resolve(foreground.response):undefined}),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));await typed('Reduce the budget');
  await act(async()=>{research.emit('result',{status:200,body:finishedResearch()});research.close();await Promise.resolve()});
  await act(async()=>{if(action==='Clear')conversation.onClear();else controls.onChange({tripId:'new-trip',title:'New trip',destination:'Prague',components:[],events:[],version:1})});
  await act(async()=>{foreground.release(payload('Old foreground response.','token-2',{...brief,budget:5250}));await Promise.resolve()});
  assert.ok(!conversation.messages.some(m=>/coherent revised itinerary|Old foreground/.test(m.content)));assert.equal(voice.announcement,null);assert.equal(document.querySelector('[aria-label="Your collaborating travel team"]'),null);assert.equal(requests.filter(x=>x.url==='/api/research').length,1);
 }finally{await close()}
});

test('a delayed committed adviser reply cannot hide the completed itinerary or roll its token backwards',async()=>{
 let release;const pending=new Promise(resolve=>release=resolve),{research,requests}=setup({advisorHandler:()=>pending}),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));assert.equal(requests.filter(request=>request.url==='/api/advisor').length,1);
  await emit(research,'team',update(2,{stage:'complete'}));
  const final={...finishedResearch('checkin-token'),assistantBasisTokens:['token-1','checkin-token']};
  await act(async()=>{research.emit('result',{status:200,body:final});research.close();await Promise.resolve()});
  assert.equal(conversation.messages.at(-1).content,'The coherent revised itinerary is ready.');
  await act(async()=>{release(response({status:'published',basisToken:'token-1',conversationToken:'checkin-token',reply:'An obsolete optional question?'}));await Promise.resolve()});
  assert.ok(!conversation.messages.some(message=>message.content==='An obsolete optional question?'));
  await typed('Thank you');assert.equal(JSON.parse(requests.filter(request=>request.url==='/api/chat').at(-1).init.body).conversationToken,'finished-token');
 }finally{await close()}
});

test('a new finding arriving during an optional adviser call drains once when that call chooses wait',async()=>{
 let release,count=0;const pending=new Promise(resolve=>release=resolve),{research,requests}=setup({advisorHandler:()=>++count===1?pending:Promise.resolve(response({status:'waiting'}))}),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));assert.equal(count,1);await emit(research,'team',milestone(2));await emit(research,'team',milestone(3));assert.equal(count,1);
  await act(async()=>{release(response({status:'waiting'}));await Promise.resolve()});assert.equal(requests.filter(request=>request.url==='/api/advisor').length,2);await act(async()=>Promise.resolve());assert.equal(count,2,'no timer or same-event retry loop');
 }finally{await close()}
});

test('retained budget completion updates the itinerary without repeating foreground chat or speech',async()=>{
 const {research}=setup(),close=await mount();try{
  await typed('Cut my budget');const before=conversation.messages.length;const foreground=conversation.messages.at(-1).content;
  const result=payload('Your itinerary includes four Lisbon nights. '+foreground,'token-1',{...brief,budget:5250});result.researchPresentation='silent_update';result.basisToken='token-1';result.planner.researchPending=false;
  await act(async()=>{research.emit('result',{status:200,body:result});research.close();await Promise.resolve()});assert.equal(details.brief.budget,5250);assert.equal(conversation.messages.length,before);assert.equal(conversation.messages.at(-1).content,foreground);assert.equal(voice.announcement,null);
 }finally{await close()}
});


test('long search wakes adviser after silence without requiring another specialist event',async()=>{
 const realInterval=globalThis.setInterval,realNow=Date.now;let wake;globalThis.setInterval=(fn)=>{wake=fn;return 0};
 const {research,requests}=setup(),close=await mount();try{
  await typed('Plan');await emit(research,'team',update(1));assert.equal(requests.filter(r=>r.url==='/api/advisor').length,1);assert.equal(typeof wake,'function');
  await act(async()=>wake());assert.equal(requests.filter(r=>r.url==='/api/advisor').length,1,'no immediate same-event retry');
  const now=realNow();Date.now=()=>now+13000;await act(async()=>wake());assert.equal(requests.filter(r=>r.url==='/api/advisor').length,2,'a long source search cannot strand the adviser');
  await act(async()=>wake());assert.equal(requests.filter(r=>r.url==='/api/advisor').length,2,'cooldown survives rerender');
  Date.now=()=>now+26000;await act(async()=>wake());assert.equal(requests.filter(r=>r.url==='/api/advisor').length,3);
  Date.now=()=>now+39000;await act(async()=>wake());assert.equal(requests.filter(r=>r.url==='/api/advisor').length,3,'bounded if the AI has no useful conversation');
 }finally{await close();Date.now=realNow;globalThis.setInterval=realInterval}
});
