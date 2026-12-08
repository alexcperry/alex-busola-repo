/** Independent broker lifecycle/race tests. No provider or cloud network access. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createNoiseInputBroker,NOISE_AGENT} from '../src/lib/noise-input-broker.mjs';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
const req=(method,body)=>new Request('https://busola.invalid/api/voice/noise-input',{method,...(body?{body:JSON.stringify(body)}:{})});
function fixture({initialLease=null,fetcher=async()=>Response.json({}),env={},diagnostic=()=>{}}={}){
 let lease=initialLease,clock=1000,ids=0;const calls=[],cancelled=new Set();
 const broker=createNoiseInputBroker({diagnostic,config:()=>({url:'wss://fixture.livekit.cloud',key:'fixture-key',secret:'fixture-secret'}),env:{SANDBOX_NOISE_INPUT:'1',...env},getLease:()=>lease,setLease:v=>lease=v,clearLease:expected=>{if(lease?.sessionId===expected)lease=null;},isCancelled:id=>cancelled.has(id),markCancelled:id=>cancelled.add(id),now:()=>clock,id:()=>('fixture-id-'+ ++ids),fetcher:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return fetcher(url,init);}});
 return {broker,calls,getLease:()=>lease,setClock:v=>clock=v};
}
const start=(f,attemptId='fixture-start-attempt-1')=>f.broker(req('POST',{consent:true,attemptId}));
test('one explicit start creates one named input grant and duplicate start is refused',async()=>{
 const f=fixture(),response=await start(f),grant=await response.json();assert.equal(response.status,200);assert.equal(f.calls.length,0,'room creation/dispatch belongs to joining this exact grant, not another hidden API call');
 const claims=JSON.parse(Buffer.from(grant.token.split('.')[1],'base64url').toString());
 assert.equal(claims.video.room,grant.room);assert.equal(claims.video.canPublishData,false);assert.equal(claims.roomConfig.agents.length,1);assert.equal(claims.roomConfig.agents[0].agentName,NOISE_AGENT);
 const metadata=JSON.parse(claims.roomConfig.agents[0].metadata);
 assert.deepEqual(metadata,{kind:'busola-noise-input-v1',identity:grant.identity,nonce:grant.nonce,expiresAt:grant.expiresAt});
 assert.deepEqual(JSON.parse(claims.roomConfig.metadata),metadata,'job binding is identical to room binding even before room metadata arrives');
 const [header,payload,signature]=grant.token.split('.');
 assert.equal(signature,createHmac('sha256','fixture-secret').update(header+'.'+payload).digest('base64url'),'dispatch binding is inside the signed JWT');
 assert.equal((await start(f,'fixture-start-attempt-2')).status,409);assert.equal(f.getLease().sessionId,grant.sessionId);
});
test('a cancelled attempt cannot create a late input session',async()=>{
 const f=fixture();assert.equal((await f.broker(req('DELETE',{attemptId:'fixture-cancelled-attempt'}))).status,200);
 assert.equal((await start(f,'fixture-cancelled-attempt')).status,499);assert.equal(f.getLease(),null);assert.equal(f.calls.length,0);
});
test('unconfirmed DELETE is retained and a later explicit start retries cleanup before replacement',async()=>{
 let requests=0;const f=fixture({fetcher:async()=>Response.json({}, {status:++requests===1?503:200})});
 const first=await(await start(f)).json();const close=await f.broker(req('DELETE',{sessionId:first.sessionId,attemptId:'fixture-start-attempt-1'}));
 assert.equal(close.status,503);assert.equal(f.getLease().sessionId,first.sessionId);
 const nextResponse=await start(f,'fixture-next-explicit-start');const next=await nextResponse.json();assert.equal(nextResponse.status,200);
 assert.notEqual(next.sessionId,first.sessionId);assert.equal(f.calls.length,2);assert.ok(f.calls.every(call=>call.url.endsWith('/DeleteRoom')&&call.body.room===first.room));
});
test('late cleanup of an old room cannot clear a newer input lease',async()=>{
 const waits=[],f=fixture({initialLease:{sessionId:'old-session',room:'old-room',attemptId:'fixture-old-attempt',expiresAt:999999},fetcher:async()=>{const d=deferred();waits.push(d);return d.promise;}});
 const a=f.broker(req('DELETE',{sessionId:'old-session'})),b=f.broker(req('DELETE',{sessionId:'old-session'}));
 while(waits.length<2)await new Promise(r=>setTimeout(r,0));waits[0].resolve(Response.json({}));await a;
 const started=await(await start(f,'fixture-new-start-attempt')).json();waits[1].resolve(Response.json({}));await b;
 assert.equal(f.getLease().sessionId,started.sessionId);
});
test('simultaneous expired-lease starts cannot overwrite the winner with a second grant',async()=>{
 const waits=[],f=fixture({initialLease:{sessionId:'old-session',room:'old-room',attemptId:'fixture-old-attempt',expiresAt:999},fetcher:async()=>{const d=deferred();waits.push(d);return d.promise;}});
 const a=start(f,'fixture-racing-start-A'),b=start(f,'fixture-racing-start-B');
 while(waits.length<2)await new Promise(r=>setTimeout(r,0));waits[0].resolve(Response.json({}));const first=await a,grant=await first.json();assert.equal(first.status,200);
 waits[1].resolve(Response.json({}));assert.equal((await b).status,409);assert.equal(f.getLease().sessionId,grant.sessionId);
});
test('a missing old cloud room is a confirmed idempotent cleanup',async()=>{
 const f=fixture({fetcher:async()=>Response.json({}, {status:404})});const started=await(await start(f)).json();
 assert.equal((await f.broker(req('DELETE',{sessionId:started.sessionId}))).status,200);assert.equal(f.getLease(),null);
});

test('isolated staging agent is dispatched only by explicit exact configuration',async()=>{
 const f=fixture({env:{SANDBOX_NOISE_AGENT:'busola-noise-input-v025-staging'}}),grant=await(await start(f)).json();
 const claims=JSON.parse(Buffer.from(grant.token.split('.')[1],'base64url').toString());assert.equal(claims.roomConfig.agents[0].agentName,'busola-noise-input-v025-staging');
});
test('unknown noise agent is rejected before creating a lease or grant',async()=>{
 for(const name of ['other-agent','','busola-noise-input-v025-staging ']){const f=fixture({env:{SANDBOX_NOISE_AGENT:name}});assert.equal((await start(f)).status,503);assert.equal(f.getLease(),null);assert.equal(f.calls.length,0);}
});

test('delete initiator is emitted before exactly one request and contains only room hash',async()=>{
 const order=[],records=[];const f=fixture({diagnostic:r=>{order.push('diagnostic');records.push(r);},fetcher:async()=>{order.push('delete');return Response.json({});}});
 const grant=await(await start(f)).json();await f.broker(req('DELETE',{sessionId:grant.sessionId}));
 assert.deepEqual(order,['diagnostic','delete']);assert.equal(f.calls.length,1);assert.equal(records[0].initiator,'broker_explicit_delete');assert.match(records[0].roomHash,/^[a-f0-9]{16}$/);assert.doesNotMatch(JSON.stringify(records),/fixture-room|fixture-id|fixture-secret|fixture-key/);
 const next=await(await start(f,'fixture-next-attempt-987')).json();f.setClock(next.expiresAt+1);await start(f,'fixture-third-attempt-987');assert.equal(records.at(-1).initiator,'broker_previous_lease_cleanup');assert.equal(f.calls.length,2);
});
test('diagnostic sink failure cannot change existing delete lifecycle',async()=>{const f=fixture({diagnostic:()=>{throw Error('sink unavailable');}});const grant=await(await start(f)).json();assert.equal((await f.broker(req('DELETE',{sessionId:grant.sessionId}))).status,200);assert.equal(f.calls.length,1);assert.equal(f.getLease(),null);});
