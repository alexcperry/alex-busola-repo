import type {ConsultationEvent} from './contract';
export type {ConsultationEvent} from './contract';
import type {TravelTeamUpdate} from './travel-team-types';
/** SSE transports actual progress and the final JSON response; comments only keep the connection open. */
const LIMIT=1_000_000;
const validStage=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=64&&!/[^\x20-\x7e]/.test(v);
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const validTeam=(v:unknown):v is TravelTeamUpdate=>object(v)&&typeof v.jobId==='string'&&v.jobId.length<=100&&Number.isSafeInteger(v.sequence)&&Number(v.sequence)>0&&Number.isFinite(v.at)&&['researching','coordinating','complete'].includes(String(v.stage))&&object(v.brief)&&Array.isArray(v.specialists)&&v.specialists.length<=4&&v.specialists.every(s=>object(s)&&['flight','stay','transfer','activity'].includes(String(s.specialist))&&['queued','researching','reasoning','complete','failed'].includes(String(s.status))&&typeof s.summary==='string'&&Array.isArray(s.offerIds)&&Array.isArray(s.cautions))&&Array.isArray(v.sourcedOptions)&&v.sourcedOptions.length<=30;
class ChatStreamError extends Error {}
const committedCore=(v:Record<string,unknown>)=>JSON.stringify(Object.fromEntries(Object.entries(v).filter(([key])=>!['profileLearning','sharedMemory'].includes(key))));
const validConsultation=(v:unknown):v is ConsultationEvent=>object(v)&&v.kind==='consultation'&&typeof v.requestId==='string'&&typeof v.turnId==='string'&&Number.isSafeInteger(v.revision)&&Number(v.revision)>0&&typeof v.deliveryId==='string'&&typeof v.reply==='string'&&v.reply.trim().length>0&&v.reply.length<=240&&typeof v.question==='boolean';
const unavailable={error:'The chat service is temporarily unavailable. Please try again.'};

export function createChatEventStream(requestSignal:AbortSignal,work:(signal:AbortSignal,emitProgress:(stage:string)=>void,emitTeam:(update:TravelTeamUpdate)=>void,emitAccepted:(body:unknown)=>void,emitConsultation:(event:ConsultationEvent)=>void)=>Promise<Response>):Response {
 const encoder=new TextEncoder(),active=new AbortController();
 let controller:ReadableStreamDefaultController<Uint8Array>,closed=false,timer:ReturnType<typeof setInterval>|undefined;
 const finish=(reason?:unknown,error=false)=>{
  if(closed)return;closed=true;
  if(timer!==undefined)clearInterval(timer);
  requestSignal.removeEventListener('abort',onAbort);
  if(reason!==undefined&&!active.signal.aborted)active.abort(reason);
  try{if(error)controller.error(reason);else controller.close();}catch{}
 };
 const onAbort=()=>finish(requestSignal.reason??new DOMException('Request cancelled.','AbortError'),true);
 const send=(event:string,data:unknown)=>{
  if(closed||active.signal.aborted)return;
  const bytes=encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  if(bytes.byteLength>LIMIT)throw new ChatStreamError('Reply too large.');
  controller.enqueue(bytes);
 };
 const stream=new ReadableStream<Uint8Array>({
  start(out){
   controller=out;
   if(requestSignal.aborted){onAbort();return;}
   requestSignal.addEventListener('abort',onAbort,{once:true});
   send('started',{});
   timer=setInterval(()=>{if(!closed&&!active.signal.aborted)controller.enqueue(encoder.encode(': keepalive\n\n'));},8000);
   void Promise.resolve().then(async()=>{
    if(closed||active.signal.aborted)return;
    try{
     const final=await work(active.signal,stage=>{if(validStage(stage))send('progress',{stage});},update=>{if(validTeam(update))send('team',update);},body=>send('accepted',body),event=>{if(!validConsultation(event))throw new ChatStreamError('Invalid consultation.');send('consultation',event);});
     if(closed||active.signal.aborted)return;
     const raw=await final.text();
     if(closed||active.signal.aborted)return;
     if(encoder.encode(raw).byteLength>LIMIT)throw new ChatStreamError('Reply too large.');
     send('result',{status:final.status,body:raw.trim()?JSON.parse(raw):null});finish();
    }catch{
     if(closed||active.signal.aborted)return;
     try{send('result',{status:503,body:unavailable});}finally{finish();}
    }
   });
  },
  cancel(reason){finish(reason??new DOMException('Request cancelled.','AbortError'));},
 });
 return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','X-Accel-Buffering':'no','Connection':'keep-alive'}});
}

