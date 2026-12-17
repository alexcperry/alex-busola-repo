/** JSON schemas constrain model tool arguments. They never choose an action,
 * product, itinerary description or reply on the traveler's behalf. */
import {sourceCandidateSlots} from './trip-source-slots';
import type {PlannerBrief,PlannerKind,PlannerOffer} from './trip-planner-types';

type Schema=Record<string,unknown>;
export const TRAVEL_BRIEF_FIELDS=['origin','destination','startDate','endDate','adults','children','rooms','budget','currency','interests','pinnedInterests','categories','noExtras','preferences','stops','roomOccupancies'] as const;
const KINDS:PlannerKind[]=['flight','stay','transfer','activity'];
const text=(maxLength:number):Schema=>({type:'string',minLength:1,maxLength});
const nullable=(schema:Schema):Schema=>({anyOf:[schema,{type:'null'}]});
const list=(maxItems=60):Schema=>({type:'array',items:text(500),maxItems});
const obj=(properties:Record<string,Schema>,required:string[]):Schema=>({type:'object',properties,required,additionalProperties:false});
const date=():Schema=>nullable({type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'});
const currency=():Schema=>nullable({type:'string',pattern:'^[A-Z]{3}$'});
const integer=(minimum:number,maximum:number):Schema=>nullable({type:'integer',minimum,maximum});
function patchSchema(quote:()=>Schema,flat=false){const fields:Record<string,Schema>={
 origin:nullable(text(160)),destination:nullable(text(160)),startDate:date(),endDate:date(),
 adults:integer(1,60),children:integer(0,60),rooms:integer(1,60),
 budget:nullable({type:'number',exclusiveMinimum:0,maximum:10000000}),currency:currency(),
 interests:list(),pinnedInterests:list(),preferences:list(),noExtras:{type:'boolean'},
 stops:{type:'array',minItems:0,maxItems:5,items:obj({city:text(100),checkIn:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'}},['city','checkIn'])},
 roomOccupancies:{type:'array',minItems:0,maxItems:6,items:{type:'integer',minimum:1,maximum:6}},
 categories:{type:'array',items:{type:'string',enum:KINDS},minItems:1,maxItems:4},
 };if(flat){fields.children={...fields.children,description:'Omit if not stated; do not infer children:0.'};fields.stops={...fields.stops,description:'Use supplied check-in dates; omit stayAllocation when stops are supplied. Never emit both calendar representations.'};return obj(fields,[]);}return obj(Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,obj({value,evidence:quote()},['value','evidence'])])),[]);}

export function travelDecisionSchema(priorOfferIds:readonly string[]=[],travelerMessages?:readonly string[],incremental=false,compactInitial=false):Schema {
 const ids=[...new Set(priorOfferIds)],messageCount=travelerMessages?.length;
 const quote=():Schema=>({type:'integer',minimum:0,...(messageCount===undefined?{maximum:79}:{enum:Array.from({length:messageCount},(_,index)=>index)})});
 return obj({
  // Emit extraction first, citing the 0-based travelerHistory message index.
  ...(compactInitial?{briefEvidence:{type:'integer',const:0}}:{}),
  briefPatch:patchSchema(quote,compactInitial),
  stayAllocation:{...nullable(obj({stays:{type:'array',minItems:2,maxItems:5,items:obj({city:text(100),nights:{type:'integer',minimum:1,maximum:365}},['city','nights'])}},['stays'])),...(compactInitial?{description:'Use supplied night counts or a delegated split only; omit when briefPatch.stops carries supplied check-in dates.'}:{})},
  budgetChange:nullable(obj({kind:{type:'string',enum:['set','reduce_by','increase_by']},amount:{type:'number',minimum:0,maximum:10000000},currency:currency(),evidence:{...quote(),description:'For a NEW budget edit cite the current final travelerHistory index '+(messageCount===undefined?'(last)':String(messageCount-1))+', not an older initial cap. Earlier traveler amounts remain eligible for genuine current confirmations; never replay an already-applied edit.'}},['kind','amount','currency','evidence'])),
  researchControl:nullable(obj({action:{type:'string',enum:['continue','pause','stop']},evidence:quote()},['action','evidence'])),
  notes:list(),...(incremental?{addNotes:list(),keepCurrentSelection:{type:'boolean'}}:{}),keepOfferIds:{type:'array',items:ids.length?{type:'string',enum:ids}:{type:'string'},maxItems:ids.length?Math.min(ids.length,16):0},
  reply:text(700),reason:text(incremental?100:300),action:{type:'string',enum:['ask','search','revise','answer']},
 },incremental?['action','reply',...(compactInitial?['briefEvidence']:[])]:['briefPatch','budgetChange','notes','keepOfferIds','reply','reason','action']);
}

export function travelDecisionEnvelopeSchema(decision:Schema,profileFacts:Schema,consultationFirst=false):Schema {
 return obj({...consultationFirst?{consultation:obj({mode:{type:'string',enum:['consult','wait_for_decision']},reply:nullable(text(240))},['mode','reply'])}:{},decision,profileFacts},consultationFirst?['consultation','decision']:['decision']);
}

function calendarDates(brief:PlannerBrief):string[]{
 const start=Date.parse((brief.startDate??'')+'T12:00:00Z'),end=Date.parse((brief.endDate??'')+'T12:00:00Z');
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<start||(end-start)/86400000>365)return [];
 const out:string[]=[];for(let ms=start;ms<=end;ms+=86400000)out.push(new Date(ms).toISOString().slice(0,10));return out;
}
export function travelRecommendationSchema(brief:PlannerBrief,offers:readonly PlannerOffer[],projectDatedDays=false):Schema {
 const wanted=[...new Set(brief.categories?.length?brief.categories:KINDS)];
 const eligible=offers.filter(o=>wanted.includes(o.kind)),ids=[...new Set(eligible.map(o=>o.id))];
 const dates=calendarDates(brief);
 const slots=sourceCandidateSlots(brief);
 const keys=slots.length?slots.map(s=>s.id):wanted;
 const offerIds=obj(Object.fromEntries(keys.map(key=>[key,{type:['string','null'],enum:[...new Set(eligible.filter(o=>(o.sourceSlot??o.kind)===key).map(o=>o.id)),null],...(slots.find(slot=>slot.id===key)?.requiresFlightSlot?{description:'Select a sourced airport connection only when '+slots.find(slot=>slot.id===key)!.requiresFlightSlot+' uses a flight. Otherwise return null. Each ground journey is separately priced.'}:{})}])),keys);
 const dayFields={date:dates.length?{type:'string',enum:dates}:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},description:text(1800)};
 const dayIds=projectDatedDays?eligible.filter(offer=>offer.kind==='activity').map(offer=>offer.id):ids;
 const day=obj({...dayFields,offerIds:{type:'array',items:dayIds.length?{type:'string',enum:dayIds}:{type:'string'},maxItems:Math.min(dayIds.length,12)}},['date','description','offerIds']);
 const optionalUpgrade=ids.length&&!brief.noExtras?nullable(obj({offerId:{type:'string',enum:ids},reason:text(1500)},['offerId','reason'])):{type:'null'};
 const protectedExperienceMatches:Record<string,Schema>=brief.pinnedInterests?.length?{protectedExperienceMatches:{type:'array',minItems:brief.pinnedInterests.length,maxItems:brief.pinnedInterests.length,items:obj({request:text(300),slotId:{type:'string',enum:keys},offerId:{type:['string','null'],enum:[...ids,null]},evidence:text(800)},['request','slotId','offerId','evidence'])}}:{};
 return obj({...protectedExperienceMatches,offerIds,days:{type:'array',items:day,minItems:dates.length||1,maxItems:dates.length||366},rationale:text(500),reply:text(700),optionalUpgrade},['offerIds','days','rationale','reply','optionalUpgrade',...(brief.pinnedInterests?.length?['protectedExperienceMatches']:[])]);
}
