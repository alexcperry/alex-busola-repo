import {test} from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {profileRecordId,readSharedProfile,saveSharedProfile,clearSharedProfile} from '../src/lib/busola-profile-memory.mjs';
const scope={tenantId:'fixture-firm',travelerId:'fixture-traveler'};
const profile={version:1,updatedAt:new Date().toISOString(),memoryEnabled:true,preferredAirlines:[],preferredAlliances:[],cabinClass:'economy',seatPreference:'aisle',preferredHotelBrands:[],loyaltyPrograms:[{program:'Fixture club',tier:'basic',number:'confirmed-123'}],cuisinePreferences:['vegetarian'],dietaryRestrictions:[],preferredNeighborhoods:[],tripPace:'relaxed',budgetByCategory:{hotel:{min:100,max:200,currency:'EUR'}},luxuryPreference:'standard',companions:[],accessibilityNeeds:[],interests:['food tour'],dislikes:[],pastTripFeedback:[],pendingConsent:[{field:'private',value:'unconfirmed-value',reason:'pending'}],storageVersion:90};
const input=()=>({profile,updatedAt:Date.now()});
function fixture(){const rows=new Map(),calls=[];const fetcher=async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,body,headers:options.headers});assert.equal(body.namespace,'cammy');if(url.endsWith('/get'))return Response.json({source:'local',match:rows.get(body.id)??null});const vector=body.vectors[0],current=rows.get(vector.id);if((current?.version??null)!==vector.expected_version)return Response.json({status:'error',failed:[{code:'VERSION_CONFLICT'}]},{status:409});const version=createHash('sha256').update(JSON.stringify(vector.metadata)).digest('hex');rows.set(vector.id,{id:vector.id,version,metadata:vector.metadata});return Response.json({status:'ok',succeeded:1,acknowledged:[{id:vector.id,version}]});};return {rows,calls,options:{fetcher,authorize:()=> 'fixture-token'}};}

test('canonical profile exact acknowledgement excludes pending consent and local storage revision',async()=>{
 const f=fixture(),result=await saveSharedProfile(scope,input(),f.options);assert.equal(result.status,'saved');assert.equal(result.exactReadback,true);
 const read=await readSharedProfile(scope,f.options);assert.equal(read.status,'found');assert.equal(read.version,result.version);assert.equal(read.memory.profile.cuisinePreferences[0],'vegetarian');assert.equal(read.memory.profile.loyaltyPrograms[0].number,'confirmed-123');assert.equal('pendingConsent' in read.memory.profile,false);assert.equal('storageVersion' in read.memory.profile,false);assert.equal(JSON.stringify(read).includes('unconfirmed-value'),false);
});
test('profile CAS preserves newer canonical edits and isolates traveler scope',async()=>{
 const f=fixture(),at=Date.now(),first=await saveSharedProfile(scope,{profile,updatedAt:at},f.options);
 const second=await saveSharedProfile(scope,{profile:{...profile,seatPreference:'window'},updatedAt:at+1},f.options);assert.equal(second.status,'saved');assert.equal(f.calls.filter(c=>c.url.endsWith('/upsert'))[1].body.vectors[0].expected_version,first.version);
 const stale=await saveSharedProfile(scope,{profile,updatedAt:at},f.options);assert.equal(stale.status,'superseded');assert.equal((await readSharedProfile(scope,f.options)).memory.profile.seatPreference,'window');assert.notEqual(profileRecordId(scope),profileRecordId({...scope,travelerId:'other'}));
});
test('profile erase tombstone fences late accepted writes and is observable',async()=>{
 const f=fixture(),at=Date.now();await saveSharedProfile(scope,{profile,updatedAt:at},f.options);await clearSharedProfile(scope,{...f.options,updatedAt:at+1});const read=await readSharedProfile(scope,f.options);assert.equal(read.status,'not_found');assert.equal(read.updatedAt,at+1);assert.equal((await saveSharedProfile(scope,{profile,updatedAt:at},f.options)).status,'superseded');
});
test('profile unavailable and uncertain write are explicit; no blind retry',async()=>{
 const f=fixture();let calls=0;const result=await saveSharedProfile(scope,input(),{...f.options,fetcher:async(...args)=>{calls++;if(calls===2)throw Object.assign(Error('timeout'),{name:'TimeoutError'});return f.options.fetcher(...args);}});assert.equal(result.status,'unconfirmed');assert.equal(calls,2);
 const read=await readSharedProfile(scope,{...f.options,fetcher:async()=>Response.json({}, {status:503})});assert.equal(read.status,'unavailable');assert.equal(read.diagnostic,'http_503');
});
test('unsupported credentials and malformed profile facts never enter canonical storage',async()=>{
 const f=fixture();assert.equal((await saveSharedProfile(scope,{...input(),profile:{...profile,seatPreference:'api_key=do-not-save'}},f.options)).status,'unavailable');assert.equal(f.calls.length,0);
 const result=await saveSharedProfile(scope,{...input(),profile:{...profile,secret:'omitted',messages:['omitted']}},f.options);assert.equal(result.status,'saved');const read=await readSharedProfile(scope,f.options);assert.equal('secret' in read.memory.profile,false);assert.equal('messages' in read.memory.profile,false);
});

