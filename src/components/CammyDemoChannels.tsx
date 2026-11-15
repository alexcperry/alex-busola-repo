'use client';
import { useEffect, useRef, useState } from 'react';

function wav(samples:Float32Array,rate:number){
 const b=new ArrayBuffer(44+samples.length*2),v=new DataView(b);const text=(p:number,s:string)=>[...s].forEach((c,i)=>v.setUint8(p+i,c.charCodeAt(0)));
 text(0,'RIFF');v.setUint32(4,b.byteLength-8,true);text(8,'WAVE');text(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);text(36,'data');v.setUint32(40,samples.length*2,true);samples.forEach((s,i)=>v.setInt16(44+i*2,Math.max(-1,Math.min(1,s))*32767,true));return b;
}
export default function CammyDemoChannels({onVoiceTurn,onStop,latestReply}:{onVoiceTurn:(text:string)=>Promise<string>;onStop:()=>void;latestReply:string}){
 const [status,setStatus]=useState(''),[recording,setRecording]=useState(false),[busy,setBusy]=useState(false),[to,setTo]=useState(''),[draft,setDraft]=useState('');
 const resources=useRef<{stream:MediaStream;context:AudioContext;processor:ScriptProcessorNode;chunks:Float32Array[];timer:ReturnType<typeof setTimeout>}|null>(null),playback=useRef<HTMLAudioElement|null>(null),audioUrl=useRef<string|null>(null),generation=useRef(0),smsAttempt=useRef<{id:string;to:string;text:string}|null>(null);
 const cleanup=()=>{const r=resources.current;if(r){clearTimeout(r.timer);r.processor.disconnect();r.stream.getTracks().forEach(t=>t.stop());void r.context.close();resources.current=null;}setRecording(false);};
 const stopPlayback=()=>{playback.current?.pause();playback.current=null;if(audioUrl.current){URL.revokeObjectURL(audioUrl.current);audioUrl.current=null;}};
 const stop=()=>{generation.current++;cleanup();stopPlayback();onStop();setBusy(false);setStatus('Stopped.');};
 useEffect(()=>()=>{generation.current++;const r=resources.current;if(r){clearTimeout(r.timer);r.stream.getTracks().forEach(t=>t.stop());void r.context.close();}stopPlayback();},[]);
 async function finish(){const r=resources.current;if(!r)return;const rate=r.context.sampleRate,length=r.chunks.reduce((n,c)=>n+c.length,0),samples=new Float32Array(length);let offset=0;for(const c of r.chunks){samples.set(c,offset);offset+=c.length;}cleanup();const turn=++generation.current;setBusy(true);setStatus('Transcribing with Cammy…');
  try{const t=await fetch('/api/channels/transcribe',{method:'POST',headers:{'Content-Type':'audio/wav'},body:wav(samples,rate)}).then(r=>r.json());if(!t.ok||!t.text)throw Error(t.error||'Transcription unavailable.');if(turn!==generation.current)return;setStatus(t.text);const reply=await onVoiceTurn(t.text);if(turn!==generation.current)return;const s=await fetch('/api/channels/speak',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:reply.slice(0,2000)})});if(!s.ok)throw Error('Cammy speech is unavailable. Your written reply is retained.');const url=URL.createObjectURL(await s.blob());if(turn!==generation.current){URL.revokeObjectURL(url);return;}stopPlayback();audioUrl.current=url;const audio=new Audio(url);playback.current=audio;audio.onended=stopPlayback;audio.onerror=stopPlayback;await audio.play();setStatus('Replying with Cammy speech.');}catch(e){if(turn===generation.current)setStatus(e instanceof Error?e.message:'Voice unavailable.');}finally{if(turn===generation.current)setBusy(false);}
 }
 async function record(){
  const turn=++generation.current;stopPlayback();setBusy(true);let stream:MediaStream|undefined;
  try{
   stream=await navigator.mediaDevices.getUserMedia({audio:true});
   if(turn!==generation.current){stream.getTracks().forEach(t=>t.stop());return;}
   const context=new AudioContext({sampleRate:16000}),source=context.createMediaStreamSource(stream),processor=context.createScriptProcessor(4096,1,1),gain=context.createGain();
   gain.gain.value=0;const chunks:Float32Array[]=[];
   processor.onaudioprocess=e=>chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
   source.connect(processor);processor.connect(gain);gain.connect(context.destination);
   resources.current={stream,context,processor,chunks,timer:setTimeout(()=>void finish(),20000)};
   setRecording(true);setStatus('Listening · up to 20 seconds.');
  }catch{stream?.getTracks().forEach(t=>t.stop());if(turn===generation.current)setStatus('Microphone permission is needed to record.');}
  finally{if(turn===generation.current)setBusy(false);}
 }

 async function sms(){const text=draft||latestReply;if(!smsAttempt.current||smsAttempt.current.to!==to||smsAttempt.current.text!==text)smsAttempt.current={id:crypto.randomUUID(),to,text};setBusy(true);try{const r=await fetch('/api/channels/sms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...smsAttempt.current,requestId:smsAttempt.current.id})});const value=await r.json();setStatus(value.ok?'SMS accepted by Cammy’s provider; delivery is not yet confirmed.':value.state==='unknown'||value.state==='pending'?'SMS outcome is unconfirmed. This request will not be sent again.':value.error||'SMS unavailable.');}catch{setStatus('SMS outcome is unconfirmed. Retry keeps the same request ID.');}finally{setBusy(false);}}
 return <section className="bu-card" aria-label="Cammy demo channels"><h2 className="bu-h">Cammy demo voice and SMS</h2><p className="bu-note">Uses Cammy’s existing speech services and SMS sender. Conversation stays with Busola and One Brain.</p><div className="bu-actions"><button className="bu-btn" disabled={busy} onClick={()=>recording?void finish():void record()}>{recording?'Finish recording':'Speak using Cammy'}</button><button className="bu-btn bu-btn-quiet" onClick={stop}>Stop Cammy audio</button></div><label>Send a trip update by SMS<input aria-label="SMS phone number" placeholder="+ international phone number" value={to} onChange={e=>setTo(e.target.value)}/></label><textarea aria-label="SMS message" placeholder="Use the latest Busola reply, or write your message" maxLength={1600} value={draft} onChange={e=>setDraft(e.target.value)}/><button className="bu-btn" disabled={busy||recording||!to||!(draft||latestReply)} onClick={()=>void sms()}>Send this SMS</button><p role="status" className="bu-note">{status}</p><p className="bu-note">Telephone calling is not connected to Busola yet. Existing Cammy calls remain unchanged.</p></section>;
}
