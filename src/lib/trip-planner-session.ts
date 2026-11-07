/** The model owns dialogue and selections; tools own memory, public evidence and arithmetic. */
import {store} from './store';
import {parseIntentFromMessages} from './intent';
import {sourceTripComponents,toPlannerOffers,normalizedPreferenceHints} from './trip-planner-sources';
import {validateAIPlanSelection,type AISelectedPlan} from './ai-plan-selection';
import {decideTravelTurn,recommendTravelPlan,renderTravelReply,TravelAIError,type AgentMessage,type TravelAIModel,type TravelDecision} from './travel-ai-agent';
import type {TripPlan} from './trip-planner-plan';
import type {OrchestratorResponse} from './contract';
import type {PlannerBrief,PlannerOffer} from './trip-planner-types';

export interface PlannerView {
 brief:PlannerBrief;plan:TripPlan|null;pricesReadAt:number|null;reused:boolean;preferences:string[];elapsedMs:number;
 canResumeItinerary?:boolean;notes?:string[];ai?:{status:'ready';provider:string;action:'ask'|'search'|'revise'|'answer';modelCallMs:number;decisionReason:string};
}
export interface PlannerState {priceContract?:string;token:string;key:string;offers:PlannerOffer[];view:PlannerView;at:number;previousPlan?:TripPlan|null;pendingOperation?:{userText:string;budgetBefore:number|null;budgetAfter:number|null;recommendation?:Pick<TravelDecision,'action'|'keepOfferIds'>}}
const keyFor=(id?:string)=>`dialogue:${id?encodeURIComponent(id):'general'}:web-plan-v1`;
const priceLifetime=20*60_000;
const SOURCE_CONTRACT='public-source-semantics-v1';
/** Keep traveler memory and product identities, while retiring old unqualified prices. */
function refreshLegacyPrices(value:PlannerState):PlannerState {
 if(value.priceContract===SOURCE_CONTRACT)return value;
 const prior=value.view.plan??value.previousPlan;
 const previousPlan:TripPlan|null=prior?{
  tripKey:prior.tripKey,budget:value.view.brief.budget,currency:prior.currency,
  lines:prior.lines.map(line=>({kind:line.kind,label:line.label,locked:line.locked,total:null,calculation:'Needs a fresh source read.',offer:line.offer?{
   id:line.offer.id,kind:line.offer.kind,title:line.offer.title,url:line.offer.url,observedAt:line.offer.observedAt,
   amount:null,currency:null,basis:'unknown',matched:false,fromPrice:true,tags:line.offer.tags,
   note:'Previously selected product identity; its price and applicability require a fresh source read.'
  }:null})),days:[],subtotal:0,complete:false,remaining:null,withinBudget:null,changes:[],optionalUpgrade:null,reply:''
 }:null;
 return {...value,priceContract:SOURCE_CONTRACT,key:'',offers:[],previousPlan,view:{...value.view,plan:null,pricesReadAt:null,reused:false}};
}
export function loadPlannerState(tripId:string|undefined,token:unknown):PlannerState|null {
 const value=store.getConversation<PlannerState>(keyFor(tripId));
 return typeof token==='string'&&value?.token===token?refreshLegacyPrices(value):null;
}
export function savePlannerState(tripId:string|undefined,token:string,state:Omit<PlannerState,'token'>){store.saveConversation(keyFor(tripId),{...state,token});}
export function clearPlannerState(tripId?:string){store.removeConversation(keyFor(tripId));}
const norm=(s:string|null|undefined)=>(s??'').trim().toLocaleLowerCase();
function sourceKey(b:PlannerBrief,preferences:string[]){return JSON.stringify([norm(b.origin),norm(b.destination),b.startDate,b.endDate,b.adults,b.children,b.rooms,b.currency,b.categories?.slice().sort(),[...new Set(b.interests.map(norm))].sort(),normalizedPreferenceHints(preferences)]);}
export async function plannerTurn(input:{
 userTexts:string[];messages?:AgentMessage[];tripId?:string;priorToken:unknown;requestId:string;signal:AbortSignal;retryItinerary?:boolean;
 /** Hermetic test seams. The HTTP route never accepts these from the client. */
 onProgress?:(stage:string)=>void;runModel?:TravelAIModel;readSources?:typeof sourceTripComponents;savedState?:PlannerState|null;onCheckpoint?:(state:Omit<PlannerState,'token'>)=>void;
}){
 const start=performance.now(),messages=input.messages??input.userTexts.map(content=>({role:'user' as const,content}));
 const old=input.savedState!==undefined?input.savedState:loadPlannerState(input.tripId,input.priorToken);
 const pending=old?.pendingOperation;
 const resume=Boolean(input.retryItinerary&&old&&pending?.recommendation&&
  pending.userText===input.userTexts.at(-1)&&old.key===sourceKey(old.view.brief,old.view.preferences)&&
  old.view.pricesReadAt!==null&&Date.now()-old.view.pricesReadAt<=priceLifetime);
 if(!resume)input.onProgress?.('understanding_request');
 let decision:TravelDecision|null=resume&&old&&pending?.recommendation?{
  ...pending.recommendation,brief:old.view.brief,notes:old.view.notes??old.view.preferences,
  reply:'',reason:'Resume the itinerary from the saved search.',provider:'',modelCallMs:0
 }:null;
 let decisionFeedback:string|undefined;
 for(let attempt=0;!decision&&attempt<2;attempt++){
  try {
   const candidate=await decideTravelTurn({messages,savedState:old?{brief:old.view.brief,notes:old.view.notes??old.view.preferences,plan:old.view.plan??old.previousPlan,pendingOperation:old.pendingOperation,pricesReadAt:old.view.pricesReadAt}:null,signal:input.signal,runModel:input.runModel,validationFeedback:decisionFeedback});
   if((old?.view.plan??old?.previousPlan)&&candidate.brief.budget!==old.view.brief.budget&&['ask','answer'].includes(candidate.action))throw new TravelAIError('tool_arguments_invalid','A budget edit to an existing itinerary requires revise or search, so the selected components and totals are checked again.');
   decision=candidate;break;
  } catch(error){
   if(!(error instanceof TravelAIError)||error.code==='model_unavailable'||attempt===1)throw error;
   decisionFeedback=error.message;
  }
 }
 if(!decision)throw new TravelAIError('model_output_invalid','The AI did not return a usable conversation action.');
 const brief=decision.brief,preferences=brief.preferences??[],key=sourceKey(brief,preferences);
 let offers:PlannerOffer[]=old?.offers??[],plan:TripPlan|null=old?.view.plan??null;
 let pricesReadAt=old?.view.pricesReadAt??null,reused=!!old,traces:unknown=null,sourceMs=0,modelCallMs=decision.modelCallMs;
 // Never display a previous city's itinerary under a new brief.
 const sameScope=old&&[old.view.brief.origin,old.view.brief.destination,old.view.brief.startDate,old.view.brief.endDate,old.view.brief.adults,old.view.brief.children,old.view.brief.rooms,old.view.brief.currency].join('|')===[brief.origin,brief.destination,brief.startDate,brief.endDate,brief.adults,brief.children,brief.rooms,brief.currency].join('|');
 if(!sameScope){plan=null;offers=[];pricesReadAt=null;reused=false;}
 const previousPlan=sameScope?(old?.view.plan??old?.previousPlan):null;
 let pendingOperation=resume?pending:['search','revise'].includes(decision.action)?{userText:input.userTexts.at(-1)??'',budgetBefore:old?.view.brief.budget??null,budgetAfter:brief.budget}:old?.pendingOperation;
 const checkpoint=()=>input.onCheckpoint?.({priceContract:SOURCE_CONTRACT,key,offers,at:Date.now(),previousPlan,pendingOperation,view:{brief,plan:null,pricesReadAt,reused,preferences,canResumeItinerary:!!pendingOperation?.recommendation,notes:decision!.notes,elapsedMs:Math.round(performance.now()-start)}});
 checkpoint();
 let reply=decision.reply,provider=decision.provider;
 let status:OrchestratorResponse['searchStatus']=decision.action==='ask'?'needs_details':'not_run';
 if(decision.action==='search'||decision.action==='revise'){
  const cached=resume||(sameScope&&decision.action==='revise'&&old?.key===key&&pricesReadAt!==null&&Date.now()-pricesReadAt<=priceLifetime);
  if(!cached){
   input.onProgress?.('searching_sources');
   const before=performance.now();
   const report=await (input.readSources??sourceTripComponents)({origin:brief.origin??'',destination:brief.destination!,startDate:brief.startDate!,endDate:brief.endDate!,travelers:brief.adults!+(brief.children??0),adults:brief.adults??undefined,children:brief.children??undefined,rooms:brief.rooms??undefined,interests:brief.interests,preferences,pinnedInterests:brief.pinnedInterests,categories:brief.categories,currency:brief.currency??undefined},{signal:input.signal,currency:brief.currency??undefined,forceRefresh:decision.action==='search'});
   sourceMs=Math.round(performance.now()-before);traces=report.traces;offers=toPlannerOffers(report);pricesReadAt=Date.now();reused=false;checkpoint();
  }
  input.signal.throwIfAborted();
  if(pendingOperation){
   pendingOperation={...pendingOperation,recommendation:{action:decision.action,keepOfferIds:decision.keepOfferIds}};
   checkpoint();
  }
  input.onProgress?.('building_itinerary');
  let feedback:unknown=null,selected:AISelectedPlan|null=null;
  // Invalid model choices receive tool feedback once; no rule planner replaces them.
  for(let attempt=0;attempt<2;attempt++){
   try {
    const recommendation=await recommendTravelPlan({messages,brief,notes:decision.notes,offers,previousPlan,keepOfferIds:decision.keepOfferIds,signal:input.signal,runModel:input.runModel,validationFeedback:feedback,recoverPriceCopy:attempt===1});
    modelCallMs+=recommendation.modelCallMs;provider=recommendation.provider;
    const checked=validateAIPlanSelection({brief,offers,selection:recommendation.selection,previousPlan,protectedOfferIds:decision.keepOfferIds.length?decision.keepOfferIds:undefined});
    if(checked.ok){selected=checked.plan;break;}
    console.warn(JSON.stringify({event:'busola_ai_selection_rejected',requestId:input.requestId,attempt:attempt+1,issues:checked.issues.map(({code,message})=>({code,message:message.slice(0,500)}))}));
    feedback=checked.issues;
   } catch(error){
    if(!(error instanceof TravelAIError)||error.code==='model_unavailable'||attempt===1)throw error;
    console.warn(JSON.stringify({event:'busola_ai_recommendation_rejected',requestId:input.requestId,attempt:attempt+1,code:error.code,message:error.message.slice(0,500)}));
    feedback=[{code:error.code,message:error.message}];
   }
  }
  if(!selected)throw new TravelAIError('model_evidence_invalid','The AI could not produce a supported itinerary from the current public prices. Your previous trip is preserved.');
  plan=selected;reply=selected.reply;status=offers.some(x=>x.amount!==null)?'results':'unavailable';
 }
 input.signal.throwIfAborted();
 input.onProgress?.('answering');
 reply=renderTravelReply(reply,plan,brief,resume?pending?.budgetBefore:old?.view.brief.budget);
 if(plan&&(decision.action==='search'||decision.action==='revise')){
  plan.reply=reply;
  plan.days=plan.days.map(day=>({...day,description:renderTravelReply(day.description,plan,brief,old?.view.brief.budget)}));
  if('selectionRationale' in plan)(plan as AISelectedPlan).selectionRationale=renderTravelReply((plan as AISelectedPlan).selectionRationale,plan,brief,old?.view.brief.budget);
  if(plan.optionalUpgrade){plan.optionalUpgrade.text=renderTravelReply(plan.optionalUpgrade.text,plan,brief,old?.view.brief.budget);plan.optionalUpgrade.benefit=renderTravelReply(plan.optionalUpgrade.benefit,plan,brief,old?.view.brief.budget);}
 }
 const elapsedMs=Math.round(performance.now()-start);
 const view:PlannerView={brief,plan,pricesReadAt,reused,preferences,notes:decision.notes,elapsedMs,ai:{status:'ready',provider,action:decision.action,modelCallMs,decisionReason:renderTravelReply(decision.reason,plan,brief,old?.view.brief.budget)}};
 const categoryFor={flight:'flight',stay:'hotel',transfer:'transfer',activity:'activity'} as const;
 const activeAgents=decision.action==='search'||decision.action==='revise'?(Object.keys(categoryFor) as (keyof typeof categoryFor)[]).filter(k=>offers.some(o=>o.kind===k)).map(k=>({category:categoryFor[k],label:({flight:'Flights',stay:'Hotels',transfer:'Airport transport',activity:'Experiences'})[k]+' · public sources',mode:'live' as const,elapsedMs:sourceMs,resultCount:offers.filter(o=>o.kind===k&&o.amount!==null).length})):[];
 // Legacy intent is display metadata only; it never controls this conversation.
 const response:OrchestratorResponse={requestId:input.requestId,intent:parseIntentFromMessages(messages),turnPurpose:decision.action==='ask'?'clarification':status==='not_run'?'help':'search',searchStatus:status,activeAgents,options:[],byCategory:{},reply,spokenReply:reply,clarifyingQuestions:decision.action==='ask'?[reply]:[],trip:null,memoryUsed:decision.notes,dataModeSummary:{live:offers.length,mock:0},timing:{totalMs:elapsedMs,phases:{publicSourcesMs:sourceMs,modelMs:modelCallMs}},sandbox:true,transactions:'disabled',planner:view};
 return {response,state:{priceContract:SOURCE_CONTRACT,key,offers,view,at:Date.now(),previousPlan:plan?null:previousPlan,pendingOperation:plan&&['search','revise'].includes(decision.action)?undefined:pendingOperation},traces};
}
