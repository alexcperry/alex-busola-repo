import {randomUUID} from 'node:crypto';
import {sandboxEnabled} from './sandbox-guard.mjs';
import {speechProfile} from './sandbox-speech-profile.mjs';

export const VOICE_LIMITS=Object.freeze({seconds:1800,idleSeconds:1800,startsPerHour:30,speechCalls:24,speechCharacters:6000,charactersPerCall:800});
// busola-travel-concierge-claire face — generated 2026-10-25 from claire_16x9_1920x1080 (2).png
// source SHA-256 b3285f7ef9f0d7d9ac6aa3af4369dd1c765fb84b0882b08cb0c42259b678ab99
// previous: 1e9fba1e-6339-4761-bc74-4dd49d139a66 (rejected by owner 2026-10-24)
const FACE_ID='637d40af-0356-48a8-84ff-78be4a867064';
const APPROVED_VOICE_ID='EST9Ui6982FZPSi7gCHi';
const cookieName='busola_sandbox_voice';
const noStore={'Cache-Control':'no-store'};
const json=(body,status=200,headers={})=>Response.json(body,{status,headers:{...noStore,...headers}});
const cookie=(id,age)=>`${cookieName}=${id}; Path=/api/voice; HttpOnly; SameSite=Strict; Max-Age=${age}; Expires=${age===0?'Thu, 01 Jan 1970 00:00:00 GMT':new Date(Date.now()+age*1000).toUTCString()}`;

