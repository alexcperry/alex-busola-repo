import {createSpeculativeDecisionStore,SpeculativeObservationRejected} from './speculative-decision-store';
/** The model owns dialogue and selections; tools own memory, public evidence and arithmetic. */
import {createHash} from 'node:crypto';
import type {PreferenceSet} from './traveler-memory';
import {store} from './store';
import {parseIntentFromMessages} from './intent';
import {explicitOpenJawBrief} from './trip-planner-intake';
import {sourceSlots,sourceCandidateSlots,slotBrief} from './trip-source-slots';
import {sourceTripComponents,toPlannerOffers,normalizedPreferenceHints,boundSourceTraces,type SourceTrace,type TripSourceReport} from './trip-planner-sources';
import {sourcedTransportMode,validateAIPlanSelection,retainAISelectedPlan,retainedProtectedLabelCorrection,projectPlanCoherence,type AISelectedPlan} from './ai-plan-selection';
import {emptyAITravelBrief,decideTravelTurn,recommendTravelPlan,renderTravelReply,TravelAIError,type AgentMessage,type TravelAIModel,type TravelDecision,type AITravelMemory,type ProfileTail} from './travel-ai-agent';
import {plannerLine,type PlannerLine,type TripPlan} from './trip-planner-plan';
import type {OrchestratorResponse} from './contract';
import type {PlannerBrief,PlannerOffer} from './trip-planner-types';
import {runSpecialistTeam as defaultRunSpecialistTeam,type SpecialistTeamInput,type SpecialistTeamResult} from './travel-specialist-team';
import type {TravelTeamUpdate} from './travel-team-types';

