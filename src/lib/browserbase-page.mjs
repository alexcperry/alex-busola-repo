import {readOnlyPriceRequest} from './public-price-request.mjs';
/** Browserbase public-page reader. REST session lifecycle + Node CDP WebSocket;
 * fresh sessions only, never the operator's saved authenticated browser context.
 * API keys and connect URLs are read live/in memory and never emitted. */
import {readFileSync} from 'node:fs';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
const API='https://api.browserbase.com/v1/sessions';
const VAULT='/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
const failure=(code,message)=>({ok:false,code,message});
let active=0;
export function parseBrowserbaseSecrets(text){
 const out={};
 for(const key of ['BROWSERBASE_API_KEY','BROWSERBASE_PROJECT_ID']){
  const rows=String(text).split(/\r?\n/).filter(line=>new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(line));
  if(rows.length!==1)continue;let value=rows[0].slice(rows[0].indexOf('=')+1).trim();
  if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1);else value=value.replace(/\s+#.*$/,'').trim();
  if(value&&!/\s|PASTE_|YOUR_KEY/.test(value))out[key]=value;
 }
 return out;
}
export function readBrowserbaseSecrets(){try{return parseBrowserbaseSecrets(readFileSync(process.env.CAMMY_SECRET_VAULT_PATH||VAULT,'utf8'));}catch{return {};}}
export function publicBrowserbaseURL(raw){
 try{const u=new URL(raw);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||(u.port&&!['80','443'].includes(u.port))||!u.hostname.includes('.')||isIP(u.hostname.replace(/^\[|\]$/g,''))||/(?:^|\.)(?:local|internal|localhost|lan|home|test|invalid|localdomain)$/.test(u.hostname)||/\/(?:login|log-in|signin|sign-in|checkout|payment|cart|account)(?:\/|$)/i.test(u.pathname))return null;
 for(const k of u.searchParams.keys())if(/^(?:token|access_token|api_key|apikey|password|session|sessionid|auth|authorization)$/i.test(k))return null;
 u.hash='';return u;
 }catch{return null;}
}
function externalAddress(v){if(isIP(v)===4){const[a,b]=v.split('.').map(Number);return a>0&&a<224&&a!==127&&a!==10&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&[0,168].includes(b))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&b>=18&&b<=19);}return isIP(v)===6&&/^[23]/i.test(v)&&!v.toLowerCase().startsWith('2001:db8:');}
async function publicDNS(host){try{const rows=await lookup(host,{all:true});return rows.length>0&&rows.every(r=>externalAddress(r.address));}catch{return false;}}
// Keep output comparable with the existing local public reader: visible content,
// links and JSON-LD only; never cookies, storage, forms or hidden auth state.
function snapshot(){
 const root=document.querySelector('main,[role="main"]')||document.body;if(!root)return null;
 const skip=new Set(['NAV','FOOTER','ASIDE','SCRIPT','STYLE','NOSCRIPT','IFRAME','SVG','FORM','INPUT','TEXTAREA','SELECT','OPTION','VIDEO']);const out=[];let n=0,chars=0;
 function walk(el,inHeading=false){if(n++>15000||chars>140000)return;if(el.nodeType===3){const s=(el.nodeValue||'').replace(/\s+/g,' ');out.push(s);chars+=s.length;return;}if(el.nodeType!==1||skip.has(el.tagName)||el.hidden||el.getAttribute('aria-hidden')==='true')return;const css=getComputedStyle(el);if(css.display==='none'||css.visibility==='hidden')return;const h=/^H[1-6]$/.test(el.tagName),block=/^(?:P|DIV|LI|UL|OL|TR|ARTICLE|SECTION|HEADER|BR)$/.test(el.tagName)||!inHeading&&/^(?:block|flex|grid|table|table-row|list-item)$/.test(css.display);if(block||h)out.push('\n');if(h)out.push('#'.repeat(Number(el.tagName[1]))+' ');if(el.tagName==='A'&&/^https?:\/\//.test(el.href)){const name=(el.innerText||'').replace(/\s+/g,' ').trim();if(name){out.push('['+name+']('+el.href+')');chars+=name.length+el.href.length;}return;}for(const child of el.childNodes)walk(child,inHeading||h);if(block||h)out.push('\n');}
 walk(root);return {title:document.title.slice(0,250),url:location.href,ready:document.readyState,markdown:out.join('').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,140000),html:Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0,25).map(el=>'<script type="application/ld+json">'+el.textContent.slice(0,50000).replace(/<\/script/gi,'<\\/script')+'</script>').join('\n').slice(0,300000)};
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
/** Dependencies exist only for hermetic lifecycle tests, never HTTP inputs.
 * @param {string} url
 * @param {{signal?: AbortSignal, timeoutMs?: number}} options
 * @param {any} deps
 */
export async function readBrowserbasePage(url,{signal,timeoutMs=10000}={},deps={}){
 const target=publicBrowserbaseURL(url);if(!target)return failure('web_url_refused','Only ordinary public pages can be read.');
 if(signal?.aborted)return failure('web_cancelled','Public browser lookup cancelled.');
 const keys=(deps.secrets||readBrowserbaseSecrets)();
 if(!keys.BROWSERBASE_API_KEY||!keys.BROWSERBASE_PROJECT_ID)return failure('web_browserbase_unconfigured','Browserbase API key and project ID are not configured.');
 if(active>=2)return failure('web_browserbase_busy','Browserbase public readers are busy.');
 const budget=Math.min(30000,Math.max(1,timeoutMs)),deadline=Date.now()+budget,fetcher=deps.fetcher||fetch,Socket=deps.WebSocket||WebSocket,resolveDNS=deps.publicDNS||publicDNS;
 active++;let sessionId,ws,targetId,cdpSession,lastResult,cleanupConfirmed=false,cleanupSignal,createAttempted=false,createRejected=false,http=0,serial=0;const pending=new Map(),dnsCache=new Map();
 const operation=new AbortController();
 const abort=()=>{operation.abort();for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('Browserbase operation cancelled'));}pending.clear();};
 signal?.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,budget);
 const checkDNS=host=>{if(operation.signal.aborted)return Promise.resolve(false);if(dnsCache.has(host))return dnsCache.get(host);
  const result=new Promise(resolve=>{let settled=false;const finish=value=>{if(settled)return;settled=true;operation.signal.removeEventListener('abort',cancel);resolve(value);};const cancel=()=>finish(false);operation.signal.addEventListener('abort',cancel,{once:true});Promise.resolve().then(()=>resolveDNS(host)).then(value=>finish(value),()=>finish(false));});dnsCache.set(host,result);return result;
 };
 const request=async(path,body,cleanup=false)=>{const response=await fetcher(API+path,{method:body?'POST':'GET',redirect:'error',headers:{'Content-Type':'application/json','X-BB-API-Key':keys.BROWSERBASE_API_KEY},...(body?{body:JSON.stringify(body)}:{}),signal:cleanup?cleanupSignal:operation.signal});if(!response.ok){const e=new Error('Browserbase API rejected request');e.status=response.status;throw e;}return response.json();};
 const command=(method,params={},sid=cdpSession)=>new Promise((resolve,reject)=>{if(operation.signal.aborted||ws?.readyState!==1)return reject(new Error('Browserbase operation unavailable'));const id=++serial;const t=setTimeout(()=>{pending.delete(id);reject(new Error('Browserbase command timed out'));},Math.max(1,Math.min(5000,deadline-Date.now())));pending.set(id,{resolve,reject,timer:t});ws.send(JSON.stringify({id,method,params,...(sid?{sessionId:sid}:{})}));});
 try{
  if(!await checkDNS(target.hostname))return operation.signal.aborted?failure(signal?.aborted?'web_cancelled':'web_browserbase_timeout','Public browser lookup cancelled or timed out.'):failure('web_url_refused','Only public network destinations can be read.');
  createAttempted=true;
  const created=await request('',{projectId:keys.BROWSERBASE_PROJECT_ID,timeout:60,keepAlive:false,browserSettings:{solveCaptchas:false,recordSession:false,logSession:false},userMetadata:{application:'busola',purpose:'public-price-read'}});
  if(typeof created.id!=='string'||!/^[a-z0-9-]{1,100}$/i.test(created.id))throw new Error('Invalid Browserbase session identity');sessionId=created.id;
  if(operation.signal.aborted)throw new Error('Browserbase operation cancelled');
  const connect=new URL(created.connectUrl);if(connect.protocol!=='wss:'||!(connect.hostname==='connect.browserbase.com'||connect.hostname.endsWith('.browserbase.com')))throw new Error('Invalid Browserbase connection');
  ws=new Socket(created.connectUrl);
  await new Promise((resolve,reject)=>{const cancel=()=>{ws.close();reject(new Error('Browserbase connection cancelled'));};operation.signal.addEventListener('abort',cancel,{once:true});ws.addEventListener('open',()=>{operation.signal.removeEventListener('abort',cancel);resolve();},{once:true});ws.addEventListener('error',()=>{operation.signal.removeEventListener('abort',cancel);reject(new Error('Browserbase connection failed'));},{once:true});});
  ws.addEventListener('message',event=>{let msg;try{msg=JSON.parse(String(event.data));}catch{return;}if(msg.id){const p=pending.get(msg.id);if(p){pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(new Error('Browserbase CDP rejected command')):p.resolve(msg.result);}}else if(msg.method==='Network.responseReceived'&&msg.params.type==='Document')http=msg.params.response.status;else if(msg.method==='Fetch.requestPaused'){
   const p=msg.params,u=publicBrowserbaseURL(p.request.url);void(async()=>{const allowed=u&&readOnlyPriceRequest(p.request)&&!['Image','Media','Font','WebSocket','EventSource','Ping'].includes(p.resourceType)&&await checkDNS(u.hostname);await command(allowed?'Fetch.continueRequest':'Fetch.failRequest',{requestId:p.requestId,...(!allowed?{errorReason:'BlockedByClient'}:{})},msg.sessionId).catch(()=>{});})();
  }});
  targetId=(await command('Target.createTarget',{url:'about:blank'},undefined)).targetId;cdpSession=(await command('Target.attachToTarget',{targetId,flatten:true},undefined)).sessionId;
  await Promise.all([command('Network.enable'),command('Page.enable'),command('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]})]);
  // No downloads, clicks, form submissions, logins or card interactions.
  await command('Browser.setDownloadBehavior',{behavior:'deny'},null);
  void command('Page.navigate',{url:target.href}).catch(()=>{});
  let seen='',stable=0;
  while(!operation.signal.aborted&&Date.now()<deadline-250){
   const result=await command('Runtime.evaluate',{expression:'('+snapshot.toString()+')()',returnByValue:true});const page=result.result?.value;
   if(page&&publicBrowserbaseURL(page.url)&&page.markdown?.length>80){lastResult=page;const key=page.markdown.length+'|'+page.markdown.slice(-100);if(key!==seen){seen=key;stable=Date.now();}const pendingPriceData=/(?:^|\n)\s*(?:loading(?:\s+(?:prices?|availability|calendar|options|rates?))?\.{0,3}|please wait\.{0,3})\s*(?:\n|$)/i.test(page.markdown);if(page.ready==='complete'&&!pendingPriceData&&Date.now()-stable>=400)break;}
   await sleep(120);
  }
  if(signal?.aborted)return failure('web_cancelled','Public browser lookup cancelled.');
  if(!lastResult)return failure('web_browserbase_timeout','Browserbase did not return public content within the lookup time.');
  if(http>=400||/\b(?:captcha|access denied|verify (?:that )?you are human|just a moment\.\.\.|sign in to (?:continue|view)|log in to (?:continue|view))\b/i.test(lastResult.title+' '+lastResult.markdown.slice(0,4000)))return failure('web_page_restricted','The public source did not admit a browser read.');
  return {ok:true,page:{url:lastResult.url,title:lastResult.title,markdown:lastResult.markdown,html:lastResult.html,observedAt:new Date().toISOString(),browserProvider:'browserbase'},browser:{provider:'browserbase',sessionId,httpStatus:http}};
 }catch(error){if(Number.isInteger(error?.status)&&error.status>=400&&error.status<500&&error.status!==408)createRejected=true;return failure(signal?.aborted?'web_cancelled':error?.status===401||error?.status===403?'web_browserbase_auth':error?.status===402?'web_browserbase_quota':error?.status===429?'web_browserbase_busy':operation.signal.aborted?'web_browserbase_timeout':'web_browserbase_unavailable',signal?.aborted?'Public browser lookup cancelled.':'Browserbase public read is unavailable; the local reader may be used.');}
 finally{
  clearTimeout(timer);signal?.removeEventListener('abort',abort);for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('Browserbase session closed'));}pending.clear();
  // Cleanup has one independent two-second budget, even when the caller
  // aborted. Never create a replacement session while this lease is uncertain.
  cleanupSignal=AbortSignal.timeout(2000);
  try{ws?.close();}catch{}
  if(sessionId){
   try{const end=await request('/'+sessionId,{projectId:keys.BROWSERBASE_PROJECT_ID,status:'REQUEST_RELEASE'},true);cleanupConfirmed=['COMPLETED','TIMED_OUT','ERROR'].includes(end.status);}catch{}
   for(let attempt=0;!cleanupConfirmed&&!cleanupSignal.aborted&&attempt<3;attempt++){
    try{const end=await request('/'+sessionId,undefined,true);cleanupConfirmed=['COMPLETED','TIMED_OUT','ERROR'].includes(end.status);}catch{}
    if(!cleanupConfirmed&&!cleanupSignal.aborted)await sleep(100);
   }
  }
  active--;
  try{deps.onSessionClosed?.({provider:'browserbase',sessionId,releaseRequested:!!sessionId,cleanupConfirmed});}catch{}
  if((sessionId&&!cleanupConfirmed)||(createAttempted&&!sessionId&&!createRejected))return failure('web_browser_cleanup_unconfirmed','The Browserbase session could not confirm cleanup. No further browser session will be started for this lookup.');
 }
}
