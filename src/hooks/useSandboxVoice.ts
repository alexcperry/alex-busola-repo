'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {createBrowserPcmPlayback} from '@/lib/browser-pcm-playback.mjs';
import type {SimliClient} from 'simli-client';
import {isLikelyEcho,shouldInterruptSpeech,joinPcm,splitSpeech} from '@/lib/browser-voice-utils.mjs';
type UIAction = string;
type VoiceTurnResult = {text:string;trace?:Correlation;timing?:Record<string,number>};

type Phase='off'|'connecting'|'listening'|'thinking'|'speaking';
type Correlation={turnId?:string;conversationId?:string;requestId?:string;attempt?:number;brainMs?:number;path?:string};
type Event=Correlation & {stage:string;at:number};
const headers={'Content-Type':'application/json','X-Sandbox-Voice':'1'};
type QueuedTurn={text:string;action?:UIAction;retry:boolean;turnId:string};
function appendPending(queue:QueuedTurn[],turn:QueuedTurn){
 let remaining=turn.text;
 while(remaining){
  let end=Math.min(4000,remaining.length);if(end<remaining.length){const space=remaining.lastIndexOf(' ',end);if(space>0)end=space;}
  const piece=remaining.slice(0,end);remaining=remaining.slice(end).trimStart();
  const pending=queue.at(-1);
  if(!turn.action&&!turn.retry&&pending&&!pending.action&&!pending.retry&&pending.text.length+piece.length+1<=4000)pending.text+=' '+piece;
  else queue.push({...turn,text:piece});
 }
}


async function readJsonResponse(response:Response,action:string):Promise<Record<string,any>>{
 const body=await response.text();
 try{return JSON.parse(body) as Record<string,any>;}catch{
  const preview=body.replace(/\s+/g,' ').trim().slice(0,120)||'empty response';
  throw Error(`${action} returned HTTP ${response.status} with a non-JSON response: ${preview}`);
 }
}

