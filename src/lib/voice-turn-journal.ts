import type {ConsultationEvent} from './contract';
import type {ResumedConversation} from './durable-conversation-context';

type Base={token?:string;messages:{role:'user'|'assistant';content:string}[];userTexts:string[]};
export type VoiceTurnReceipt={turnId:string;revision:number;text:string;base:Base;appliedReply?:string;consultation?:ConsultationEvent};
type Entry=VoiceTurnReceipt&{fragment:string;supersedes?:string;generation:string;appliedToken?:string;at:number;consultation?:ConsultationEvent;pendingClarification?:string;dialogue?:{question?:string;statement?:string;answer:string}[]};
type Journal={revision:number;entries:Entry[]};
type Persistence={get():unknown;set(value:Journal):void;remove():void};
type Conversation={resume(token?:unknown):ResumedConversation|null;captureGeneration():string};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const work=new Map<string,{turnId:string;revision:number;controller:AbortController}>();
const aborted=()=>new DOMException('A newer speech turn superseded this reply.','AbortError');
export class VoiceTurnConflict extends Error {status=409;}
const users=(v:ResumedConversation|null)=>v?.acceptedMessages.map(m=>m.content)??[];
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const base=(v:ResumedConversation|null):Base=>({...(v?{token:v.conversationToken}:{}),messages:v?.messages??[],userTexts:users(v)});

function formatContextNotes(latest?:Pick<Entry,'consultation'|'dialogue'|'pendingClarification'>){return [...(latest?.consultation?['Already delivered pending assistant '+(latest.consultation.question?'question':'statement')+'; do not repeat it: '+latest.consultation.reply]:[]),...(latest?.dialogue?.length?['Pending dialogue context (assistant utterances are not traveler facts): '+JSON.stringify(latest.dialogue)]:[]),...(latest?.pendingClarification?['Required trip clarification remains unresolved and may already have been displayed or spoken. Use a clear current traveler answer; never re-ask an answered question. If still missing, clarify before another optional question: '+latest.pendingClarification]:[])];}

/** Raw speech is accepted durably before inference. It is never treated as a
 * parsed traveler fact until the normal AI/evidence pipeline validates it. */
