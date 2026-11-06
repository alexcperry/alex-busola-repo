const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const {JSDOM}=require('jsdom');const dom=new JSDOM('<!doctype html><body></body>',{url:'https://busola.invalid'});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
const React=require('react'),{act}=React,{createRoot}=require('react-dom/client'),ts=require('typescript');
process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW='1';process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE='1';
let conversation,voice,controls,results,tripPanel,fetcher;
const file=path.resolve(__dirname,'../src/app/page.tsx'),compiled=new Module(file),native=Module.createRequire(file);
compiled.filename=file;compiled.paths=Module._nodeModulePaths(path.dirname(file));
compiled.require=name=>{
 if(name==='@/lib/chat-stream')return native('../lib/chat-stream.ts');
 if(name==='@/lib/contract')return{SANDBOX_NOTICE:'Offline test'};
 if(name==='@/components/OptionCard')return{CATEGORY_TEXT:{hotel:'Hotel'},optionId:o=>o.result.supplierProductId};
 const capture={'@/components/ConversationPanel':p=>conversation=p,'@/components/VoiceAvatarPanel':p=>voice=p,'@/components/LivingTripControls':p=>controls=p,'@/components/ExecutiveDecisionView':p=>results=p,'@/components/TripWorkspacePanel':p=>tripPanel=p};
 if(capture[name])return{__esModule:true,default:p=>{capture[name](p);return null;}};
 if(name.startsWith('@/components/'))return{__esModule:true,default:()=>null};
 return native(name);
};
compiled._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);
const Page=compiled.exports.default;
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return{promise,resolve,reject}};
const response=(value,status=200)=>({ok:status===200,status,statusText:'Offline fixture',headers:new Headers(),text:async()=>JSON.stringify(value)});
const trip=id=>({tripId:id,title:id,destination:id,components:[],events:[],version:1});
const recovered=(name,token)=>({conversationToken:token,messages:[{role:'user',content:`${name} question`},{role:'assistant',content:`${name} answer`}],acceptedMessages:[{role:'user',content:`${name} question`}]});
const payload=(reply,token)=>({reply,spokenReply:reply,conversationToken:token,options:[],byCategory:{},memoryUsed:[],clarifyingQuestions:[],activeAgents:[],timing:{totalMs:1,phases:{}},intent:{destination:'',origin:'',travelerCount:0,categories:[],missing:[],confidence:0},dataModeSummary:{live:0,mock:0},trip:null});
globalThis.fetch=(url,init={})=>url==='/api/memory'&&!init.method?Promise.resolve(response({pendingConsent:[],memoryEnabled:false})):fetcher(url,init);
async function mount(){const element=document.createElement('div');document.body.appendChild(element);const renderer=createRoot(element);await act(async()=>renderer.render(React.createElement(Page)));return async()=>{await act(async()=>renderer.unmount());element.remove()};}
async function typed(text){await act(async()=>conversation.onInputChange(text));await act(async()=>conversation.onSubmit());}
async function settle(d,value){await act(async()=>{d.resolve(value);await Promise.resolve()});}
async function select(value){await act(async()=>document.querySelector('#tab-trip').click());await act(async()=>controls.onChange(value));await act(async()=>document.querySelector('#tab-search').click());}
function posted(init){return JSON.parse(init.body)}