export async function readChatEventStream(response:Response,{signal,onProgress,onTeamUpdate,onAcceptedResult,onConsultationResult}:{signal?:AbortSignal;onConsultationResult?:(event:ConsultationEvent)=>void;onProgress?:(stage:string)=>void;onTeamUpdate?:(update:TravelTeamUpdate)=>void;onAcceptedResult?:(body:unknown)=>void}={}):Promise<unknown> {
 const errorFor=(body:unknown,status:number)=>new ChatStreamError(object(body)&&typeof body.error==='string'?body.error.slice(0,500):`The chat request failed (${status}). Please try again.`);
 signal?.throwIfAborted();
 // Existing JSON responses remain JSON; a broken SSE response never falls through here.
 if(!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')){
  let body:unknown;try{body=await response.json();}catch{throw new ChatStreamError('The chat response was invalid. Please try again.');}
  signal?.throwIfAborted();if(!response.ok||(object(body)&&body.error))throw errorFor(body,response.status);return body;
 }
 if(!response.body)throw new ChatStreamError('The chat stream was empty. Please try again.');
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let buffer='',event='',data:string[]=[],bytes=0,ended=false,results=0,result:unknown,resultStatus=0,accepted:Record<string,unknown>|undefined,consultation:ConsultationEvent|undefined;
 const invalid=()=>new ChatStreamError('The chat stream was invalid. Please try again.');
 const dispatch=()=>{
  signal?.throwIfAborted();
  if(!data.length){if(event)throw invalid();return;}
  if(results)throw invalid();
  let value:unknown;try{value=JSON.parse(data.join('\n'));}catch{throw invalid();}
  if(event==='started'){if(!object(value))throw invalid();}
  else if(event==='progress'){if(!object(value)||!validStage(value.stage))throw invalid();onProgress?.(value.stage);}
  else if(event==='team'){if(!validTeam(value))throw invalid();onTeamUpdate?.(value);}
  else if(event==='consultation'){
   if(!response.ok||!validConsultation(value))throw invalid();
   if(consultation){if(['requestId','turnId','revision','deliveryId','reply','kind','question'].some(key=>consultation![key as keyof ConsultationEvent]!==value[key as keyof ConsultationEvent]))throw invalid();}
   else{if(accepted)throw invalid();consultation=value;onConsultationResult?.(value);}
  }
  else if(event==='accepted'){
   if(!response.ok)throw invalid();
   if(accepted||!object(value)||typeof value.conversationToken!=='string'||!value.conversationToken||typeof value.reply!=='string'||!value.reply.trim()||value.aiStatus!=='ready')throw invalid();
   accepted=value;onAcceptedResult?.(value);
  }
  else if(event==='result'){
   if(!object(value)||!Number.isInteger(value.status)||Number(value.status)<100||Number(value.status)>599||!Object.prototype.hasOwnProperty.call(value,'body'))throw invalid();
   if(accepted&&(!object(value.body)||committedCore(value.body)!==committedCore(accepted)||Number(value.status)>=400))throw invalid();
   results++;result=value.body;resultStatus=Number(value.status);
  }else throw invalid();
  event='';data=[];
 };
 const line=(value:string)=>{
  if(!value){dispatch();return;}if(value.startsWith(':'))return;
  const colon=value.indexOf(':'),field=colon<0?value:value.slice(0,colon),content=colon<0?'':value.slice(colon+1).replace(/^ /,'');
  if(field==='event')event=content;else if(field==='data')data.push(content);
 };
 const consume=(final=false)=>{
  while(true){
   const match=/\r\n|\r|\n/.exec(buffer);if(!match)return;
   if(!final&&match[0]==='\r'&&match.index===buffer.length-1)return;
   const value=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);line(value);
  }
 };
 const abort=()=>{void reader.cancel(signal?.reason).catch(()=>undefined);};
 signal?.addEventListener('abort',abort,{once:true});
 try{
  while(true){
   signal?.throwIfAborted();const chunk=await reader.read();signal?.throwIfAborted();
   if(chunk.done){ended=true;buffer+=decoder.decode();consume(true);break;}
   bytes+=chunk.value.byteLength;if(bytes>LIMIT)throw new ChatStreamError('The chat response was too large. Please try again.');
   buffer+=decoder.decode(chunk.value,{stream:true});consume();
  }
  if(buffer||data.length||event||results!==1)throw new ChatStreamError('The chat stream ended before a complete reply arrived. Please try again.');
  if(!response.ok||resultStatus>=400||(object(result)&&result.error))throw errorFor(result,!response.ok?response.status:resultStatus);
  return result;
 }catch(error){
  signal?.throwIfAborted();if(accepted)return accepted;if(error instanceof ChatStreamError)throw error;
  throw new ChatStreamError('The chat stream was interrupted. Please try again.');
 }finally{
  signal?.removeEventListener('abort',abort);if(!ended)void reader.cancel().catch(()=>undefined);reader.releaseLock();
 }
}