function largeSnapshot(count=600){
 const at=new Date().toISOString();return {schemaVersion:1,tenantId:scope.tenantId,clientId:scope.travelerId,revision:count,displayName:null,homeCity:null,preferredLanguage:null,preferredCurrency:null,createdAt:at,updatedAt:at,
  people:[{personId:'self',displayName:null,relationship:null,createdAt:at}],contacts:[],trips:[],
  interactions:Array.from({length:count},(_,i)=>({interactionId:'interaction-'+i,channel:'text',tripId:null,occurredAt:at})),
  facts:Array.from({length:count},(_,i)=>({factId:'fact-'+i,personId:'self',category:'hobby',attribute:'hobby.'+i,value:'hobby-'+i,scope:'lasting',tripId:null,sourceQuote:('I enjoy hobby-'+i+' '+('as a lasting preference. '.repeat(12))).trim(),sourceInteractionId:'interaction-'+i,sourceHistoryIndex:0,status:'active',supersededBy:null,observedAt:at}))};
}
test('large canonical client profiles use verified immutable pages and roundtrip every source reference',async()=>{
 const f=fixture(),snapshot=largeSnapshot();const result=await saveSharedProfile(scope,{...input(),profile:{...profile,clientProfile:snapshot}},f.options);
 assert.equal(result.status,'saved');assert.equal(result.exactReadback,true);assert.ok(f.rows.size>2);
 const read=await readSharedProfile(scope,f.options);assert.equal(read.status,'found');assert.deepEqual(read.memory.profile.clientProfile,snapshot);
 assert.ok([...f.rows.values()].every(row=>row.metadata.text.length<=32000));
});
test('a missing profile child is unavailable rather than an empty or partially reconstructed profile',async()=>{
 const f=fixture();await saveSharedProfile(scope,{...input(),profile:{...profile,clientProfile:largeSnapshot()}},f.options);
 const child=[...f.rows.keys()].find(id=>id!==profileRecordId(scope));f.rows.delete(child);
 const result=await readSharedProfile(scope,f.options);assert.equal(result.status,'unavailable');assert.equal(result.diagnostic,'brain_readback_mismatch');
});
test('failed child uploads do not promote a new canonical root',async()=>{
 const f=fixture();let pageWrites=0;
 const result=await saveSharedProfile(scope,{...input(),profile:{...profile,clientProfile:largeSnapshot()}},{...f.options,fetcher:async(url,init)=>{
  const body=JSON.parse(init.body);if(url.endsWith('/upsert')&&body.vectors[0].id!==profileRecordId(scope)&&++pageWrites===2)return Response.json({}, {status:503});
  return f.options.fetcher(url,init);
 }});
 assert.equal(result.status,'unavailable');assert.equal(f.rows.has(profileRecordId(scope)),false);
});

test('an authenticated clear tombstones a profile even if its historical child page is missing',async()=>{
 const f=fixture(),at=Date.now();await saveSharedProfile(scope,{profile:{...profile,clientProfile:largeSnapshot()},updatedAt:at},f.options);
 f.rows.delete([...f.rows.keys()].find(id=>id!==profileRecordId(scope)));
 const clear=await clearSharedProfile(scope,{...f.options,updatedAt:at+1});assert.equal(clear.status,'saved');assert.equal((await readSharedProfile(scope,f.options)).status,'not_found');
});

test('hierarchical manifests stay embedding-bounded and survive opaque-token text redaction',async()=>{
 const f=fixture(),options={...f.options,fetcher:async(url,init)=>{
  if(url.endsWith('/upsert')){const body=JSON.parse(init.body);for(const item of body.vectors){assert.ok(item.metadata.text.length<=4000);item.metadata.text=item.metadata.text.replace(/\b[a-f0-9]{64}\b/g,'[REDACTED]');}init={...init,body:JSON.stringify(body)};}
  return f.options.fetcher(url,init);
 }};
 const result=await saveSharedProfile(scope,{...input(),profile:{...profile,clientProfile:largeSnapshot()}},options);
 assert.equal(result.status,'saved');const root=JSON.parse(f.rows.get(profileRecordId(scope)).metadata.text);assert.equal(root.profile.clientProfile.storage,'one-brain-pages-v2');assert.ok(root.profile.clientProfile.manifests.length>1);
 assert.equal((await readSharedProfile(scope,options)).memory.profile.clientProfile.facts.length,600);
 const manifestId=profileRecordId(scope)+':page:'+root.profile.clientProfile.manifests[0].replaceAll('-','');f.rows.delete(manifestId);
 assert.equal((await readSharedProfile(scope,options)).diagnostic,'brain_readback_mismatch');
 assert.equal((await clearSharedProfile(scope,{...options,updatedAt:Date.now()+1})).status,'saved');
});
test('old flat manifest roots remain readable after hierarchical manifest rollout',async()=>{
 const f=fixture();await saveSharedProfile(scope,{...input(),profile:{...profile,clientProfile:largeSnapshot()}},f.options);
 const root=f.rows.get(profileRecordId(scope)),wire=JSON.parse(root.metadata.text),descriptor=wire.profile.clientProfile;
 descriptor.pages=descriptor.manifests.flatMap(sha=>JSON.parse(f.rows.get(profileRecordId(scope)+':page:'+sha.replaceAll('-','')).metadata.text).manifest).map(page=>({...page,sha:page.sha.replaceAll('-','')}));
 delete descriptor.manifests;descriptor.storage='one-brain-pages-v1';root.metadata.text=JSON.stringify(wire);
 assert.equal((await readSharedProfile(scope,f.options)).memory.profile.clientProfile.facts.length,600);
});
