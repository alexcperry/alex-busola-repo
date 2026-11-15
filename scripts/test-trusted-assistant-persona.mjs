import {test} from 'node:test';import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';
import {BUSOLA_OUTBOUND_PERSONA,verifiedAssistantPersona} from '../src/lib/trusted-assistant-persona.mjs';
const key='synthetic-test-key-not-a-live-credential',cookie='busola_traveler=fixture-token',raw='{"messages":[{"role":"user","content":"Who are you?"}]}',now=1794700000000;
function signed({body=raw,session=cookie,at=String(now),persona=BUSOLA_OUTBOUND_PERSONA,secret=key}={}){
 const signature=createHmac('sha256',secret).update(`busola-persona-v1\n${at}\n${persona}\n${session}\n${body}`,'utf8').digest('hex');
 return new Headers({'cookie':session,'x-busola-persona':persona,'x-busola-persona-at':at,'x-busola-persona-signature':signature});
}
const options={now,readVault:()=>`ADMIN_TOKEN="${key}"\n`};
test('signed server-owned outbound persona is verified with exact body and session',()=>{assert.equal(verifiedAssistantPersona(signed(),raw,options),BUSOLA_OUTBOUND_PERSONA);});
test('normal web and public body persona cannot choose channel identity or read credentials',()=>{
 assert.equal(verifiedAssistantPersona(new Headers(),'{"assistantPersona":"Cammy Busola Travel Agent"}',{readVault:()=>{assert.fail('must not read vault');}}),'Busola');
 assert.equal(verifiedAssistantPersona(new Headers({'x-busola-persona':BUSOLA_OUTBOUND_PERSONA}),raw,options),'Busola');
});
test('signature cannot be reused for another body, cookie, name or signing key',()=>{
 assert.equal(verifiedAssistantPersona(signed(),raw+' ',options),'Busola');
 const h=signed();h.set('cookie','busola_traveler=other');assert.equal(verifiedAssistantPersona(h,raw,options),'Busola');
 assert.equal(verifiedAssistantPersona(signed({persona:'Cammy'}),raw,options),'Busola');
 assert.equal(verifiedAssistantPersona(signed({secret:'different'}),raw,options),'Busola');
});
test('expired, future, malformed and unavailable signing credentials fail to normal Busola',()=>{
 for(const at of [String(now-60001),String(now+60001),'NaN','123'])assert.equal(verifiedAssistantPersona(signed({at}),raw,options),'Busola');
 assert.equal(verifiedAssistantPersona(signed({session:''}),raw,options),'Busola');
 const h=signed();h.set('x-busola-persona-signature','g'.repeat(64));assert.equal(verifiedAssistantPersona(h,raw,options),'Busola');
 assert.equal(verifiedAssistantPersona(signed(),raw,{now,readVault:()=>{throw Error('unavailable');}}),'Busola');
});