export interface PlannerView {
 brief:PlannerBrief;plan:TripPlan|null;pricesReadAt:number|null;reused:boolean;preferences:string[];elapsedMs:number;
 preferenceReviewPending?:boolean;researchPending?:boolean;sourcedOptions?:PlannerLine[];canResumeItinerary?:boolean;notes?:string[];ai?:{status:'ready';provider:string;action:'ask'|'search'|'revise'|'answer';modelCallMs:number;decisionReason:string};
}
export interface PlannerState {teamAssessment?:{evidenceKey:string;notes:string[];findings:import('./travel-team-types').SpecialistFinding[];at:number};delegatedDecision?:TravelDecision;briefUpdatedAt?:number;sharedMemoryVersion?:string;sourceTrace?:SourceTrace[];priceContract?:string;token:string;key:string;offers:PlannerOffer[];view:PlannerView;at:number;previousPlan?:TripPlan|null;previousBrief?:PlannerBrief;pendingOperation?:{userText:string;budgetBefore:number|null;currencyBefore?:string|null;budgetAfter:number|null;recommendation?:Pick<TravelDecision,'action'|'keepOfferIds'>}}
const researchCacheKey=(key:string)=>'advisor-research-cache:'+createHash('sha256').update(key).digest('hex');
const keyFor=(id?:string)=>`dialogue:${id?encodeURIComponent(id):'general'}:web-plan-v1`;
const priceLifetime=20*60_000;
// Retire source pools where unrelated activity cards could suppress protected-product interpretation.
// Traveler facts and selected identities survive; new-contract budget edits still reuse prices.
const SOURCE_CONTRACT='public-source-validity-v5';
/** Keep traveler memory and product identities, while retiring old unqualified prices. */
function refreshLegacyPrices(value:PlannerState):PlannerState {
 if(value.priceContract===SOURCE_CONTRACT)return value;
 const prior=value.view.plan??value.previousPlan;
 const previousPlan:TripPlan|null=prior?{
  tripKey:prior.tripKey,budget:value.view.brief.budget,currency:prior.currency,
  lines:prior.lines.map(line=>({kind:line.kind,sourceSlot:line.sourceSlot,label:line.label,locked:line.locked,total:null,calculation:'Needs a fresh source read.',offer:line.offer?{
   id:line.offer.id,kind:line.offer.kind,sourceSlot:line.offer.sourceSlot,title:line.offer.title,url:line.offer.url,observedAt:line.offer.observedAt,
   amount:null,currency:null,basis:'unknown',matched:false,fromPrice:true,tags:line.offer.tags,
   note:'Previously selected product identity; its price and applicability require a fresh source read.'
  }:null})),days:[],subtotal:0,complete:false,remaining:null,withinBudget:null,changes:[],optionalUpgrade:null,reply:''
 }:null;
 return {...value,priceContract:SOURCE_CONTRACT,key:'',offers:[],previousPlan,view:{...value.view,plan:null,pricesReadAt:null,reused:false,sourcedOptions:[]}};
}
export function loadPlannerState(tripId:string|undefined,token:unknown):PlannerState|null {
 const value=store.getConversation<PlannerState>(keyFor(tripId));
 if(typeof token!=='string'||value?.token!==token)return null;
 const loaded=refreshLegacyPrices(value);
 const current={...loaded,view:{...loaded.view,plan:loaded.view.plan?projectPlanCoherence(loaded.view.brief,loaded.view.plan):null},previousPlan:loaded.previousPlan?projectPlanCoherence(loaded.previousBrief??loaded.view.brief,loaded.previousPlan):loaded.previousPlan};
 const cached=store.getConversation<{contract:string;key:string;offers:PlannerOffer[];sourceTrace?:SourceTrace[];pricesReadAt:number}>(researchCacheKey(current.key));
 if(cached?.contract===SOURCE_CONTRACT&&cached.key===current.key&&Number.isFinite(cached.pricesReadAt)&&Date.now()-cached.pricesReadAt>=0&&Date.now()-cached.pricesReadAt<=priceLifetime){
  return {...current,offers:cached.offers,sourceTrace:cached.sourceTrace,view:{...current.view,pricesReadAt:cached.pricesReadAt}};
 }
 return current;
}
export function cacheAdvisorResearch(state:Omit<PlannerState,'token'>){
 const readAt=state.view.pricesReadAt;
 if(state.priceContract!==SOURCE_CONTRACT||!state.key||readAt===null||!Number.isFinite(readAt)||Date.now()-readAt<0||Date.now()-readAt>priceLifetime||!state.offers.length)return false;
 const cacheKey=researchCacheKey(state.key);
 const current=store.getConversation<{pricesReadAt:number}>(cacheKey);
 if(current&&current.pricesReadAt>readAt)return false;
 const prefix='advisor-research-cache:';
 const rows=store.listConversations().filter(row=>row.id.startsWith(prefix));
 for(const row of rows.slice(0,Math.max(0,rows.length-3)))store.removeConversation(row.id);
 store.saveConversation(cacheKey,{contract:SOURCE_CONTRACT,key:state.key,offers:state.offers,sourceTrace:state.sourceTrace,pricesReadAt:readAt});
 return true;
}
export function savePlannerState(tripId:string|undefined,token:string,state:Omit<PlannerState,'token'>){store.saveConversation(keyFor(tripId),{...state,token});}
export function clearPlannerState(tripId?:string){store.removeConversation(keyFor(tripId));}
const norm=(s:string|null|undefined)=>(s??'').trim().toLocaleLowerCase();
function sourceKey(b:PlannerBrief,preferences:string[]){return JSON.stringify([norm(b.origin),norm(b.destination),b.startDate,b.endDate,b.adults,b.children,b.rooms,b.currency,b.stops??null,b.roomOccupancies??null,b.categories?.slice().sort(),[...new Set(b.interests.map(norm))].sort(),[...new Set((b.pinnedInterests??[]).map(norm))].sort(),normalizedPreferenceHints(preferences)]);}
function planningPreferences(brief:PlannerBrief,profile?:PreferenceSet|null){return [...new Set([...(brief.preferences??[]),...Object.entries(profile??{}).flatMap(([field,value])=>Array.isArray(value)?value.filter(v=>typeof v==='string').slice(0,20).map(v=>`${field}: ${v}`):typeof value==='string'&&value?[`${field}: ${value}`]:[])])].slice(0,80);}
export async function mapSourceSlots<T,R>(items:readonly T[],signal:AbortSignal,work:(item:T)=>Promise<R>,concurrency=3):Promise<R[]> {
 const results=new Array<R>(items.length);let next=0;
 await Promise.all(Array.from({length:Math.min(items.length,Math.max(1,concurrency))},async()=>{
  for(;;){signal.throwIfAborted();const index=next++;if(index>=items.length)return;results[index]=await work(items[index]);}
 }));
 return results;
}
export type PlannerTurnInput={
 speculationScope?:string;speculationReservation?:number;prefetchOnly?:boolean;compactInitial?:boolean;consultationFirst?:boolean;onConsultation?:(reply:string)=>Promise<boolean>;userTexts:string[];messages?:AgentMessage[];tripId?:string;priorToken:unknown;requestId:string;signal:AbortSignal;retryItinerary?:boolean;deferResearch?:boolean;resumeResearch?:boolean;incrementalDecision?:boolean;
 /** Hermetic test seams. The HTTP route never accepts these from the client. */
 advisorNotes?:string[];assistantPersona?:'Busola'|'Cammy Busola Travel Agent';channelPurpose?:string;acceptedPreferences?:PreferenceSet|null;sharedMemory?:AITravelMemory|null;sharedMemoryUpdatedAt?:number;sharedMemoryVersion?:string;turnAt?:number;onProgress?:(stage:string)=>void;runModel?:TravelAIModel;readSources?:typeof sourceTripComponents;savedState?:PlannerState|null;onCheckpoint?:(state:Omit<PlannerState,'token'>)=>void;
 /** Staging-only: background specialist collaboration. Enabled only when
  *  BUSOLA_SPECIALIST_TEAM=1; callback receives job-scoped monotonic updates. */
 onTeamUpdate?:(update:TravelTeamUpdate)=>void;
 /** Same-job conversation rebases reuse the completed source pass. An explicit
  * later resume can still retry missing components. */
 reuseSourcedEvidenceOnly?:boolean;
 /** Yield before expensive coordination so the route can adopt a newly committed brief. */
 beforeRecommendation?:()=>Promise<void>;
 /** Hermetic test seam. Falls back to the real four-role specialist team. */
 runSpecialistTeam?:(input:SpecialistTeamInput)=>Promise<SpecialistTeamResult>;
};
const speculativeDecisions=createSpeculativeDecisionStore<{decision:TravelDecision;consultations:string[]}>();
export const reserveSpeculation=(scope:string)=>speculativeDecisions.reserve(scope);
export const cancelSpeculation=(scope:string)=>speculativeDecisions.cancel(scope);
export async function speculatePlannerDecision(input:PlannerTurnInput,scope:string){await preparePlannerDecision({...input,speculationReservation:input.speculationReservation??reserveSpeculation(scope),speculationScope:scope,prefetchOnly:true});}
/** Read-only decision preparation: no traveler persistence, research or tool dispatch. */
export async function preparePlannerDecision(input:PlannerTurnInput){
 const start=performance.now();
 const messages=input.messages??input.userTexts.map(content=>({role:'user' as const,content}));
 let old=input.savedState!==undefined?input.savedState:loadPlannerState(input.tripId,input.priorToken);
 const compactInitialEligible=input.compactInitial===true&&!input.priorToken&&!store.getConversation<PlannerState>(keyFor(input.tripId));
 const turnAt=input.turnAt??Date.now();
 const newerShared=!!input.sharedMemory&&Number.isFinite(input.sharedMemoryUpdatedAt)&&(!old||input.sharedMemoryUpdatedAt!>(old.briefUpdatedAt??old.at));
 if(newerShared&&old&&input.sharedMemory){
  const memory=input.sharedMemory,preferences=memory.brief.preferences??[];
  const sameSources=sourceKey(memory.brief,preferences)===sourceKey(old.view.brief,old.view.brief.preferences??[]);
  const changedBudget=memory.brief.budget!==old.view.brief.budget;
  const sameBriefEcho=JSON.stringify(memory.brief)===JSON.stringify(old.view.brief);
  old={...old,briefUpdatedAt:input.sharedMemoryUpdatedAt,sharedMemoryVersion:input.sharedMemoryVersion,
   key:sameSources?old.key:'',offers:sameSources?old.offers:[],
   previousPlan:sameBriefEcho&&old.previousBrief?old.previousPlan:sameSources?(old.view.plan??old.previousPlan):null,previousBrief:sameBriefEcho?old.previousBrief:undefined,pendingOperation:sameBriefEcho?old.pendingOperation:undefined,
   view:{...old.view,brief:memory.brief,notes:memory.notes,preferences,
    plan:sameSources&&!changedBudget?old.view.plan:null,pricesReadAt:sameSources?old.view.pricesReadAt:null,
    sourcedOptions:sameSources?old.view.sourcedOptions:[],canResumeItinerary:false}};
 }
 const briefUpdatedAt=Math.max(turnAt,newerShared?input.sharedMemoryUpdatedAt??0:old?.briefUpdatedAt??0);
 const sharedMemoryVersion=newerShared?input.sharedMemoryVersion:old?.sharedMemoryVersion;
 const pending=old?.pendingOperation;
 const resume=Boolean(input.retryItinerary&&old&&pending?.recommendation&&
  pending.userText===input.userTexts.at(-1)&&old.key===sourceKey(old.view.brief,old.view.preferences)&&
  old.view.pricesReadAt!==null&&Date.now()-old.view.pricesReadAt<=priceLifetime);
 if(!resume)input.onProgress?.('understanding_request');
 let decision:TravelDecision|null=input.resumeResearch&&old?.delegatedDecision?{...old.delegatedDecision,brief:old.view.brief,notes:old.view.notes??[],provider:'',modelCallMs:0}:resume&&old&&pending?.recommendation?{
  ...pending.recommendation,brief:old.view.brief,notes:old.view.notes??old.view.preferences,
  reply:'',reason:'Resume the itinerary from the saved search.',provider:'',modelCallMs:0
 }:null;
 if(!input.deferResearch&&!decision&&!old&&!input.sharedMemory&&messages.length===1&&messages[0].role==='user'){
  const explicit=explicitOpenJawBrief(messages[0].content);
  if(explicit)decision={action:'search',brief:explicit,notes:explicit.preferences??[],keepOfferIds:[],reply:'',
    reason:'Use your explicit route and a proposed split of nights.',provider:'',modelCallMs:0};
 }
 let decisionFeedback:string|undefined;
 let profileTail:ProfileTail|undefined;
 let intakeElapsedMs=0,consultationDelivered=false,deliveredConsultationReply='';
 let decisionMemory:AITravelMemory|null=old?{researchInProgress:Boolean(old.delegatedDecision&&old.view.researchPending),brief:old.view.brief,notes:old.view.notes??old.view.preferences,plan:old.view.plan??old.previousPlan,pendingOperation:old.pendingOperation,pricesReadAt:old.view.pricesReadAt}:input.sharedMemory?{...input.sharedMemory,researchInProgress:false}:null;
 // Existing profile summaries and ephemeral research-team state guide this
 // decision, but are not newly learned trip notes. Keeping these separate
 // prevents a sparse no-change answer from persisting runtime data repeatedly.
 // Both existing intake attempts share the foreground's original ceiling.
 const intakeSignal=decision?input.signal:AbortSignal.any([input.signal,AbortSignal.timeout(31000)]);
 try {
 for(let attempt=0;!decision&&attempt<2;attempt++){
  const attemptStart=performance.now();
  let attemptedTail:ProfileTail|undefined;
  try {
   const args={requestId:input.requestId,compactInitial:compactInitialEligible,consultationFirst:input.consultationFirst,onConsultation:input.onConsultation?async (reply:string)=>{if(consultationDelivered)return false;const delivered=await input.onConsultation!(reply);if(delivered)deliveredConsultationReply=reply;consultationDelivered=delivered||consultationDelivered;return delivered;}:undefined,messages,assistantPersona:input.assistantPersona,channelPurpose:input.channelPurpose,acceptedPreferences:input.acceptedPreferences,savedState:decisionMemory,advisoryContext:[...(input.advisorNotes??[]),...(consultationDelivered?['Already delivered provisional assistant utterance; do not repeat or replace it: '+deliveredConsultationReply]:[])],signal:intakeSignal,runModel:input.runModel,validationFeedback:decisionFeedback,backgroundResearch:input.deferResearch===true,incrementalDecision:input.incrementalDecision};
   const fingerprint=createHash('sha256').update(JSON.stringify({day:new Date().toISOString().slice(0,10),basis:input.priorToken,hasConsultationCallback:!!args.onConsultation,sharedMemoryVersion:input.sharedMemoryVersion,sharedMemoryUpdatedAt:input.sharedMemoryUpdatedAt,args:{...args,requestId:undefined,signal:undefined,onConsultation:undefined,runModel:undefined}})).digest('hex');
   if(input.prefetchOnly){
    if(!input.speculationScope)throw Error('Speculation needs an owned scope');
    if(input.speculationReservation===undefined||!speculativeDecisions.isCurrent(input.speculationScope,input.speculationReservation)||input.signal.aborted)return {prefetched:false as const};
    speculativeDecisions.begin(input.speculationScope,fingerprint,async (signal,emit)=>{const consultations:string[]=[];const decision=await decideTravelTurn({...args,signal:AbortSignal.any([signal,AbortSignal.timeout(31000)]),onConsultation:args.onConsultation?async (reply:string)=>{consultations.push(reply);emit(reply);return true;}:undefined});return {decision,consultations};},value=>{const tail=value.decision.profileTail;if(tail){tail.cancel?.();void Promise.resolve(tail).catch(()=>{});}});
    return {prefetched:true as const};
   }
   const cached=input.speculationScope?await speculativeDecisions.take(input.speculationScope,fingerprint,intakeSignal,args.onConsultation):undefined;
   const candidate=cached?.decision??await decideTravelTurn(args);
   attemptedTail=candidate.profileTail;
   if(candidate.researchAllowed!==false&&(old?.view.plan??old?.previousPlan)&&(candidate.brief.budget!==old.view.brief.budget||candidate.brief.currency!==old.view.brief.currency||(newerShared&&!old.view.plan&&!!old.previousPlan))&&['ask','answer'].includes(candidate.action)){await candidate.reportQuality?.(false,'model_evidence_invalid');throw new TravelAIError('tool_arguments_invalid','A budget edit to an existing itinerary requires revise or search, so the selected components and totals are checked again.');}
   await candidate.reportQuality?.(true);
   // Promises are transient transport work, never durable planner memory.
   const {profileTail:tail,...durableDecision}=candidate;profileTail=tail;decision=durableDecision;break;
  } catch(error){
   if(attemptedTail){attemptedTail.cancel?.();await attemptedTail;}
   intakeSignal.throwIfAborted();
   if(error instanceof SpeculativeObservationRejected)error=new TravelAIError('model_output_invalid','The provisional consultation was not admitted. Return a complete decision with no reliance on a delivered consultation.');
   if(!(error instanceof TravelAIError))throw error;
   if(error.validatedMemory){
    const retained=error.validatedMemory,preferences=planningPreferences(retained.brief,input.acceptedPreferences),key=sourceKey(retained.brief,preferences);
    const sameSources=!!old&&old.key===key;
    const previousBudget=decisionMemory?.brief.budget??null;
    const correctionOperation=decisionMemory?.pendingOperation??((retained.brief.budget!==previousBudget||retained.brief.currency!==decisionMemory?.brief.currency)?{userText:input.userTexts.at(-1)??'',budgetBefore:previousBudget,currencyBefore:decisionMemory?.brief.currency??null,budgetAfter:retained.brief.budget}:undefined);
    decisionMemory={...retained,pendingOperation:correctionOperation,plan:sameSources?(old?.view.plan??old?.previousPlan):null,pricesReadAt:sameSources?old?.view.pricesReadAt:null};
    // Only already validated traveler facts survive a rejected action. Prices
    // remain the matching local cache; no new quote or action is manufactured.
    const unchangedBrief=Boolean(old?.view.plan&&JSON.stringify(retained.brief)===JSON.stringify(old.view.brief));
    // Rejecting reply wording must not erase a valid unchanged itinerary.
    // Changed traveler facts still use the invalidated-plan checkpoint below.
    if(unchangedBrief&&old)input.onCheckpoint?.({...old,briefUpdatedAt,sharedMemoryVersion,
     view:{...old.view,notes:retained.notes,preferences,elapsedMs:Math.round(performance.now()-start)}});
    else input.onCheckpoint?.({priceContract:SOURCE_CONTRACT,briefUpdatedAt,sharedMemoryVersion,key,offers:sameSources?old!.offers:[],at:Date.now(),previousPlan:decisionMemory.plan,pendingOperation:correctionOperation,sourceTrace:sameSources?old?.sourceTrace:undefined,
     view:{brief:retained.brief,notes:retained.notes,preferences,plan:null,pricesReadAt:decisionMemory.pricesReadAt??null,reused:sameSources,canResumeItinerary:false,sourcedOptions:sameSources?old!.view.sourcedOptions:[],elapsedMs:Math.round(performance.now()-start)}});
   }
   const correctableRequiredFields=error.code==='model_output_invalid'&&error.diagnostic?.code==='decision_required_fields';
   if(attempt===1||consultationDelivered&&!correctableRequiredFields)throw error;
   if(error.code==='model_unavailable'&&error.diagnostic?.code==='gateway_stream_retryable'&&error.diagnostic?.kind==='http'&&error.diagnostic?.status===503){console.info(JSON.stringify({event:'busola_intake_transient_retry',requestId:input.requestId,attempt:attempt+1,status:503}));continue;}
   console.warn(JSON.stringify({event:'busola_intake_rejected',requestId:input.requestId,attempt:attempt+1,code:error.code,message:error.message.slice(0,500)}));
   const rejectedResponse=error.code==='model_unavailable'&&error.diagnostic?.code==='gateway_shape';
   if(error.code==='model_unavailable'&&!rejectedResponse)throw error;
   decisionFeedback=(rejectedResponse?'The previous response was incomplete. Return one complete, short JSON decision.':error.message)+(consultationDelivered?' The provisional utterance was already delivered. Use consultation mode wait_for_decision, do not repeat that utterance, and return a complete valid decision including every supplied current traveler preference and fact.':'');
  } finally { intakeElapsedMs+=performance.now()-attemptStart; }
 }
 if(!decision)throw new TravelAIError('model_output_invalid','The AI did not return a usable conversation action.');
 return {resume,pending,messages,old,briefUpdatedAt,sharedMemoryVersion,decision,profileTail,intakeElapsedMs,consultationDelivered,deliveredConsultationReply};
 }catch(error){if(profileTail){profileTail.cancel?.();await profileTail;}throw error;}
}
export type PreparedPlannerDecision=Awaited<ReturnType<typeof preparePlannerDecision>>;
export async function plannerTurn(input:PlannerTurnInput){
 const start=performance.now();
 let {resume,pending,messages,old,briefUpdatedAt,sharedMemoryVersion,decision,profileTail,intakeElapsedMs,consultationDelivered,deliveredConsultationReply}=await preparePlannerDecision({...input,prefetchOnly:false}) as Exclude<Awaited<ReturnType<typeof preparePlannerDecision>>,{prefetched:boolean}>;
 try {
 const brief=decision.brief,preferences=planningPreferences(brief,input.acceptedPreferences);
 let key=sourceKey(brief,preferences);
 let offers:PlannerOffer[]=old?.offers??[],plan:TripPlan|null=old?.view.plan??null;
 let pricesReadAt=old?.view.pricesReadAt??null,reused=!!old,traces:SourceTrace[]|null=null,sourceMs=0,modelCallMs=Math.round(intakeElapsedMs);
 // Never display a previous city's itinerary under a new brief.
 const sameScope=old&&[old.view.brief.origin,old.view.brief.destination,old.view.brief.startDate,old.view.brief.endDate,old.view.brief.adults,old.view.brief.children,old.view.brief.rooms,old.view.brief.currency,JSON.stringify(old.view.brief.stops),JSON.stringify(old.view.brief.roomOccupancies)].join('|')===[brief.origin,brief.destination,brief.startDate,brief.endDate,brief.adults,brief.children,brief.rooms,brief.currency,JSON.stringify(brief.stops),JSON.stringify(brief.roomOccupancies)].join('|');
 // The AI can retain a newly worded request already covered by the title of the
 // exact selected product it explicitly retained. Rebase only that covered label, never
 // the previous budget or traveler scope, so deferred edits keep their delta.
 if(sameScope&&old&&old.key===sourceKey(old.view.brief,old.view.preferences)&&pricesReadAt!==null&&Date.now()-pricesReadAt<=priceLifetime&&
  retainedProtectedLabelCorrection(old.view.brief,brief,old.view.plan??old.previousPlan??null,decision.keepOfferIds)){
  old={...old,key,view:{...old.view,brief:{...old.view.brief,pinnedInterests:structuredClone(brief.pinnedInterests)}},
   previousBrief:old.previousBrief?{...old.previousBrief,pinnedInterests:structuredClone(brief.pinnedInterests)}:undefined};
 }
 const passive=decision.action==='ask'||decision.action==='answer';
 const preferenceReviewPending=Boolean(sameScope&&old?.view.plan&&old.key!==key&&passive);
 // Learning preferences is not an instruction to discard an accepted itinerary.
 // Keep its original evidence key: a later explicit replan still must review
 // changed requirements rather than treating old quotes as newly matched.
 if(preferenceReviewPending)key=old!.key;
 if(!sameScope||old?.key!==key){plan=null;offers=[];pricesReadAt=null;reused=false;}
 // Retain the same priced selection while the AI replans, but project the
 // current constraint immediately. Never mutate the previously saved snapshot.
 if(plan){
  plan=projectPlanCoherence(brief,plan);
  const remaining=plan.complete&&brief.budget!==null?Math.round((brief.budget-plan.subtotal)*100)/100:null;
  plan={...plan,budget:brief.budget,remaining,withinBudget:remaining===null?null:remaining>=0,
   optionalUpgrade:plan.optionalUpgrade&&brief.budget!==null&&plan.optionalUpgrade.estimatedNewTotal>brief.budget?null:plan.optionalUpgrade};
 }
 // Budget edits do not invalidate fresh quotes for the same sourcing scope.
 if(decision.action==='search'&&sameScope&&old&&old.key===key&&brief.budget!==old.view.brief.budget&&pricesReadAt!==null&&Date.now()-pricesReadAt<=priceLifetime)decision={...decision,action:'revise'};
 const previousPlan=sameScope?(old?.previousBrief?old.previousPlan??old.view.plan:old?.view.plan??old?.previousPlan):null;
 const previousBrief=sameScope?(old?.previousBrief??(old?.view.plan&&!old.view.researchPending?structuredClone(old.view.brief):undefined)):undefined;
 let pendingOperation=(resume||Boolean(input.resumeResearch&&old?.delegatedDecision))?pending:['search','revise'].includes(decision.action)?{userText:input.userTexts.at(-1)??'',budgetBefore:old?.view.brief.budget??null,currencyBefore:old?.view.brief.currency??null,budgetAfter:brief.budget}:old?.pendingOperation;
 const operationBudgetBefore=pendingOperation?pendingOperation.budgetBefore:old?.view.brief.budget;
 const operationCurrencyBefore=pendingOperation?pendingOperation.currencyBefore??null:old?.view.brief.currency??null;
 const availablePrices=()=>sourceCandidateSlots(brief).flatMap(slot=>offers.filter(offer=>offer.sourceSlot===slot.id&&offer.semanticProof).flatMap(offer=>{
  const line=plannerLine(slotBrief(brief,slot),slot.kind,offer);
  return offer.amount===null?[]:[{...line,sourceSlot:slot.id,label:slot.label}];
 }).slice(0,2));
 let teamAssessment=old?.teamAssessment;
 const checkpoint=()=>input.onCheckpoint?.({teamAssessment,delegatedDecision:input.resumeResearch?old?.delegatedDecision:undefined,priceContract:SOURCE_CONTRACT,briefUpdatedAt,sharedMemoryVersion,key,offers,at:Date.now(),previousPlan,previousBrief,pendingOperation,sourceTrace:boundSourceTraces(traces??old?.sourceTrace??[]),view:{brief,plan:null,pricesReadAt,reused,preferences,canResumeItinerary:!!pendingOperation?.recommendation,sourcedOptions:availablePrices(),notes:decision!.notes,elapsedMs:Math.round(performance.now()-start)}});
 checkpoint();
 let reply=decision.reply,provider=decision.provider,retainedSelection=false;
 let status:OrchestratorResponse['searchStatus']=decision.action==='ask'?'needs_details':'not_run';
 const delegated=Boolean(input.deferResearch&&(decision.action==='search'||decision.action==='revise'));
 if(!delegated&&(decision.action==='search'||decision.action==='revise')){
  const protectedSources=(slot?:ReturnType<typeof sourceSlots>[number])=>previousPlan?.lines.flatMap(line=>line.offer&&decision!.keepOfferIds.includes(line.offer.id)&&(!slot||line.sourceSlot===slot.id)?[{title:line.offer.title,url:line.offer.url,kind:line.offer.kind}]:[])??[];
  const cached=resume||(sameScope&&(decision.action==='revise'||input.resumeResearch===true)&&old?.key===key&&pricesReadAt!==null&&Date.now()-pricesReadAt<=priceLifetime);
  const missingSlots=cached?sourceCandidateSlots(brief).filter(slot=>!slot.requiresFlightSlot||Boolean(plan?.lines.some(line=>line.sourceSlot===slot.requiresFlightSlot&&line.offer&&sourcedTransportMode(line.offer)==='flight'))).filter(slot=>protectedSources(slot).some(product=>!offers.some(offer=>offer.sourceSlot===slot.id&&offer.url===product.url&&offer.title===product.title&&offer.semanticProof&&plannerLine(slotBrief(brief,slot),slot.kind,offer).total!==null))||!resume&&!input.reuseSourcedEvidenceOnly&&!offers.some(offer=>offer.sourceSlot===slot.id&&offer.semanticProof&&plannerLine(slotBrief(brief,slot),slot.kind,offer).total!==null)):[];
  if(!cached||missingSlots.length){
   input.onProgress?.('searching_sources');
   const before=performance.now();
   const slots=missingSlots.length?missingSlots:sourceCandidateSlots(brief);
   const retainedOffers=missingSlots.length?offers.filter(offer=>!missingSlots.some(slot=>slot.id===offer.sourceSlot)):[];
   offers=[...retainedOffers];
   if(!cached)pricesReadAt=null;
   traces=(old?.sourceTrace??[]).filter(t=>retainedOffers.some(o=>'sourceSlot' in t&&o.sourceSlot===t.sourceSlot));
   const airportHints=(slot?:ReturnType<typeof sourceSlots>[number])=>{
    if(!slot||!['airport-arrival','airport-departure'].includes(slot.mode))return [];
    const candidates=sourceCandidateSlots(brief),seen=new Set<string>();
    return offers.flatMap(offer=>{const sibling=candidates.find(candidate=>candidate.id===offer.sourceSlot),age=Date.now()-Date.parse(offer.observedAt);
     if(!sibling||sibling.id===slot.id||!['airport-arrival','airport-departure'].includes(sibling.mode)||sibling.destination.trim().toLocaleLowerCase()!==slot.destination.trim().toLocaleLowerCase()||!offer.semanticProof||offer.kind!=='transfer'||offer.amount===null||!Number.isFinite(age)||age<0||age>priceLifetime||seen.has(offer.url))return [];
     seen.add(offer.url);return [{url:offer.url,title:offer.title,city:sibling.destination}];
    }).slice(0,2);
   };
   const read=(b:PlannerBrief,signal:AbortSignal,slot?:ReturnType<typeof sourceSlots>[number],onPartial?:(report:TripSourceReport)=>void,phase?:'coverage'|'refinement')=>(input.readSources??sourceTripComponents)({origin:b.origin??'',destination:b.destination!,startDate:b.startDate!,endDate:b.endDate!,travelers:b.adults!+(b.children??0),adults:b.adults??undefined,children:b.children??undefined,rooms:b.rooms??undefined,interests:b.interests,preferences,pinnedInterests:b.pinnedInterests,categories:slot?[slot.kind]:b.categories,currency:b.currency??undefined,slot,discoveryHints:airportHints(slot),protectedProducts:protectedSources(slot)},{signal,currency:b.currency??undefined,forceRefresh:decision!.action==='search',onPartial,phase,workId:input.requestId});
   if(slots.length){
    const sourcing=AbortSignal.any([input.signal,AbortSignal.timeout(110000)]);
    type Slot=ReturnType<typeof sourceSlots>[number];
    type Collected={offers:PlannerOffer[];traces:SourceTrace[]};
    const bySlot=new Map<string,Collected>();
    const collect=async(slot:Slot,phase:'coverage'|'refinement')=>{
     const prior=bySlot.get(slot.id);let partial:TripSourceReport|undefined;
     // Coverage gets a bounded turn INCLUDING queue time. Slow room pages
     // cannot consume the entire trip's budget before later legs are visited.
     const signal=AbortSignal.any([sourcing,AbortSignal.timeout(phase==='coverage'?60000:50000)]);
     let result:Collected;
     try {
      const report=await read(slotBrief(brief,slot),signal,slot,report=>{partial=report;},phase);
      result={offers:toPlannerOffers(report).sort((a,b)=>Number(protectedSources(slot).some(p=>p.url===b.url&&p.title===b.title))-Number(protectedSources(slot).some(p=>p.url===a.url&&p.title===a.title))).slice(0,4).map(o=>({...o,id:`${slot.id}:${o.id}`,sourceSlot:slot.id})),traces:report.traces.map(t=>({...t,sourceSlot:slot.id}))};
     }catch(error){
      input.signal.throwIfAborted();
      result={offers:partial?toPlannerOffers(partial).slice(0,4).map(o=>({...o,id:`${slot.id}:${o.id}`,sourceSlot:slot.id})):prior?.offers??[],traces:[...(partial?.traces??prior?.traces??[]).map(t=>({...t,sourceSlot:slot.id})),{kind:slot.kind,sourceSlot:slot.id,phase:'read',elapsedMs:Math.round(performance.now()-before),outcome:sourcing.aborted?'Sourcing deadline reached':signal.aborted?`${phase} turn reached its budget; findings retained`:'Public source unavailable'}]};
     }
     bySlot.set(slot.id,result);
     offers=[...retainedOffers,...[...bySlot.values()].flatMap(row=>row.offers)];
     traces=[...(old?.sourceTrace??[]).filter(t=>retainedOffers.some(o=>'sourceSlot'in t&&o.sourceSlot===t.sourceSlot)),...[...bySlot.values()].flatMap(row=>row.traces)];
     pricesReadAt=pricesReadAt??Date.now();checkpoint();return result;
    };
    // At most six coverage tasks; paid source requests retain their separate
    // two-request FIFO limit. No refinement starts before every slot has had
    // its initial bounded turn. The overall source deadline is still110s.
    await mapSourceSlots(slots,input.signal,slot=>collect(slot,'coverage'),6);
    const unpriced=slots.filter(slot=>!bySlot.get(slot.id)?.offers.some(offer=>offer.semanticProof&&plannerLine(slotBrief(brief,slot),slot.kind,offer).total!==null));
    if(!sourcing.aborted&&unpriced.length)await mapSourceSlots(unpriced,input.signal,slot=>collect(slot,'refinement'),3);
   }else{
    const report=await read(brief,input.signal);
    traces=report.traces;offers=toPlannerOffers(report);
   }
   sourceMs=Math.round(performance.now()-before);pricesReadAt=missingSlots.length&&retainedOffers.length?old!.view.pricesReadAt:Date.now();reused=retainedOffers.length>0;checkpoint();
  }
  input.signal.throwIfAborted();
  if(pendingOperation){
   pendingOperation={...pendingOperation,recommendation:{action:decision.action,keepOfferIds:decision.keepOfferIds}};
   checkpoint();
  }
  input.onProgress?.('building_itinerary');
  let feedback:unknown=null,selected:AISelectedPlan|null=(!resume&&cached&&old&&previousBrief) ? retainAISelectedPlan({previousBrief,brief,previousPlan:previousPlan??null,offers,keepOfferIds:decision.keepOfferIds,reply:decision.reply,reason:decision.reason,pricesReadAt,now:Date.now(),priceLifetime}) : null;
  retainedSelection=Boolean(selected);
  if(selected)console.info(JSON.stringify({event:'busola_ai_plan_retained',requestId:input.requestId,selectedCount:selected.lines.length}));
  // Staging-only: real four-role specialist collaboration. A cached budget-only
  // replan that retains its prior AI selection never needs the team again, and
  // a turn with no offers at all produces no model calls (failure isolated).
  // Adopt traveler updates accumulated during sourcing before spending on an
  // obsolete specialist pass; the existing post-team check still fences races.
  if(!selected){await input.beforeRecommendation?.();input.signal.throwIfAborted();}
  let teamNotes:string[]=[];
  const evidenceKey=JSON.stringify(offers.map(o=>[o.id,o.amount,o.currency,o.basis,o.observedAt]));
  if(teamAssessment?.evidenceKey===evidenceKey&&Date.now()-teamAssessment.at<priceLifetime){
   teamNotes=['Previous specialist comparisons over these same current source records follow. Reconcile every preference, protected experience and total against the LATEST brief and budget; these are advice, not final selections.',...teamAssessment.notes];
   input.onTeamUpdate?.({jobId:input.requestId,sequence:1,at:Date.now(),stage:'coordinating',brief,sourcedOptions:availablePrices(),specialists:teamAssessment.findings.map(f=>({...f,summary:'Reusing the previous specialist comparison of these same current source records.'}))});
  }
  if(!selected && !teamNotes.length && offers.length && process.env.BUSOLA_SPECIALIST_TEAM==='1'){
   try {
    const team=await (input.runSpecialistTeam??defaultRunSpecialistTeam)({
     jobId:input.requestId,brief,offers,sourcedOptions:availablePrices(),
     signal:input.signal,runModel:input.runModel,onUpdate:input.onTeamUpdate,
    });
    teamNotes=team.coordinatorNotes;teamAssessment={evidenceKey,notes:teamNotes,findings:team.findings,at:Date.now()};checkpoint();
   } catch(error){
    input.signal.throwIfAborted();
    // A team failure never cancels the coordinator. Proceed with the
    // existing recommendTravelPlan retry loop over the same evidence.
    console.warn(JSON.stringify({event:'busola_specialist_team_failed',requestId:input.requestId,message:(error as Error)?.message?.slice(0,240)??'unknown'}));
   }
  }
  await input.beforeRecommendation?.();
  let retriedMissingRoute=false, retriedIncompleteReply=false, correctedSelection=false;
  let fixedOfferIds:import('./ai-plan-selection').AIPlanSelection['offerIds']|undefined;
  let fixedOptionalUpgrade:import('./ai-plan-selection').AIPlanSelection['optionalUpgrade'];
  // Multi-city dates and prices come from the validated plan. Unsupported
  // prose is returned to the AI for bounded correction using the same sources.
  const hasDatedSlots=sourceSlots(brief).length>0;
  // A returned HTTP 404 permits one fresh, read-only itinerary request using
  // the saved prices. Timeouts and uncertain transport failures stay resumable.
  for(let attempt=0;!selected&&attempt<3;attempt++){
   const attemptStart=performance.now();
   try {
    const recommendation=await recommendTravelPlan({messages,assistantPersona:input.assistantPersona,channelPurpose:input.channelPurpose,acceptedPreferences:input.acceptedPreferences,brief,notes:[...teamNotes,...decision.notes],offers,previousPlan,previousBudget:operationBudgetBefore,keepOfferIds:decision.keepOfferIds,signal:input.signal,runModel:input.runModel,validationFeedback:feedback,recoverPriceCopy:hasDatedSlots||correctedSelection||retriedMissingRoute,compactRequest:retriedMissingRoute||(!input.runModel&&hasDatedSlots),fixedOfferIds,fixedOptionalUpgrade});
    provider=recommendation.provider;
    const checked=validateAIPlanSelection({brief,offers,selection:recommendation.selection,previousPlan,protectedOfferIds:decision.keepOfferIds.length?decision.keepOfferIds:undefined});
    if(checked.ok){await recommendation.reportQuality?.(true);selected=checked.plan;break;}
    await recommendation.reportQuality?.(false,'model_evidence_invalid');
    console.warn(JSON.stringify({event:'busola_ai_selection_rejected',requestId:input.requestId,attempt:attempt+1,issues:checked.issues.map(({code,message})=>({code,message:message.slice(0,500)}))}));
    if(correctedSelection)break;
    if(checked.issues.every(issue=>issue.code==='transport_mode_mismatch')){fixedOfferIds=structuredClone(recommendation.selection.offerIds);fixedOptionalUpgrade=structuredClone(recommendation.selection.optionalUpgrade);}
    correctedSelection=true;
    feedback=checked.issues;
   } catch(error){
    if(!(error instanceof TravelAIError))throw error;
    if(error.code==='model_unavailable'){
     // A received but incomplete completion is a known failed answer, not an
     // uncertain transport send. Retry its JSON task once with existing prices.
     if(error.diagnostic?.code==='gateway_shape'&&!retriedIncompleteReply){
      input.signal.throwIfAborted();retriedIncompleteReply=true;
      // A malformed repair did not resolve the earlier evidence failure.
      feedback=[...(Array.isArray(feedback)?feedback:[]),{code:'incomplete_reply',message:'The previous answer was incomplete. Return one complete short JSON object: one offer per slot, one concise sentence per date, a brief real reply and rationale. Do not repeat source text or add fields.'}];
      console.info(JSON.stringify({event:'busola_itinerary_incomplete_reply_retry',requestId:input.requestId}));
      continue;
     }
     if(retriedMissingRoute||error.diagnostic?.kind!=='http'||error.diagnostic.status!==404)throw error;
     input.signal.throwIfAborted();
     retriedMissingRoute=true;
     console.info(JSON.stringify({event:'busola_itinerary_route_retry',requestId:input.requestId,status:404}));
     continue;
    }
    console.warn(JSON.stringify({event:'busola_ai_recommendation_rejected',requestId:input.requestId,attempt:attempt+1,code:error.code,message:error.message.slice(0,500)}));
    if(correctedSelection)throw error;
    correctedSelection=true;
    feedback=[{code:error.code,message:error.message}];
   } finally { modelCallMs+=Math.round(performance.now()-attemptStart); }
  }
  if(!selected)throw new TravelAIError('model_evidence_invalid','The AI could not produce a supported itinerary from the current public prices. Your previous trip is preserved.');
  plan=selected;reply=selected.reply;status=offers.some(x=>x.amount!==null)?'results':'unavailable';
 }
 input.signal.throwIfAborted();
 input.onProgress?.('answering');
 reply=renderTravelReply(reply,plan,brief,operationBudgetBefore,operationCurrencyBefore);
 if(!delegated&&plan&&(decision.action==='search'||decision.action==='revise')){
  if(brief.stops?.length&&brief.endDate){
   const lastDate=brief.endDate;
   const stays=brief.stops.map((stop,index)=>{
    const checkout=brief.stops?.[index+1]?.checkIn??lastDate;
    const nights=(Date.parse(checkout)-Date.parse(stop.checkIn))/86_400_000;
    return `${nights} ${nights===1?'night':'nights'} in ${stop.city}`;
   });
   const summary=`Your itinerary includes ${new Intl.ListFormat('en',{type:'conjunction'}).format(stays)}.`;
   // The model can explain the choices. The calendar supplies duration claims.
   const withoutDuration=(copy:string)=>copy.split(/(?<=[.!?])\s+/)
    .filter(sentence=>plan!.complete||!/\b(?:within|under|fits?|affordab\w*)\b[^.!?]*\bbudget\b/i.test(sentence))
    .filter(sentence=>!/\b(?:nights?|weeks?|weeklong|weekends?|(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)[ -](?:days?|hours?|minutes?))\b/i.test(sentence))
    .join(' ')
    .replace(/\b(?:short|quick|fast|lengthy|long|slow)\s+(?=(?:(?:bus|coach|train|rail|car|ferry|airport)\s+)?(?:ride|trip|journey|transfer|flight|drive|connection)\b)/gi,'')
    .replace(/\ba airport\b/gi,match=>match[0]==='A'?'An airport':'an airport')
    .trim();
   const rationale='selectionRationale' in plan?(plan as AISelectedPlan).selectionRationale:'';
   const modelCopy=plan.changes.reduce((copy,note)=>copy.replace(note,''),reply);
   const commentary=withoutDuration(modelCopy)||withoutDuration(renderTravelReply(rationale,plan,brief,operationBudgetBefore,operationCurrencyBefore));
   reply=[summary,commentary,...plan.changes.filter(note=>/Airport access .*still needs sourcing|Staying together at one property is not verified/.test(note)),plan.complete?'':'Some components still need prices before I can confirm the trip fits your budget.'].filter(Boolean).join(' ');
  }
  plan.reply=reply;
  plan.days=plan.days.map(day=>({...day,description:renderTravelReply(day.description,plan,brief,operationBudgetBefore,operationCurrencyBefore)}));
  if('selectionRationale' in plan)(plan as AISelectedPlan).selectionRationale=renderTravelReply((plan as AISelectedPlan).selectionRationale,plan,brief,operationBudgetBefore,operationCurrencyBefore);
  if(plan.optionalUpgrade){plan.optionalUpgrade.text=renderTravelReply(plan.optionalUpgrade.text,plan,brief,operationBudgetBefore,operationCurrencyBefore);plan.optionalUpgrade.benefit=renderTravelReply(plan.optionalUpgrade.benefit,plan,brief,operationBudgetBefore,operationCurrencyBefore);}
 }
 const elapsedMs=Math.round(performance.now()-start);
 const view:PlannerView={preferenceReviewPending,researchPending:decision.researchAllowed===false?false:delegated||Boolean(input.deferResearch&&old?.delegatedDecision),brief,plan,pricesReadAt,reused,preferences,sourcedOptions:availablePrices(),notes:decision.notes,elapsedMs,ai:{status:'ready',provider,action:decision.action,modelCallMs,decisionReason:renderTravelReply(decision.reason,plan,brief,operationBudgetBefore,operationCurrencyBefore)}};
 const categoryFor={flight:'flight',stay:'hotel',transfer:'transfer',activity:'activity'} as const;
 const activeAgents=decision.action==='search'||decision.action==='revise'?(Object.keys(categoryFor) as (keyof typeof categoryFor)[]).filter(k=>offers.some(o=>o.kind===k)).map(k=>({category:categoryFor[k],label:({flight:'Flights',stay:'Hotels',transfer:'Airport transport',activity:'Experiences'})[k]+' · public sources',mode:'live' as const,elapsedMs:sourceMs,resultCount:offers.filter(o=>o.kind===k&&o.amount!==null).length})):[];
 // Legacy intent is display metadata only; it never controls this conversation.
 const response:OrchestratorResponse={...(input.resumeResearch&&retainedSelection?{researchPresentation:'silent_update' as const}:{}),requestId:input.requestId,intent:parseIntentFromMessages(messages),turnPurpose:decision.action==='ask'?'clarification':status==='not_run'?'help':'search',searchStatus:status,activeAgents,options:[],byCategory:{},reply,spokenReply:reply,clarifyingQuestions:decision.action==='ask'?[reply]:[],trip:null,memoryUsed:decision.notes,dataModeSummary:{live:offers.length,mock:0},timing:{totalMs:elapsedMs,phases:{publicSourcesMs:sourceMs,modelMs:modelCallMs}},sandbox:true,transactions:'disabled',planner:view};
 return {profileTail,profileFacts:decision.profileFacts??[],response,state:{teamAssessment,delegatedDecision:decision.researchAllowed===false?undefined:delegated?{...decision,reportQuality:undefined}:input.deferResearch?old?.delegatedDecision:undefined,priceContract:SOURCE_CONTRACT,sourceTrace:boundSourceTraces(traces??old?.sourceTrace??[]),briefUpdatedAt,sharedMemoryVersion,key,offers,view,at:Date.now(),previousPlan:!view.researchPending&&plan?null:previousPlan,previousBrief:!view.researchPending&&plan?undefined:previousBrief,pendingOperation:!delegated&&plan&&['search','revise'].includes(decision.action)?undefined:pendingOperation},traces:traces??old?.sourceTrace??null};
 }catch(error){if(profileTail){profileTail.cancel?.();await profileTail;}throw error;}
}
