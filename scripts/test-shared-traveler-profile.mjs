import {TravelerRepository} from '../src/lib/traveler-repository.mjs';
import * as clientProfileModule from '../src/lib/client-profile-repository.mjs';
import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
const code=ts.transpileModule(readFileSync(new URL('../src/lib/shared-traveler-profile.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const empty=()=>({version:1,updatedAt:new Date(0).toISOString(),memoryEnabled:true,pendingConsent:[],cuisinePreferences:[],dietaryRestrictions:[]});
function fixture({profile={...empty(),updatedAt:new Date(100).toISOString(),storageVersion:1},read={status:'not_found',recordId:'fixture'},write={status:'saved',recordId:'fixture',version:'v1'},floor=0,repository}={}){
 let current=structuredClone(profile),reads=0,writes=0;const rows=new Map();if(floor)rows.set('shared-memory-erased-at:v1',{at:floor});
 const scope={tenantId:'fixture',travelerId:'synthetic'};
 if(repository)repository.write(scope,'profile','profile',profile,0);
 const store={getProfile:()=>repository?{...repository.read(scope,'profile','profile').value,storageVersion:repository.read(scope,'profile','profile').version}:structuredClone(current),setProfile:(p,expected)=>{if(repository){const row=repository.write(scope,'profile','profile',p,expected);return {...row.value,storageVersion:row.version};}assert.equal(expected,current.storageVersion);current={...p,storageVersion:expected+1};return structuredClone(current);},getConversation:k=>rows.get(k),saveConversation:(k,v)=>rows.set(k,v)};
 const deps={'@/lib/client-profile-repository.mjs':clientProfileModule,'@/lib/store':{store},'@/lib/traveler-session':{travelerContext:()=>({scope,repository})},'@/lib/contract':{emptyProfile:empty},'@/lib/busola-profile-memory.mjs':{readSharedProfile:async()=>{reads++;return typeof read==='function'?read(store):read;},saveSharedProfile:async()=>{writes++;return write;}}};
 const module={exports:{}};vm.runInNewContext(code,{exports:module.exports,module,require:k=>{assert.ok(deps[k],k);return deps[k];},process:{env:{NODE_ENV:'production'}},Date,Math});return {...module.exports,store,rows,counts:()=>({reads,writes})};
}
test('newer canonical profile replaces operational cache while pending choices stay local',async()=>{
 const f=fixture({profile:{...empty(),updatedAt:new Date(100).toISOString(),storageVersion:1,pendingConsent:[{field:'loyalty',value:'pending'}]},read:{status:'found',recordId:'fixture',version:'remote-v2',memory:{updatedAt:200,profile:{...empty(),updatedAt:new Date(200).toISOString(),dietaryRestrictions:['vegetarian']}}}});
 const r=await f.reconcileTravelerProfile();assert.equal(r.profile.dietaryRestrictions[0],'vegetarian');assert.equal(r.profile.pendingConsent[0].value,'pending');assert.equal(r.profile.storageVersion,2);assert.equal(r.sharedMemory.version,'remote-v2');
});
test('older shared profile and records below erase boundary never overwrite local facts',async()=>{
 for(const floor of [0,300]){const f=fixture({floor,read:{status:'found',recordId:'fixture',version:'old',memory:{updatedAt:50,profile:{...empty(),dietaryRestrictions:['old']}}}});const r=await f.reconcileTravelerProfile();assert.equal(r.profile.dietaryRestrictions.length,0);assert.equal(r.profile.storageVersion,1);}
});
test('paused memory never retrieves or republishes canonical profile',async()=>{
 const f=fixture({profile:{...empty(),memoryEnabled:false,storageVersion:1}});const r=await f.reconcileTravelerProfile();assert.equal(r.sharedMemory.status,'paused');assert.deepEqual(f.counts(),{reads:0,writes:0});
});
test('remote erase tombstone clears cached accepted profile and creates durable erase floor',async()=>{
 const f=fixture({read:{status:'not_found',recordId:'fixture',version:'erased',updatedAt:200}});const r=await f.reconcileTravelerProfile();assert.equal(r.profile.memoryEnabled,false);assert.equal(f.rows.get('shared-memory-erased-at:v1').at,200);
});
test('unavailable One Brain is explicit while preserving operational profile cache',async()=>{
 const f=fixture({read:{status:'unavailable',diagnostic:'http_503'}});const r=await f.reconcileTravelerProfile();assert.equal(r.sharedMemory.status,'unavailable');assert.equal(r.sharedMemory.diagnostic,'http_503');assert.equal(r.profile.storageVersion,1);assert.equal(f.counts().writes,0);
});
test('accepted legacy profile is migrated with explicit exact acknowledgement; failed writes remain unconfirmed',async()=>{
 const f=fixture();const r=await f.reconcileTravelerProfile();assert.equal(r.sharedMemory.status,'saved');assert.equal(r.sharedMemory.readStatus,'not_found');assert.equal(f.counts().writes,1);
 const failed=fixture({write:{status:'unconfirmed',diagnostic:'timeout'}});assert.equal((await failed.publishTravelerProfile(failed.store.getProfile())).status,'unconfirmed');
});
test('a pause during profile retrieval is rechecked before canonical facts enter cache',async()=>{
 const f=fixture({read:store=>{const p=store.getProfile();store.setProfile({...p,memoryEnabled:false},p.storageVersion);return {status:'found',recordId:'fixture',version:'v2',memory:{updatedAt:200,profile:{...empty(),dietaryRestrictions:['remote']}}};}});const r=await f.reconcileTravelerProfile();assert.equal(r.profile.memoryEnabled,false);assert.equal(r.profile.dietaryRestrictions.length,0);
});


test('a locally accepted profile pending after outage republishes over an older canonical cache',async()=>{
 const f=fixture({read:{status:'found',recordId:'fixture',version:'older',memory:{updatedAt:50,profile:{...empty(),updatedAt:new Date(50).toISOString()}}}});
 const r=await f.reconcileTravelerProfile();assert.equal(r.sharedMemory.status,'saved');assert.equal(r.sharedMemory.readStatus,'found');assert.equal(f.counts().writes,1);
});


test('canonical erasure removes actual relational profile rows before read/export can return them',async()=>{
 const repository=new TravelerRepository(':memory:'),scope={tenantId:'fixture',travelerId:'synthetic'};
 try{
 repository.clientProfiles().learn(scope,{interactionId:'turn',history:['I love photography'],disclosures:[{quote:'I love photography',value:'photography',evidence:0,category:'hobby',attribute:'hobby.photography',subject:'traveler'}]});
 const f=fixture({repository,read:{status:'not_found',recordId:'fixture',updatedAt:200,version:'erased'}});const result=await f.reconcileTravelerProfile();
 assert.equal(result.profile.memoryEnabled,false);assert.equal(repository.clientProfiles().read(scope),null);assert.equal(repository.db.prepare('SELECT COUNT(*) AS n FROM client_profile_facts').get().n,0);
 }finally{repository.close();}
});
test('a failed canonical relational restore cannot partially advance the generic profile document',async()=>{
 const repository=new TravelerRepository(':memory:');
 try{
 const f=fixture({repository,read:{status:'found',recordId:'fixture',version:'bad',memory:{updatedAt:200,profile:{...empty(),clientProfile:{schemaVersion:1,tenantId:'wrong',clientId:'wrong'}}}}});
 const result=await f.reconcileTravelerProfile();assert.equal(result.sharedMemory.status,'unavailable');assert.equal(result.profile.storageVersion,1);assert.equal(result.profile.memoryEnabled,true);
 }finally{repository.close();}
});
