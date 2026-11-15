import { store } from '@/lib/store';
import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { allowedOrigin, sandboxEnabled } from '@/lib/sandbox-guard.mjs';
import { withTravelerSession, requireTravelerContext, sessionCookie } from '@/lib/traveler-session';
import { BUSOLA_SMS_MAX_BODY, BUSOLA_CHANNEL_PERSONA, callCammyBusola, probeCammyChannels, sendCammySms, synthesizeCammySpeech, transcribeCammyAudio } from '@/lib/cammy-demo-channels.mjs';

export const dynamic='force-dynamic';
export const runtime='nodejs';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
function guard(request:Request){return !sandboxEnabled(process.env)?json({error:'Sandbox is not configured.'},503):!allowedOrigin(request.headers.get('origin'),process.env)?json({error:'Cross-origin request blocked.'},403):null;}
export async function GET(request:Request,{params}:{params:{action:string}}){
 const refused=guard(request);if(refused)return refused;
 if(params.action!=='status')return json({error:'Unknown channel action.'},404);
 return json(await probeCammyChannels({signal:request.signal}));
}
export async function POST(request:Request,{params}:{params:{action:string}}){
 const refused=guard(request);if(refused)return refused;
 return withTravelerSession(request,async()=>{
  if(params.action==='transcribe'){
   const size=Number(request.headers.get('content-length'));if(size>2097152)return json({error:'Recording exceeds two MB.'},413);
   const audio=new Uint8Array(await request.arrayBuffer());if(audio.length>2097152)return json({error:'Recording exceeds two MB.'},413);
   const result=await transcribeCammyAudio(audio,{signal:request.signal});return json(result,result.ok?200:502);
  }
  let body;try{const text=await request.text();if(text.length>12000)return json({error:'Request too large.'},413);body=JSON.parse(text);if(!body||typeof body!=='object'||Array.isArray(body))throw Error();}catch{return json({error:'Invalid request.'},400);}
  if(params.action==='speak'){
   const result=await synthesizeCammySpeech(body.text,{signal:request.signal});
   return result.ok&&result.audio?new Response(Buffer.from(result.audio),{headers:{'Content-Type':'audio/wav','Cache-Control':'no-store'}}):json(result,502);
  }
  if(!['sms','call'].includes(params.action))return json({error:'Unknown channel action.'},404);
  const calling=params.action==='call';
  if(typeof body.to!=='string'||!/^\+[1-9]\d{7,14}$/.test(body.to))return json({error:'Enter the customer’s international phone number.'},400);
  if(calling?(typeof body.purpose!=='string'||!body.purpose.trim()||body.purpose.length>600):(typeof body.text!=='string'||!body.text.trim()||body.text.length>BUSOLA_SMS_MAX_BODY))return json({error:calling?'Describe the call purpose in up to 600 characters.':`The SMS text can contain up to ${BUSOLA_SMS_MAX_BODY} characters.`},400);
  if(calling&&body.tripId!==undefined&&(typeof body.tripId!=='string'||!store.getTrip(body.tripId)))return json({error:'This saved trip could not be found.'},404);
  const cookie=calling?sessionCookie(request):null;
  if(calling&&!cookie)return json({error:'Open your Busola trip before requesting its call.'},409);
  // A scoped durable pending receipt is written before touching the existing
  // Cammy sender. A timeout is unknown, never an invitation to send twice.
  const id=body.requestId;if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(id))return json({error:'A stable request ID is required.'},400);
  const key=`cammy-${params.action}:${id}`,{repository,scope}=requireTravelerContext(),existing=repository.read(scope,'channel-action',key);
  if(existing)return json(existing.value);
  const receipt={requestId:id,receiptId:randomUUID(),origin:'busola-sandbox',persona:BUSOLA_CHANNEL_PERSONA,state:'pending',ok:false};
  try{repository.write(scope,'channel-action',key,receipt,0);}catch(error){
   if((error as {code?:string}).code!=='version_conflict')throw error;
   return json(repository.read(scope,'channel-action',key)?.value??receipt);
  }
  const result=calling?await callCammyBusola({to:body.to,sessionCookie:cookie!,purpose:body.purpose,...(body.tripId?{tripId:body.tripId}:{})},{signal:request.signal}):await sendCammySms({to:body.to,body:body.text},{signal:request.signal});
  const final={...receipt,...result};repository.write(scope,'channel-action',key,final,1);return json(final,result.ok?200:result.state==='unknown'?202:502);
 });
}
