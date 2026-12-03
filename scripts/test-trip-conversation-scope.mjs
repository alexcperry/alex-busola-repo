import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

// Actual helper + scoped store + SQLite + route GET/DELETE. No provider execution.
const nativeRequire=createRequire(import.meta.url),root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const directory=mkdtempSync(join(tmpdir(),'busola-trip-dialogue-'));
Object.assign(process.env,{NODE_ENV:'test',BUSOLA_STATE_DB_PATH:join(directory,'private.sqlite'),DEMO_ENV:'sandbox',SANDBOX_PORT:'3221',LOCAL_LLM_URL:'http://127.0.0.1:8791/v1/chat/completions',LOCAL_LLM_MODEL:'busola-ai-local-zero-cost'});
const modules=new Map();
function load(name,parent=join(root,'src/lib')) {
 if(name==='next/server')return {NextResponse:class extends Response {static json(value,init){return Response.json(value,init);}}};
 if(name.startsWith('node:')||name==='parse5')return nativeRequire(name);
 const filename=name.startsWith('@/')?join(root,'src',name.slice(2)):resolve(parent,name);
 const file=/\.(?:mjs|ts)$/.test(filename)?filename:existsSync(`${filename}.ts`)?`${filename}.ts`:join(filename,'index.ts');
 if(file.endsWith('.mjs'))return nativeRequire(file);
 if(modules.has(file))return modules.get(file).exports;
 const module={exports:{}};modules.set(file,module);
 const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{module,exports:module.exports,require:child=>load(child,dirname(file)),process,console,Buffer,URL,Request,Response,Headers,AbortController,AbortSignal,performance,crypto,structuredClone,setTimeout,clearTimeout},{filename:file});
 return module.exports;
}
const session=load('@/lib/traveler-session'),helper=load('@/lib/trip-conversation'),tripAPI=load('@/app/api/trip/route'),chatAPI=load('@/app/api/chat/route');
after(()=>{session.travelerRepository().close();rmSync(directory,{recursive:true,force:true});});
const request=(path,cookie,body,method)=>new Request(`http://127.0.0.1:3221${path}`,{method:method??(body===undefined?'GET':'POST'),headers:{origin:'http://127.0.0.1:3221',...(cookie?{cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
const newBrowser=async()=> (await tripAPI.GET(request('/api/trip'))).headers.get('set-cookie').split(';')[0];
async function inside(cookie,fn){let value;await session.withTravelerSession(request('/api/chat',cookie),async()=>{value=await fn();return Response.json({ok:true});});return value;}
const createTrip=async(cookie,title)=>{const result=await tripAPI.POST(request('/api/trip',cookie,{create:{title,destination:title,startDate:'',endDate:'',travelers:0,budget:null}}));assert.equal(result.status,201);return result.json();};
const write=(dialogue,users,reply,prior=null)=>dialogue.save({userTexts:users,reply,prior,generation:dialogue.captureGeneration(),options:[],searchStatus:'not_run'});
const inventory={requestId:'offline-scope',category:'hotel',supplierName:'Offline Example',supplierProductId:'room-a',title:'Saved hotel',description:'Offline scoped fixture',origin:'',destination:'Rome',startDatetime:'',endDatetime:'',travelerCount:0,priceAmount:0,currency:'EUR',priceBasis:'on_request',availabilityStatus:'on_request',cancellationTerms:'Unknown',rating:null,reviewCount:null,imageUrls:[],bookingUrl:'https://example.org/rooms',bookingActionType:'redirect',isLiveData:false,sourceTimestamp:'2026-11-05T12:00:00Z'};

test('actual scoped store separates two saved trips and another browser across fresh helper instances',async()=>{
 const a=await newBrowser(),b=await newBrowser(),rome=await createTrip(a,'Rome'),paris=await createTrip(a,'Paris');
 let token;
 await inside(a,()=>{token=write(helper.conversationForTrip(rome.tripId),['Rome private question'],'Rome private reply');write(helper.conversationForTrip(paris.tripId),['Paris question'],'Paris reply');});
 await inside(a,()=>{
  assert.equal(helper.conversationForTrip(rome.tripId).resume().messages[1].content,'Rome private reply');
  assert.equal(helper.conversationForTrip(paris.tripId).resume().messages[1].content,'Paris reply');
  assert.equal(helper.conversationForTrip(paris.tripId).load(token,['Rome private question','Next']),null);
  assert.equal(helper.conversationForTrip().resume(),null);
 });
 await inside(b,()=>assert.equal(helper.conversationForTrip(rome.tripId).resume(),null));
 assert.equal((await chatAPI.GET(request(`/api/chat?tripId=${rome.tripId}`,b))).status,404);
});
test('first implicit add inherits general accepted prefix and token while an explicit new trip starts separate',async()=>{
 const cookie=await newBrowser();let token,receipt;
 await inside(cookie,()=>{token=write(helper.conversationForTrip(),['Find Rome hotels'],'Saved server hotel answer');receipt=load('@/lib/option-receipts').issueOptionReceipt(inventory);});
 const added=await tripAPI.POST(request('/api/trip',cookie,{add:{selectionToken:receipt},status:'selected'}));assert.equal(added.status,201);const trip=await added.json();
 await inside(cookie,()=>{
  const dialogue=helper.conversationForTrip(trip.tripId),recovered=dialogue.resume();
  assert.equal(recovered.conversationToken,token);assert.deepEqual(structuredClone(recovered.acceptedMessages),[{role:'user',content:'Find Rome hotels'}]);
  const prior=dialogue.load(token,['Find Rome hotels','Add breakfast']);assert.ok(prior);
  const child=write(dialogue,['Find Rome hotels','Add breakfast'],'Trip-only breakfast answer',prior);
  assert.equal(dialogue.resume().conversationToken,child);assert.equal(helper.conversationForTrip().resume().conversationToken,token);
 });
 const other=await createTrip(cookie,'Separate holiday');
 await inside(cookie,()=>assert.equal(helper.conversationForTrip(other.tripId).resume(),null));
});
test('adding to an existing trip cannot overwrite its dialogue from the general draft',async()=>{
 const cookie=await newBrowser(),trip=await createTrip(cookie,'Existing');let receipt;
 await inside(cookie,()=>{write(helper.conversationForTrip(trip.tripId),['Existing question'],'Existing answer');write(helper.conversationForTrip(),['Unrelated general question'],'Unrelated answer');receipt=load('@/lib/option-receipts').issueOptionReceipt(inventory);});
 const result=await tripAPI.POST(request('/api/trip',cookie,{tripId:trip.tripId,expectedVersion:trip.version,add:{selectionToken:receipt},status:'selected'}));assert.equal(result.status,201);
 await inside(cookie,()=>assert.equal(helper.conversationForTrip(trip.tripId).resume().messages[1].content,'Existing answer'));
});
test('chat GET and DELETE select only the owned trip; clearing revokes its in-flight generation alone',async()=>{
 const cookie=await newBrowser(),a=await createTrip(cookie,'A'),b=await createTrip(cookie,'B');let late;
 await inside(cookie,()=>{const dialogue=helper.conversationForTrip(a.tripId);write(dialogue,['A user'],'A reply');late={dialogue,generation:dialogue.captureGeneration()};write(helper.conversationForTrip(b.tripId),['B user'],'B reply');write(helper.conversationForTrip(),['General user'],'General reply');});
 const before=await chatAPI.GET(request(`/api/chat?tripId=${a.tripId}`,cookie));assert.equal((await before.json()).messages[1].content,'A reply');
 const cleared=await chatAPI.DELETE(request(`/api/chat?tripId=${a.tripId}`,cookie,undefined,'DELETE'));assert.equal(cleared.status,200);
 await inside(cookie,()=>{
  assert.equal(helper.conversationForTrip(a.tripId).resume(),null);
  assert.equal(late.dialogue.save({userTexts:['Late first turn'],reply:'Must not return',prior:null,generation:late.generation,options:[],searchStatus:'not_run'}),null);
  assert.equal(helper.conversationForTrip(b.tripId).resume().messages[1].content,'B reply');
  assert.equal(helper.conversationForTrip().resume().messages[1].content,'General reply');
 });
});
test('failed delete keeps the dialogue and successful trip deletion clears only that namespace',async()=>{
 const cookie=await newBrowser(),a=await createTrip(cookie,'A'),b=await createTrip(cookie,'B');
 await inside(cookie,()=>{write(helper.conversationForTrip(a.tripId),['A'],'A answer');write(helper.conversationForTrip(b.tripId),['B'],'B answer');});
 const failed=await tripAPI.POST(request('/api/trip',cookie,{tripId:a.tripId,expectedVersion:0,deleteTrip:true}));assert.equal(failed.status,409);
 await inside(cookie,()=>assert.ok(helper.conversationForTrip(a.tripId).resume()));
 const removed=await tripAPI.POST(request('/api/trip',cookie,{tripId:a.tripId,expectedVersion:a.version,deleteTrip:true}));assert.equal(removed.status,200);
 await inside(cookie,()=>{assert.equal(helper.conversationForTrip(a.tripId).resume(),null);assert.equal(helper.conversationForTrip(b.tripId).resume().messages[1].content,'B answer');});
 assert.equal((await chatAPI.GET(request(`/api/chat?tripId=${a.tripId}`,cookie))).status,404);
});
test('profile erasure invalidates all scoped conversation generations for this browser only',async()=>{
 const cookie=await newBrowser(),other=await newBrowser(),a=await createTrip(cookie,'A');let generation;
 await inside(cookie,()=>{const dialogue=helper.conversationForTrip(a.tripId);write(dialogue,['A'],'A answer');generation=dialogue.captureGeneration();});
 await inside(other,()=>write(helper.conversationForTrip(),['Other'],'Other private answer'));
 const memory=load('@/app/api/memory/route');const erased=await memory.POST(request('/api/memory',cookie,{expectedVersion:0,deleteAll:true}));assert.equal(erased.status,200);
 await inside(cookie,()=>{const dialogue=helper.conversationForTrip(a.tripId);assert.equal(dialogue.resume(),null);assert.equal(dialogue.save({userTexts:['Late'],reply:'Old work',prior:null,generation,options:[],searchStatus:'not_run'}),null);});
 await inside(other,()=>assert.equal(helper.conversationForTrip().resume().messages[1].content,'Other private answer'));
});
