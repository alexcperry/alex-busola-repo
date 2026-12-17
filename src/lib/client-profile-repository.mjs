/** Structured sandbox client profile. SQLite is the working projection; One Brain carries its snapshot. */
import {randomUUID,createHash} from 'node:crypto';
export const PROFILE_CATEGORIES=Object.freeze(['identity','interest','hobby','bucket_list','travel_style','pace','food','accessibility','loyalty','communication','feedback','other']);
export const CLIENT_PROFILE_SCHEMA=`
CREATE TABLE IF NOT EXISTS client_profiles (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
 display_name TEXT, home_city TEXT, preferred_language TEXT, preferred_currency TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(tenant_id,client_id));
CREATE TABLE IF NOT EXISTS client_people (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, person_id TEXT NOT NULL,
 display_name TEXT, relationship TEXT, created_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,person_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS client_interactions (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, interaction_id TEXT NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('text','voice','sms','call','import')),
 trip_id TEXT, occurred_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,interaction_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS client_profile_facts (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, fact_id TEXT NOT NULL,
 person_id TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN ('identity','interest','hobby','bucket_list','travel_style','pace','food','accessibility','loyalty','communication','feedback','other')), attribute TEXT NOT NULL CHECK(length(attribute)<=100),
 value_json TEXT NOT NULL CHECK(json_valid(value_json)),
 scope TEXT NOT NULL CHECK(scope IN ('lasting','trip')), trip_id TEXT,
 source_quote TEXT NOT NULL, source_interaction_id TEXT NOT NULL, source_history_index INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('active','superseded','retracted')),
 superseded_by TEXT, observed_at TEXT NOT NULL,
 CHECK((scope='lasting' AND trip_id IS NULL) OR (scope='trip' AND trip_id IS NOT NULL)),
 PRIMARY KEY(tenant_id,client_id,fact_id),
 FOREIGN KEY(tenant_id,client_id,person_id) REFERENCES client_people ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,client_id,source_interaction_id) REFERENCES client_interactions ON DELETE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS client_active_fact_key ON client_profile_facts
 (tenant_id,client_id,person_id,category,attribute,scope,COALESCE(trip_id,'')) WHERE status='active';
CREATE TABLE IF NOT EXISTS client_contacts (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, contact_id TEXT NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('email','sms','phone')),
 address TEXT NOT NULL, preference TEXT NOT NULL CHECK(preference IN ('unknown','preferred','declined')),
 source_quote TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,contact_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS client_trip_links (
 tenant_id TEXT NOT NULL, client_id TEXT NOT NULL, trip_id TEXT NOT NULL, linked_at TEXT NOT NULL,
 PRIMARY KEY(tenant_id,client_id,trip_id),
 FOREIGN KEY(tenant_id,client_id) REFERENCES client_profiles ON DELETE CASCADE);
`;
const hash=v=>createHash('sha256').update(v).digest('hex');
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const clean=(v,max=500)=>{if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))throw Error('Invalid client profile text.');return v.trim();};
const scopeValues=scope=>{if(!plain(scope)||![scope.tenantId,scope.travelerId].every(v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(v)))throw Error('A server-derived client scope is required.');return [scope.tenantId,scope.travelerId];};
const nullable=v=>v===null||v===undefined?null:clean(v);
/** Normalizes only documented columns. @returns {import('./client-profile-types').ClientProfileSnapshot} */
export function cleanClientProfileSnapshot(value){
 if(!plain(value)||value.schemaVersion!==1||!Number.isInteger(value.revision)||value.revision<0)throw Error('Invalid client profile schema.');
 const scope={tenantId:value.tenantId,travelerId:value.clientId};scopeValues(scope);
 const result={schemaVersion:1,tenantId:scope.tenantId,clientId:scope.travelerId,revision:value.revision,
  displayName:nullable(value.displayName),homeCity:nullable(value.homeCity),preferredLanguage:nullable(value.preferredLanguage),preferredCurrency:nullable(value.preferredCurrency),createdAt:clean(value.createdAt,40),updatedAt:clean(value.updatedAt,40)};
 const list=(name,max,normalize)=>{if(!Array.isArray(value[name])||!Number.isSafeInteger(value[name].length))throw Error('Invalid profile collection.');result[name]=value[name].map(normalize);};
 list('people',60,p=>({personId:clean(p.personId,100),displayName:nullable(p.displayName),relationship:nullable(p.relationship),createdAt:clean(p.createdAt,40)}));
 list('interactions',500,i=>{if(!['text','voice','sms','call','import'].includes(i.channel))throw Error('Invalid interaction channel.');return {interactionId:clean(i.interactionId,120),channel:i.channel,tripId:nullable(i.tripId),occurredAt:clean(i.occurredAt,40)};});
 list('facts',500,f=>{
  if(!PROFILE_CATEGORIES.includes(f.category)||!['lasting','trip'].includes(f.scope)||!['active','superseded','retracted'].includes(f.status)||!Number.isInteger(f.sourceHistoryIndex)||f.sourceHistoryIndex<0||f.sourceHistoryIndex>79)throw Error('Invalid profile fact.');
  const tripId=nullable(f.tripId);if((f.scope==='lasting'&&tripId!==null)||(f.scope==='trip'&&tripId===null))throw Error('Invalid profile fact scope.');
  const val=clean(f.value),quote=clean(f.sourceQuote);if(!quote.includes(val))throw Error('Profile value must be present in its source quote.');
  return {factId:clean(f.factId,100),personId:clean(f.personId,100),category:f.category,attribute:clean(f.attribute,100),value:val,scope:f.scope,tripId,sourceQuote:quote,sourceInteractionId:clean(f.sourceInteractionId,120),sourceHistoryIndex:f.sourceHistoryIndex,status:f.status,supersededBy:nullable(f.supersededBy),observedAt:clean(f.observedAt,40)};
 });
 list('contacts',20,c=>{if(!['email','sms','phone'].includes(c.channel)||!['unknown','preferred','declined'].includes(c.preference))throw Error('Invalid contact.');return {contactId:clean(c.contactId,100),channel:c.channel,address:clean(c.address,200),preference:c.preference,sourceQuote:clean(c.sourceQuote),updatedAt:clean(c.updatedAt,40)};});
 list('trips',100,t=>({tripId:clean(t.tripId,180),linkedAt:clean(t.linkedAt,40)}));
 const people=new Set(result.people.map(p=>p.personId)),interactions=new Set(result.interactions.map(i=>i.interactionId));
 if(people.size!==result.people.length||interactions.size!==result.interactions.length||new Set(result.facts.map(f=>f.factId)).size!==result.facts.length||result.facts.some(f=>!people.has(f.personId)||!interactions.has(f.sourceInteractionId)))throw Error('Broken client profile references.');
 const factIds=new Map(result.facts.map(f=>[f.factId,f]));
 if(result.facts.some(f=>f.status==='superseded'&&(!f.supersededBy||!factIds.has(f.supersededBy)||f.supersededBy===f.factId)))throw Error('Broken profile correction history.');
 return result;
}
/** Compact view; full history stays durable. @returns {import('./client-profile-types').ClientProfileSnapshot} */
export function currentClientProfileSnapshot(input){
 const snapshot=cleanClientProfileSnapshot(input),facts=snapshot.facts.filter(f=>f.status==='active');
 const interactions=new Set(facts.map(f=>f.sourceInteractionId));
 return {...snapshot,facts,interactions:snapshot.interactions.filter(i=>interactions.has(i.interactionId))};
}
/** Only current lasting facts personalize future conversations; corrections stay historical. */
export function activeClientProfileNotes(snapshot,limit=60){
 if(!plain(snapshot)||!Array.isArray(snapshot.facts)||!Array.isArray(snapshot.people))return [];
 const people=new Map(snapshot.people.map(p=>[p.personId,p]));
 return snapshot.facts.filter(f=>f.status==='active'&&f.scope==='lasting'&&f.personId!=='unspecified')
  .sort((a,b)=>String(b.observedAt).localeCompare(String(a.observedAt)))
  .slice(0,Math.max(0,Math.min(200,limit))).map(f=>{
   const person=people.get(f.personId),subject=f.personId==='self'?'Traveler':person?.displayName?person.displayName+(person.relationship?' ('+person.relationship+')':''):person?.relationship?'Traveler’s '+person.relationship:'Companion';
   return subject+' — '+f.category+' / '+f.attribute+': '+f.value;
  });
}
export class ClientProfileRepository {
 constructor(db,{now=()=>Date.now()}={}){this.db=db;this.now=now;db.exec(CLIENT_PROFILE_SCHEMA);}
 atomic(fn){this.db.exec('SAVEPOINT client_profile_write');try{const result=fn();this.db.exec('RELEASE client_profile_write');return result;}catch(e){this.db.exec('ROLLBACK TO client_profile_write');this.db.exec('RELEASE client_profile_write');throw e;}}
 ensure(scope){const ids=scopeValues(scope),at=new Date(this.now()).toISOString();this.db.prepare('INSERT OR IGNORE INTO client_profiles(tenant_id,client_id,created_at,updated_at) VALUES(?,?,?,?)').run(...ids,at,at);return ids;}
 read(scope){
  const ids=scopeValues(scope),row=this.db.prepare('SELECT * FROM client_profiles WHERE tenant_id=? AND client_id=?').get(...ids);if(!row)return null;
  const rows=table=>this.db.prepare(`SELECT * FROM ${table} WHERE tenant_id=? AND client_id=? ORDER BY rowid`).all(...ids);
  return cleanClientProfileSnapshot({schemaVersion:1,tenantId:ids[0],clientId:ids[1],revision:row.revision,displayName:row.display_name,homeCity:row.home_city,preferredLanguage:row.preferred_language,preferredCurrency:row.preferred_currency,createdAt:row.created_at,updatedAt:row.updated_at,
   people:rows('client_people').map(p=>({personId:p.person_id,displayName:p.display_name,relationship:p.relationship,createdAt:p.created_at})),
   interactions:rows('client_interactions').map(i=>({interactionId:i.interaction_id,channel:i.channel,tripId:i.trip_id,occurredAt:i.occurred_at})),
   facts:rows('client_profile_facts').map(f=>({factId:f.fact_id,personId:f.person_id,category:f.category,attribute:f.attribute,value:JSON.parse(f.value_json),scope:f.scope,tripId:f.trip_id,sourceQuote:f.source_quote,sourceInteractionId:f.source_interaction_id,sourceHistoryIndex:f.source_history_index,status:f.status,supersededBy:f.superseded_by,observedAt:f.observed_at})),
   contacts:rows('client_contacts').map(c=>({contactId:c.contact_id,channel:c.channel,address:c.address,preference:c.preference,sourceQuote:c.source_quote,updatedAt:c.updated_at})),
   trips:rows('client_trip_links').map(t=>({tripId:t.trip_id,linkedAt:t.linked_at}))});
 }
 learn(scope,{interactionId,channel='text',tripId,disclosures,history}){
  clean(interactionId,120);if(!['text','voice','sms','call','import'].includes(channel)||!Array.isArray(disclosures)||disclosures.length>8||!Array.isArray(history))throw Error('Invalid client learning request.');
  // Validate the entire batch before changing any existing fact.
  const facts=disclosures.map(d=>{
   if(!plain(d)||!Number.isInteger(d.evidence)||typeof history[d.evidence]!=='string'||!history[d.evidence].includes(d.quote))throw Error('Profile evidence must be a traveler quote.');
   const quote=clean(d.quote),value=clean(d.value??quote),category=d.category??'other',attribute=clean(d.attribute??('disclosure:'+hash(quote).slice(0,24)),100),factScope=d.scope??'lasting';
   if(!quote.includes(value)||!PROFILE_CATEGORIES.includes(category)||!['lasting','trip'].includes(factScope)||factScope==='trip'&&!tripId)throw Error('Invalid structured profile fact.');
   const personName=nullable(d.personName),relationship=nullable(d.relationship);
   if(personName&&!quote.includes(personName)||relationship&&!quote.toLowerCase().includes(relationship.toLowerCase()))throw Error('Do not infer a companion name or relationship.');
   const personId=d.subject==='traveler'?'self':personName||relationship?'person:'+hash(JSON.stringify([personName,relationship])).slice(0,24):'unspecified';
   return {quote,value,category,attribute,scope:factScope,tripId:factScope==='trip'?tripId:null,evidence:d.evidence,personId,personName,relationship};
  });
  return this.atomic(()=>{
   const ids=this.ensure(scope),at=new Date(this.now()).toISOString();
   let changed=false;
   for(const f of facts){
    this.db.prepare('INSERT OR IGNORE INTO client_people VALUES(?,?,?,?,?,?)').run(...ids,f.personId,f.personName,f.relationship,at);
    const old=this.db.prepare("SELECT fact_id,value_json FROM client_profile_facts WHERE tenant_id=? AND client_id=? AND person_id=? AND category=? AND attribute=? AND scope=? AND COALESCE(trip_id,'')=? AND status='active'").get(...ids,f.personId,f.category,f.attribute,f.scope,f.tripId??'');
    if(old&&old.value_json===JSON.stringify(f.value))continue;
    if(!changed){
     this.db.prepare('INSERT OR IGNORE INTO client_interactions VALUES(?,?,?,?,?,?)').run(...ids,interactionId,channel,tripId??null,at);
     if(tripId)this.db.prepare('INSERT OR IGNORE INTO client_trip_links VALUES(?,?,?,?)').run(...ids,tripId,at);
     changed=true;
    }
    const identityColumns={name:'display_name',home_city:'home_city',preferred_language:'preferred_language',preferred_currency:'preferred_currency'};
    if(f.category==='identity'&&f.personId==='self'&&identityColumns[f.attribute])this.db.prepare(`UPDATE client_profiles SET ${identityColumns[f.attribute]}=? WHERE tenant_id=? AND client_id=?`).run(f.value,...ids);
    if(f.category==='communication'&&['email','sms','phone'].includes(f.attribute)){
     if(old)this.db.prepare('DELETE FROM client_contacts WHERE tenant_id=? AND client_id=? AND channel=? AND address=?').run(...ids,f.attribute,JSON.parse(old.value_json));
     this.db.prepare('INSERT OR IGNORE INTO client_contacts VALUES(?,?,?,?,?,?,?,?)').run(...ids,hash(f.attribute+':'+f.value),f.attribute,f.value,'unknown',f.quote,at);
    }
    const factId=randomUUID();
    if(old)this.db.prepare("UPDATE client_profile_facts SET status='superseded',superseded_by=? WHERE tenant_id=? AND client_id=? AND fact_id=?").run(factId,...ids,old.fact_id);
    this.db.prepare('INSERT INTO client_profile_facts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...ids,factId,f.personId,f.category,f.attribute,JSON.stringify(f.value),f.scope,f.tripId,f.quote,interactionId,f.evidence,'active',null,at);
   }
   if(changed)this.db.prepare('UPDATE client_profiles SET revision=revision+1,updated_at=? WHERE tenant_id=? AND client_id=?').run(at,...ids);
   return this.read(scope);
  });
 }
 restore(scope,input){const snapshot=cleanClientProfileSnapshot(input),ids=scopeValues(scope);if(snapshot.tenantId!==ids[0]||snapshot.clientId!==ids[1])throw Error('Client profile scope mismatch.');
  return this.atomic(()=>{
   this.erase(scope);this.ensure(scope);
   this.db.prepare('UPDATE client_profiles SET revision=?,display_name=?,home_city=?,preferred_language=?,preferred_currency=?,created_at=?,updated_at=? WHERE tenant_id=? AND client_id=?').run(snapshot.revision,snapshot.displayName,snapshot.homeCity,snapshot.preferredLanguage,snapshot.preferredCurrency,snapshot.createdAt,snapshot.updatedAt,...ids);
   for(const p of snapshot.people)this.db.prepare('INSERT INTO client_people VALUES(?,?,?,?,?,?)').run(...ids,p.personId,p.displayName,p.relationship,p.createdAt);
   for(const i of snapshot.interactions)this.db.prepare('INSERT INTO client_interactions VALUES(?,?,?,?,?,?)').run(...ids,i.interactionId,i.channel,i.tripId,i.occurredAt);
   for(const f of snapshot.facts)this.db.prepare('INSERT INTO client_profile_facts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...ids,f.factId,f.personId,f.category,f.attribute,JSON.stringify(f.value),f.scope,f.tripId,f.sourceQuote,f.sourceInteractionId,f.sourceHistoryIndex,f.status,f.supersededBy,f.observedAt);
   for(const c of snapshot.contacts)this.db.prepare('INSERT INTO client_contacts VALUES(?,?,?,?,?,?,?,?)').run(...ids,c.contactId,c.channel,c.address,c.preference,c.sourceQuote,c.updatedAt);
   for(const t of snapshot.trips)this.db.prepare('INSERT INTO client_trip_links VALUES(?,?,?,?)').run(...ids,t.tripId,t.linkedAt);
   return this.read(scope);
  });
 }
 erase(scope){const ids=scopeValues(scope);this.db.prepare('DELETE FROM client_profiles WHERE tenant_id=? AND client_id=?').run(...ids);}
}
