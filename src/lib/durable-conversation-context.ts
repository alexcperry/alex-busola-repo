import { createHash, randomBytes } from 'node:crypto';
import {
  CONVERSATION_CONTEXT_LIMITS, conversationHistoryDigest, snapshotConversationOptions, snapshotConversationQuery,
  type SaveConversationContext, type TrustedConversationContext,
} from './conversation-context';

export interface ConversationPersistence {
  /** All four operations must already be scoped to the authenticated browser/tenant. */
  get(id: string): unknown | null;
  set(id: string, value: unknown): void;
  remove(id: string): void;
  list(): { id: string; value: unknown }[];
}
export interface DurableSaveConversationContext extends SaveConversationContext {
  /** Captured server-side before asynchronous work; never accept this from client JSON. */
  generation?: string;
}
export interface DurableConversationConfig {
  persistence: ConversationPersistence;
  now?: () => number;
  randomToken?: () => string;
  retentionMs?: number;
}
export interface ResumedConversation {
  conversationToken: string;
  /** Server-owned transcript only. Expired replies are explicitly historical. */
  messages: { role: 'user'|'assistant'; content: string }[];
  /** Exact user prefix for subsequent token validation; separate from UI excerpts. */
  acceptedMessages: { role: 'user'; content: string }[];
  savedAt: number;
  offersExpired: boolean;
}
export const DURABLE_CONVERSATION_LIMITS = Object.freeze({
  retentionMs: 30*24*60*60*1000,
  maxEntries: 32,
  maxEntryBytes: 256*1024,
  maxTotalBytes: 2*1024*1024,
});
interface Finding { afterUserCount:number; reply:string; createdAt:number; validUntil:number }
interface DurableRecord {
  findings?:Finding[];
  findingParentToken?:string;
  schemaVersion: 1;
  token: string;
  digest: string;
  userTexts: string[];
  createdAt: number;
  expiresAt: number;
  context: TrustedConversationContext;
  /** Per-reply expiry prevents a fresh later turn from refreshing old quote prose. */
  exchangeValidUntil: number[];
}
interface Head { schemaVersion: 1; token: string }
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const HEAD='busola:conversation:head:v1';
const GENERATION='busola:conversation:generation:v1';
const ACTIVE='busola:conversation:active-turns:v1';
const STATUSES=new Set(['not_run','needs_details','results','no_results','unavailable']);
const EXPIRED_REPLY='Earlier assistant reply omitted: its prices, availability and recommendations need a fresh check.';
const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const size=(value:unknown)=>Buffer.byteLength(JSON.stringify(value),'utf8');
const isObject=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);

