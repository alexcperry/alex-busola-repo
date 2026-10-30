'use client';
import {useCallback,useRef} from 'react';
import type {SimliClient} from 'simli-client';

/** Legacy hook retained only for source compatibility. The active UI uses useSandboxVoice. */
export function useSimliRenderer(onError:(message:string)=>void) {
  const clientRef=useRef<SimliClient|null>(null);
  const epoch=useRef(0);
  const abortRef=useRef<AbortController|null>(null);
  const stop=useCallback(async () => {
    epoch.current++;
    abortRef.current?.abort();
    abortRef.current=null;
    const client=clientRef.current;
    clientRef.current=null;
    if (client) { await client.stop().catch(()=>{}); client.videoElement.remove(); client.audioElement.remove(); }
  },[]);
  const start=useCallback(async (container:HTMLElement) => {
    await stop();
    const run=epoch.current;
    const controller=new AbortController();
    abortRef.current=controller;
    const res=await fetch('/api/simli-session',{method:'POST',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
    const data=await res.json();
    if (!res.ok || !data.session_token) throw new Error(data.error || 'Cammy rendering unavailable');
    if (run !== epoch.current) throw new Error('Session canceled');
    const {SimliClient,LogLevel}=await import('simli-client');
    if (run !== epoch.current) throw new Error('Session canceled');
    const video=document.createElement('video'); video.autoplay=true;video.playsInline=true;video.muted=true;
    // Preserve the generated face proportions and forehead/chin: cover enlarged
    // a square feed into the tall kiosk frame and cropped the sides of the face.
    video.style.cssText='display:block;width:100%;height:100%;object-fit:contain;object-position:center;background:#211c19';
    video.setAttribute('aria-label','Cammy live avatar');
    const audio=document.createElement('audio');audio.autoplay=true;
    const client=new SimliClient(data.session_token,video,audio,null,LogLevel.ERROR,'livekit');
    clientRef.current=client;
    const fail=() => {
      if (run !== epoch.current) return;
      onError('Cammy rendering disconnected. Start over to reconnect; no automatic new session was purchased.');
      void stop();
    };
    client.on('error',fail);client.on('startup_error',fail);
    let timer:ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([client.start(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Cammy rendering timed out')),30000);})]);
      if (run !== epoch.current) throw new Error('Session canceled');
      container.replaceChildren(video,audio);
    } catch (error) {
      if (run === epoch.current) await stop();
      throw error;
    } finally {if(timer)clearTimeout(timer);}
  },[stop,onError]);
  const receive=useCallback((message:{type?:string;audio?:string;sampleRate?:number}) => {
    if (message.type === 'simli_clear') {clientRef.current?.ClearBuffer();return;}
    if (message.type !== 'simli_audio') return;
    if (!clientRef.current) throw new Error('Renderer is not connected');
    if (message.sampleRate !== 16000 || typeof message.audio !== 'string' || message.audio.length>11000) throw new Error('Invalid rendering audio');
    const bytes=Uint8Array.from(atob(message.audio),c=>c.charCodeAt(0));
    if (bytes.length % 2) throw new Error('Incomplete PCM sample');
    clientRef.current.sendAudioData(bytes);
  },[]);
  return {start,stop,receive};
}
