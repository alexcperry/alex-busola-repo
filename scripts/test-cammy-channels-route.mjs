import {test} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';import ts from 'typescript';import {randomUUID} from 'node:crypto';
function fixture(){const rows=new Map(),exports={};let sends=0;const code=ts.transpileModule(readFileSync(new URL('../src/app/api/channels/[action]/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(code,{exports,module:{exports},Buffer,Uint8Array,Request,Response,process:{env:{}},require:id=>{
 if(id==='next/server')return {NextResponse:{json:(v,o)=>Response.json(v,o)}};
 if(id==='node:crypto')return {randomUUID};
 if(id.includes('sandbox-guard'))return {sandboxEnabled:()=>true,allowedOrigin:()=>true};
 if(id.includes('traveler-session'))return {withTravelerSession:(_r,f)=>f(),requireTravelerContext:()=>({scope:{tenantId:'test',travelerId:'test'},repository:{read:(_s,_k,id)=>rows.has(id)?{value:rows.get(id)}:null,write:(_s,_k,id,value,version)=>{if(version===0&&rows.has(id))throw Object.assign(Error(),{code:'version_conflict'});rows.set(id,value);return {value,version:version+1};}}})};
 if(id==='@/lib/store')return {store:{getConversation:k=>rows.get(k),saveConversation:(k,v)=>rows.set(k,v)}};
 if(id.includes('cammy-demo-channels'))return {sendCammySms:async()=>{sends++;return {ok:false,state:'unknown'}},probeCammyChannels:async()=>({telephony:{connected:false}}),transcribeCammyAudio:async()=>({ok:true,text:'Lisbon'}),synthesizeCammySpeech:async()=>({ok:false,error:'unavailable'})};
 throw Error(id);
 }});return {post:b=>exports.POST(new Request('http://localhost/api/channels/sms',{method:'POST',body:JSON.stringify(b)}),{params:{action:'sms'}}),sends:()=>sends};}
test('an ambiguous SMS outcome is retained and same request never sends twice',async()=>{const f=fixture(),body={to:'+12025550123',text:'Synthetic itinerary update',requestId:'test_request_123456789'};assert.equal((await (await f.post(body)).json()).state,'unknown');await f.post(body);assert.equal(f.sends(),1);});
test('invalid number or missing request identity never reaches Cammy SMS',async()=>{const f=fixture();assert.equal((await f.post({to:'bad',text:'x',requestId:'test_request_123456789'})).status,400);assert.equal((await f.post({to:'+12025550123',text:'x'})).status,400);assert.equal(f.sends(),0);});

test("JSON null is rejected before provider access",async()=>{const f=fixture();assert.equal((await f.post(null)).status,400);assert.equal(f.sends(),0);});