export function useSandboxVoice(onTurn:(text:string,retry?:boolean,action?:UIAction,turnId?:string,options?:{signal:AbortSignal;onCommittedReply?:(answer:VoiceTurnResult)=>void;onConsultationReply?:(answer:VoiceTurnResult)=>void})=>Promise<VoiceTurnResult|undefined>,onGreeting:()=>string,onStop:()=>void,diagnostics=true,onSpeculate?:(text?:string)=>void){
 const callbacks=useRef({onTurn,onGreeting,onStop,onSpeculate});callbacks.current={onTurn,onGreeting,onStop,onSpeculate};
 const [phase,setPhase]=useState<Phase>('off'),[error,setError]=useState(''),[interim,setInterim]=useState(''),[muted,setMuted]=useState(false);
 const [noiseProtection,setNoiseProtection]=useState<'off'|'browser'|'isolated'>('off');
 const [inputRecovering,setInputRecovering]=useState(false);
 const noiseInput=useRef<{close:()=>Promise<void>}|null>(null);
 const [audioProcessing,setAudioProcessing]=useState<{echoCancellation?:boolean;noiseSuppression?:boolean;autoGainControl?:boolean}>({});
 const [device,setDevice]=useState(''),[soundBlocked,setSoundBlocked]=useState(false);
 const [micLevel,setMicLevel]=useState(0),[framesReady,setFramesReady]=useState(false);
 const [avatarUnavailable,setAvatarUnavailable]=useState(false);
 const browserPlayback=useRef<ReturnType<typeof createBrowserPcmPlayback>|null>(null);
 const avatarFailure=useRef<()=>void>(()=>{});
 const meterAt=useRef(0);
 const avatarRef=useRef<HTMLDivElement>(null),epoch=useRef(0),connected=useRef(false),isMuted=useRef(false);
 const client=useRef<SimliClient|null>(null),stream=useRef<MediaStream|null>(null),context=useRef<AudioContext|null>(null);
 const socket=useRef<WebSocket|null>(null),worklet=useRef<AudioWorkletNode|null>(null),audio=useRef<HTMLAudioElement|null>(null);
 // Reply ownership is independent of the connected microphone/renderer epoch.
 const replyEpoch=useRef(0);
 const activeBrain=useRef<AbortController|null>(null);
 const startAbort=useRef<AbortController|null>(null),speechAbort=useRef<AbortController|null>(null);
 const endTimer=useRef<ReturnType<typeof setTimeout>>(),turnTimer=useRef<ReturnType<typeof setTimeout>>();
 const queue=useRef<{text:string;action?:UIAction;retry:boolean;turnId:string}[]>([]),processing=useRef(false),fragments=useRef(''),spoken=useRef(''),speakingUntil=useRef(0);
 const continuationGrace=useRef('');
 const fragmentTurn=useRef(''),playbackTurn=useRef<Correlation>({}),lastSubmitted=useRef<{text:string;at:number}>({text:'',at:0});
 const events=useRef<Event[]>([]);
 const diagnosticFlag=useRef(diagnostics);diagnosticFlag.current=diagnostics;
 const idleTimer=useRef<ReturnType<typeof setTimeout>>();
 const ownsLease=useRef(false);
 const announcement=useRef<{text:string;required:boolean}|null>(null);
 const userSpeaking=useRef(false),interimSpeech=useRef(false);
 const pumpRef=useRef<()=>Promise<void>>(async()=>{});
 const pumpScheduled=useRef(false);
 const mark=(stage:string,correlation:Correlation={})=>{
  if(!diagnosticFlag.current)return;
  const at=performance.now();events.current=[...events.current.slice(-199),{stage,at,...correlation}];
  // Timing observers receive no transcript, audio, URL, credentials or profile.
  // A diagnostic listener must never interfere with the voice lifecycle.
  try{if(typeof window!=='undefined'&&typeof window.CustomEvent==='function')window.dispatchEvent(new window.CustomEvent('busola-voice-timing',{detail:{stage,at,...Object.fromEntries(['turnId','requestId'].flatMap(key=>{const value=correlation[key as 'turnId'|'requestId'];return typeof value==='string'&&/^[0-9a-f-]{36}$/i.test(value)?[[key,value]]:[];}))}}));}catch{}
 };
 useEffect(()=>{if(!diagnostics)events.current=[];},[diagnostics]);

 const stop=useCallback(async()=>{
  callbacks.current.onSpeculate?.();
  announcement.current=null;userSpeaking.current=false;interimSpeech.current=false;
  ++epoch.current;++replyEpoch.current;connected.current=false;startAbort.current?.abort();speechAbort.current?.abort();activeBrain.current?.abort();activeBrain.current=null;
  clearTimeout(endTimer.current);clearTimeout(turnTimer.current);turnTimer.current=undefined;clearTimeout(idleTimer.current);queue.current=[];fragments.current='';fragmentTurn.current='';playbackTurn.current={};processing.current=false;spoken.current='';speakingUntil.current=0;lastSubmitted.current={text:'',at:0};
  const isolated=noiseInput.current;noiseInput.current=null;
  const noiseClose=isolated?.close().catch(()=>setError('Voice is stopped. Connection cleanup is pending; Start again will retry it.'));
  const ws=socket.current;socket.current=null;if(ws){ws.onclose=null;ws.onerror=null;ws.onmessage=null;ws.close();}
  worklet.current?.disconnect();worklet.current=null;
  stream.current?.getTracks().forEach(track=>track.stop());stream.current=null;
  avatarFailure.current=()=>{};browserPlayback.current?.clear();browserPlayback.current=null;setAvatarUnavailable(false);setError(message=>message.startsWith('Avatar disconnected. Conversation continues')?'':message);
  const ac=context.current;context.current=null;if(ac)void ac.close().catch(()=>{});
  const renderer=client.current;client.current=null;audio.current=null;
  setInputRecovering(false);setNoiseProtection('off');setAudioProcessing({});setPhase('off');setInterim('');setMuted(false);isMuted.current=false;setDevice('');setSoundBlocked(false);setMicLevel(0);setFramesReady(false);
  callbacks.current.onStop();mark('stopped');
  if(ownsLease.current){ownsLease.current=false;void fetch('/api/voice/session',{method:'DELETE',headers,keepalive:true,signal:AbortSignal.timeout(2000)}).catch(()=>{});}
  if(renderer){try{renderer.ClearBuffer();}catch{}await Promise.race([renderer.stop().catch(()=>{}),new Promise(r=>setTimeout(r,4000))]);renderer.videoElement.remove();renderer.audioElement.remove();}
  await noiseClose;
 },[]);
 const interrupt=useCallback(()=>{browserPlayback.current?.clear();speechAbort.current?.abort();spoken.current='';speakingUntil.current=0;try{client.current?.ClearBuffer();}catch{}mark('interrupted');},[]);

 const speak=useCallback(async(text:string,run:number,correlation:Correlation={})=>{
  if(run!==epoch.current||(!client.current&&!browserPlayback.current))return;
  const abort=new AbortController();speechAbort.current=abort;spoken.current=text;playbackTurn.current=correlation;setPhase('speaking');mark('tts_requested',correlation);
  try{
   let bytes=0,first=0;
   for(const chunk of splitSpeech(text)){
   if(run!==epoch.current||abort.signal.aborted)return;
   const response=await fetch('/api/voice/speech',{method:'POST',headers,body:JSON.stringify({text:chunk}),signal:abort.signal});
   if(run!==epoch.current||abort.signal.aborted)return;
   mark('tts_headers_received',correlation);
   if(!response.ok){const data=await readJsonResponse(response,'Speech request');throw Error(data.error||'Speech request failed.');}
   if(!response.body)throw Error('No audio stream received.');
   const reader=response.body.getReader();let carry=new Uint8Array(0);
   for(;;){const {done,value}=await reader.read();if(run!==epoch.current||abort.signal.aborted){await reader.cancel();return;}if(done)break;
    const joined=joinPcm(carry,value);carry=joined.remaining;
    let sentAny=false;
    for(let offset=0;offset<joined.complete.length;offset+=8000){const packet=joined.complete.slice(offset,offset+8000);if(browserPlayback.current){if(context.current?.state==='suspended')setSoundBlocked(true);browserPlayback.current.write(packet);sentAny=true;}else {try{if(!client.current)throw Error('Renderer unavailable');client.current.sendAudioData(packet);sentAny=true;}catch{avatarFailure.current();if(!browserPlayback.current)throw Error('Voice output is unavailable.');mark('renderer_packet_delivery_unknown',correlation);}}bytes+=packet.length;}
    if(!first&&sentAny){first=performance.now();mark(browserPlayback.current?'first_pcm_to_browser':'first_pcm_to_renderer',correlation);}
    speakingUntil.current=browserPlayback.current?performance.now()+browserPlayback.current.remainingMs()+80:first+bytes/32+700;
   }
   if(carry.length)throw Error('Speech stream ended with an incomplete audio sample.');
   }
   mark('tts_stream_finished',correlation);
   const wait=Math.max(0,speakingUntil.current-performance.now());
   await new Promise<void>(resolve=>{const timer=setTimeout(resolve,wait);abort.signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});});
   if(run===epoch.current&&!abort.signal.aborted&&speechAbort.current===abort){spoken.current='';speakingUntil.current=0;}
  }catch(e){if(!abort.signal.aborted&&run===epoch.current)throw e;}
 },[]);

 const announce=useCallback((text:string,required=false)=>{if(connected.current&&text.trim()&&(!announcement.current?.required||required))announcement.current={text:text.trim(),required};},[]);
 useEffect(()=>{
  const timer=setInterval(()=>{
   if(!announcement.current||!connected.current||userSpeaking.current||processing.current||fragments.current||queue.current.length||spoken.current)return;
   const text=announcement.current.text;announcement.current=null;processing.current=true;const run=epoch.current;
   void speak(text,run).catch(e=>{if(run===epoch.current)setError(e instanceof Error?e.message:'Research audio failed.');}).finally(()=>{if(run===epoch.current){processing.current=false;setPhase('listening');void pumpRef.current();}});
  },300);
  return()=>clearInterval(timer);
 },[speak]);

 const pump=useCallback(async()=>{
  if(processing.current||!connected.current)return;processing.current=true;const run=epoch.current,replyRun=replyEpoch.current;
  const current=()=>run===epoch.current&&replyRun===replyEpoch.current;
  let activeTurn:QueuedTurn|undefined;
  const retain=()=>{if(activeTurn){const pending=[activeTurn,...queue.current];queue.current=[];for(const turn of pending)appendPending(queue.current,turn);activeTurn=undefined;}};
  try{while(queue.current.length&&current()){
   const turn=queue.current.shift()!;activeTurn=turn;setPhase('thinking');mark('brain_requested',{turnId:turn.turnId});
   const brain=new AbortController();activeBrain.current=brain;
   let delivered=false,committed=false,speech:Promise<void>|undefined;
   let releaseCommitted:(answer:VoiceTurnResult)=>void=()=>{};
   const committedCore=new Promise<VoiceTurnResult>(resolve=>{releaseCommitted=resolve;});
   const deliver=(answer:VoiceTurnResult,kind:'consultation'|'committed')=>{
    if(!current()||brain.signal.aborted)return;
    if(kind==='committed'&&!committed){committed=true;activeTurn=undefined;releaseCommitted(answer);}
    if(delivered)return;
    delivered=true;if(kind==='committed')activeTurn=undefined;mark(kind==='committed'?'brain_core_committed':'brain_consultation',{...answer.trace,turnId:turn.turnId});
    speech=(async()=>{
     while(current()&&(userSpeaking.current||fragments.current))await new Promise<void>(resolve=>setTimeout(resolve,50));
     if(current()&&!queue.current.length)await speak(answer.text,run,{...answer.trace,turnId:turn.turnId});
    })();
    // Observe failures immediately while the tracked tail request finishes.
    void speech.catch(()=>{});
   };
   const trackedTail=callbacks.current.onTurn(turn.text,turn.retry,turn.action,turn.turnId,{signal:brain.signal,onCommittedReply:answer=>deliver(answer,'committed'),onConsultationReply:answer=>deliver(answer,'consultation')});
   // Only an authoritative committed core can release the voice scheduler.
   // Continue observing the receipt/profile tail; it owns no later speech or
   // scheduling cleanup and must never overwrite a newer turn's controller.
   void trackedTail.then(()=>{if(activeBrain.current===brain)activeBrain.current=null;},()=>{if(activeBrain.current===brain)activeBrain.current=null;if(current()&&!brain.signal.aborted)mark('brain_tail_failed',{turnId:turn.turnId});});
   const answer=await Promise.race([trackedTail,committedCore]);
   if(!current())return;
   const correlation:Correlation=answer?{...answer.trace,...answer.timing}:{turnId:turn.turnId};
   mark(answer?'brain_returned':'brain_failed_or_cancelled',correlation);
   if(!answer){retain();setError('Your words are kept in this session. Continue or retry when ready.');return;}
   activeTurn=undefined;
   // Keep listening while a continuation is still arriving. Commit the first
   // turn's facts, but do not speak its now-stale question over the traveler.
   while(current()&&(userSpeaking.current||fragments.current))await new Promise<void>(resolve=>setTimeout(resolve,50));
   if(!current())return;
   if(delivered){await speech;}else if(!queue.current.length)await speak(answer.text,run,correlation);
  }}catch(e){if(current()){retain();interrupt();setError(e instanceof Error?e.message:'Voice reply failed.');}}
  finally{if(current()){processing.current=false;setPhase('listening');clearTimeout(idleTimer.current);idleTimer.current=setTimeout(()=>{setError('Voice stopped after thirty minutes without a new turn.');void stop();},1800000);}}
 },[speak,interrupt,stop]);
 pumpRef.current=pump;
 const submit=useCallback((text:string,action?:UIAction,retry=false,turnId=crypto.randomUUID())=>{
  if(!connected.current||!text.trim()||retry&&processing.current)return;
  const clean=text.trim().replace(/\s+/g,' ');
  if(!clean)return;
  const duplicate=clean===lastSubmitted.current.text&&Date.now()-lastSubmitted.current.at<4000;
  if(duplicate)return;
  lastSubmitted.current={text:clean,at:Date.now()};
  // Accepted new words supersede an older queued interjection. Noise/VAD alone
  // does not erase a valid finding; newer reconciled announcements can follow.
  announcement.current=null;
  clearTimeout(idleTimer.current);interrupt();
  // The page durably journals each fragment before inference. A continuation
  // can now supersede obsolete generation without waiting for its reply; the
  // server receipt decides whether preceding facts already committed.
  if(activeBrain.current){activeBrain.current.abort();activeBrain.current=null;++replyEpoch.current;processing.current=false;mark('brain_superseded',{turnId});}
  appendPending(queue.current,{text:clean,action,retry,turnId});
  setInterim('');
  // Coalesce words submitted in the same browser turn without adding a timer
  // or launching then cancelling one inference per queued fragment.
  if(!pumpScheduled.current){pumpScheduled.current=true;void Promise.resolve().then(()=>{pumpScheduled.current=false;void pumpRef.current();});}
 },[interrupt,pump]);
 const cutOff=useCallback(()=>{callbacks.current.onSpeculate?.();announcement.current=null;userSpeaking.current=false;interimSpeech.current=false;++replyEpoch.current;activeBrain.current?.abort();activeBrain.current=null;processing.current=false;interrupt();callbacks.current.onStop();queue.current=[];setError('');fragments.current='';fragmentTurn.current='';clearTimeout(turnTimer.current);turnTimer.current=undefined;setInterim('');if(connected.current)setPhase('listening');},[interrupt]);

 const start=useCallback(async()=>{
  await stop();setError('');const run=epoch.current;setPhase('connecting');events.current=[];mark('start_clicked');
  const abort=new AbortController();startAbort.current=abort;
  const ensure=()=>{if(run!==epoch.current||abort.signal.aborted)throw Error('Voice startup canceled.');};
  const request=async(action:string,body:unknown)=>{const response=await fetch(`/api/voice/${action}`,{method:'POST',headers,body:JSON.stringify(body),signal:abort.signal});const data=await readJsonResponse(response,`Voice ${action}`);if(!response.ok)throw Error(data.error+(data.missing?.length?` Missing: ${data.missing.join(', ')}.`:''));if(action==='session')ownsLease.current=true;ensure();return data;};
  try{
   if(!navigator.mediaDevices?.getUserMedia)throw Error('Microphone access is unavailable. Open the HTTPS sandbox in your device’s browser and allow microphone access.');
   const status=await fetch('/api/voice/status',{signal:abort.signal}).then(r=>r.json());ensure();
   if(!status.configured)throw Error(`Voice setup incomplete: ${(status.missing||[]).join(', ')||status.error}. No media session was opened.`);
   // Capture consent/device validation precedes any metered renderer session.
   const media=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
   if(run!==epoch.current){media.getTracks().forEach(t=>t.stop());return;}stream.current=media;
   const track=media.getAudioTracks()[0];if(!track||track.readyState!=='live')throw Error('No live microphone input is available.');
   const settings=track.getSettings?.()??{};setAudioProcessing({echoCancellation:settings.echoCancellation,noiseSuppression:settings.noiseSuppression,autoGainControl:settings.autoGainControl});
   media.getAudioTracks().forEach(track=>{track.enabled=!isMuted.current;});
   setDevice(track.label||'Selected microphone');track.onended=()=>{if(run===epoch.current){setError('Microphone disconnected. Start again after selecting a working input.');void stop();}};
   const ac=new AudioContext({sampleRate:16000});context.current=ac;await ac.resume();ensure();
   await ac.audioWorklet.addModule('/sandbox-mic-worklet.js');ensure();
   const rendererToken=await request('session',{consent:true});mark('renderer_token_received');
   endTimer.current=setTimeout(()=>{setError('Thirty-minute session limit reached. Voice was stopped.');void stop();},Math.max(0,rendererToken.expiresAt-Date.now()));
   const {SimliClient,LogLevel}=await import('simli-client');ensure();
   const video=document.createElement('video');video.autoplay=true;video.playsInline=true;video.muted=true;video.setAttribute('aria-label','Cammy live avatar');
   const markFrameReady=()=>{if(run===epoch.current&&!browserPlayback.current&&video.readyState>=2){setFramesReady(true);mark('first_video_frame');}};
   video.onloadeddata=markFrameReady;video.oncanplay=markFrameReady;
   video.style.cssText='display:block;width:100%;height:100%;object-fit:contain;object-position:center';
   const player=document.createElement('audio');player.autoplay=true;audio.current=player;
   // This is a media-element event, not proof of audible onset on the Dell.
   player.onplaying=()=>{if(run===epoch.current)mark('media_playing_proxy',playbackTurn.current);};
   // Simli's managed transport is independent of Alex's application LiveKit project.
   const renderer=new SimliClient(rendererToken.session_token,video,player,null,LogLevel.ERROR,'livekit');client.current=renderer;
   let resolveFallbackReady:()=>void=()=>{};const fallbackReady=new Promise<void>(resolve=>{resolveFallbackReady=resolve;});
   const fail=()=>{if(run===epoch.current&&client.current===renderer){
    // A renderer outage must not end the microphone, journal or ongoing research.
    // Previously sent audio has unknown playback position: never replay it.
    client.current=null;player.muted=true;setFramesReady(false);setAvatarUnavailable(true);
    browserPlayback.current=createBrowserPcmPlayback(ac);resolveFallbackReady();
    setError('Avatar disconnected. Conversation continues with audio; no replacement avatar session was opened.');mark('avatar_audio_fallback');
    try{renderer.ClearBuffer();}catch{}void renderer.stop().catch(()=>{}).finally(()=>{video.remove();player.remove();});
   }};
   avatarFailure.current=fail;renderer.on('error',fail);renderer.on('startup_error',fail);
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{await Promise.race([renderer.start(),fallbackReady,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Avatar connection timed out.')),30000);})]);}catch(e){if(!browserPlayback.current)throw e;}finally{clearTimeout(timer);}
   markFrameReady();
   if(run!==epoch.current||abort.signal.aborted){void renderer.stop().catch(()=>{});video.remove();player.remove();return;}
   ensure();if(!avatarRef.current)throw Error('Avatar display is unavailable.');if(!browserPlayback.current){avatarRef.current.replaceChildren(video,player);mark('renderer_connected');}
   void player.play().catch(()=>{if(run===epoch.current)setSoundBlocked(true);});
   let awaitingStableAfterStart=false;
   const flush=()=>{
    clearTimeout(turnTimer.current);turnTimer.current=undefined;
    const text=fragments.current.trim(),turnId=fragmentTurn.current||crypto.randomUUID();
    // A conjunction at the end is often a pause inside a correction. Allow
    // one extra short grace window, never an unbounded wait or a second AI
    // request for the unfinished fragment. Ordinary complete turns stay fast.
    if(continuationGrace.current!==turnId+':'+text&&text&&!isMuted.current&&/\b(?:or|and|but|because|unless|rather than|instead of)[\s,.]*$/i.test(text)){
     continuationGrace.current=turnId+':'+text;mark('continuation_grace',{turnId});turnTimer.current=setTimeout(flush,750);return;
    }
    userSpeaking.current=false;continuationGrace.current='';fragments.current='';fragmentTurn.current='';
    if(text&&!isMuted.current){mark('stt_submitted',{turnId});submit(text,undefined,false,turnId);}
   };
   const receiveTranscript=(event:{data:string})=>{
    if(run!==epoch.current||isMuted.current)return;
    let msg;try{msg=JSON.parse(event.data);}catch{return;}
    if(msg.type==='SpeechStarted'){callbacks.current.onSpeculate?.();mark('stt_speech_started');awaitingStableAfterStart=true;userSpeaking.current=true;clearTimeout(turnTimer.current);turnTimer.current=undefined;return;}
    if(msg.type==='Error'){setError('Speech recognition reported an error. Stop and reconnect manually.');void stop();return;}
    if(msg.type==='Results'){
     const alternative=msg.channel?.alternatives?.[0];const text=String(alternative?.transcript||'').trim();
     if(text&&spoken.current&&isLikelyEcho(text,spoken.current))return;
     if(!msg.is_final){if(text){callbacks.current.onSpeculate?.();interimSpeech.current=true;userSpeaking.current=true;setInterim(text);clearTimeout(turnTimer.current);turnTimer.current=undefined;
      if(shouldInterruptSpeech(text,spoken.current,alternative?.confidence)){mark('interim_barge_in',playbackTurn.current);interrupt();}
     }return;}
     if(text){awaitingStableAfterStart=false;interimSpeech.current=false;if(typeof alternative.confidence==='number'&&alternative.confidence<0.5){if(msg.speech_final&&!fragments.current)userSpeaking.current=false;setInterim('Speech was unclear. Please repeat that.');return;}
      if(!fragmentTurn.current)fragmentTurn.current=crypto.randomUUID();
      fragments.current+=(fragments.current?' ':'')+text;setInterim(fragments.current);mark('stt_final',{turnId:fragmentTurn.current});
      if(performance.now()<speakingUntil.current)interrupt();
     }
     // Stable words are not an utterance boundary. Wait for the provider's
     // actual endpoint; resumed stable text cancels a previous pause timer.
     if(text){clearTimeout(turnTimer.current);turnTimer.current=undefined;userSpeaking.current=true;}
     if(msg.speech_final){
      mark('stt_soft_endpoint',{turnId:fragmentTurn.current});
      if(fragments.current&&!interimSpeech.current&&!awaitingStableAfterStart)callbacks.current.onSpeculate?.(fragments.current);
      if(!interimSpeech.current&&!awaitingStableAfterStart&&fragments.current&&turnTimer.current===undefined){mark('stt_coalescing_armed',{turnId:fragmentTurn.current});turnTimer.current=setTimeout(flush,750);}
      else if(!interimSpeech.current&&!fragments.current){awaitingStableAfterStart=false;userSpeaking.current=false;}
     }
    }else if(msg.type==='UtteranceEnd'){
     mark('stt_utterance_end',{turnId:fragmentTurn.current});
     // A delayed provider boundary may arrive after new speech has already
     // cancelled the final-text timer. Never submit the earlier fragment
     // while its correction is still arriving as interim speech.
     if(interimSpeech.current)return;
     if(!fragments.current){awaitingStableAfterStart=false;userSpeaking.current=false;return;}
     if(awaitingStableAfterStart)return;
     if(turnTimer.current!==undefined&&continuationGrace.current===fragmentTurn.current+':'+fragments.current.trim())return;
     flush();
    }
   };
   let sendPcm:((data:ArrayBuffer)=>void)=()=>{};
   if(status.inputTransport==='livekit-noise'){
    const {openNoiseInput}=await import('@/lib/noise-input-client');
    noiseInput.current=await openNoiseInput({track,signal:abort.signal,onMessage:receiveTranscript,onRecoveryState:state=>{if(run!==epoch.current)return;setInputRecovering(state==='reconnecting');if(state==='reconnecting'){callbacks.current.onSpeculate?.();clearTimeout(endTimer.current);clearTimeout(turnTimer.current);turnTimer.current=undefined;fragments.current='';fragmentTurn.current='';continuationGrace.current='';userSpeaking.current=false;interimSpeech.current=false;setInterim('');mark('input_recovery_started');}else mark('input_recovery_finished');},onFailure:()=>{if(run===epoch.current){setError('Noise-isolated input stopped. Stop and reconnect.');void stop();}}});
    setNoiseProtection('isolated');
   }else{
   const token=await request('transcription-token',{});
   const params=new URLSearchParams({model:'nova-3',language:'en-US',encoding:'linear16',sample_rate:String(ac.sampleRate),channels:'1',smart_format:'true',interim_results:'true',endpointing:'350',utterance_end_ms:'1000',vad_events:'true'});
   const ws=new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`,['bearer',token.access_token]);socket.current=ws;
   await new Promise<void>((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Speech recognition connection timed out.')),10000);ws.onopen=()=>{clearTimeout(timeout);resolve();};ws.onerror=()=>{clearTimeout(timeout);reject(Error('Speech recognition connection failed.'));};ws.onclose=()=>{clearTimeout(timeout);reject(Error('Speech recognition closed during startup.'));};});
   ws.onmessage=receiveTranscript;
   ws.onerror=()=>{if(run===epoch.current){setError('Speech recognition connection failed.');void stop();}};
   ws.onclose=()=>{if(run===epoch.current){setError('Speech recognition disconnected. No automatic reconnect was started.');void stop();}};
   sendPcm=data=>{if(ws.readyState===WebSocket.OPEN)ws.send(data);};
   setNoiseProtection('browser');
   }
   ensure();connected.current=true;mark('stt_connected');
   const source=ac.createMediaStreamSource(media),processor=new AudioWorkletNode(ac,'sandbox-microphone'),silent=ac.createGain();silent.gain.value=0;worklet.current=processor;
   processor.port.onmessage=event=>{if(run===epoch.current){
    if(!isMuted.current)sendPcm(event.data);
    if(performance.now()-meterAt.current>120){meterAt.current=performance.now();const samples=new Int16Array(event.data);let sum=0;for(let n=0;n<samples.length;n++)sum+=(samples[n]/32768)**2;setMicLevel(isMuted.current?0:Math.min(1,Math.sqrt(sum/Math.max(1,samples.length))*4));}
   }};
   source.connect(processor);processor.connect(silent);silent.connect(ac.destination);
   processing.current=true;const replyRun=replyEpoch.current;
   await speak(callbacks.current.onGreeting(),run);ensure();if(replyRun===replyEpoch.current){processing.current=false;setPhase('listening');void pump();}
  }catch(e){if(run===epoch.current){setError(e instanceof Error?e.message:'Voice startup failed.');await stop();}}
 },[stop,submit,interrupt,speak,pump]);

 const toggleMute=useCallback(()=>{callbacks.current.onSpeculate?.();userSpeaking.current=false;interimSpeech.current=false;isMuted.current=!isMuted.current;setMuted(isMuted.current);stream.current?.getAudioTracks().forEach(track=>{track.enabled=!isMuted.current;});fragments.current='';fragmentTurn.current='';clearTimeout(turnTimer.current);turnTimer.current=undefined;setInterim('');},[]);
 const enableSound=useCallback(async()=>{try{if(browserPlayback.current)await context.current?.resume();else await audio.current?.play();setSoundBlocked(false);}catch{setError('Sound playback is blocked. Check browser sound permissions.');}},[]);
 useEffect(()=>{const leave=()=>{void stop();};window.addEventListener('pagehide',leave);return()=>{window.removeEventListener('pagehide',leave);void stop();};},[stop]);
 return {avatarUnavailable,inputRecovering,noiseProtection,audioProcessing,announce,phase,error,interim,muted,device,micLevel,framesReady,soundBlocked,avatarRef,start,stop,submit,cutOff,toggleMute,enableSound,active:phase!=='off',connected:connected.current,events:()=>events.current};
}
