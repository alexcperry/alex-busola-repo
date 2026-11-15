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
 const ms=Number.isSafeInteger(options.timeoutMs)?Math.max(1,Math.min(5000,options.timeoutMs)):defaultMs;
 const deadline=AbortSignal.timeout(ms);const signal=options.signal?AbortSignal.any([options.signal,deadline]):deadline;
 const fetcher=options.fetcher??fetch,authorization=options.authorize??token;
 return async(path,body)=>{
  signal.throwIfAborted();const response=await fetcher(API+path,{method:'POST',redirect:'error',cache:'no-store',signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+authorization()},body:stable(body)});
  if(!response.ok){const e=Error('brain_http');e.status=response.status;throw e;}
  const raw=await response.text();if(raw.length>64000)throw Error('brain_shape');const data=JSON.parse(raw);signal.throwIfAborted();return data;
 };
}
function decode(result,id){
 if(!object(result)||result.source!=='local')throw Error('brain_shape');
 if(result.match===null)return null;
 const m=result.match;if(!object(m)||m.id!==id||!string(m.version,200)||!object(m.metadata)||m.metadata.kind!==KIND||m.metadata.record_id!==id||typeof m.metadata.text!=='string'||m.metadata.text.length>32000)throw Error('brain_shape');
 const memory=cleanProfileMemory(JSON.parse(m.metadata.text));if(m.metadata.content_sha256!==hash(stable(memory)))throw Error('brain_readback_mismatch');
 return {memory,version:m.version};
}
const diagnostic=error=>error?.status?`http_${error.status}`:error?.name==='TimeoutError'?'timeout':error?.name==='AbortError'?'cancelled':['invalid_scope','invalid_fact','brain_shape','brain_readback_mismatch','credentials_unavailable'].includes(error?.message)?error.message:'unavailable';
export async function readSharedProfile(scope,options={}){
 let recordId;
 try{recordId=profileRecordId(scope);const post=operation(options,750);const result=decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId);return result&&!result.memory.cleared?{status:'found',recordId,...result}:{status:'not_found',recordId,...(result?{version:result.version,updatedAt:result.memory.updatedAt}: {})};}
 catch(error){return {status:'unavailable',...(recordId?{recordId}:{}),diagnostic:diagnostic(error)};}
}
export async function saveSharedProfile(scope,input,options={}){
 let recordId,writeAttempted=false;
 try{
  recordId=profileRecordId(scope);const memory=cleanProfileMemory(input),text=stable(memory),post=operation(options,1500);
  const current=decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId);
  if(current&&stable(current.memory)===text)return {status:'unchanged',recordId,version:current.version,updatedAt:current.memory.updatedAt};
  // Clear wins a same-millisecond tie; ordinary late writes cannot undo it.
  if(current&&current.memory.updatedAt>=memory.updatedAt&&!(memory.cleared===true&&current.memory.cleared!==true&&current.memory.updatedAt===memory.updatedAt))return {status:'superseded',recordId,version:current.version,updatedAt:current.memory.updatedAt};
  writeAttempted=true;
  const ack=await post('/upsert',{namespace:NAMESPACE,vectors:[{id:recordId,expected_version:current?.version??null,metadata:{kind:KIND,record_id:recordId,text,content_sha256:hash(text),updated_at:memory.updatedAt,origin:'busola-server-accepted-profile'}}]});
  const accepted=ack?.acknowledged?.find(v=>v.id===recordId);
  if(ack?.status!=='ok'||ack?.succeeded!==1||!string(accepted?.version,200))throw Error('brain_shape');
  const check=decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId);
  if(!check||check.version!==accepted.version||stable(check.memory)!==text)throw Error('brain_readback_mismatch');
  return {status:'saved',recordId,version:check.version,updatedAt:memory.updatedAt,exactReadback:true};
 }catch(error){return {status:writeAttempted?'unconfirmed':'unavailable',...(recordId?{recordId}:{}),diagnostic:diagnostic(error)};}
}


export function clearSharedProfile(scope,options={}){return saveSharedProfile(scope,{updatedAt:options.updatedAt??Date.now(),cleared:true,profile:null},options);}