test('typed turn waits for initial saved-trip recovery and sends its exact accepted prefix',async()=>{
 const recovery=deferred(),posts=[];
 fetcher=(url,init)=>{if(url==='/api/trip')return Promise.resolve(response(trip('rome')));if(url==='/api/chat?tripId=rome')return recovery.promise;if(url==='/api/chat'&&init.method==='POST'){posts.push(posted(init));return Promise.resolve(response(payload('Fresh answer','fresh')));}throw Error(url)};
 const close=await mount();try{await typed('Continue');assert.equal(posts.length,0);assert.equal(conversation.loading,true);await settle(recovery,response(recovered('Rome','rome-token')));assert.equal(posts.length,1);assert.equal(posts[0].tripId,'rome');assert.equal(posts[0].conversationToken,'rome-token');assert.deepEqual(posts[0].messages.filter(m=>m.role==='user').map(m=>m.content),['Rome question','Continue']);assert.equal(conversation.messages.at(-1).content,'Fresh answer');}finally{await close()}
});
test('voice Stop settles immediately while selected-trip recovery is pending, without dispatch',async()=>{
 const recovery=deferred(),posts=[];
 fetcher=(url,init)=>{if(url==='/api/trip')return Promise.resolve(response(null));if(url==='/api/chat'&&!init.method)return Promise.resolve(response(null));if(url==='/api/chat?tripId=a')return recovery.promise;if(url==='/api/chat'&&init.method==='POST'){posts.push(posted(init));return Promise.resolve(response(payload('Next','next')));}throw Error(url)};
 const close=await mount();try{await select(trip('a'));let pending;await act(async()=>{pending=voice.onVoiceTurn('While reopening').catch(e=>e)});await act(async()=>voice.onVoiceStop());const stopped=await pending;assert.equal(stopped.name,'AbortError');assert.equal(posts.length,0);assert.equal(conversation.loading,false);await settle(recovery,response(recovered('A','a-token')));assert.equal(posts.length,0);await typed('Fresh question');assert.equal(posts[0].conversationToken,'a-token');}finally{await close()}
});
test('late recovery for an earlier selected trip cannot replace the latest scope',async()=>{
 const a=deferred(),b=deferred(),posts=[];
 fetcher=(url,init)=>{if(url==='/api/trip'||(url==='/api/chat'&&!init.method))return Promise.resolve(response(null));if(url==='/api/chat?tripId=a')return a.promise;if(url==='/api/chat?tripId=b')return b.promise;if(init.method==='POST'){posts.push(posted(init));return Promise.resolve(response(payload('B fresh','b-fresh')));}throw Error(url)};
 const close=await mount();try{await select(trip('a'));await select(trip('b'));await typed('Continue B');await settle(a,response(recovered('A','a-token')));assert.equal(posts.length,0);await settle(b,response(recovered('B','b-token')));assert.equal(posts[0].tripId,'b');assert.equal(posts[0].conversationToken,'b-token');assert.ok(!JSON.stringify(conversation.messages).includes('A answer'));}finally{await close()}
});
test('first add cancels general work and waits for copied trip history before another turn',async()=>{
 const adding=deferred(),recovery=deferred(),old=deferred(),posts=[];let generalGets=0;
 fetcher=(url,init)=>{if(url==='/api/trip'&&!init.method)return Promise.resolve(response(null));if(url==='/api/chat'&&!init.method){generalGets++;return Promise.resolve(response(recovered('General','general-token')));}if(url==='/api/trip'&&init.method==='POST')return adding.promise;if(url==='/api/chat?tripId=saved')return recovery.promise;if(url==='/api/chat'&&init.method==='POST'){posts.push({body:posted(init),signal:init.signal});return posts.length===1?old.promise:Promise.resolve(response(payload('Trip fresh','trip-token')));}throw Error(url)};
 const close=await mount();try{await typed('Old general work');let add;await act(async()=>{add=results.onAddToTrip({selectionToken:'receipt',result:{supplierProductId:'hotel'}})});assert.equal(posts[0].signal.aborted,true);await typed('Trip followup');assert.equal(posts.length,1);await settle(adding,response(trip('saved')));await settle(old,response(payload('Obsolete answer','absent-in-trip')));assert.equal(posts.length,1);await settle(recovery,response(recovered('General','general-token')));await add;assert.equal(posts[1].body.tripId,'saved');assert.equal(posts[1].body.conversationToken,'general-token');assert.ok(!JSON.stringify(conversation.messages).includes('Obsolete answer'));assert.equal(generalGets,1);}finally{await close()}
});
test('successful deletion null selection clears state without reopening general history',async()=>{
 let generalGets=0;const recovery=deferred(),posts=[];
 fetcher=(url,init)=>{if(url==='/api/trip')return Promise.resolve(response(trip('a')));if(url==='/api/chat?tripId=a')return recovery.promise;if(url==='/api/chat'&&!init.method){generalGets++;return Promise.resolve(response(recovered('Old general','old')));}if(init.method==='POST'){posts.push(posted(init));return Promise.resolve(response(payload('New','new')));}throw Error(url)};
 const close=await mount();try{await select(null);await settle(recovery,response(recovered('Deleted trip','deleted')));assert.deepEqual(conversation.messages,[]);await typed('New draft');assert.equal(generalGets,0);assert.equal(posts[0].tripId,undefined);assert.equal(posts[0].conversationToken,undefined);}finally{await close()}
});
test('Clear waits for server deletion and ignores a stale recovery response',async()=>{
 const recovery=deferred(),deletion=deferred(),posts=[];
 fetcher=(url,init)=>{if(url==='/api/trip')return Promise.resolve(response(trip('a')));if(url==='/api/chat?tripId=a'&&!init.method)return recovery.promise;if(init.method==='DELETE')return deletion.promise;if(init.method==='POST'){posts.push(posted(init));return Promise.resolve(response(payload('New','new')));}throw Error(url)};
 const close=await mount();try{await act(async()=>conversation.onClear());await typed('After Clear');await settle(recovery,response(recovered('Old','old-token')));assert.equal(posts.length,0);await settle(deletion,response({cleared:true}));assert.equal(posts[0].conversationToken,undefined);assert.equal(posts[0].messages.length,1);assert.ok(!JSON.stringify(conversation.messages).includes('Old answer'));}finally{await close()}
});

