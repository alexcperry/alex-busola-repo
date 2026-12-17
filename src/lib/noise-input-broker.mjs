/** Optional input-only noise isolation. Does not own conversation, memory, TTS or avatar. */
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {parseSecretValue,readSecret} from './runtime-config.mjs';
export const NOISE_AGENT='busola-noise-input-v1';
const seconds=1800;
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const NOISE_KEYS=['LIVEKIT_URL','LIVEKIT_API_KEY','LIVEKIT_API_SECRET'];
/** LiveKit settings come from the runtime configuration (environment, then the secrets
 * file). SANDBOX_NOISE_CONFIG_PATH, when set, names a dedicated file used instead. */
export function readNoiseConfig(env=process.env){
 try{
  const file=env.SANDBOX_NOISE_CONFIG_PATH;
  const text=file?readFileSync(file,'utf8'):undefined;
  const values=Object.fromEntries(NOISE_KEYS.map(name=>[name,text!==undefined?parseSecretValue(text,name):readSecret(name,{env})]));
  const url=new URL(values.LIVEKIT_URL);if(url.protocol!=='wss:'||url.username||url.password||!values.LIVEKIT_API_KEY||!values.LIVEKIT_API_SECRET)return null;
  return {url:url.href.replace(/\/$/,''),key:values.LIVEKIT_API_KEY,secret:values.LIVEKIT_API_SECRET};
 }catch{return null;}
}
export function livekitToken(config,{identity,grants,roomConfig,ttl=seconds,now=Date.now}){
 const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url'),stamp=Math.floor(now()/1000);
 const body=encode({iss:config.key,sub:identity,nbf:stamp-5,exp:stamp+ttl,video:grants,...(roomConfig?{roomConfig}:{})});
 const signed=encode({alg:'HS256',typ:'JWT'})+'.'+body;
 return signed+'.'+createHmac('sha256',config.secret).update(signed).digest('base64url');
}
export function createNoiseInputBroker({config,env,getLease,setLease,clearLease,isCancelled=(_attempt)=>false,markCancelled=(_attempt)=>{},fetcher=fetch,now=Date.now,id=randomUUID,diagnostic=record=>console.info(JSON.stringify(record))}){
 async function roomAPI(settings,method,body,initiator='unknown'){
  if(method==='DeleteRoom'){try{diagnostic({event:'busola_noise_delete_attempt',initiator,roomHash:createHash('sha256').update(body.room).digest('hex').slice(0,16)});}catch{}}
  const token=livekitToken(settings,{identity:'busola-noise-broker',grants:{roomCreate:true},ttl:30,now});
  const response=await fetcher(settings.url.replace(/^wss:/,'https:')+'/twirp/livekit.RoomService/'+method,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'});
  if(!response.ok&&!(method==='DeleteRoom'&&response.status===404))throw Error('noise_room_unavailable');
 }
 return async request=>{
  if(env.SANDBOX_NOISE_INPUT!=='1')return json({error:'Noise-isolated input is not enabled.'},404);
  const agent=env.SANDBOX_NOISE_AGENT??NOISE_AGENT;
  if(![NOISE_AGENT,'busola-noise-input-v025-staging'].includes(agent))return json({configured:false,error:'Invalid noise input agent.'},503);
  const settings=config();if(!settings)return json({configured:false,error:'Noise-isolated input is not configured.'},503);
  if(request.method==='GET')return json({configured:true,transport:'livekit-noise',agent});
  let input;try{const raw=await request.text();if(raw.length>2048)throw Error();input=raw?JSON.parse(raw):{};if(!input||typeof input!=='object'||Array.isArray(input))throw Error();}catch{return json({error:'Invalid noise input request.'},400);}
  if(request.method==='DELETE'){
   if(typeof input.attemptId==='string'&&/^[a-zA-Z0-9-]{16,80}$/.test(input.attemptId))markCancelled(input.attemptId);
   const lease=getLease();if(!lease)return json({closed:true});
   if(input.sessionId!==lease.sessionId&&input.attemptId!==lease.attemptId)return json({error:'This input session changed.'},409);
   try{await roomAPI(settings,'DeleteRoom',{room:lease.room},'broker_explicit_delete');clearLease(lease.sessionId);return json({closed:true});}catch{return json({error:'Input cleanup is unconfirmed; reconnect has not been started.'},503);}
  }
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(input.consent!==true||typeof input.attemptId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(input.attemptId))return json({error:'A microphone start action is required.'},400);
  if(isCancelled(input.attemptId)||request.signal.aborted)return json({error:'Input startup cancelled.'},499);
  let lease=getLease();
  if(lease&&lease.expiresAt>now()&&!isCancelled(lease.attemptId))return json({error:'An input session is already open. Stop it before starting another.'},409);
  if(lease){try{await roomAPI(settings,'DeleteRoom',{room:lease.room},'broker_previous_lease_cleanup');clearLease(lease.sessionId);}catch{return json({error:'The previous input session needs cleanup.'},503);}}
  if(isCancelled(input.attemptId)||request.signal.aborted)return json({error:'Input startup cancelled.'},499);
  if(getLease())return json({error:'An input session was started in another request.'},409);
  const sessionId=id(),nonce=id(),room='busola-noise-'+id(),identity='traveler-input-'+id(),expiresAt=now()+seconds*1000;
  lease={sessionId,room,identity,nonce,expiresAt,attemptId:input.attemptId};setLease(lease);
  try{
   const roomConfig={emptyTimeout:30,departureTimeout:15,maxParticipants:2,metadata:JSON.stringify({kind:'busola-noise-input-v1',identity,nonce,expiresAt}),agents:[{agentName:agent,metadata:JSON.stringify({kind:'busola-noise-input-v1',identity,nonce,expiresAt})}]};
   if(request.signal.aborted){await roomAPI(settings,'DeleteRoom',{room},'broker_start_aborted');clearLease(lease.sessionId);return json({error:'Input startup cancelled.'},499);}
   const token=livekitToken(settings,{identity,grants:{roomJoin:true,room,canPublish:true,canSubscribe:true,canPublishData:false,canPublishSources:['microphone']},roomConfig,ttl:seconds+30,now});
   return json({url:settings.url,token,room,identity,nonce,sessionId,expiresAt,transport:'livekit-noise'});
  }catch{
   // One known room name, no automatic replacement/second provider dispatch.
   try{await roomAPI(settings,'DeleteRoom',{room},'broker_start_failure');clearLease(lease.sessionId);}catch{}
   return json({error:'Noise input could not start. No replacement session was opened.'},503);
  }
 };
}
