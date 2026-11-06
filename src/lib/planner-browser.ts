/** Node-only public page reader. The worker uses an isolated system Chrome over a private DevTools pipe. */
import {fork,type ChildProcess} from 'node:child_process';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {publicWebUrl,type PageOptions,type PageOutcome} from './firecrawl-page';
const unavailable: PageOutcome = {ok:false,code:'web_browser_unavailable',message:'Public browser reader is unavailable.'};
const service=globalThis as typeof globalThis & {__busolaPublicReader?:ChildProcess};
type Msg={id:string;outcome:PageOutcome};
export function readPlannerPage(url:string,{signal,timeoutMs=10000}:PageOptions):Promise<PageOutcome>{
 if(!publicWebUrl(url))return Promise.resolve({ok:false,code:'web_url_refused',message:'This source is not an ordinary public page.'});
 if(signal.aborted)return Promise.resolve({ok:false,code:'web_cancelled',message:'Public browser lookup cancelled.'});
 let worker=service.__busolaPublicReader;
 if(!worker||!worker.connected){try{worker=fork(join(process.cwd(),'scripts/public-price-browser.mjs'),[],{
  execArgv:[],stdio:['ignore','ignore','ignore','ipc'],env:{NODE_ENV:process.env.NODE_ENV||'production',PATH:process.env.PATH,LANG:'en_US.UTF-8'}});
  worker.setMaxListeners(64);const created=worker;const forget=()=>{if(service.__busolaPublicReader===created)delete service.__busolaPublicReader;};worker.once('exit',forget);worker.on('error',forget);service.__busolaPublicReader=worker;
 }catch{return Promise.resolve(unavailable);}}
 const child=worker,id=randomUUID(),budget=Math.min(30000,Math.max(1,timeoutMs));
 return new Promise(resolve=>{
  let settled=false;
  function finish(value:PageOutcome){if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);
   child.removeListener('message',receive);child.removeListener('exit',gone);child.removeListener('error',gone);child.removeListener('disconnect',gone);resolve(value);}
  function cancelled(code:string,message:string){if(child.connected)child.send({action:'cancel',id},()=>{});finish({ok:false,code,message});}
  function cancel(){cancelled('web_cancelled','Public browser lookup cancelled.');}
  function gone(){finish(unavailable);}
  function receive(m:Msg){if(m?.id===id&&m.outcome)finish(m.outcome);}
  const timer=setTimeout(()=>cancelled('web_browser_timeout','Public browser lookup did not finish in time.'),budget);
  signal.addEventListener('abort',cancel,{once:true});child.on('message',receive);child.once('exit',gone);child.once('error',gone);child.once('disconnect',gone);
  child.send({action:'read',id,url,deadline:Date.now()+budget},error=>{if(error)gone();});
 });
}
