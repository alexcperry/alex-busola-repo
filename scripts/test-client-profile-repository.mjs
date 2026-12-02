import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ClientProfileRepository,cleanClientProfileSnapshot} from '../src/lib/client-profile-repository.mjs';
import {TravelerRepository} from '../src/lib/traveler-repository.mjs';
const scope={tenantId:'demo',travelerId:'fictional-client'};
function fixture(){const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');return {db,profiles:new ClientProfileRepository(db)};}
const fact=(quote,value,extra={})=>({quote,value,evidence:0,category:'hobby',attribute:'hobby.photography',subject:'traveler',scope:'lasting',...extra});
const learn=(p,disclosures,history,id='turn-1',extra={})=>p.learn(scope,{interactionId:id,disclosures,history,...extra});
test('client profile relates interests, named family and their distinct preferences to source interactions',()=>{
 const {db,profiles:p}=fixture();try{
 const quote='I love photography. My mother Anna prefers a relaxed pace.';
 const snapshot=learn(p,[fact(quote,'photography'),fact(quote,'relaxed',{category:'pace',attribute:'pace',subject:'companion',personName:'Anna',relationship:'mother'})],[quote]);
 assert.equal(snapshot.facts.length,2);assert.equal(snapshot.people.length,2);assert.equal(snapshot.interactions.length,1);
 assert.equal(snapshot.people.find(v=>v.displayName==='Anna').relationship,'mother');assert.ok(snapshot.facts.every(v=>v.sourceInteractionId==='turn-1'));
 }finally{db.close();}
});
test('a corrected preference supersedes the old fact while retaining its evidence',()=>{
 const {db,profiles:p}=fixture();try{
 learn(p,[fact('I prefer a packed pace','packed',{category:'pace',attribute:'pace'})],['I prefer a packed pace']);
 const result=learn(p,[fact('I prefer a relaxed pace now','relaxed',{category:'pace',attribute:'pace'})],['I prefer a relaxed pace now'],'turn-2');
 assert.equal(result.facts.filter(f=>f.status==='active').length,1);assert.equal(result.facts.find(f=>f.status==='active').value,'relaxed');assert.equal(result.facts.find(f=>f.status==='superseded').supersededBy,result.facts.find(f=>f.status==='active').factId);
 }finally{db.close();}
});
test('lasting and trip-only choices do not overwrite one another',()=>{
 const {db,profiles:p}=fixture();try{
 learn(p,[fact('I prefer relaxed trips','relaxed',{category:'pace',attribute:'pace'})],['I prefer relaxed trips']);
 const snapshot=learn(p,[fact('For this trip I want a packed pace','packed',{category:'pace',attribute:'pace',scope:'trip'})],['For this trip I want a packed pace'],'turn-2',{tripId:'trip-demo'});
 assert.equal(snapshot.facts.filter(f=>f.status==='active').length,2);assert.equal(snapshot.trips[0].tripId,'trip-demo');
 }finally{db.close();}
});
test('invalid evidence rolls back a whole learning batch, including any companion creation',()=>{
 const {db,profiles:p}=fixture();try{
 assert.throws(()=>learn(p,[fact('I love photography','photography'),fact('Invented mother Mary','Mary',{subject:'companion',personName:'Mary'})],['I love photography']),/traveler quote/);
 assert.equal(p.read(scope),null);
 }finally{db.close();}
});
test('repeated extraction does not duplicate facts and another client cannot see them',()=>{
 const {db,profiles:p}=fixture();try{
 const f=fact('I love photography','photography');learn(p,[f],[f.quote]);const snapshot=learn(p,[f],[f.quote],'turn-2');assert.equal(snapshot.facts.length,1);assert.equal(p.read({...scope,travelerId:'another-client'}),null);
 assert.throws(()=>p.restore({...scope,travelerId:'another-client'},snapshot),/scope mismatch/);
 }finally{db.close();}
});
test('One Brain snapshot restores every normalized table and its references',()=>{
 const a=fixture(),b=fixture();try{
 const q='My name is Alex Example';let snapshot=learn(a.profiles,[fact(q,'Alex Example',{category:'identity',attribute:'name'})],[q]);
 const email='My email is alex@example.invalid';snapshot=learn(a.profiles,[fact(email,'alex@example.invalid',{category:'communication',attribute:'email'})],[email],'turn-2');
 assert.equal(snapshot.displayName,'Alex Example');assert.equal(snapshot.contacts.length,1);assert.equal(snapshot.contacts[0].preference,'unknown');
 assert.deepEqual(b.profiles.restore(scope,cleanClientProfileSnapshot(snapshot)),snapshot);
 }finally{a.db.close();b.db.close();}
});
test('existing erase-memory operation also removes the relational client profile',()=>{
 const repo=new TravelerRepository(':memory:');try{
 const p=repo.clientProfiles(),q='I love photography';learn(p,[fact(q,'photography')],[q]);assert.ok(p.read(scope));repo.eraseMemory(scope,0,{});assert.equal(p.read(scope),null);
 for(const table of ['client_people','client_interactions','client_profile_facts','client_contacts','client_trip_links'])assert.equal(repo.db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
 }finally{repo.close();}
});

test('repeated disclosures have no500-interaction learning cliff or redundant revision churn',()=>{
 const {db,profiles:p}=fixture();try{
 const f=fact('I love photography','photography');for(let i=0;i<600;i++)learn(p,[f],[f.quote],'turn-'+i);
 const snapshot=p.read(scope);assert.equal(snapshot.facts.length,1);assert.equal(snapshot.interactions.length,1);assert.equal(snapshot.revision,1);
 }finally{db.close();}
});
test('current personalization excludes superseded and trip-only preferences but keeps named companions',async()=>{
 const {activeClientProfileNotes,currentClientProfileSnapshot}=await import('../src/lib/client-profile-repository.mjs');const {db,profiles:p}=fixture();try{
 const first='I prefer a packed pace';learn(p,[fact(first,'packed',{category:'pace',attribute:'pace'})],[first]);
 const changed='I prefer a relaxed pace now';learn(p,[fact(changed,'relaxed',{category:'pace',attribute:'pace'})],[changed],'turn-2');
 const family='My mother Anna likes photography';const full=learn(p,[fact(family,'photography',{subject:'companion',personName:'Anna',relationship:'mother'})],[family],'turn-3');
 const notes=activeClientProfileNotes(full);assert.ok(notes.some(n=>n.includes('Anna (mother)')));assert.ok(notes.some(n=>n.includes('relaxed')));assert.equal(notes.some(n=>n.includes('packed')),false);
 const compact=currentClientProfileSnapshot(full);assert.equal(compact.facts.length,2);assert.equal(compact.interactions.length,2);assert.equal(full.facts.length,3);
 }finally{db.close();}
});
test('contact correction keeps only the current contact while retaining the old fact history',()=>{
 const {db,profiles:p}=fixture();try{
 const old='My email is old@example.invalid';learn(p,[fact(old,'old@example.invalid',{category:'communication',attribute:'email'})],[old]);
 const next='My email is new@example.invalid';const snapshot=learn(p,[fact(next,'new@example.invalid',{category:'communication',attribute:'email'})],[next],'turn-2');
 assert.equal(snapshot.contacts.length,1);assert.equal(snapshot.contacts[0].address,'new@example.invalid');assert.equal(snapshot.facts.length,2);
 }finally{db.close();}
});