test('Reload after deleting the selected trip adopts the remaining trip and its conversation scope',async()=>{
 const posts=[];let reads=0;
 fetcher=(url,init)=>{
  if(url==='/api/trip')return Promise.resolve(response(trip(++reads===1?'a':'b')));
  if(url==='/api/chat?tripId=a')return Promise.resolve(response(recovered('A','a-token')));
  if(url==='/api/chat?tripId=b')return Promise.resolve(response(recovered('B','b-token')));
  if(init.method==='POST'){posts.push(posted(init));return Promise.resolve(response(payload('B next','b-next')));}
  throw Error(url);
 };
 const close=await mount();try{await select(null);await act(async()=>document.querySelector('#tab-trip').click());await act(async()=>tripPanel.onRefresh());await act(async()=>document.querySelector('#tab-search').click());await typed('Continue remaining trip');assert.equal(posts[0].tripId,'b');assert.equal(posts[0].conversationToken,'b-token');assert.equal(posts[0].messages[0].content,'B question');}finally{await close()}
});
test('a failed Reload preserves the selected trip and accepted conversation',async()=>{
 const posts=[];
 fetcher=(url,init)=>{
  if(url==='/api/trip')return Promise.resolve(response(trip('a')));
  if(url==='/api/trip?tripId=a')return Promise.resolve(response({error:'Temporary read failure'},503));
  if(url==='/api/chat?tripId=a')return Promise.resolve(response(recovered('A','a-token')));
  if(init.method==='POST'){posts.push(posted(init));return Promise.resolve(response(payload('A next','a-next')));}
  throw Error(url);
 };
 const close=await mount();try{await act(async()=>document.querySelector('#tab-trip').click());await act(async()=>tripPanel.onRefresh());assert.equal(tripPanel.trip.tripId,'a');assert.match(tripPanel.error,/Temporary read failure/);await act(async()=>document.querySelector('#tab-search').click());await typed('Continue A');assert.equal(posts[0].tripId,'a');assert.equal(posts[0].conversationToken,'a-token');}finally{await close()}
});

test.after(()=>dom.window.close());
