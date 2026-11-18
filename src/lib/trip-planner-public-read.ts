/** Bounded, credential-free direct reads for public search results. Pin the
 * resolved public IP for the TLS connection; re-validate every redirect. */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request } from 'node:https';
import { publicWebUrl, type PublicPage } from './firecrawl-page';
const limit=3_500_000;
export function globallyRoutable(ip:string):boolean {
  if(isIP(ip)===4){const [a,b,c]=ip.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===0||b===168||b===88&&c===99)||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113||a===100&&b>=64&&b<=127);}
  return isIP(ip)===6&&/^[23][\da-f]{3}:/i.test(ip)&&!/^2001:(?:db8:|0:|2:|10:|20:|0*:)/i.test(ip)&&!/^2002:/i.test(ip);
}
const decode=(s:string)=>s.replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&euro;|&#8364;/gi,'€').replace(/&pound;/gi,'£').replace(/&quot;|&#34;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&ndash;|&mdash;/gi,' – ').replace(/&#(\d+);/g,(_,v)=>{const n=Number(v);return n>0&&n<1114112?String.fromCodePoint(n):' ';});
/** Keep published price buttons; discard only unpriced input/widget controls. */
export function productEvidenceHtml(html:string):string {
 return html.replace(/<(del|s)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<(form|select|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<input\b[^>]*>/gi,' ')
  .replace(/<button\b([^>]*)>([\s\S]*?)<\/button\s*>/gi,(all,attrs:string,body:string)=>
   /aria-haspopup|aria-controls/i.test(attrs)&&!/[\p{Sc}]\s*\d|\d\s*[\p{Sc}]|[A-Z]{3}\s*\d|\d\s*[A-Z]{3}/u.test(body.replace(/<[^>]*>/g,' '))?' ':all);
}
/** Visible publisher contact blocks establish location without lending a rate. */
export function publicContactText(html:string):string {
 const blocks=[...html.slice(0,1250000).matchAll(/<(footer|address)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].slice(0,4);
 return blocks.map(match=>decode(match[2].replace(/<(script|style|svg|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim().slice(0,3000)).filter(Boolean).join('\n');
}
export function pageFromPublicHtml(url:string,html:string):PublicPage|null{
  if(!publicWebUrl(url)||!html.trim())return null;
  const title=decode(html.match(/<title[^>]*>([\s\S]{1,500}?)<\/title>/i)?.[1]??'').trim();
  const markdown=decode(productEvidenceHtml(html).replace(/<(?:del|s)\b[^>]*>[\s\S]*?<\/(?:del|s)>/gi,' ')
    .replace(/<(script|style|svg|template|noscript|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi,'\n')
    .replace(/<h([1-6])\b[^>]*>/gi,(_,n)=>'\n'+'#'.repeat(Number(n))+' ').replace(/<\/(?:h[1-6]|p|div|li|tr|section|article)>|<br\s*\/?\s*>/gi,'\n')
    .replace(/<\/(?:td|th)>/gi,' | ').replace(/<[^>]*>/g,' ').replace(/[\t \r]+/g,' ').replace(/\n +/g,'\n').replace(/\n{3,}/g,'\n\n')).slice(0,180000);
  if(markdown.trim().length<40||/captcha|access denied|verify (?:that )?you are human|checking your browser|before you continue to|sign in to (?:view|continue)/i.test(title+' '+markdown.slice(0,1600)))return null;
  // A browser-upgrade navigation screen must not occupy a product evidence slot.
  // Ordinary product pages with an embedded-video compatibility notice remain usable.
  if(/\/(?:unsupported|unsupported-browser|browser-not-supported)\/?$/i.test(new URL(url).pathname)&&/\b(?:upgrade|update)\b/i.test(markdown.slice(0,1600))&&/\b(?:browser|Chrome|Firefox|Safari|Microsoft Edge)\b/i.test(markdown.slice(0,1600)))return null;
  return {url,title,markdown,html:html.slice(0,1250000),observedAt:new Date().toISOString()};
}
export async function directTripPage(raw:string,signal:AbortSignal):Promise<PublicPage|null>{
  const cutoff=AbortSignal.any([signal,AbortSignal.timeout(5000)]);
  try {
    let address=publicWebUrl(raw);
    for(let count=0;count<3&&address&&!cutoff.aborted;count++){
      const u=new URL(address);if(u.protocol!=='https:')return null;
      const ips=await lookup(u.hostname,{all:true});if(!ips.length||ips.some(v=>!globallyRoutable(v.address)))return null;
      const target=ips.find(x=>x.family===4)||ips[0];
      const result=await new Promise<{redirect?:string;html?:string}>((resolve,reject)=>{
        const req=request({protocol:'https:',hostname:target.address,port:443,servername:u.hostname,method:'GET',path:u.pathname+u.search,agent:false,signal:cutoff,headers:{Host:u.host,Accept:'text/html,application/xhtml+xml','Accept-Encoding':'identity','Accept-Language':'en-GB,en;q=0.9','User-Agent':'Mozilla/5.0 (compatible; BusolaTravelDemo/1.0; public travel planning)'}},res=>{
          const status=res.statusCode??500;
          if([301,302,303,307,308].includes(status)&&res.headers.location){res.destroy();resolve({redirect:res.headers.location});return;}
          if(status!==200||!/(?:text\/html|application\/xhtml)/i.test(res.headers['content-type']??'')||Number(res.headers['content-length']??0)>limit){res.destroy();resolve({});return;}
          let n=0;const items:Buffer[]=[];res.on('data',(part:Buffer)=>{n+=part.length;if(n>limit){res.destroy();resolve({});return;}items.push(part);});res.on('error',reject);res.on('end',()=>resolve({html:Buffer.concat(items).toString('utf8')}));
        });req.on('error',reject);req.end();
      });
      if(result.redirect){address=publicWebUrl(new URL(result.redirect,u).href);continue;}
      return result.html?pageFromPublicHtml(u.href,result.html):null;
    }
  }catch{/* Unsupported pages and network timeouts stay unpriced. */}return null;
}
