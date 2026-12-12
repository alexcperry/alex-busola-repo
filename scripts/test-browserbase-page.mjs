import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseBrowserbaseSecrets,publicBrowserbaseURL,readBrowserbasePage} from '../src/lib/browserbase-page.mjs';
const secrets=()=>({BROWSERBASE_API_KEY:'fixture-key',BROWSERBASE_PROJECT_ID:'fixture-project'});
const page={title:'Public airport fare',url:'https://travel.example.org/airport',ready:'complete',markdown:'Public airport service fare is €2.10 per adult for a single journey. The public source explains all ticket conditions.',html:''};
function fixtures({createStatus=200,throwSocket=false,releaseFails=false,stallMethod='',snapshots=[]}={}){
 const calls=[],commands=[],closed=[];let snapshotIndex=0;
 class Socket extends EventTarget{
  readyState=0;
  constructor(url){super();if(throwSocket)throw Error('connection failed');assert.match(url,/^wss:\/\/connect.browserbase.com/);queueMicrotask(()=>{this.readyState=1;this.dispatchEvent(new Event('open'));});}
  send(raw){const x=JSON.parse(raw);commands.push(x);if(x.method===stallMethod)return;let result={};if(x.method==='Target.createTarget')result={targetId:'target'};if(x.method==='Target.attachToTarget')result={sessionId:'cdp-session'};if(x.method==='Runtime.evaluate')result={result:{value:snapshots.length?snapshots[Math.min(snapshotIndex++,snapshots.length-1)]:page}};queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({id:x.id,result})})));}
  close(){this.readyState=3;closed.push(true);}
 }
 const fetcher=async(url,options)=>{const body=options.body?JSON.parse(options.body):null;calls.push({url,method:options.method,body});if(url.endsWith('/v1/sessions'))return new Response(JSON.stringify({id:'a1111111-1111-4111-8111-111111111111',connectUrl:'wss://connect.browserbase.com?fixture-credential=not-real'}),{status:createStatus});if(releaseFails)throw Error('release transport failed');return new Response(JSON.stringify({status:'COMPLETED'}));};
 let lifecycle;
 return {calls,commands,closed,deps:{secrets,fetcher,WebSocket:Socket,publicDNS:async()=>true,onSessionClosed:x=>lifecycle=x},get lifecycle(){return lifecycle;}};
}
test('Browserbase secrets reject duplicates and never require a persisted authenticated context',()=>{
 assert.deepEqual(parseBrowserbaseSecrets('BROWSERBASE_API_KEY="a"\nBROWSERBASE_PROJECT_ID=p\nBROWSERBASE_CONTEXT_ID=private-context'),secretsFrom('a','p'));
 assert.equal(parseBrowserbaseSecrets('BROWSERBASE_API_KEY=a\nBROWSERBASE_API_KEY=b').BROWSERBASE_API_KEY,undefined);
 assert.equal(parseBrowserbaseSecrets('BROWSERBASE_API_KEY=YOUR_KEY').BROWSERBASE_API_KEY,undefined);
});
function secretsFrom(key,project){return {BROWSERBASE_API_KEY:key,BROWSERBASE_PROJECT_ID:project};}
test('public reader rejects credentials, private destinations and transactional pages before session creation',async()=>{
 for(const url of ['https://user:pass@travel.example.org/','http://127.0.0.1/','https://internal.local/','https://travel.example.org/checkout','https://travel.example.org/?access_token=secret']){
  let calls=0;const r=await readBrowserbasePage(url,{},{secrets:()=>{calls++;return secrets();}});assert.equal(r.ok,false);assert.equal(r.code,'web_url_refused');assert.equal(calls,0);
 }
 assert.equal(publicBrowserbaseURL('https://travel.example.org/#x').href,'https://travel.example.org/');
});
test('absent Browserbase configuration returns an explicit fallback outcome without opening a session',async()=>{
 const r=await readBrowserbasePage('https://travel.example.org/',{},{secrets:()=>({}),fetcher:()=>{throw Error('must not dispatch');}});assert.equal(r.code,'web_browserbase_unconfigured');
});
test('Browserbase reads visible public content and explicitly releases its fresh session',async()=>{
 const f=fixtures();const r=await readBrowserbasePage(page.url,{timeoutMs:3000},f.deps);assert.equal(r.ok,true);assert.equal(r.page.markdown,page.markdown);assert.equal(r.page.browserProvider,'browserbase');assert.equal(r.browser.provider,'browserbase');assert.equal(f.lifecycle.cleanupConfirmed,true);
 assert.equal(f.calls.length,2);assert.equal(f.calls[0].body.keepAlive,false);assert.equal(f.calls[0].body.timeout,60);assert.equal(f.calls[0].body.browserSettings.solveCaptchas,false);assert.equal(f.calls[0].body.browserSettings.context,undefined);assert.equal(f.calls[1].body.status,'REQUEST_RELEASE');assert.ok(f.closed.length);assert.ok(f.commands.some(x=>x.method==='Fetch.enable'));assert.equal(JSON.stringify(r).includes('fixture-credential'),false);
});
test('connection failure still releases the created Browserbase session',async()=>{
 const f=fixtures({throwSocket:true});const r=await readBrowserbasePage(page.url,{timeoutMs:3000},f.deps);assert.equal(r.ok,false);assert.equal(f.calls.length,2);assert.equal(f.calls[1].body.status,'REQUEST_RELEASE');assert.equal(f.lifecycle.cleanupConfirmed,true);
});
test('API authorization failure is explicit and does not retry a session create',async()=>{
 const f=fixtures({createStatus:401});const r=await readBrowserbasePage(page.url,{timeoutMs:3000},f.deps);assert.equal(r.code,'web_browserbase_auth');assert.equal(f.calls.length,1);
});
test('cancelled caller never starts a Browserbase session',async()=>{
 const f=fixtures(),a=new AbortController();a.abort();const r=await readBrowserbasePage(page.url,{signal:a.signal},f.deps);assert.equal(r.code,'web_cancelled');assert.equal(f.calls.length,0);
});
test('nonpublic DNS results do not open a remote browser',async()=>{
 const f=fixtures();const r=await readBrowserbasePage(page.url,{}, {...f.deps,publicDNS:async()=>false});assert.equal(r.code,'web_url_refused');assert.equal(f.calls.length,0);
});

