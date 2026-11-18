import {readOnlyPriceRequest} from '../src/lib/public-price-request.mjs';
/** Read-only, isolated system Chrome. DevTools is a private stdio pipe, not a TCP service.
 * No cookies or profile from the host user. One worker services at most two pages.
 * Start as a Node IPC child. --self-test checks actual rendering with offline markup only. */
import {spawn} from 'node:child_process';
import {mkdtemp,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
const selfTest=process.argv.includes('--self-test');
const fail=(code,message)=>({ok:false,code,message});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function publicURL(raw){
 try{const u=new URL(raw);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||(u.port&&!['80','443'].includes(u.port))||!u.hostname.includes('.')||isIP(u.hostname.replace(/^\[|\]$/g,''))||/(?:^|\.)(?:local|internal|localhost|lan|home|test|invalid|localdomain)$/.test(u.hostname)||/\/(?:login|log-in|signin|sign-in|checkout|payment|cart|account)(?:\/|$)/i.test(u.pathname))return null;
 for(const k of u.searchParams.keys())if(/^(?:token|access_token|api_key|apikey|password|session|sessionid|auth|authorization)$/i.test(k))return null;
 u.hash='';return u;
 }catch{return null;}
}
function externalAddress(v){
 if(isIP(v)===4){const [a,b]=v.split('.').map(Number);return a>0&&a<224&&a!==127&&a!==10&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&[0,168].includes(b))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&b>=18&&b<=19);}
 return isIP(v)===6&&/^[23]/i.test(v)&&!v.toLowerCase().startsWith('2001:db8:');
}
let browser=null,profile='',launch=null,serial=0,cleanup=null,buf=Buffer.alloc(0);
const requests=new Map(), contexts=new Map(),jobs=new Map(),nameCache=new Map();
let idle,active=0;const queue=[];
function cmd(method,params={},sessionId,timeoutMs=10000){const id=++serial;return new Promise((res,rej)=>{
 if(!browser||browser.exitCode!==null)return rej(new Error('Chrome closed'));
 const timer=setTimeout(()=>{requests.delete(id);rej(new Error('Chrome command timed out'));},timeoutMs);timer.unref();
 requests.set(id,{res,rej,timer});
 browser.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0',err=>{if(err){clearTimeout(timer);requests.delete(id);rej(err);}});
});}
function publicDNS(host){
 const cached=nameCache.get(host);if(cached&&cached.until>Date.now())return cached.value;
 const value=lookup(host,{all:true}).then(rows=>rows.length>0&&rows.every(r=>externalAddress(r.address))).catch(()=>false);
 if(nameCache.size>200)nameCache.clear();nameCache.set(host,{value,until:Date.now()+5000});return value;
}
async function paused(p,s){
 const state=contexts.get(s);if(state)state.intercepted++;
 if(selfTest&&p.resourceType==='Document'&&p.request.url==='https://render-check.example/'){
  const body='<title>Render example</title><main><h2>Gallery tour</h2><p>€28 per adult</p><a href="https://example.com/rates">Details</a><nav>Exclude menu</nav></main>';
  await cmd('Fetch.fulfillRequest',{requestId:p.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html;charset=utf-8'}],body:Buffer.from(body).toString('base64')},s);return;
 }
 const u=publicURL(p.request.url),method=p.request.method;const ok=!selfTest&&u&&readOnlyPriceRequest(p.request)&&
  !['Image','Media','Font','WebSocket','EventSource','Ping'].includes(p.resourceType)&&await publicDNS(u.hostname);
 if(state&&ok)state.allowed++;await cmd(ok?'Fetch.continueRequest':'Fetch.failRequest',{requestId:p.requestId,...(!ok?{errorReason:'BlockedByClient'}:{})},s).catch(()=>{});
}
function receive(data){buf=Buffer.concat([buf,data]);let end;
 while((end=buf.indexOf(0))>=0){const msg=JSON.parse(buf.subarray(0,end).toString());buf=buf.subarray(end+1);
  if(msg.id){const q=requests.get(msg.id);if(q){requests.delete(msg.id);clearTimeout(q.timer);msg.error?q.rej(new Error(msg.error.message)):q.res(msg.result);}}
  else if(msg.method==='Fetch.requestPaused')void paused(msg.params,msg.sessionId);
  else if(msg.method==='Network.responseReceived'&&msg.params.type==='Document'){
   const state=contexts.get(msg.sessionId);if(state)state.http=msg.params.response.status;
  }else if(msg.method==='Network.loadingFailed'&&msg.params.type==='Document'){
   const state=contexts.get(msg.sessionId);if(state)state.navError=/^net::(ERR_[A-Z0-9_]{1,64})$/.exec(msg.params.errorText)?.[1]||'NETWORK_FAILED';
  }
 }}
async function boot(){
 if(launch)return launch;
 launch=(async()=>{profile=await mkdtemp(join(tmpdir(),'busola-price-chrome-'));
 const paths=process.platform==='darwin'?['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']:['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'];
 let exe;for(const p of paths){try{await access(p);exe=p;break;}catch{}}
 if(!exe)throw new Error('System Chrome not installed');
 browser=spawn(exe,['--headless=new','--remote-debugging-pipe','--user-data-dir='+profile,'--disable-background-networking','--disable-component-update','--disable-default-apps','--disable-extensions','--disable-sync','--no-first-run','--no-default-browser-check','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',...(selfTest?['--host-resolver-rules=MAP * ~NOTFOUND']:[]),'about:blank'],
 {stdio:['ignore','ignore','ignore','pipe','pipe'],env:{PATH:process.env.PATH||'/usr/bin:/bin',HOME:profile,TMPDIR:tmpdir(),LANG:'en_US.UTF-8'}});
 browser.stdio[4].on('data',receive);browser.stdio[3].on('error',()=>{});
 browser.once('error',()=>void shutdown());browser.once('exit',()=>{for(const q of requests.values()){clearTimeout(q.timer);q.rej(new Error('Chrome closed'));}requests.clear();void shutdown();});
 await cmd('Browser.getVersion');})();
 return launch;
}
// Executed in the rendered document. Only visible public text, product headings, public links and JSON-LD leave the page.
function snapshot(){
 const root=document.querySelector('main,[role="main"]')||document.body;
 if(!root)return null;
 const skip=new Set(['NAV','FOOTER','ASIDE','SCRIPT','STYLE','NOSCRIPT','IFRAME','SVG','FORM','INPUT','TEXTAREA','SELECT','OPTION','VIDEO']);
 const out=[];let n=0,chars=0;
 function walk(el){if(n++>15000||chars>140000)return;
  if(el.nodeType===3){const s=(el.nodeValue||'').replace(/\s+/g,' ');out.push(s);chars+=s.length;return;}
  if(el.nodeType!==1||skip.has(el.tagName)||el.hidden||el.getAttribute('aria-hidden')==='true')return;
  if(el.tagName==='BUTTON'&&(el.hasAttribute('aria-haspopup')||el.hasAttribute('aria-controls'))&&!/[\p{Sc}]\s*\d|\d\s*[\p{Sc}]|[A-Z]{3}\s*\d|\d\s*[A-Z]{3}/u.test(el.innerText||''))return;
  const css=getComputedStyle(el);if(css.display==='none'||css.visibility==='hidden')return;
  const h=/^H[1-6]$/.test(el.tagName),block=/^(?:P|DIV|LI|UL|OL|TR|ARTICLE|SECTION|HEADER|BR)$/.test(el.tagName);
  if(block||h)out.push('\n');if(h)out.push('#'.repeat(Number(el.tagName[1]))+' ');
  if(el.tagName==='A'&&/^https?:\/\//.test(el.href)){const name=(el.innerText||'').replace(/\s+/g,' ').trim();if(name){out.push('['+name+']('+el.href+')');chars+=name.length+el.href.length;}return;}
  for(const child of el.childNodes)walk(child);if(block||h)out.push('\n');
 }
 walk(root);
 const markdown=out.join('').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,140000);
 const html=Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0,25).map(el=>'<script type="application/ld+json">'+el.textContent.slice(0,50000).replace(/<\/script/gi,'<\\/script')+'</script>').join('\n').slice(0,300000);
 return {title:document.title.slice(0,250),url:location.href,ready:document.readyState,markdown,html};
}
async function read(job){
 const state={http:0,intercepted:0,allowed:0,navError:''};let ctx,session,stage='launch';
 try{
 await boot();if(job.cancel||Date.now()>=job.deadline)throw new Error('cancelled');
 stage='context';ctx=(await cmd('Target.createBrowserContext',{disposeOnDetach:true})).browserContextId;
 job.cancelContext=()=>cmd('Target.disposeBrowserContext',{browserContextId:ctx}).catch(()=>{});
 if(job.cancel||Date.now()>=job.deadline)throw new Error('cancelled');
 stage='target';const t=await cmd('Target.createTarget',{url:'about:blank',browserContextId:ctx});
 session=(await cmd('Target.attachToTarget',{targetId:t.targetId,flatten:true})).sessionId;contexts.set(session,state);
 stage='interception';await Promise.all([cmd('Network.enable',{},session),cmd('Page.enable',{},session),cmd('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]},session),cmd('Browser.setDownloadBehavior',{behavior:'deny',browserContextId:ctx})]);
 const u=selfTest?new URL('https://render-check.example/'):publicURL(job.url);
 stage='address_check';if(!u||(!selfTest&&!await publicDNS(u.hostname)))return fail('web_url_refused','Only ordinary public sites can be read.');
 stage='navigation';
 // Page.navigate may remain unresolved through slow subframes/redirects. Read committed DOM as soon as it exists, rather than failing on a metadata acknowledgment.
 void cmd('Page.navigate',{url:u.href},session,Math.max(1,job.deadline-Date.now())).then(nav=>{if(nav.errorText)state.navError=/^net::(ERR_[A-Z0-9_]{1,64})$/.exec(nav.errorText)?.[1]||'NAVIGATION_FAILED';}).catch(()=>{});
 stage='render';
 let seen='',stable=0,firstRender=0,last;
 while(!job.cancel&&Date.now()<job.deadline-300){
  if(state.navError && !last)return fail('web_browser_navigation','Public browser navigation: '+state.navError+'.');
  try{const r=await cmd('Runtime.evaluate',{expression:'('+snapshot.toString()+')()',returnByValue:true},session);const data=r.result?.value;
  if(data && (selfTest||publicURL(data.url)) && data.markdown.length>(selfTest?15:80)){
   last=data;if(!firstRender)firstRender=Date.now();const key=data.markdown.length+'|'+data.markdown.slice(-100);
   if(key!==seen){seen=key;stable=Date.now();}
   if(Date.now()-firstRender>=1000 && Date.now()-stable>=400)break;
  }}catch{if(job.cancel)break;}await wait(160);
 }
 if(job.cancel||!last)return fail('web_browser_timeout','No rendered public content within the lookup time (HTTP '+(state.http||'pending')+'; '+state.allowed+'/'+state.intercepted+' requests admitted).');
 if(state.http>=400||/\b(?:captcha|access denied|verify (?:that )?you are human|just a moment\.\.\.|sign in to (?:continue|view)|log in to (?:continue|view))\b/i.test(last.title+' '+last.markdown.slice(0,4000)))return fail('web_page_restricted','This public source did not admit an unauthenticated browser read.');
 return {ok:true,page:{url:last.url,title:last.title,html:last.html,markdown:last.markdown,observedAt:new Date().toISOString()}};
 }catch(error){const msg=String(error?.message||'');const reason=/timed out/i.test(msg)?'timeout':/Chrome closed/i.test(msg)?'chrome_closed':/not installed/i.test(msg)?'chrome_missing':/cancelled/i.test(msg)?'cancelled':'protocol_failure';
 return fail(job.cancel?'web_cancelled':'web_browser_'+stage+'_'+reason,job.cancel?'Public browser lookup cancelled.':'Public browser '+stage+' failed: '+reason+'.');}
 finally{if(session)contexts.delete(session);if(ctx)await job.cancelContext();jobs.delete(job.id);}
}
function send(value){if(process.connected)process.send(value,()=>{});}
async function shutdown(){
 if(cleanup)return cleanup;
 cleanup=(async()=>{clearTimeout(idle);for(const j of jobs.values())j.cancel=true;
 if(browser&&browser.exitCode===null&&browser.signalCode===null){const child=browser;const gone=new Promise(res=>child.once('exit',res));
  void cmd('Browser.close').catch(()=>{});await Promise.race([gone,wait(700)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await Promise.race([gone,wait(1000)]);}}
 if(profile)await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
 if(process.connected)process.disconnect();if(!selfTest)process.exit(0);})();
 return cleanup;
}
function pump(){clearTimeout(idle);if(cleanup)return;
 while(active<2&&queue.length){const job=queue.shift();if(job.cancel||Date.now()>=job.deadline){send({id:job.id,outcome:fail('web_browser_timeout','Public browser queue expired.')});jobs.delete(job.id);continue;}
 active++;void read(job).then(outcome=>send({id:job.id,outcome})).finally(()=>{active--;pump();});}
 if(!active&&!queue.length)idle=setTimeout(()=>void shutdown(),7000);
}
if(selfTest){
 const result=await read({id:'selftest',url:'',deadline:Date.now()+12000,cancel:false});
 console.log(JSON.stringify(result));await shutdown();process.exit(result.ok && result.page.markdown.includes('## Gallery tour') && !result.page.markdown.includes('Exclude menu')?0:1);
}else{
 process.on('message',m=>{if(m?.action==='cancel'){const j=jobs.get(m.id);if(j){j.cancel=true;void j.cancelContext?.();}return;}
  if(m?.action!=='read'||typeof m.id!=='string'||typeof m.url!=='string')return;
  if(queue.length>=12||cleanup){send({id:m.id,outcome:fail('web_browser_busy','Public browser is currently busy.')});return;}
  const job={id:m.id,url:m.url,deadline:Math.min(Date.now()+30000,Number(m.deadline)||0),cancel:false};jobs.set(job.id,job);queue.push(job);pump();});
 process.once('disconnect',()=>void shutdown());process.once('SIGTERM',()=>void shutdown());process.once('SIGINT',()=>void shutdown());
 process.once('exit',()=>{if(browser&&browser.exitCode===null&&browser.signalCode===null)browser.kill('SIGKILL');});
}
