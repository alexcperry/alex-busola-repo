import test from 'node:test';import assert from 'node:assert/strict';
import {sendCammySms,transcribeCammyAudio,synthesizeCammySpeech,probeCammyChannels} from '../src/lib/cammy-demo-channels.mjs';
const readVault=()=> 'ADMIN_TOKEN=fixture-test-only';
const receipt={ok:true,sid:'SM'+'a'.repeat(32),status:'queued'};
const json=j=>new Response(JSON.stringify(j),{headers:{'content-type':'application/json'}});
const wave=Buffer.alloc(44);wave.write('RIFF');wave.write('WAVE',8);
test('SMS uses existing server endpoint and verified receipt only',async()=>{let count=0;const r=await sendCammySms({to:'+15555550100',body:'Trip link'}, {readVault,fetcher:async(url,o)=>{count++;assert.equal(url,'http://127.0.0.1:8787/api/sms/send');assert.equal(o.headers['x-admin-token'],'fixture-test-only');assert.deepEqual(JSON.parse(o.body),{to:'+15555550100',body:'Cammy Busola Travel Agent: Trip link'});return json(receipt);}});assert.equal(r.ok,true);assert.equal(r.state,'accepted');assert.equal(count,1);assert.ok(!JSON.stringify(r).includes('fixture-test-only'));});
test('ambiguous send never retries or claims failure as known unsent',async()=>{let n=0;const r=await sendCammySms({to:'+15555550100',body:'Trip link'},{readVault,fetcher:async()=>{n++;throw Error('private provider details');}});assert.equal(n,1);assert.equal(r.state,'unknown');assert.ok(!JSON.stringify(r).includes('private'));});
test('missing/duplicate credentials and invalid input never dispatch',async()=>{const fetcher=()=>{throw Error('must not call')};for(const vault of ['', 'ADMIN_TOKEN=a\nADMIN_TOKEN=b'])assert.equal((await sendCammySms({to:'+15555550100',body:'hello'},{readVault:()=>vault,fetcher})).state,'unavailable');assert.equal((await sendCammySms({to:'bad',body:'hello'},{readVault,fetcher})).state,'rejected');});
test('unverified and oversized SMS receipts are unknown',async()=>{for(const body of [JSON.stringify({ok:true}), 'x'.repeat(65537)])assert.equal((await sendCammySms({to:'+15555550100',body:'hello'},{readVault,fetcher:async()=>new Response(body)})).state,'unknown');});
test('STT reuses Whisper multipart and limits input',async()=>{let n=0;const fetcher=async(url,o)=>{n++;assert.equal(url,'http://127.0.0.1:7460/inference');assert.equal(o.body.get('response_format'),'json');return json({text:' London to Lisbon '});};assert.equal((await transcribeCammyAudio(wave,{fetcher})).text,'London to Lisbon');assert.equal((await transcribeCammyAudio(Buffer.alloc(4),{fetcher})).ok,false);assert.equal(n,1);});
test('TTS reuses Kokoro; requires WAV and bounded text',async()=>{let n=0;const fetcher=async(url,o)=>{n++;assert.equal(url,'http://127.0.0.1:7450/tts');assert.equal(JSON.parse(o.body).voice,'af_heart');return new Response(wave);};assert.equal((await synthesizeCammySpeech('Hello',{fetcher})).contentType,'audio/wav');assert.equal((await synthesizeCammySpeech('x'.repeat(2001),{fetcher})).ok,false);assert.equal(n,1);assert.equal((await synthesizeCammySpeech('Hello',{fetcher:async()=>new Response('not WAV')})).ok,false);});
test('probe is read only and never claims SMS delivery or telephone connectivity',async()=>{const urls=[];const r=await probeCammyChannels({readVault,fetcher:async(url,o)=>{urls.push(url);assert.equal(o.method,undefined);return json({ok:true});}});assert.equal(urls.length,4);assert.equal(r.sms.serviceHealthy,true);assert.equal(r.sms.deliveryVerified,false);assert.equal(r.telephony.connected,false);});

test('Busola outbound uses fixed persona adapter and verifies Twilio call receipt',async()=>{
 const {callCammyBusola}=await import('../src/lib/cammy-demo-channels.mjs');let count=0;
 const result=await callCammyBusola({to:'+15555550100',sessionCookie:'a'.repeat(43),purpose:'Discuss my Lisbon trip'}, {readVault:()=> 'ADMIN_TOKEN=fixture-phone-only',fetcher:async(url,o)=>{count++;assert.equal(url,'http://127.0.0.1:7465/busola/phone/outbound');assert.equal(o.headers.authorization,'Bearer fixture-phone-only');assert.equal(JSON.parse(o.body).sessionCookie,'a'.repeat(43));return json({callSid:'CA'+'b'.repeat(32),persona:'Cammy Busola Travel Agent',status:'queued'});}});
 assert.equal(count,1);assert.equal(result.state,'call_requested');assert.equal(result.connectedToHuman,false);assert.ok(!JSON.stringify(result).includes('fixture-phone-only'));assert.ok(!JSON.stringify(result).includes('a'.repeat(43)));
});
test('outbound never retries unknown outcomes and refuses unverified persona',async()=>{
 const {callCammyBusola}=await import('../src/lib/cammy-demo-channels.mjs');const input={to:'+15555550100',sessionCookie:'a'.repeat(43),purpose:'Discuss travel'};let n=0;const readVault=()=> 'ADMIN_TOKEN=fixture';
 const result=await callCammyBusola(input,{readVault,fetcher:async()=>{n++;throw Error('private');}});assert.equal(n,1);assert.equal(result.state,'unknown');
 assert.equal((await callCammyBusola(input,{readVault,fetcher:async()=>json({callSid:'CA'+'b'.repeat(32),persona:'Cammy',status:'queued'})})).state,'unknown');
 assert.equal((await callCammyBusola({...input,sessionCookie:'invalid'},{readVault,fetcher:()=>{throw Error('must not call')}})).state,'rejected');
});
test('SMS fixed identity prefix fits existing provider limit',async()=>{
 const {BUSOLA_SMS_MAX_BODY}=await import('../src/lib/cammy-demo-channels.mjs');
 assert.equal(BUSOLA_SMS_MAX_BODY,1573);const r=await sendCammySms({to:'+15555550100',body:'x'.repeat(1574)},{readVault,fetcher:()=>{throw Error('must not call')}});assert.equal(r.state,'rejected');
});


test('telephone readiness requires exact adapter identity and configuration, not human proof',async()=>{
 const fetcher=async(url)=>json(url.endsWith('/busola/phone/health')?{ready:true,numberConfigured:true,persona:'Cammy Busola Travel Agent'}:{ok:true});
 const ready=await probeCammyChannels({readVault,fetcher});assert.equal(ready.telephony.connected,true);assert.equal(ready.telephony.callVerified,false);
 const unconfigured=await probeCammyChannels({readVault:()=>'',fetcher});assert.equal(unconfigured.telephony.connected,false);
 const wrongPersona=await probeCammyChannels({readVault,fetcher:async()=>json({ready:true,numberConfigured:true,persona:'Cammy'})});assert.equal(wrongPersona.telephony.connected,false);
});