test('unconfirmed remote cleanup suppresses an otherwise successful read and permits no replacement lease',async()=>{
 const f=fixtures({releaseFails:true});const r=await readBrowserbasePage(page.url,{timeoutMs:3000},f.deps);assert.equal(r.ok,false);assert.equal(r.code,'web_browser_cleanup_unconfirmed');assert.equal(f.lifecycle.cleanupConfirmed,false);assert.equal(f.calls.filter(c=>c.url.endsWith('/v1/sessions')).length,1);assert.ok(f.closed.length);
});
test('stalled DNS obeys the overall deadline before any Browserbase create',async()=>{
 const f=fixtures(),start=Date.now();const r=await readBrowserbasePage(page.url,{timeoutMs:20},{...f.deps,publicDNS:()=>new Promise(()=>{})});assert.equal(r.code,'web_browserbase_timeout');assert.equal(f.calls.length,0);assert.ok(Date.now()-start<300);
});
test('caller cancellation immediately rejects a pending CDP command and still releases remotely',async()=>{
 const f=fixtures({stallMethod:'Runtime.evaluate'}),a=new AbortController(),start=Date.now();setTimeout(()=>a.abort(),20);const r=await readBrowserbasePage(page.url,{signal:a.signal,timeoutMs:3000},f.deps);assert.equal(r.code,'web_cancelled');assert.equal(f.lifecycle.cleanupConfirmed,true);assert.equal(f.calls[1].body.status,'REQUEST_RELEASE');assert.ok(Date.now()-start<300);
});
test('late create acknowledgement after cancellation is released before opening a websocket',async()=>{
 const f=fixtures(),a=new AbortController();let opens=0;const base=f.deps.fetcher;setTimeout(()=>a.abort(),10);const r=await readBrowserbasePage(page.url,{signal:a.signal,timeoutMs:3000},{...f.deps,fetcher:async(url,options)=>{if(url.endsWith('/v1/sessions'))await new Promise(resolve=>setTimeout(resolve,30));return base(url,options);},WebSocket:class{constructor(){opens++;throw Error('must not connect after cancel');}}});assert.equal(r.code,'web_cancelled');assert.equal(opens,0);assert.equal(f.lifecycle.cleanupConfirmed,true);assert.equal(f.calls[1].body.status,'REQUEST_RELEASE');
});