export function createVoiceTurnJournal({persistence,conversation,scopeKey,now=Date.now}:{persistence:Persistence;conversation:Conversation;scopeKey:string;now?:()=>number}){
 const read=():Journal=>{
  const v=persistence.get() as Journal|null;
  return v&&Number.isSafeInteger(v.revision)&&Array.isArray(v.entries)?v:{revision:0,entries:[]};
 };
 const current=(id:string,revision:number)=>{
  const state=read(),entry=state.entries.at(-1);
  return !!entry&&entry.turnId===id&&entry.revision===revision&&entry.generation===conversation.captureGeneration();
 };
 function pending(){
  const entry=read().entries.at(-1);
  return entry&&!entry.appliedToken&&entry.generation===conversation.captureGeneration()?{turnId:entry.turnId,revision:entry.revision,text:entry.text,...(entry.consultation?{consultation:entry.consultation}:{}),...(entry.pendingClarification?{pendingClarification:entry.pendingClarification}:{})}:null;
 }
 function accept(input:{turnId:string;text:string;supersedes?:string}):VoiceTurnReceipt{
  if(!UUID.test(input.turnId)||typeof input.text!=='string'||!input.text.trim()||input.text.length>4000||input.supersedes!==undefined&&!UUID.test(input.supersedes))throw new VoiceTurnConflict('Invalid speech turn.');
  const generation=conversation.captureGeneration(),state=read(),fragment=input.text.trim();
  const duplicate=state.entries.find(e=>e.turnId===input.turnId);
  if(duplicate){
   if(duplicate.fragment!==fragment||duplicate.supersedes!==input.supersedes||duplicate.generation!==generation||!current(duplicate.turnId,duplicate.revision))throw new VoiceTurnConflict('This speech turn has changed.');
   const committed=duplicate.appliedToken?conversation.resume(duplicate.appliedToken):null;
   return {turnId:duplicate.turnId,revision:duplicate.revision,text:duplicate.text,base:committed?base(committed):duplicate.base,...(committed?{appliedReply:[...committed.messages].reverse().find(m=>m.role==='assistant')?.content??'Your previous message is saved.'}:{})};
  }
  const prior=input.supersedes?state.entries.find(e=>e.turnId===input.supersedes):undefined;
  const last=state.entries.at(-1);
  if(!input.supersedes&&last&&!last.appliedToken&&last.generation===generation)throw new VoiceTurnConflict('Your previous spoken words are still saved. Reopen the conversation to continue them.');
  if(input.supersedes&&(!prior||prior!==state.entries.at(-1)||prior.generation!==generation))throw new VoiceTurnConflict('Reopen the conversation before continuing this speech turn.');
  const recovered=conversation.resume();
  let text=fragment,source=base(recovered);
  if(prior&&!prior.appliedToken){
   // Findings may advance the token without changing the traveler history.
   if(!same(source.userTexts,prior.base.userTexts))throw new VoiceTurnConflict('The conversation changed while these words were pending.');
   text=prior.text+' '+fragment;
  }else if(prior?.appliedToken){
   const committed=conversation.resume(prior.appliedToken);
   if(!committed||!same(users(committed),source.userTexts))throw new VoiceTurnConflict('The conversation changed before this continuation.');
   // The previous facts/cut are already committed even if HTTP delivery was lost.
   // Only the NEW fragment is evaluated against that committed history.
  }
  if(text.length>4000||source.userTexts.length>=80)throw new VoiceTurnConflict('These saved words are too long for one turn. Please reopen the conversation.');
  const entry:Entry={turnId:input.turnId,revision:state.revision+1,text,fragment,...(input.supersedes?{supersedes:input.supersedes}:{}),base:source,generation,at:now(),dialogue:[...(prior?.dialogue??[]),...(prior?.consultation?[{...(prior.consultation.question?{question:prior.consultation.reply}:{statement:prior.consultation.reply}),answer:fragment}]:[])].slice(-8),...((prior??last)?.pendingClarification?{pendingClarification:(prior??last)!.pendingClarification}:{})};
  persistence.set({revision:entry.revision,entries:[...state.entries.slice(-15),entry]});
  work.get(scopeKey)?.controller.abort(aborted());work.delete(scopeKey);
  return {turnId:entry.turnId,revision:entry.revision,text:entry.text,base:entry.base};
 }
 function previewContextNotes(text:string,supersedes?:string):string[]{
  if(typeof text!=='string'||!text.trim()||text.length>4000||supersedes!==undefined&&!UUID.test(supersedes))throw new VoiceTurnConflict('Invalid speech preview.');
  const state=read(),last=state.entries.at(-1),generation=conversation.captureGeneration();
  const prior=supersedes?state.entries.find(entry=>entry.turnId===supersedes):undefined;
  if(supersedes&&(!prior||prior!==last||prior.generation!==generation))throw new VoiceTurnConflict('Speech preview basis is stale.');
  // An unapplied parent needs full fragment composition, never guess its final text.
  if(prior&&!prior.appliedToken||!supersedes&&last&&!last.appliedToken&&last.generation===generation)throw new VoiceTurnConflict('Pending words must be accepted before speculation.');
  const source=base(conversation.resume());
  if(prior?.appliedToken){const committed=conversation.resume(prior.appliedToken);if(!committed||!same(users(committed),source.userTexts))throw new VoiceTurnConflict('Speech preview conversation changed.');}
  if(source.userTexts.length>=80)throw new VoiceTurnConflict('Speech preview history is too long.');
  return formatContextNotes({dialogue:[...(prior?.dialogue??[]),...(prior?.consultation?[{...(prior.consultation.question?{question:prior.consultation.reply}:{statement:prior.consultation.reply}),answer:text.trim()}]:[])].slice(-8),...((prior??last)?.pendingClarification?{pendingClarification:(prior??last)!.pendingClarification}:{})});
 }
 function begin(input:{turnId:string;revision:number},userTexts:string[],signal:AbortSignal){
  const entry=read().entries.at(-1);
  if(!entry||!current(input.turnId,input.revision)||entry.appliedToken||!same([...entry.base.userTexts,entry.text],userTexts))throw new VoiceTurnConflict('This speech request is no longer current.');
  // A repeated in-flight POST never starts another inference for the same turn.
  if(work.has(scopeKey))throw new VoiceTurnConflict('This speech turn is already running.');
  const controller=new AbortController(),owner={turnId:entry.turnId,revision:entry.revision,controller};work.set(scopeKey,owner);
  const combined=AbortSignal.any([signal,controller.signal]);
  const assertCurrent=()=>{combined.throwIfAborted();if(!current(input.turnId,input.revision))throw aborted();};
  const assertBasis=()=>{assertCurrent();if(!same(users(conversation.resume()),entry.base.userTexts))throw new VoiceTurnConflict('The conversation changed before this speech decision could be saved.');};
  return {signal:combined,assertCurrent,assertBasis,
   consultationReceipt(){return read().entries.at(-1)?.consultation;},
   contextNotes(){return formatContextNotes(read().entries.at(-1));},
   recordConsultation(event:ConsultationEvent){assertBasis();if(event.turnId!==entry.turnId||event.revision!==entry.revision)throw new VoiceTurnConflict('This consultation belongs to another turn.');const state=read(),latest=state.entries.at(-1)!;if(latest.consultation)throw new VoiceTurnConflict('A consultation is already recorded.');persistence.set({...state,entries:[...state.entries.slice(0,-1),{...latest,consultation:event}]});},
   deferClarification(text:string){assertCurrent();const state=read(),latest=state.entries.at(-1)!;persistence.set({...state,entries:[...state.entries.slice(0,-1),{...latest,pendingClarification:text}]});},
   applied(token:string){
    assertCurrent();const committed=conversation.resume();
    if(committed?.conversationToken!==token||!same(users(committed),[...entry.base.userTexts,entry.text]))throw new VoiceTurnConflict('The speech decision did not become the current conversation.');
    const state=read(),latest=state.entries.at(-1)!;persistence.set({...state,entries:[...state.entries.slice(0,-1),{...latest,appliedToken:token,pendingClarification:undefined}]});
   },
   close(){if(work.get(scopeKey)===owner)work.delete(scopeKey);},
  };
 }
 function clear(){work.get(scopeKey)?.controller.abort(aborted());work.delete(scopeKey);persistence.remove();}
 function requiredClarification(){const entry=read().entries.at(-1);return entry&&entry.generation===conversation.captureGeneration()?entry.pendingClarification:undefined;}
 return {accept,begin,pending,current,clear,requiredClarification,previewContextNotes};
}
