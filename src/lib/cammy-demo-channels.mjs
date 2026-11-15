/** Server-only adapters to existing Cammy services. No model selection. Outward actions require the caller’s explicit action. */
import {readFileSync} from 'node:fs';
export const BUSOLA_CHANNEL_PERSONA='Cammy Busola Travel Agent';
export const BUSOLA_SMS_MAX_BODY=1600-(BUSOLA_CHANNEL_PERSONA+': ').length;
const VAULT='/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
function token(readVault=()=>readFileSync(VAULT,'utf8'),name='ADMIN_TOKEN') {
  const values=readVault().split(/\r?\n/).filter(l=>new RegExp('^\\s*'+name+'\\s*=').test(l)).map(l=>l.slice(l.indexOf('=')+1).trim().replace(/^(['"])(.*)\1$/,'$2'));
  return values.length===1&&values[0]?values[0]:null;
}
async function bounded(response,max) {
  if(!response.body)throw new Error('empty');
  const reader=response.body.getReader();let size=0;const chunks=[];
  try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max)throw new Error('limit');chunks.push(value);}}
  finally {await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks);
}
function opts(options,ms) {return {fetcher:options.fetcher??fetch,signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms)};}
export async function sendCammySms({to,body},options={}) {
  if(typeof to!=='string'||!/^\+[1-9]\d{7,14}$/.test(to)||typeof body!=='string'||!body.trim()||body.length>BUSOLA_SMS_MAX_BODY)return {ok:false,state:'rejected',error:'invalid_sms'};
  let key;try{key=token(options.readVault);}catch{}
  if(!key)return {ok:false,state:'unavailable',error:'sms_not_configured'};
  const {fetcher,signal}=opts(options,22000);
  try {
    const r=await fetcher('http://127.0.0.1:8787/api/sms/send',{method:'POST',redirect:'error',signal,headers:{'content-type':'application/json','x-admin-token':key},body:JSON.stringify({to,body:BUSOLA_CHANNEL_PERSONA+': '+body})});
    if(!r.ok)return {ok:false,state:r.status===401?'unavailable':'unknown',error:r.status===401?'sms_auth_unavailable':'sms_outcome_unknown'};
    const j=JSON.parse((await bounded(r,65536)).toString());
    if(j.ok!==true||!/^SM[0-9a-f]{32}$/i.test(j.sid??'')||!['accepted','queued','sending','sent','delivered'].includes(j.status))return {ok:false,state:'unknown',error:'sms_receipt_unverified'};
    return {ok:true,state:j.status==='delivered'?'delivered':'accepted',messageSid:j.sid,providerStatus:j.status};
  }catch{return {ok:false,state:'unknown',error:'sms_outcome_unknown'};}
}
function wav(bytes) {return bytes.length>=44&&Buffer.from(bytes).toString('ascii',0,4)==='RIFF'&&Buffer.from(bytes).toString('ascii',8,12)==='WAVE';}
export async function transcribeCammyAudio(audio,options={}) {
  if(!(audio instanceof Uint8Array)||audio.length>2*1024*1024||!wav(audio))return {ok:false,error:'invalid_wav'};
  const {fetcher,signal}=opts(options,15000);const form=new FormData();form.set('file',new Blob([audio],{type:'audio/wav'}),'segment.wav');form.set('response_format','json');form.set('temperature','0');
  try{const r=await fetcher('http://127.0.0.1:7460/inference',{method:'POST',body:form,signal,redirect:'error'});if(!r.ok)return {ok:false,error:'transcription_unavailable'};const j=JSON.parse((await bounded(r,65536)).toString());return typeof j.text==='string'&&j.text.trim()?{ok:true,text:j.text.trim()}:{ok:false,error:'transcription_empty'};}catch{return {ok:false,error:'transcription_unavailable'};}
}
export async function synthesizeCammySpeech(text,options={}) {
  if(typeof text!=='string'||!text.trim()||text.length>2000)return {ok:false,error:'invalid_speech_text'};
  const {fetcher,signal}=opts(options,15000);
  try{const r=await fetcher('http://127.0.0.1:7450/tts',{method:'POST',signal,redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({text,voice:'af_heart',speed:1})});if(!r.ok)return {ok:false,error:'speech_unavailable'};const audio=await bounded(r,8*1024*1024);return wav(audio)?{ok:true,audio,contentType:'audio/wav'}:{ok:false,error:'speech_invalid_audio'};}catch{return {ok:false,error:'speech_unavailable'};}
}
export async function probeCammyChannels(options={}) {
  const {fetcher,signal}=opts(options,2500);
  const health=async url=>{try{const r=await fetcher(url,{signal,redirect:'error'});if(!r.ok)return false;const j=JSON.parse((await bounded(r,65536)).toString());return j.ok===true||j.status==='ok'||j.status==='healthy';}catch{return false;}};
  const [orchestrator,stt,tts]=await Promise.all(['http://127.0.0.1:8787/health','http://127.0.0.1:7460/health','http://127.0.0.1:7450/health'].map(health));
  let configured=false;try{configured=!!token(options.readVault);}catch{}
  let phone=null;try{const r=await fetcher('http://127.0.0.1:7465/busola/phone/health',{signal,redirect:'error'});if(r.ok)phone=JSON.parse((await bounded(r,65536)).toString());}catch{}
  const phoneReady=!!(phone?.ready===true&&phone?.numberConfigured===true&&phone?.persona===BUSOLA_CHANNEL_PERSONA);
  return {sms:{configured,serviceHealthy:orchestrator,deliveryVerified:false},transcription:{serviceHealthy:stt},speech:{serviceHealthy:tts},telephony:{connected:phoneReady&&configured,adapterHealthy:phoneReady,configured:configured&&phone?.numberConfigured===true,persona:BUSOLA_CHANNEL_PERSONA,callVerified:false,reason:phoneReady&&configured?'Busola outbound adapter is ready; no call has been verified':'Busola outbound adapter is unavailable or not configured'}};
}