test('ambiguous session create transport failure cannot open a replacement browser',async()=>{
 let creates=0;const r=await readBrowserbasePage(page.url,{timeoutMs:3000},{secrets,publicDNS:async()=>true,fetcher:async()=>{creates++;throw Error('response lost after dispatch');}});assert.equal(creates,1);assert.equal(r.code,'web_browser_cleanup_unconfirmed');
});

import {readOnlyPriceRequest} from '../src/lib/public-price-request.mjs';
test('unreviewed public POST endpoints never gain read access from their names',()=>{
 const req=(path,postData='')=>({method:'POST',url:'https://travel.example.org'+path,postData});
 for(const path of ['/api/availability','/search','/api/rates/calendar','/offers','/search/book','/graphql','/unknown'])assert.equal(readOnlyPriceRequest(req(path)),false,path);
 assert.equal(readOnlyPriceRequest({...req('/offers'),method:'GET'}),true);
 assert.equal(readOnlyPriceRequest({...req('/offers'),method:'HEAD'}),true);
});

test('a complete document with a stable loading placeholder waits for actual product data within the same lease',async()=>{
 const loading={...page,markdown:'# Public food tour\n'+('Product details. '.repeat(20))+'\nLoading\n'};
 const priced={...page,markdown:'# Public food tour\n€93.34\nAdults Ages 13+\nPrices include fees. This published adult reference rate does not establish requested travel-date availability.'};
 const f=fixtures({snapshots:[...Array(7).fill(loading),priced]});const r=await readBrowserbasePage(page.url,{timeoutMs:3000},f.deps);
 assert.equal(r.ok,true);assert.equal(r.page.markdown,priced.markdown);assert.equal(f.calls.filter(c=>c.url.endsWith('/v1/sessions')).length,1);assert.equal(f.lifecycle.cleanupConfirmed,true);
});

test('visible CSS block price and adult labels retain boundaries without splitting a styled heading',async()=>{
 const f=fixtures();await readBrowserbasePage(page.url,{timeoutMs:3000},f.deps);const expression=f.commands.find(c=>c.method==='Runtime.evaluate').params.expression;
 const text=value=>({nodeType:3,nodeValue:value});
 const el=(tag,display,...children)=>({nodeType:1,tagName:tag,childNodes:children,hidden:false,getAttribute:()=>null,css:{display,visibility:'visible'}});
 const body=el('DIV','block',el('H1','block',el('SPAN','block',text('Named food tour'))),el('SPAN','block',text('€93.34')),el('SPAN','block',text('Adults')),el('SPAN','block',text('Ages 13+')));
 const actual=runInNewContext(expression,{document:{body,title:'Named food tour',readyState:'complete',querySelector:()=>null,querySelectorAll:()=>[]},location:{href:page.url},getComputedStyle:n=>n.css});
 assert.match(actual.markdown,/# Named food tour/);assert.match(actual.markdown,/€93\.34\s+Adults\s+Ages 13\+/);assert.doesNotMatch(actual.markdown,/93\.34Adults|AdultsAges/);
});
