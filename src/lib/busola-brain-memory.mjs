/** Exact, scoped One Brain memory for Busola. SQLite remains the local trip/price authority.
 * Only validated brief facts and a bounded outcome summary cross this adapter.
 * It never searches another traveler, stores raw chat, or calls an inference provider.
 */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const API='http://127.0.0.1:7100';
const NAMESPACE='cammy';
const VAULT='/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
const KIND='busola-traveler-brief-v1';
const string=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&new Date(v+'T12:00:00Z').toISOString().slice(0,10)===v;
const hash=text=>createHash('sha256').update(text).digest('hex');
function stable(value){return JSON.stringify(value);}
function factText(value,max){
 if(!string(value,max)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)||/\b(?:Bearer\s+[A-Za-z0-9._-]{12,}|(?:api[_ -]?key|access[_ -]?token|password|secret)\s*[:=]\s*\S+)/i.test(value))throw Error('invalid_fact');
 return value;
}
function strings(value,max=40){if(!Array.isArray(value)||value.length>max)throw Error('invalid_fact');return value.map(v=>factText(v,500));}
export function brainRecordId(scope,tripId){
 if(!object(scope)||!string(scope.tenantId,200)||!string(scope.travelerId,200)||(tripId!==undefined&&!string(tripId,200)))throw Error('invalid_scope');
 return `busola:traveler-brief:v1:${hash(stable([scope.tenantId,scope.travelerId,tripId??'general']))}`;
}
function cleanBrief(input){
 if(!object(input))throw Error('invalid_fact');
 const output={};
 for(const key of ['origin','destination']){
  const v=input[key];if(v!==null&&!string(v,160))throw Error('invalid_fact');output[key]=v===null?null:factText(v,160);
 }
 for(const key of ['startDate','endDate']){const v=input[key];if(v!==null&&!date(v))throw Error('invalid_fact');output[key]=v;}
 if(output.startDate&&output.endDate&&output.endDate<=output.startDate)throw Error('invalid_fact');
 for(const key of ['adults','children','rooms']){
  const v=input[key];if(v===undefined)continue;if(v!==null&&(!Number.isInteger(v)||v<0||v>60))throw Error('invalid_fact');output[key]=v;
 }
 const amount=input.budget;if(amount!==null&&(typeof amount!=='number'||!Number.isFinite(amount)||amount<=0||amount>10000000))throw Error('invalid_fact');output.budget=amount;
 const currency=input.currency;if(currency!==null&&!(typeof currency==='string'&&/^[A-Z]{3}$/.test(currency)))throw Error('invalid_fact');output.currency=currency;
 for(const key of ['interests','pinnedInterests','preferences'])if(input[key]!==undefined)output[key]=strings(input[key]);
 if(input.stops!==undefined){if(!Array.isArray(input.stops)||input.stops.length>5)throw Error('invalid_fact');output.stops=input.stops.map(v=>{if(!object(v)||!date(v.checkIn))throw Error('invalid_fact');return {city:factText(v.city,100),checkIn:v.checkIn};});}
 if(input.roomOccupancies!==undefined){if(!Array.isArray(input.roomOccupancies)||input.roomOccupancies.length>6||input.roomOccupancies.some(v=>!Number.isInteger(v)||v<1||v>6))throw Error('invalid_fact');output.roomOccupancies=[...input.roomOccupancies];}
 if(input.categories!==undefined){if(!Array.isArray(input.categories)||input.categories.length>4||input.categories.some(v=>!['flight','stay','transfer','activity'].includes(v)))throw Error('invalid_fact');output.categories=[...input.categories];}
 if(input.noExtras!==undefined){if(typeof input.noExtras!=='boolean')throw Error('invalid_fact');output.noExtras=input.noExtras;}
 return output;
}
function cleanSummary(input){
 if(input===undefined)return undefined;
 if(typeof input==='string')return factText(input,1500);
 if(!object(input))throw Error('invalid_fact');const output={};
 if(input.description!==undefined)output.description=factText(input.description,1500);
 if(input.complete!==undefined){if(typeof input.complete!=='boolean')throw Error('invalid_fact');output.complete=input.complete;}
 if(input.selectedOfferIds!==undefined)output.selectedOfferIds=strings(input.selectedOfferIds,40);
 if(input.sourceUrls!==undefined){output.sourceUrls=strings(input.sourceUrls,40).map(v=>{const u=new URL(v);if(!['https:','http:'].includes(u.protocol)||u.username||u.password||[...u.searchParams.keys()].some(k=>/token|password|api.?key|authorization/i.test(k)))throw Error('invalid_fact');return u.href;});}
 return output;
}
function cleanMemory(input){
 if(!object(input)||!Number.isSafeInteger(input.updatedAt)||input.updatedAt<1||input.updatedAt>Date.now()+300000)throw Error('invalid_fact');
 const output={schemaVersion:1,updatedAt:input.updatedAt,brief:cleanBrief(input.brief),notes:input.notes===undefined?[]:strings(input.notes)};
 if(input.cleared!==undefined){if(typeof input.cleared!=='boolean')throw Error('invalid_fact');output.cleared=input.cleared;}
 const summary=cleanSummary(input.summary);if(summary!==undefined)output.summary=summary;
 return output;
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
  signal.throwIfAborted();const headers={'Content-Type':'application/json',Authorization:'Bearer '+authorization()};let response;
  try{response=await fetcher(API+path,{method:'POST',redirect:'error',cache:'no-store',signal,headers,body:stable(body)});}
  catch(error){if(error instanceof TypeError&&error.message==='fetch failed')throw Error('brain_network');throw error;}
  if(!response.ok){const e=Error('brain_http');e.status=response.status;throw e;}
  const raw=await response.text();if(raw.length>64000)throw Error('brain_shape');const data=JSON.parse(raw);signal.throwIfAborted();return data;
 };
}
function decode(result,id){
 if(!object(result)||result.source!=='local')throw Error('brain_shape');
 if(result.match===null)return null;
 const m=result.match;if(!object(m)||m.id!==id||!string(m.version,200)||!object(m.metadata)||m.metadata.kind!==KIND||m.metadata.record_id!==id||typeof m.metadata.text!=='string'||m.metadata.text.length>32000)throw Error('brain_shape');
 const memory=cleanMemory(JSON.parse(m.metadata.text));if(m.metadata.content_sha256!==hash(stable(memory)))throw Error('brain_readback_mismatch');
 return {memory,version:m.version};
}
const diagnostic=error=>error?.status?`http_${error.status}`:error?.name==='TimeoutError'?'timeout':error?.name==='AbortError'?'cancelled':['invalid_scope','invalid_fact','brain_shape','brain_readback_mismatch','credentials_unavailable'].includes(error?.message)?error.message:'unavailable';
export async function readSharedBrief(scope,options={}){
 let recordId;
 try{recordId=brainRecordId(scope,options.tripId);const post=operation(options,750);const result=decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId);return result&&!result.memory.cleared?{status:'found',recordId,...result}:{status:'not_found',recordId,...(result?{version:result.version,updatedAt:result.memory.updatedAt}: {})};}
 catch(error){return {status:'unavailable',...(recordId?{recordId}:{}),diagnostic:diagnostic(error)};}
}
export async function saveSharedBrief(scope,input,options={}){
 let recordId,writeAttempted=false;
 try{
  recordId=brainRecordId(scope,options.tripId);const memory=cleanMemory(input),text=stable(memory);let post=operation(options,1500),current;
  try{current=decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId);}
  catch(error){
   // Only a failed pre-write transport read is replayable. A new internal
   // deadline never replaces the caller's cancellation or repeats an upsert.
   options.signal?.throwIfAborted();
   if(!(error?.name==='TimeoutError'||error?.message==='brain_network'||error?.status===503))throw error;
   post=operation(options,1500);
   current=decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId);
  }
  if(current&&stable(current.memory)===text)return {status:'unchanged',recordId,version:current.version,updatedAt:current.memory.updatedAt};
  // Clear wins a same-millisecond tie; ordinary late writes cannot undo it.
  if(current&&current.memory.updatedAt>=memory.updatedAt&&!(memory.cleared===true&&current.memory.cleared!==true&&current.memory.updatedAt===memory.updatedAt))return {status:'superseded',recordId,version:current.version,updatedAt:current.memory.updatedAt};
  writeAttempted=true;
  const ack=await post('/upsert',{namespace:NAMESPACE,vectors:[{id:recordId,expected_version:current?.version??null,metadata:{kind:KIND,record_id:recordId,text,content_sha256:hash(text),updated_at:memory.updatedAt,origin:'busola-server-validated-brief'}}]});
  const accepted=ack?.acknowledged?.find(v=>v.id===recordId);
  if(ack?.status!=='ok'||ack?.succeeded!==1||!string(accepted?.version,200))throw Error('brain_shape');
  const check=decode(await post('/get',{namespace:NAMESPACE,id:recordId}),recordId);
  if(!check||check.version!==accepted.version||stable(check.memory)!==text)throw Error('brain_readback_mismatch');
  return {status:'saved',recordId,version:check.version,updatedAt:memory.updatedAt,exactReadback:true};
 }catch(error){return {status:writeAttempted?'unconfirmed':'unavailable',...(recordId?{recordId}:{}),diagnostic:diagnostic(error)};}
}

/** Tombstone, not deletion: prevents a late accepted turn resurrecting a cleared trip. */
export async function clearSharedBrief(scope,options={}) {
 const updatedAt=options.updatedAt??Date.now();
 return saveSharedBrief(scope,{cleared:true,updatedAt,brief:{origin:null,destination:null,startDate:null,endDate:null,adults:null,children:null,rooms:null,budget:null,currency:null,interests:[],pinnedInterests:[],preferences:[]},notes:[]},options);
}
