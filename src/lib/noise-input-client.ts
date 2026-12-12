/** One microphone input transport. Conversation/TTS/avatar stay in the existing browser session. */
import type {Room as LiveKitRoom,RemoteParticipant} from 'livekit-client';
interface Grant {url:string;token:string;room:string;identity:string;nonce:string;sessionId:string;expiresAt:number}
export interface RecognitionEvent {type:string;[key:string]:unknown}
// Protocol DisconnectReason values in installed LiveKit SDK; unknown/future data is never logged.
export function finiteDisconnectReason(value:unknown):number|null {return typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=16?value:null;}
export class NoiseEventGuard {
 private sender:string|null=null;private sequence=0;
 constructor(private nonce:string){}
 isAssigned(identity:string){return this.sender===identity;}
 accept(value:unknown,identity:string,isAgent:boolean):RecognitionEvent|null{
  if(!isAgent||!value||typeof value!=='object')return null;
  const data=value as Record<string,unknown>;
  if(data.nonce!==this.nonce||!Number.isInteger(data.sequence)||Number(data.sequence)<=this.sequence)return null;
  if(!this.sender){if(data.type!=='Ready'&&data.type!=='Error'||data.sequence!==1)return null;this.sender=identity;}
  if(identity!==this.sender)return null;
  if(data.sequence!==this.sequence+1)throw Error('The voice input stream lost its place. Stop and reconnect.');
  this.sequence=Number(data.sequence);
  if(!['Ready','SpeechStarted','Results','UtteranceEnd','Error'].includes(String(data.type)))throw Error('Unexpected voice input event.');
  return data as RecognitionEvent;
 }
}
export async function openNoiseInput({track,signal,onMessage,onFailure}:{track:MediaStreamTrack;signal:AbortSignal;onMessage:(event:{data:string})=>void;onFailure:()=>void}):Promise<{close:()=>Promise<void>}> {
 const attemptId=crypto.randomUUID();
 let room:LiveKitRoom|undefined,grant:Grant|undefined,closing=false;
 let closePromise:Promise<void>|undefined;
 const close=()=>{
  if(closePromise)return closePromise;
  closing=true;
  signal.removeEventListener('abort',abort);
  closePromise=(async()=>{
   if(room)await room.disconnect(false).catch(()=>{});
   const response=await fetch('/api/voice/noise-input',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({attemptId,...(grant?{sessionId:grant.sessionId}:{})}),signal:AbortSignal.timeout(3000),keepalive:true});
   if(!response.ok)throw Error('Voice stopped locally; connection cleanup is pending. Start again to retry cleanup before reconnecting.');
  })();
  return closePromise;
 };
 const abort=()=>{void close().catch(()=>{});};
 signal.addEventListener('abort',abort,{once:true});
 try{
  const response=await fetch('/api/voice/noise-input',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({consent:true,attemptId}),signal});
  const data=await response.json();if(!response.ok)throw Error(data.error||'Noise-isolated microphone input is unavailable.');if(typeof data.url!=='string'||!data.url.startsWith('wss://')||typeof data.token!=='string'||typeof data.nonce!=='string'||typeof data.sessionId!=='string')throw Error('Invalid noise-input session.');grant=data as Grant;
  signal.throwIfAborted();
  const {Room,RoomEvent,ParticipantKind,Track}=await import('livekit-client');signal.throwIfAborted();
  room=new Room({adaptiveStream:false,dynacast:false,reconnectPolicy:{nextRetryDelayInMs:({retryCount,elapsedMs})=>{
   // Recover only this existing input room; never create another provider session.
   if(closing||signal.aborted||Date.now()>=grant!.expiresAt||elapsedMs>=10000)return null;
   return [0,500,1500,3000][retryCount]??null;
  }}});
  const guard=new NoiseEventGuard(grant.nonce);
  let failed=false;
  let readyResolve:()=>void=()=>{},readyReject:(error:Error)=>void=()=>{};
  const ready=new Promise<void>((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
  void ready.catch(()=>{});
  const fail=(message:string,reason:'worker_error'|'event_sequence_or_shape'|'room_disconnected'|'worker_disconnected',workerCode?:'speech_input_unavailable'|'voice_isolation_unavailable'|'unknown',disconnectReason?:number|null)=>{
   readyReject(Error(message));
   if(!failed&&!closing){failed=true;
    // Finite reason only: never emit worker payloads, audio or credentials.
    try{if(typeof window!=='undefined'&&typeof window.CustomEvent==='function')window.dispatchEvent(new window.CustomEvent('busola-voice-timing',{detail:{stage:'noise_input_failed',at:performance.now(),reason,...(workerCode?{workerCode}:{}),...(disconnectReason!==undefined?{disconnectReason}:{})}}));}catch{}
    onFailure();void close().catch(()=>{});
   }
  };
  const timeout=setTimeout(()=>readyReject(Error('Noise isolation did not become ready. No replacement session was started.')),20000);
  room.on(RoomEvent.DataReceived,(bytes:Uint8Array,participant:RemoteParticipant|undefined,_kind,topic)=>{
   if(closing||signal.aborted||topic!=='busola-noise-v1'||!participant||bytes.length>12000)return;
   try{
    const event=guard.accept(JSON.parse(new TextDecoder().decode(bytes)),participant.identity,participant.kind===ParticipantKind.AGENT);
    if(!event)return;
    if(event.type==='Ready'){readyResolve();return;}
    if(event.type==='Error'){fail('Noise isolation stopped. Stop and reconnect.','worker_error',event.code==='speech_input_unavailable'||event.code==='voice_isolation_unavailable'?event.code:'unknown');return;}
    onMessage({data:JSON.stringify(event)});
   }catch{fail('Noise input could not be verified.','event_sequence_or_shape');}
  });
  room.on(RoomEvent.Disconnected,(value)=>{if(!closing)fail('Noise input disconnected.','room_disconnected',undefined,finiteDisconnectReason(value));});
  room.on(RoomEvent.ParticipantDisconnected,(participant:RemoteParticipant)=>{if(!closing&&(guard.isAssigned(participant.identity)||participant.kind===ParticipantKind.AGENT))fail('The noise-isolation worker disconnected.','worker_disconnected');});
  try{await room.connect(grant.url,grant.token,{autoSubscribe:false});signal.throwIfAborted();await room.localParticipant.publishTrack(track,{source:Track.Source.Microphone});await ready;signal.throwIfAborted();}finally{clearTimeout(timeout);}
  return {close};
 }catch(error){await close().catch(()=>{});throw error;}
}
