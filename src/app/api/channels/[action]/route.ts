import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { allowedOrigin, sandboxEnabled } from '@/lib/sandbox-guard.mjs';
import { withTravelerSession, requireTravelerContext } from '@/lib/traveler-session';
import { probeCammyChannels, sendCammySms, synthesizeCammySpeech, transcribeCammyAudio } from '@/lib/cammy-demo-channels.mjs';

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
  if(params.action!=='sms')return json({error:'Unknown channel action.'},404);
  if(typeof body.to!=='string'||!/^\+[1-9]\d{7,14}$/.test(body.to)||typeof body.text!=='string'||!body.text.trim()||body.text.length>1600)return json({error:'Enter an international phone number and a message of up to 1,600 characters.'},400);
  // A scoped durable pending receipt is written before touching the existing
  // Cammy sender. A timeout is unknown, never an invitation to send twice.
  const id=body.requestId;if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(id))return json({error:'A stable request ID is required.'},400);
  const key=`cammy-sms:${id}`,{repository,scope}=requireTravelerContext(),existing=repository.read(scope,'channel-action',key);
  if(existing)return json(existing.value);
  const receipt={requestId:id,receiptId:randomUUID(),state:'pending',ok:false};
  try{repository.write(scope,'channel-action',key,receipt,0);}catch(error){
   if((error as {code?:string}).code!=='version_conflict')throw error;
   return json(repository.read(scope,'channel-action',key)?.value??receipt);
  }
  const result=await sendCammySms({to:body.to,body:body.text},{signal:request.signal});
  const final={...receipt,...result};repository.write(scope,'channel-action',key,final,1);return json(final,result.ok?200:result.state==='unknown'?202:502);
 });
}
