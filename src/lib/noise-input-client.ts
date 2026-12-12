/** One microphone input transport. Conversation/TTS/avatar stay in the existing browser session. */
import type {Room as LiveKitRoom,RemoteParticipant} from 'livekit-client';
interface Grant {url:string;token:string;room:string;identity:string;nonce:string;sessionId:string;expiresAt:number}
export interface RecognitionEvent {type:string;[key:string]:unknown}
// Protocol DisconnectReason values in installed LiveKit SDK; unknown/future data is never logged.
export function finiteDisconnectReason(value:unknown):number|null {return typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=16?value:null;}
export class NoiseEventGuard {
 private sender:string|null=null;private sequence=0;
 constructor(private nonce:string){}
 hasAssignedWorker(){return this.sender!==null;}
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
export async function openNoiseInput({track,signal,onMessage,onFailure,onRecoveryState}:{track:MediaStreamTrack;signal:AbortSignal;onMessage:(event:{data:string})=>void;onFailure:()=>void;onRecoveryState?:(state:'reconnecting'|'ready')=>void}):Promise<{close:()=>Promise<void>}> {
 const attemptId=crypto.randomUUID();
 let room:LiveKitRoom|undefined,grant:Grant|undefined,closing=false;
 let closePromise:Promise<void>|undefined;
 let departureTimer:ReturnType<typeof setTimeout>|undefined,departureDeadline:number|undefined;
 const clearDeparture=()=>{if(departureTimer!==undefined)clearTimeout(departureTimer);departureTimer=undefined;departureDeadline=undefined;};
 const recoveryState=(state:'reconnecting'|'ready')=>{try{onRecoveryState?.(state);}catch{}};
 const diagnostic=(detail:Record<string,unknown>)=>{try{if(typeof window!=='undefined'&&typeof window.CustomEvent==='function')window.dispatchEvent(new window.CustomEvent('busola-voice-timing',{detail}));}catch{}};
 const close=()=>{
  if(closePromise)return closePromise;
  closing=true;
  clearDeparture();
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
  let failed=false,transportRecovering=false;
  let readyResolve:()=>void=()=>{},readyReject:(error:Error)=>void=()=>{};
  const ready=new Promise<void>((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
  void ready.catch(()=>{});
  const fail=(message:string,reason:'worker_error'|'event_sequence_or_shape'|'room_disconnected'|'worker_disconnected',workerCode?:'speech_input_unavailable'|'voice_isolation_unavailable'|'unknown',disconnectReason?:number|null)=>{
   readyReject(Error(message));
   if(!failed&&!closing){failed=true;
    // Finite reason only: never emit worker payloads, audio or credentials.
    diagnostic({stage:'noise_input_failed',at:performance.now(),reason,...(workerCode?{workerCode}:{}),...(disconnectReason!==undefined?{disconnectReason}:{})});
    onFailure();void close().catch(()=>{});
   }
  };
  const timeout=setTimeout(()=>readyReject(Error('Noise isolation did not become ready. No replacement session was started.')),20000);
  room.on(RoomEvent.DataReceived,(bytes:Uint8Array,participant:RemoteParticipant|undefined,_kind,topic)=>{
   if(closing||signal.aborted||topic!=='busola-noise-v1'||!participant||bytes.length>12000)return;
   try{
    const event=guard.accept(JSON.parse(new TextDecoder().decode(bytes)),participant.identity,participant.kind===ParticipantKind.AGENT);
    if(!event)return;
    if(event.type==='Error'){fail('Noise isolation stopped. Stop and reconnect.','worker_error',event.code==='speech_input_unavailable'||event.code==='voice_isolation_unavailable'?event.code:'unknown');return;}
    if(departureDeadline!==undefined){
     if(Date.now()>=departureDeadline){fail('The noise-isolation worker disconnected.','worker_disconnected');return;}
     clearDeparture();transportRecovering=false;recoveryState('ready');
     if(closing||signal.aborted)return;
    }
    if(transportRecovering){transportRecovering=false;recoveryState('ready');if(closing||signal.aborted)return;}
    if(event.type==='Ready'){readyResolve();return;}
    onMessage({data:JSON.stringify(event)});
   }catch{fail('Noise input could not be verified.','event_sequence_or_shape');}
  });
  const reconnecting=()=>{if(closing||signal.aborted||transportRecovering)return;transportRecovering=true;recoveryState('reconnecting');};
  room.on(RoomEvent.Reconnecting,reconnecting);
  room.on(RoomEvent.SignalReconnecting,reconnecting);
  room.on(RoomEvent.Disconnected,(value)=>{if(!closing)fail('Noise input disconnected.','room_disconnected',undefined,finiteDisconnectReason(value));});
  room.on(RoomEvent.ParticipantDisconnected,(participant:RemoteParticipant)=>{
   if(closing||signal.aborted)return;
   const assigned=guard.isAssigned(participant.identity),kind=participant.kind===ParticipantKind.AGENT?'agent':typeof participant.kind==='number'?'participant':'unknown';
   // Salt the diagnostic per startup attempt; never log room identities or payloads.
   if(typeof window!=='undefined'){
    const at=performance.now(),timestamp=Date.now();
    void (async()=>{
     let identityHash='unavailable';
     try{const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(attemptId+':'+participant.identity));identityHash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('').slice(0,24);}catch{}
     diagnostic({stage:'noise_input_participant_departed',at,timestamp,assigned,kind,identityHash});
    })();
   }
   if(!assigned){
    // Another AGENT in this room cannot terminate an already verified stream.
    if(!guard.hasAssignedWorker()&&kind==='agent')fail('The noise-isolation worker disconnected.','worker_disconnected');
    return;
   }
   if(departureDeadline!==undefined)return; // Duplicate departures never renew grace.
   const now=Date.now(),remaining=grant!.expiresAt-now;
   if(remaining<=0){fail('The noise-isolation worker disconnected.','worker_disconnected');return;}
   departureDeadline=Math.min(now+10000,grant!.expiresAt);
   departureTimer=setTimeout(()=>{departureTimer=undefined;if(!closing&&!signal.aborted)fail('The noise-isolation worker disconnected.','worker_disconnected');},Math.min(10000,remaining));
   recoveryState('reconnecting');
  });
  try{await room.connect(grant.url,grant.token,{autoSubscribe:false});signal.throwIfAborted();await room.localParticipant.publishTrack(track,{source:Track.Source.Microphone});await ready;signal.throwIfAborted();}finally{clearTimeout(timeout);}
  return {close};
 }catch(error){await close().catch(()=>{});throw error;}
}