/** Busola origin/persona are fixed by this server-owned adapter endpoint. */
export async function callCammyBusola({to,sessionCookie,purpose,tripId},options={}) {
  if((tripId!==undefined&&(typeof tripId!=='string'||! /^[A-Za-z0-9_-]{1,120}$/.test(tripId)))||typeof to!=='string'||!/^\+[1-9]\d{7,14}$/.test(to)||typeof sessionCookie!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(sessionCookie)||typeof purpose!=='string'||!purpose.trim()||purpose.length>600)return {ok:false,state:'rejected',error:'invalid_call'};
  let key;try{key=token(options.readVault,'ADMIN_TOKEN');}catch{}
  if(!key)return {ok:false,state:'unavailable',error:'phone_not_configured'};
  const {fetcher,signal}=opts(options,15000);
  try{
    const r=await fetcher('http://127.0.0.1:7465/busola/phone/outbound',{method:'POST',redirect:'error',signal,headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify({to,sessionCookie,purpose,...(tripId?{tripId}:{}),origin:'busola-sandbox',persona:BUSOLA_CHANNEL_PERSONA})});
    if(!r.ok)return {ok:false,state:r.status===403||r.status===401?'unavailable':'unknown',error:r.status===403||r.status===401?'phone_auth_unavailable':'call_outcome_unknown'};
    const j=JSON.parse((await bounded(r,65536)).toString());
    if(!/^CA[0-9a-f]{32}$/i.test(j.callSid??'')||j.persona!==BUSOLA_CHANNEL_PERSONA||!['queued','ringing','in-progress'].includes(j.status))return {ok:false,state:'unknown',error:'call_receipt_unverified'};
    return {ok:true,state:'call_requested',callSid:j.callSid,providerStatus:j.status,persona:BUSOLA_CHANNEL_PERSONA,connectedToHuman:false};
  }catch{return {ok:false,state:'unknown',error:'call_outcome_unknown'};}
}
