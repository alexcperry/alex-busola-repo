/** Server-side planner state is scoped to this traveler's existing conversation. */
import {store} from './store';
import {parseIntentFromMessages} from './intent';
import {readTripPlannerIntake,toPlannerBrief} from './trip-planner-intake';
import {sourceTripComponents,toPlannerOffers,normalizedPreferenceHints} from './trip-planner-sources';
import {assembleTripPlan} from './trip-planner-plan';
import {classifyTurnPurpose} from './turn-purpose';
import type {OrchestratorResponse} from './contract';
import type {PlannerBrief,PlannerOffer} from './trip-planner-types';

type Plan=ReturnType<typeof assembleTripPlan>;
export interface PlannerView {brief:PlannerBrief;plan:Plan|null;pricesReadAt:number|null; reused:boolean; preferences:string[]; elapsedMs:number}
interface PlannerState {token:string;key:string;offers:PlannerOffer[];view:PlannerView; at:number}
const keyFor=(id?:string)=>`dialogue:${id?encodeURIComponent(id):'general'}:web-plan-v1`;
const priceLifetime=20*60_000;
export function loadPlannerState(tripId:string|undefined,token:unknown):PlannerState|null {
  const value=store.getConversation<PlannerState>(keyFor(tripId));
  return typeof token==='string'&&value?.token===token?value:null;
}
export function savePlannerState(tripId:string|undefined,token:string,state:Omit<PlannerState,'token'>){store.saveConversation(keyFor(tripId),{...state,token});}
export function clearPlannerState(tripId?:string){store.removeConversation(keyFor(tripId));}
const norm=(s:string|null|undefined)=>(s??'').trim().toLocaleLowerCase();
function sourceKey(b:PlannerBrief,preferences:string[]){return JSON.stringify([norm(b.origin),norm(b.destination),b.startDate,b.endDate,b.adults,b.children,b.rooms,b.currency,b.categories?.slice().sort(),[...new Set(b.interests.map(norm))].sort(),normalizedPreferenceHints(preferences)]);}
function detailReply(last:string,p:Plan):string|null {
 const isDetail=/^(?:why|what|how|is |are |does |do |can you explain|tell me (?:more|about))\b/i.test(last.trim());
 if(!isDetail||/\b(?:cut|reduce|change|replace|switch|instead|move|lower|raise|increase|refresh|recheck|find|search|add|remove|drop|keep|book)\b/i.test(last))return null;
 if(/business|upgrade|premium cabin/i.test(last))return p.optionalUpgrade?.text||'I haven’t found a like-for-like business fare close enough to economy that keeps this whole trip within budget. I’d keep the current flight.';
 if(/budget|total|cost|spend|price/i.test(last)&&!/(?:hotel|flight|tour|transfer|stay)/i.test(last))return `${p.complete?'The estimated total is':'The priced subtotal is'} ${p.currency} ${p.subtotal.toFixed(2)}${p.remaining===null?'; the costs of all parts aren’t known yet':p.remaining>=0?`, leaving ${p.currency} ${p.remaining.toFixed(2)} in the budget`:`; that is ${p.currency} ${(-p.remaining).toFixed(2)} over budget`}.`;
 const kind=/hotel|lodging|stay|breakfast|room/.test(last.toLowerCase())?'stay':/flight|plane|airline/.test(last.toLowerCase())?'flight':/tour|activity|food/.test(last.toLowerCase())?'activity':/airport|transfer/.test(last.toLowerCase())?'transfer':null;
 const line=p.lines.find(l=>l.kind===kind);
 if(line){if(!line.offer)return `I don’t yet have a sourced option for ${line.label.toLowerCase()}.`;const detail=/breakfast|wheelchair|accessible|baggage|refund|check.in/i.exec(last)?.[0];if(detail&&!(line.offer.note||'').toLowerCase().includes(detail.toLowerCase()))return `The source for ${line.offer.title} doesn’t establish ${detail}. I’d check its linked terms before counting that as included.`;return `${line.offer.title}. ${line.calculation} ${line.offer.note??''}`.slice(0,850);}
 if(/chang|revis/i.test(last))return p.changes?.join(' ')||'The selections have not changed.';
 return null;
}
export async function plannerTurn(input:{userTexts:string[];tripId?:string;priorToken:unknown;requestId:string;signal:AbortSignal}){
 const start=performance.now(),messages=input.userTexts.map(content=>({role:'user' as const,content})),last=input.userTexts.at(-1)??'';
 const intake=readTripPlannerIntake(messages); const old=loadPlannerState(input.tripId,input.priorToken);
 const purpose=classifyTurnPurpose(last);
 if(!intake.active&&!old&&purpose!=='greeting')return null;
 const brief=toPlannerBrief(intake.brief),preferences=intake.brief.preferences;
 const key=sourceKey(brief,preferences); let offers:PlannerOffer[]=[],plan:Plan|null=null,pricesReadAt:number|null=null,reused=false;
 let reply=intake.question||'Where would you like to go, and where will you be leaving from?';
 let status:OrchestratorResponse['searchStatus']='needs_details';
 let traces:unknown=null;let sourceMs=0;
 const sameRoute=old&&old.view.brief.origin===brief.origin&&old.view.brief.destination===brief.destination&&old.view.brief.startDate===brief.startDate&&old.view.brief.endDate===brief.endDate;
 const recapRequest=/\b(?:what (?:have|did) (?:i|we) (?:told|tell)|what do you (?:remember|know)|(?:remember|recap|summari[sz]e|show) (?:my|our|the) (?:details|preferences|trip details))\b/i.test(last);
 const recap=[brief.origin&&brief.destination?`${brief.origin} to ${brief.destination}`:brief.destination,brief.startDate&&brief.endDate?`${brief.startDate} to ${brief.endDate}`:null,brief.adults?`${brief.adults} adults${brief.children?` and ${brief.children} children`:''}`:null,brief.budget!==null?`${brief.currency??''} ${brief.budget} total budget`:null,...brief.interests,...preferences].filter(Boolean).join('; ');
 const discussion=recapRequest?`I have ${recap||'no travel details yet'}.` : old?.view.plan?detailReply(last,old.view.plan):null;
 if(old&&(discussion||['acknowledgment','stop'].includes(purpose))){
   reply=discussion??(purpose==='stop'?'Of course. I’ll leave your plan here.':'You’re welcome. Your trip details are here when you need them.');
   plan=old.view.plan;offers=old.offers;pricesReadAt=old.view.pricesReadAt;status='not_run';reused=true;
 }else if(intake.ready&&brief.destination&&brief.startDate&&brief.endDate){
   const needsUnpriced=old?.view.plan?.lines.some(l=>l.total===null)&&/\b(?:find|search|price|look up|try again)\b/i.test(last);
   const cached=!needsUnpriced&&old?.key===key&&old.view.pricesReadAt&&Date.now()-old.view.pricesReadAt<=priceLifetime&&old.offers.some(x=>x.amount!=null)&&! /\b(?:refresh|recheck|search again|check again)\b/i.test(last);
   if(cached&&old){offers=old.offers; pricesReadAt=old.view.pricesReadAt;reused=true;}
   else {
     const before=performance.now();const report=await sourceTripComponents({origin:brief.origin??'',destination:brief.destination,startDate:brief.startDate,endDate:brief.endDate,travelers:intake.brief.travelerCount, adults:brief.adults??undefined,children:brief.children??undefined,rooms:brief.rooms??undefined,interests:brief.interests,preferences,pinnedInterests:brief.pinnedInterests,categories:brief.categories,currency:brief.currency??undefined}, {signal:input.signal,currency:brief.currency??undefined,forceRefresh:/\b(?:refresh|recheck|search again|check again)\b/i.test(last)});
     sourceMs=Math.round(performance.now()-before);traces=report.traces;offers=toPlannerOffers(report);pricesReadAt=Date.now();
   }
   input.signal.throwIfAborted(); plan=assembleTripPlan(brief,offers,sameRoute?old?.view.plan??undefined:undefined);
   reply=plan.reply; status=offers.some(x=>x.amount!=null)?'results':'unavailable';
 }
 const elapsedMs=Math.round(performance.now()-start);
 const view:PlannerView={brief,plan,pricesReadAt,reused,preferences,elapsedMs};
 const categoryFor={flight:'flight',stay:'hotel',transfer:'transfer',activity:'activity'} as const;
 const activeAgents=status==='results'||status==='unavailable'?(Object.keys(categoryFor) as (keyof typeof categoryFor)[]).filter(k=>offers.some(o=>o.kind===k)).map(k=>({category:categoryFor[k],label:({flight:'Flights',stay:'Hotels',transfer:'Airport transport',activity:'Experiences'})[k]+' · public sources',mode:'live' as const,elapsedMs:sourceMs,resultCount:offers.filter(o=>o.kind===k&&o.amount!==null).length})):[];
 const response:OrchestratorResponse={requestId:input.requestId,intent:parseIntentFromMessages(messages),turnPurpose:status==='needs_details'?'clarification':status==='not_run'?purpose:'search',searchStatus:status,activeAgents,options:[],byCategory:{},reply,spokenReply:reply,clarifyingQuestions:status==='needs_details'?[reply]:[],trip:null,memoryUsed:[],dataModeSummary:{live:offers.length,mock:0},timing:{totalMs:elapsedMs,phases:{publicSourcesMs:sourceMs}},sandbox:true,transactions:'disabled',planner:view};
 return {response,state:{key,offers,view,at:Date.now()},traces};
}
