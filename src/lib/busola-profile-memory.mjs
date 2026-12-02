import {cleanClientProfileSnapshot} from './client-profile-repository.mjs';
/** Canonical, scoped accepted traveler preferences. No raw chat or pending consent. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const API='http://127.0.0.1:7100',NAMESPACE='cammy';
const VAULT='/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
const KIND='busola-traveler-profile-v1';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const string=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max;
const stable=v=>JSON.stringify(v);
const hash=v=>createHash('sha256').update(v).digest('hex');
export function profileRecordId(scope){
 if(!object(scope)||!string(scope.tenantId,200)||!string(scope.travelerId,200))throw Error('invalid_scope');
 return 'busola:traveler-profile:v1:'+hash(stable([scope.tenantId,scope.travelerId]));
}
function text(v,max=500){if(typeof v!=='string'||v.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)||/\b(?:Bearer\s+[A-Za-z0-9._-]{12,}|(?:api[_ -]?key|access[_ -]?token|password|secret)\s*[:=]\s*\S+)/i.test(v))throw Error('invalid_fact');return v;}
function list(v){if(!Array.isArray(v)||v.length>60)throw Error('invalid_fact');return v.map(x=>text(x));}
function cleanProfileMemory(input){
 if(!object(input)||!Number.isSafeInteger(input.updatedAt)||input.updatedAt<1||input.updatedAt>Date.now()+300000)throw Error('invalid_fact');
 if(input.cleared===true)return {schemaVersion:1,updatedAt:input.updatedAt,cleared:true,profile:null};
 const p=input.profile;if(!object(p)||!Number.isSafeInteger(p.version)||typeof p.memoryEnabled!=='boolean'||!Number.isFinite(Date.parse(p.updatedAt)))throw Error('invalid_fact');
 const profile={version:p.version,updatedAt:p.updatedAt,memoryEnabled:p.memoryEnabled};
 for(const k of ['preferredAirlines','preferredAlliances','preferredHotelBrands','cuisinePreferences','dietaryRestrictions','preferredNeighborhoods','accessibilityNeeds','interests','dislikes'])profile[k]=list(p[k]);
 profile.advisorNotes=list(p.advisorNotes??[]);
 if(p.clientProfile!==undefined)profile.clientProfile=cleanClientProfileSnapshot(p.clientProfile);
 for(const k of ['cabinClass','seatPreference','tripPace','luxuryPreference'])profile[k]=text(p[k],100);
 if(!['','relaxed','balanced','packed'].includes(profile.tripPace)||!['','standard','premium','ultra_luxury'].includes(profile.luxuryPreference))throw Error('invalid_fact');
 for(const [key,fields] of [['loyaltyPrograms',['program','tier','number']],['companions',['name','relationship','notes']],['pastTripFeedback',['subject','verdict','note']]]){
  if(!Array.isArray(p[key])||p[key].length>60)throw Error('invalid_fact');
  profile[key]=p[key].map(row=>{if(!object(row))throw Error('invalid_fact');return Object.fromEntries(fields.map(field=>[field,field==='number'&&row[field]===null?null:text(row[field])]));});
 }
 if(profile.pastTripFeedback.some(x=>!['loved','avoid'].includes(x.verdict)))throw Error('invalid_fact');
 if(!object(p.budgetByCategory))throw Error('invalid_fact');profile.budgetByCategory={};
 for(const [kind,v] of Object.entries(p.budgetByCategory)){
  if(!['hotel','flight','yacht','cruise','private_jet','helicopter','transfer','car_rental','ground_transport','activity'].includes(kind)||!object(v)||!Number.isFinite(v.min)||!Number.isFinite(v.max)||v.min<0||v.max<v.min||v.max>10000000||!(typeof v.currency==='string'&&/^[A-Z]{3}$/.test(v.currency)))throw Error('invalid_fact');
  profile.budgetByCategory[kind]={min:v.min,max:v.max,currency:v.currency};
 }
 return {schemaVersion:1,updatedAt:input.updatedAt,profile};
}
function token(){
 const lines=readFileSync(VAULT,'utf8').split(/\r?\n/).filter(v=>/^\s*(?:export\s+)?BRAIN_API_TOKEN\s*=/.test(v));
 if(lines.length!==1)throw Error('credentials_unavailable');let value=lines[0].slice(lines[0].indexOf('=')+1).trim();
 if((value[0]==='"'&&value.at(-1)==='"')||(value[0]==="'"&&value.at(-1)==="'"))value=value.slice(1,-1);else value=value.replace(/\s+#.*$/,'');
 if(!value||/\s|PASTE_|YOUR_KEY/.test(value))throw Error('credentials_unavailable');return value;
}
function operation(options,defaultMs){
 const ms=Number.isSafeInteger(options.timeoutMs)?Math.max(1,Math.min(15000,options.timeoutMs)):defaultMs;
 const deadline=AbortSignal.timeout(ms);const signal=options.signal?AbortSignal.any([options.signal,deadline]):deadline;
 const fetcher=options.fetcher??fetch,authorization=options.authorize??token;
 return async(path,body)=>{
  signal.throwIfAborted();const response=await fetcher(API+path,{method:'POST',redirect:'error',cache:'no-store',signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+authorization()},body:stable(body)});
  if(!response.ok){const e=Error('brain_http');e.status=response.status;throw e;}
  const raw=await response.text();if(raw.length>64000)throw Error('brain_shape');const data=JSON.parse(raw);signal.throwIfAborted();return data;
 };
}
function decodeEnvelope(result,id,kind=KIND){
 if(!object(result)||result.source!=='local')throw Error('brain_shape');
 if(result.match===null)return null;
 const m=result.match;if(!object(m)||m.id!==id||!string(m.version,200)||!object(m.metadata)||m.metadata.kind!==kind||m.metadata.record_id!==id||typeof m.metadata.text!=='string'||m.metadata.text.length>32000)throw Error('brain_shape');
 return {metadata:m.metadata,version:m.version};
}
const PROFILE_PAGE_KIND='busola-client-profile-page-v1';
const PROFILE_COLLECTIONS=['people','interactions','facts','contacts','trips'];
const PAGE_CHARS=4000;
// Chunk digests in JSON text so canonical secret redaction does not mistake
// content checksums for opaque credentials. Metadata retains the full SHA-256.
const wireDigest=sha=>sha.match(/.{8}/g).join('-');
const readDigest=value=>typeof value==='string'?value.replaceAll('-',''):value;
function profileWire(memory,recordId){
 const snapshot=memory.profile?.clientProfile;
 if(!snapshot||stable(memory).length<=24000)return {wire:memory,pages:[]};
 const root={...snapshot};for(const name of PROFILE_COLLECTIONS)delete root[name];
 const pages=[];
 for(const collection of PROFILE_COLLECTIONS){
  let rows=[];
  const flush=()=>{if(!rows.length)return;const text=stable({collection,rows}),sha=hash(text),id=recordId+':page:'+sha;pages.push({id,text,sha,collection});rows=[];};
  for(const row of snapshot[collection]){
   if(rows.length&&stable({collection,rows:[...rows,row]}).length>PAGE_CHARS)flush();
   rows.push(row);if(stable({collection,rows}).length>PAGE_CHARS)throw Error('invalid_fact');
  }
  flush();
 }
 const entries=pages.map(({sha,collection})=>({sha:wireDigest(sha),collection}));
 const manifests=[];
 for(let index=0;index<entries.length;index+=24){
  const text=stable({manifest:entries.slice(index,index+24)}),sha=hash(text),id=recordId+':page:'+sha;
  manifests.push({id,text,sha,collection:'manifest'});
 }
 const descriptor={storage:'one-brain-pages-v2',root,manifests:manifests.map(({sha})=>wireDigest(sha))};
 pages.push(...manifests);
 const wire={...memory,profile:{...memory.profile,clientProfile:descriptor}};
 if(stable(wire).length>PAGE_CHARS)throw Error('invalid_fact');
 return {wire,pages};
}
async function mapProfilePages(items,work){
 const results=new Array(items.length);let next=0,failed=false;
 const settled=await Promise.allSettled(Array.from({length:Math.min(2,items.length)},async()=>{
  while(!failed){const index=next++;if(index>=items.length)return;try{results[index]=await work(items[index]);}catch(error){failed=true;throw error;}}
 }));
 const failure=settled.find(result=>result.status==='rejected');if(failure)throw failure.reason;return results;
}
async function decode(result,id,post){
 const decoded=decodeEnvelope(result,id);if(!decoded)return null;
 let raw=JSON.parse(decoded.metadata.text),snapshot=raw.profile?.clientProfile;
 if(snapshot?.storage==='one-brain-pages-v1'||snapshot?.storage==='one-brain-pages-v2'){
  if(snapshot.storage==='one-brain-pages-v2'){
   if(!Array.isArray(snapshot.manifests)||snapshot.manifests.length>40||new Set(snapshot.manifests).size!==snapshot.manifests.length)throw Error('brain_shape');
   const manifests=await mapProfilePages(snapshot.manifests,async wireSha=>{
    const sha=readDigest(wireSha);
    if(typeof sha!=='string'||!/^[a-f0-9]{64}$/.test(sha))throw Error('brain_shape');
    const pageId=id+':page:'+sha,item=decodeEnvelope(await post('/get',{namespace:NAMESPACE,id:pageId}),pageId,PROFILE_PAGE_KIND);
    if(!item||item.metadata.content_sha256!==sha||hash(item.metadata.text)!==sha)throw Error('brain_readback_mismatch');
    const chunk=JSON.parse(item.metadata.text);if(!object(chunk)||!Array.isArray(chunk.manifest)||chunk.manifest.length>24)throw Error('brain_shape');
    return chunk.manifest;
   });
   snapshot={...snapshot,pages:manifests.flat()};
  }
  if(!object(snapshot.root)||!Array.isArray(snapshot.pages)||snapshot.pages.length>960)throw Error('brain_shape');
  const full={...snapshot.root,...Object.fromEntries(PROFILE_COLLECTIONS.map(name=>[name,[]]))};
  const seen=new Set();
  const chunks=await mapProfilePages(snapshot.pages,async descriptor=>{
   const sha=object(descriptor)?readDigest(descriptor.sha):undefined;
   const page=object(descriptor)?{...descriptor,sha,id:descriptor.id??id+':page:'+sha}:descriptor;
   if(!object(page)||!PROFILE_COLLECTIONS.includes(page.collection)||!string(page.id,240)||!page.id.startsWith(id+':page:')||! /^[a-f0-9]{64}$/.test(page.sha)||seen.has(page.id))throw Error('brain_shape');
   seen.add(page.id);const item=decodeEnvelope(await post('/get',{namespace:NAMESPACE,id:page.id}),page.id,PROFILE_PAGE_KIND);
   if(!item||item.metadata.content_sha256!==page.sha||hash(item.metadata.text)!==page.sha)throw Error('brain_readback_mismatch');
   const chunk=JSON.parse(item.metadata.text);if(!object(chunk)||chunk.collection!==page.collection||!Array.isArray(chunk.rows))throw Error('brain_shape');
   return chunk;
  });
  for(const chunk of chunks)full[chunk.collection].push(...chunk.rows);
  raw={...raw,profile:{...raw.profile,clientProfile:full}};
 }
 const memory=cleanProfileMemory(raw);if(decoded.metadata.content_sha256!==hash(stable(memory)))throw Error('brain_readback_mismatch');
 return {memory,version:decoded.version};
}
/** Clearing needs the authenticated root version, not healthy historical children. */
function clearHead(result,id){
 const envelope=decodeEnvelope(result,id);if(!envelope)return null;
 let raw;try{raw=JSON.parse(envelope.metadata.text);}catch{raw=null;}
 const updatedAt=envelope.metadata.updated_at??raw?.updatedAt;
 if(!Number.isSafeInteger(updatedAt)||updatedAt<1||updatedAt>Date.now()+300000)throw Error('brain_shape');
 return {version:envelope.version,memory:raw?.cleared===true?{schemaVersion:1,updatedAt,cleared:true,profile:null}:{updatedAt,cleared:false}};
}
async function saveProfilePages(pages,post){
 await mapProfilePages(pages,async page=>{
  const current=decodeEnvelope(await post('/get',{namespace:NAMESPACE,id:page.id}),page.id,PROFILE_PAGE_KIND);
  if(current){if(current.metadata.content_sha256!==page.sha||current.metadata.text!==page.text)throw Error('brain_readback_mismatch');return;}
  const ack=await post('/upsert',{namespace:NAMESPACE,vectors:[{id:page.id,expected_version:null,metadata:{kind:PROFILE_PAGE_KIND,record_id:page.id,text:page.text,content_sha256:page.sha,origin:'busola-server-accepted-profile-page'}}]});
  const accepted=ack?.acknowledged?.find(v=>v.id===page.id);
  if(ack?.status!=='ok'||ack?.succeeded!==1||!string(accepted?.version,200))throw Error('brain_shape');
  const check=decodeEnvelope(await post('/get',{namespace:NAMESPACE,id:page.id}),page.id,PROFILE_PAGE_KIND);
  if(!check||check.version!==accepted.version||check.metadata.content_sha256!==page.sha||check.metadata.text!==page.text)throw Error('brain_readback_mismatch');
 });
}
const diagnostic=error=>error?.status?`http_${error.status}`:error?.name==='TimeoutError'?'timeout':error?.name==='AbortError'?'cancelled':['invalid_scope','invalid_fact','brain_shape','brain_readback_mismatch','credentials_unavailable'].includes(error?.message)?error.message:'unavailable';
export async function readSharedProfile(scope,options={}){
 let recordId;
 try{recordId=profileRecordId(scope);const post=operation(options,750);const result=await decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId,post);return result&&!result.memory.cleared?{status:'found',recordId,...result}:{status:'not_found',recordId,...(result?{version:result.version,updatedAt:result.memory.updatedAt}: {})};}
 catch(error){return {status:'unavailable',...(recordId?{recordId}:{}),diagnostic:diagnostic(error)};}
}
export async function saveSharedProfile(scope,input,options={}){
 let recordId,writeAttempted=false;
 try{
  recordId=profileRecordId(scope);const memory=cleanProfileMemory(input),text=stable(memory),post=operation(options,1500);
  const currentResult=await post('/get',{namespace:NAMESPACE,id:recordId});
  const current=memory.cleared===true?clearHead(currentResult,recordId):await decode(currentResult,recordId,post);
  if(current&&stable(current.memory)===text)return {status:'unchanged',recordId,version:current.version,updatedAt:current.memory.updatedAt};
  // Clear wins a same-millisecond tie; ordinary late writes cannot undo it.
  if(current&&current.memory.updatedAt>=memory.updatedAt&&!(memory.cleared===true&&current.memory.cleared!==true&&current.memory.updatedAt===memory.updatedAt))return {status:'superseded',recordId,version:current.version,updatedAt:current.memory.updatedAt};
  const {wire,pages}=profileWire(memory,recordId);
  // Immutable pages are verified before atomically replacing the canonical root.
  // A partial page upload never changes the visible shared profile.
  await saveProfilePages(pages,post);
  writeAttempted=true;
  const ack=await post('/upsert',{namespace:NAMESPACE,vectors:[{id:recordId,expected_version:current?.version??null,metadata:{kind:KIND,record_id:recordId,text:stable(wire),content_sha256:hash(text),updated_at:memory.updatedAt,origin:'busola-server-accepted-profile'}}]});
  const accepted=ack?.acknowledged?.find(v=>v.id===recordId);
  if(ack?.status!=='ok'||ack?.succeeded!==1||!string(accepted?.version,200))throw Error('brain_shape');
  const check=await decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId,post);
  if(!check||check.version!==accepted.version||stable(check.memory)!==text)throw Error('brain_readback_mismatch');
  return {status:'saved',recordId,version:check.version,updatedAt:memory.updatedAt,exactReadback:true};
 }catch(error){return {status:writeAttempted?'unconfirmed':'unavailable',...(recordId?{recordId}:{}),diagnostic:diagnostic(error)};}
}


export function clearSharedProfile(scope,options={}){return saveSharedProfile(scope,{updatedAt:options.updatedAt??Date.now(),cleared:true,profile:null},options);}
