/** Server-only channel identity. Public JSON cannot select an assistant persona. */
import {createHmac,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
export const BUSOLA_OUTBOUND_PERSONA='Cammy Busola Travel Agent';
const VAULT='/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
function adminToken(readVault=()=>readFileSync(VAULT,'utf8')){
 const rows=readVault().split(/\r?\n/).filter(line=>/^\s*(?:export\s+)?ADMIN_TOKEN\s*=/.test(line));
 if(rows.length!==1)throw Error('persona_auth_unavailable');
 let value=rows[0].slice(rows[0].indexOf('=')+1).trim();
 if((value[0]==='"'&&value.at(-1)==='"')||(value[0]==="'"&&value.at(-1)==="'"))value=value.slice(1,-1);else value=value.replace(/\s+#.*$/,'');
 if(!value||/\s|PASTE_|YOUR_KEY/.test(value))throw Error('persona_auth_unavailable');return value;
}
export function verifiedAssistantPersona(headers,rawBody,options={}){
 try{
  const persona=headers.get('x-busola-persona');if(persona!==BUSOLA_OUTBOUND_PERSONA)return 'Busola';
  const timestamp=headers.get('x-busola-persona-at'),signature=headers.get('x-busola-persona-signature'),cookie=headers.get('cookie')??'';
  if(!/^\d{13}$/.test(timestamp??'')||!/^\p{ASCII}*$/u.test(cookie)||!cookie||cookie.length>16000||! /^[a-f0-9]{64}$/.test(signature??''))return 'Busola';
  const at=Number(timestamp),now=options.now??Date.now();
  if(!Number.isSafeInteger(at)||Math.abs(now-at)>60000||typeof rawBody!=='string'||rawBody.length>300000)return 'Busola';
  const key=adminToken(options.readVault);
  const message=`busola-persona-v1\n${timestamp}\n${BUSOLA_OUTBOUND_PERSONA}\n${cookie}\n${rawBody}`;
  const expected=createHmac('sha256',key).update(message,'utf8').digest();
  return timingSafeEqual(expected,Buffer.from(signature,'hex'))?BUSOLA_OUTBOUND_PERSONA:'Busola';
 }catch{return 'Busola';}
}
