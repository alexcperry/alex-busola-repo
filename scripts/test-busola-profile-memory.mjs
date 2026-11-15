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
