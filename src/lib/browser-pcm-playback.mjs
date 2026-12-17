/** Existing-session audio fallback; never opens a provider or replays old audio. */
export function createBrowserPcmPlayback(context) {
 const sources=new Set();let cursor=0;
 return {
  write(bytes){
   if(context.state==='closed'||bytes.byteLength%2)throw Error('Invalid voice playback state.');
   if(!bytes.byteLength)return;
   const buffer=context.createBuffer(1,bytes.byteLength/2,16000),samples=buffer.getChannelData(0);
   const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
   for(let i=0;i<samples.length;i++)samples[i]=view.getInt16(i*2,true)/32768;
   const source=context.createBufferSource();source.buffer=buffer;source.connect(context.destination);
   source.onended=()=>{sources.delete(source);source.disconnect();};
   sources.add(source);const at=Math.max(context.currentTime+.015,cursor);cursor=at+buffer.duration;source.start(at);
  },
  remainingMs(){return Math.max(0,(cursor-context.currentTime)*1000);},
  clear(){for(const source of sources){source.onended=null;try{source.stop();}catch{}source.disconnect();}sources.clear();cursor=0;}
 };
}