/** Scope is enforced by the supplied persistence adapter, never by client transcript claims. */
export function createDurableConversationContextStore(config: DurableConversationConfig) {
  const persistence=config.persistence;
  const now=config.now??Date.now;
  const randomToken=config.randomToken??(()=>randomBytes(32).toString('base64url'));
  const retention=config.retentionMs??DURABLE_CONVERSATION_LIMITS.retentionMs;
  if(!Number.isSafeInteger(retention)||retention<1||retention>DURABLE_CONVERSATION_LIMITS.retentionMs) throw new Error('Invalid durable conversation retention.');
  const issued=new WeakMap<TrustedConversationContext,{token:string;fingerprint:string}>();
  const excerpt=(text:string)=>text.length<=CONVERSATION_CONTEXT_LIMITS.maxMessageChars?text:`${text.slice(0,CONVERSATION_CONTEXT_LIMITS.maxMessageChars)} [truncated]`;
  function decode(id:string,value:unknown):DurableRecord|null {
    if(!TOKEN.test(id)||!isObject(value)||value.schemaVersion!==1||value.token!==id||!Array.isArray(value.userTexts))return null;
    const record=value as unknown as DurableRecord;
    const digest=conversationHistoryDigest(record.userTexts);
    if(!digest||!record.userTexts.length||digest!==record.digest||!Number.isFinite(record.createdAt)||!Number.isFinite(record.expiresAt)||record.expiresAt<=record.createdAt||record.expiresAt-record.createdAt>retention)return null;
    const c=record.context;
    if(!isObject(c)||!Number.isFinite(c.savedAt)||c.savedAt!==record.createdAt||!STATUSES.has(c.searchStatus)||!Array.isArray(c.exchanges)||!c.exchanges.length||c.exchanges.length>CONVERSATION_CONTEXT_LIMITS.maxExchanges||!Array.isArray(c.options)||c.options.length>CONVERSATION_CONTEXT_LIMITS.maxOptions)return null;
    if(c.exchanges.some(e=>!isObject(e)||typeof e.user!=='string'||typeof e.assistant!=='string'||e.user.length>CONVERSATION_CONTEXT_LIMITS.maxMessageChars+20||e.assistant.length>CONVERSATION_CONTEXT_LIMITS.maxMessageChars+20))return null;
    if(!Array.isArray(record.exchangeValidUntil)||record.exchangeValidUntil.length!==c.exchanges.length||record.exchangeValidUntil.some(t=>!Number.isFinite(t)||t>record.createdAt+CONVERSATION_CONTEXT_LIMITS.ttlMs))return null;
    if(c.optionsObservedAt!==null&&(!Number.isFinite(c.optionsObservedAt)||c.optionsObservedAt>c.savedAt))return null;
    if(record.findings!==undefined&&(!Array.isArray(record.findings)||record.findings.length>8||record.findings.some(f=>!isObject(f)||!Number.isSafeInteger(f.afterUserCount)||f.afterUserCount<1||f.afterUserCount>record.userTexts.length||typeof f.reply!=='string'||!f.reply.trim()||f.reply.length>CONVERSATION_CONTEXT_LIMITS.maxMessageChars+20||!Number.isFinite(f.createdAt)||!Number.isFinite(f.validUntil)||f.validUntil>f.createdAt+CONVERSATION_CONTEXT_LIMITS.ttlMs)))return null;
    if(size(record)>DURABLE_CONVERSATION_LIMITS.maxEntryBytes)return null;
    return structuredClone(record);
  }
  function getRecord(token:unknown,time=now()):DurableRecord|null {
    if(typeof token!=='string'||!TOKEN.test(token)||!Number.isFinite(time))return null;
    const r=decode(token,persistence.get(token));
    return r&&r.expiresAt>time&&r.createdAt<=time?r:null;
  }
  function headToken():string|null {
    const head=persistence.get(HEAD);
    return isObject(head)&&head.schemaVersion===1&&typeof head.token==='string'&&TOKEN.test(head.token)?head.token:null;
  }
  function expiredOffers(r:DurableRecord,time:number):boolean {
    // Even replies with no stored option cards may contain time-sensitive claims.
    return r.context.savedAt+CONVERSATION_CONTEXT_LIMITS.ttlMs<=time ||
      (r.context.optionsObservedAt!==null&&r.context.optionsObservedAt+CONVERSATION_CONTEXT_LIMITS.ttlMs<=time);
  }
  function forModel(r:DurableRecord,time:number):TrustedConversationContext {
    const context=structuredClone(r.context);
    if(expiredOffers(r,time)) {
      context.options=[];context.optionsObservedAt=null;context.optionsQuery=null;
    }
    const offset=r.userTexts.length-context.exchanges.length;
    context.exchanges=context.exchanges.map((e,index)=>{
      const base=r.exchangeValidUntil[index]<=time?EXPIRED_REPLY:e.assistant;
      const findings=(r.findings??[]).filter(f=>f.afterUserCount===offset+index+1).map(f=>f.validUntil<=time?EXPIRED_REPLY:f.reply);
      return {...e,assistant:[base,...findings].join('\n\n')};
    });
    return context;
  }
  function load(token:unknown,userTexts:readonly string[]):TrustedConversationContext|null {
    if(!Array.isArray(userTexts)||userTexts.length<2||!conversationHistoryDigest(userTexts))return null;
    const time=now(),original=getRecord(token,time);
    if(!original||original.digest!==conversationHistoryDigest(userTexts.slice(0,-1)))return null;
    let record=original;
    const head=getRecord(headToken(),time);
    if(head&&head.digest===original.digest){
      let successor:DurableRecord|null=head;
      for(let depth=0;successor&&depth<9;depth++){
        if(successor.token===original.token){record=head;break;}
        successor=successor.findingParentToken?getRecord(successor.findingParentToken,time):null;
        if(successor&&successor.digest!==original.digest)break;
      }
    }
    const context=forModel(record,time);
    issued.set(context,{token:record.token,fingerprint:fingerprint(record)});
    return context;
  }
  function tokenFor(context:TrustedConversationContext|null|undefined):string|undefined {return context?issued.get(context)?.token:undefined;}
  function captureGeneration():string {
    const prior=persistence.get(GENERATION);
    if(typeof prior==='string'&&TOKEN.test(prior))return prior;
    const next=randomBytes(32).toString('base64url');persistence.set(GENERATION,next);return next;
  }
  function save(input:DurableSaveConversationContext,signal?:AbortSignal):string|null {
    if(signal?.aborted||!input||!Array.isArray(input.userTexts)||input.userTexts.length<1||typeof input.reply!=='string'||!input.reply.trim()||input.reply.length>16000||!STATUSES.has(input.searchStatus))return null;
    if(input.generation!==undefined&&(typeof input.generation!=='string'||input.generation!==persistence.get(GENERATION)))return null;
    const digest=conversationHistoryDigest(input.userTexts),time=now();
    if(!digest||!Number.isFinite(time))return null;
    const authorized=input.prior&&issued.get(input.prior);
    const prior=authorized?getRecord(authorized.token,time):null;
    // Clear/revocation while work is running cannot be undone by that late completion.
    if(authorized&&(!prior||fingerprint(prior)!==authorized.fingerprint))return null;
    const previous=prior&&prior.digest===conversationHistoryDigest(input.userTexts.slice(0,-1))?forModel(prior,time):null;
    const carry=input.searchStatus==='not_run'||input.searchStatus==='needs_details';
    const carryFresh=carry&&previous?.optionsObservedAt!==null&&previous?.optionsObservedAt!==undefined&&previous.optionsObservedAt+CONVERSATION_CONTEXT_LIMITS.ttlMs>time;
    const exchanges=[...(previous?prior!.context.exchanges:[]),{user:excerpt(input.userTexts.at(-1)!),assistant:excerpt(input.reply)}].slice(-CONVERSATION_CONTEXT_LIMITS.maxExchanges);
    const context:TrustedConversationContext={
      exchanges,savedAt:time,searchStatus:input.searchStatus,
      options:carry?(carryFresh?structuredClone(previous!.options):[]):input.searchStatus==='results'?snapshotConversationOptions(input.options,CONVERSATION_CONTEXT_LIMITS.maxOptions):[],
      optionsObservedAt:carry?(carryFresh?previous!.optionsObservedAt:null):time,
      optionsQuery:carry?(carryFresh?structuredClone(previous!.optionsQuery):null):snapshotConversationQuery(input.intent),
    };
    const token=randomToken();
    if(typeof token!=='string'||!TOKEN.test(token)||persistence.get(token)!==null||signal?.aborted)return null;
    const replyUntil=Math.min(time+CONVERSATION_CONTEXT_LIMITS.ttlMs,(context.optionsObservedAt??time)+CONVERSATION_CONTEXT_LIMITS.ttlMs);
    const exchangeValidUntil=[...(previous?prior!.exchangeValidUntil:[]),replyUntil].slice(-CONVERSATION_CONTEXT_LIMITS.maxExchanges);
    const record:DurableRecord={findings:previous?(prior!.findings??[]).filter(f=>f.afterUserCount>input.userTexts.length-exchanges.length).slice(-8):[],schemaVersion:1,token,digest,userTexts:[...input.userTexts],createdAt:time,expiresAt:time+retention,context,exchangeValidUntil};
    if(size(record)>DURABLE_CONVERSATION_LIMITS.maxEntryBytes)return null;
    return commitRecord(record,signal,previous?prior!.token:undefined);
  }
  function commitRecord(record:DurableRecord,signal?:AbortSignal,parentToken?:string,requireHead=false):string|null {
    const time=record.createdAt,token=record.token,head=headToken();
    if(requireHead&&head!==parentToken)return null;
    const headRecord=getRecord(head,time);
    const entries=persistence.list().filter(row=>TOKEN.test(row.id)).map(row=>({id:row.id,record:decode(row.id,row.value)}));
    const current=entries.filter((row):row is {id:string;record:DurableRecord}=>Boolean(row.record&&row.record.expiresAt>time));
    current.sort((a,b)=>a.record.createdAt-b.record.createdAt||a.id.localeCompare(b.id));
    let bytes=current.reduce((sum,row)=>sum+size(row.record),0);
    const removals=entries.filter(row=>!row.record||row.record.expiresAt<=time).map(row=>row.id);
    while(current.length>=DURABLE_CONVERSATION_LIMITS.maxEntries||bytes+size(record)>DURABLE_CONVERSATION_LIMITS.maxTotalBytes) {
      const index=current.findIndex(row=>row.id!==head);if(index<0)return null;
      const [oldest]=current.splice(index,1);bytes-=size(oldest.record);removals.push(oldest.id);
    }
    if(signal?.aborted)return null;
    persistence.set(token,record);
    if(signal?.aborted||requireHead&&headToken()!==parentToken){persistence.remove(token);return null;}
    if(!headRecord||head===parentToken)persistence.set(HEAD,{schemaVersion:1,token} satisfies Head);
    for(const id of removals)persistence.remove(id);
    return token;
  }
  /** Foreground activity prevents an asynchronous finding from branching an in-flight reply. */
  function beginTurn():()=>void {
    const generation=captureGeneration(),id=randomBytes(16).toString('hex'),time=now();
    const active=persistence.get(ACTIVE);
    const turns=isObject(active)&&active.generation===generation&&isObject(active.turns)?Object.fromEntries(Object.entries(active.turns).filter(([,at])=>typeof at==='number'&&time-at<300000)):{};
    persistence.set(ACTIVE,{generation,turns:{...turns,[id]:time}});
    return ()=>{
      const current=persistence.get(ACTIVE);if(!isObject(current)||current.generation!==generation||!isObject(current.turns))return;
      const next={...current.turns};delete next[id];
      if(Object.keys(next).length)persistence.set(ACTIVE,{generation,turns:next});else persistence.remove(ACTIVE);
    };
  }
  function hasActiveTurn():boolean {
    const active=persistence.get(ACTIVE),generation=captureGeneration(),time=now();
    return isObject(active)&&active.generation===generation&&isObject(active.turns)&&Object.values(active.turns).some(at=>typeof at==='number'&&time-at<300000);
  }
  function appendFinding(input:{expectedToken:string;generation:string;reply:string;searchStatus:SaveConversationContext['searchStatus'];options:SaveConversationContext['options'];intent:SaveConversationContext['intent']},signal?:AbortSignal):string|null {
    const time=now(),current=getRecord(input.expectedToken,time),active=persistence.get(ACTIVE);
    if(signal?.aborted||!current||headToken()!==input.expectedToken||input.generation!==persistence.get(GENERATION)||typeof input.reply!=='string'||!input.reply.trim()||input.reply.length>16000||!STATUSES.has(input.searchStatus))return null;
    if(isObject(active)&&active.generation===input.generation&&isObject(active.turns)&&Object.values(active.turns).some(at=>typeof at==='number'&&time-at<300000))return null;
    const token=randomToken();if(!TOKEN.test(token)||persistence.get(token)!==null)return null;
    const record:DurableRecord={...current,findingParentToken:current.token,token,createdAt:time,expiresAt:time+retention,
      context:{...current.context,savedAt:time,searchStatus:input.searchStatus,options:input.searchStatus==='results'?snapshotConversationOptions(input.options,CONVERSATION_CONTEXT_LIMITS.maxOptions):[],optionsObservedAt:time,optionsQuery:snapshotConversationQuery(input.intent)},
      findings:[...(current.findings??[]),{afterUserCount:current.userTexts.length,reply:excerpt(input.reply),createdAt:time,validUntil:time+CONVERSATION_CONTEXT_LIMITS.ttlMs}].slice(-8)};
    if(size(record)>DURABLE_CONVERSATION_LIMITS.maxEntryBytes)return null;
    return commitRecord(record,signal,input.expectedToken,true);
  }
  function resume(token?:unknown):ResumedConversation|null {
    const time=now();
    const selected=token===undefined?headToken():token;
    const record=getRecord(selected,time);
    if(!record)return null;
    const stale=expiredOffers(record,time)||record.exchangeValidUntil.some(t=>t<=time)||(record.findings??[]).some(f=>f.validUntil<=time);
    const offset=record.userTexts.length-record.context.exchanges.length;
    const messages:ResumedConversation['messages']=[];
    for(const [index,e] of record.context.exchanges.entries()) {
      messages.push({role:'user',content:e.user});
      messages.push({role:'assistant',content:record.exchangeValidUntil[index]<=time?`Historical reply — time-sensitive prices and availability have expired and need checking again.\n${e.assistant}`:e.assistant});
      for(const finding of record.findings??[])if(finding.afterUserCount===offset+index+1)messages.push({role:'assistant',content:finding.validUntil<=time?`Historical reply — time-sensitive prices and availability have expired and need checking again.\n${finding.reply}`:finding.reply});
    }
    return {conversationToken:record.token,messages,acceptedMessages:record.userTexts.map(content=>({role:'user',content})),savedAt:record.context.savedAt,offersExpired:stale};
  }
  function clear(token?:unknown):void {
    if(token!==undefined) {
      if(typeof token!=='string'||!TOKEN.test(token))return;
      persistence.remove(token);if(headToken()===token)persistence.remove(HEAD);return;
    }
    // Rotate before deletion so another tab's first-turn completion cannot recreate cleared history.
    persistence.set(GENERATION,randomBytes(32).toString('base64url'));
    persistence.remove(ACTIVE);
    for(const row of persistence.list())if(TOKEN.test(row.id)||row.id===HEAD)persistence.remove(row.id);
  }
  return Object.freeze({load,save,resume,clear,captureGeneration,beginTurn,hasActiveTurn,appendFinding,tokenFor});
}