// One private sandbox process, no LiveKit keys/room/worker and no transactions.
// Dependency injection keeps all guard and provider tests completely offline.
export function createVoiceService({env,secrets,fetcher=fetch,now=Date.now,id=randomUUID,normalizeSpeech=text=>text,noiseConfig=()=>/** @type {unknown} */(null)}){
 let lease=null;
 let starts=[];
 function close(expected=lease){if(lease!==expected)return;lease?.speechAbort?.abort();lease=null;}
 function current(req){
  if(lease && lease.expires<=now())close();
  const value=(req.headers.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(`${cookieName}=`))?.slice(cookieName.length+1);
  return lease && value===lease.id ? lease:null;
 }
 function configured(){
  const keys=secrets();
  const missing=['DEEPGRAM_API_KEY','ELEVENLABS_API_KEY','SIMLI_API_KEY'].filter(key=>!keys[key]);
  if(env.SANDBOX_VOICE_ID!==APPROVED_VOICE_ID)missing.push('SANDBOX_VOICE_ID');
  return {keys,missing};
 }
 return async function handle(req,action){
  if(!sandboxEnabled(env)||env.SANDBOX_VOICE_ENABLED!=='1')return json({error:'Sandbox voice is disabled.'},403);
  const origin=`http://127.0.0.1:${env.SANDBOX_PORT}`;
  if(req.headers.get('host')!==`127.0.0.1:${env.SANDBOX_PORT}`)return json({error:'Sandbox host required.'},403);
  if(req.method==='GET'&&action==='status'){
   const {missing}=configured();
   let profile;try{profile=speechProfile(env);}catch{return json({error:'Unsupported sandbox speech configuration.'},503);}
   return json({sandbox:true,inputTransport:env.SANDBOX_NOISE_INPUT==='1'?'livekit-noise':'deepgram',configured:missing.length===0,missing,transport:'browser-direct',speechModel:profile.model,sampleRate:profile.sampleRate,limits:VOICE_LIMITS,providerAccessVerified:false});
  }
  if(req.headers.get('origin')!==origin||req.headers.get('x-sandbox-voice')!=='1')return json({error:'Same-origin sandbox request required.'},403);
  if(req.method==='DELETE'&&action==='session'){
   if(current(req))close();
   return json({stopped:true},200,{'Set-Cookie':cookie('',0)});
  }
  if(req.method!=='POST'||!['session','transcription-token','speech'].includes(action))return json({error:'Voice operation not allowed.'},403);
  if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'JSON required.'},415);
  const raw=await req.text();if(raw.length>5000)return json({error:'Request too large.'},413);
  let body;try{body=JSON.parse(raw);}catch{return json({error:'Invalid JSON.'},400);}
  const {keys,missing}=configured();
  if(missing.length)return json({error:'Voice setup incomplete.',missing},503);
  let profile;try{profile=speechProfile(env);}catch{return json({error:'Unsupported sandbox speech configuration.'},503);}
  let requestLease=null,requestSpeechAbort=null;
  try{
   if(action==='session'){
    if(body?.consent!==true)return json({error:'Start voice must explicitly accept microphone/media use.'},400);
    if(lease&&lease.expires>now())return json({error:'Another sandbox voice session is active. Stop it or wait for the thirty-minute limit.'},409);
    close();starts=starts.filter(t=>now()-t<3600000);
    if(starts.length>=VOICE_LIMITS.startsPerHour)return json({error:'Thirty sandbox starts per hour reached. No automatic extra session will be opened.'},429);
    const active={id:id(),expires:now()+VOICE_LIMITS.seconds*1000,speechCalls:0,characters:0,sttMinted:false,speechAbort:null};
    requestLease=active;lease=active;starts.push(now());
    const response=await fetcher('https://api.simli.ai/compose/token',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','x-simli-api-key':keys.SIMLI_API_KEY},body:JSON.stringify({faceId:FACE_ID,handleSilence:true,maxSessionLength:VOICE_LIMITS.seconds,maxIdleTime:VOICE_LIMITS.idleSeconds}),signal:AbortSignal.any([req.signal,AbortSignal.timeout(15000)])});
    if(!response.ok){close(active);return json({error:`Simli did not authorize this session (HTTP ${response.status}). No automatic retry.`},502);}
    const data=await response.json();if(typeof data.session_token!=='string'||!data.session_token)throw Error('Missing renderer token');
    if(lease!==active||req.signal.aborted)throw Error('Session canceled');
    return json({sandbox:true,session_token:data.session_token,seconds:VOICE_LIMITS.seconds,expiresAt:active.expires},200,{'Set-Cookie':cookie(active.id,VOICE_LIMITS.seconds)});
   }
   const active=current(req);if(!active)return json({error:'Start a new sandbox voice session.'},401);
   requestLease=active;
   if(action==='transcription-token'){
    if(active.sttMinted)return json({error:'Speech token already issued. Automatic reconnect is disabled.'},409);
    active.sttMinted=true;
    const response=await fetcher('https://api.deepgram.com/v1/auth/grant',{method:'POST',redirect:'error',headers:{Authorization:`Token ${keys.DEEPGRAM_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({ttl_seconds:VOICE_LIMITS.seconds}),signal:AbortSignal.any([req.signal,AbortSignal.timeout(10000)])});
    if(!response.ok)return json({error:`Deepgram did not authorize a temporary speech token (HTTP ${response.status}). The API key is never sent to the browser.`},502);
    const data=await response.json();if(typeof data.access_token!=='string'||!data.access_token)throw Error('Missing temporary STT token');
    if(lease!==active||req.signal.aborted)return json({error:'Session ended.'},410);
    return json({access_token:data.access_token,expires_in:data.expires_in||VOICE_LIMITS.seconds});
   }
   if(typeof body?.text!=='string'||!body.text.trim()||body.text.length>VOICE_LIMITS.charactersPerCall)return json({error:'Speech text must be 1–800 characters.'},400);
   if(active.speechAbort)return json({error:'A speech request is already active.'},409);
   if(++active.speechCalls>VOICE_LIMITS.speechCalls || (active.characters+=body.text.length)>VOICE_LIMITS.speechCharacters)return json({error:'Sandbox speech usage limit reached. Stop voice.'},429);
   const abort=new AbortController();requestSpeechAbort=abort;active.speechAbort=abort;
   const signal=AbortSignal.any([req.signal,abort.signal,AbortSignal.timeout(20000)]);
   const response=await fetcher(`https://api.elevenlabs.io/v1/text-to-speech/${env.SANDBOX_VOICE_ID}/stream?output_format=${profile.format}`,{method:'POST',redirect:'error',headers:{'xi-api-key':keys.ELEVENLABS_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({text:normalizeSpeech(body.text),model_id:profile.model,voice_settings:profile.settings}),signal});
   if(!response.ok||!response.body){active.speechAbort=null;return json({error:`Speech generation failed (HTTP ${response.status}). No automatic retry.`},502);}
   const reader=response.body.getReader();
   const stream=new ReadableStream({
    async pull(controller){try{const {done,value}=await reader.read();if(done){active.speechAbort=null;controller.close();}else controller.enqueue(value);}catch{active.speechAbort=null;controller.error(Error('Speech stream interrupted.'));}},
    async cancel(){abort.abort();active.speechAbort=null;await reader.cancel().catch(()=>{});}
   });
   return new Response(stream,{headers:{...noStore,'Content-Type':'audio/pcm','X-Audio-Sample-Rate':'16000'}});
  }catch{
   if(action==='session')close(requestLease);
   else if(requestSpeechAbort&&requestLease?.speechAbort===requestSpeechAbort)requestLease.speechAbort=null;
   return json({error:'Voice connection did not complete. Stop and retry manually; no automatic provider retry was started.'},502);
  }
 };
}
