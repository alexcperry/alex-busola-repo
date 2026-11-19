/** Server-only channel identity. Public JSON cannot select an assistant persona. */
import {createHmac,timingSafeEqual} from 'node:crypto';
import {readSecret} from './runtime-config.mjs';
export const BUSOLA_OUTBOUND_PERSONA='Cammy Busola Travel Agent';
function adminToken(readVault){
 const value=readSecret('ADMIN_TOKEN',readVault?{readText:readVault}:{});
 if(!value)throw Error('persona_auth_unavailable');return value;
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
