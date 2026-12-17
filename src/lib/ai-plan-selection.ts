/** Price arithmetic and evidence checks for choices made by the conversational model.
 * This tool does not rank offers, invent alternatives or write a conversational reply. */
import {plannerLine,type TripPlan,type PlannerDay,type PlannerLine,type UpgradeSuggestion} from './trip-planner-plan';
import {sourceSlots,sourceCandidateSlots,slotBrief,type SourceSlot} from './trip-source-slots';
import type {PlannerBrief,PlannerKind,PlannerOffer} from './trip-planner-types';

export interface AIPlanDay extends PlannerDay { offerIds?:string[] }
export interface AIPlanSelection {
  offerIds:Partial<Record<string,string|null>>;
  days:AIPlanDay[];
  rationale?:string;
  reply?:string;
  optionalUpgrade?:{offerId:string;reason:string}|null;
}
export interface SelectionIssue { code:string; message:string; kind?:PlannerKind; offerId?:string }
export type AISelectedPlan=TripPlan & {decisionSource:'ai';selectionRationale:string;selectedOfferIds:Partial<Record<string,string|null>>};
export interface AISelectionInput {
  brief:PlannerBrief;offers:readonly PlannerOffer[];selection:AIPlanSelection;
  previousPlan?:TripPlan|null;
  /** Explicit user-directed preserved products, as understood by the conversational agent.
   * An empty array deliberately clears old locks; undefined derives them from pinned interests. */
  protectedOfferIds?:readonly string[];
  /** Only the caller can grant this after the traveler explicitly asks for stretch options. */
  allowOverBudget?:boolean;
}
export type AISelectionResult={ok:true;plan:AISelectedPlan}|{ok:false;issues:SelectionIssue[]};
const KINDS:PlannerKind[]=['flight','stay','transfer','activity'];
const cents=(v:number)=>Math.round(v*100);
const normalize=(v:string)=>v.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const clean=(v:string)=>v.replace(/[\u0000-\u001f]/g,' ').trim();
function validDate(v:unknown):v is string {
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const ms=Date.parse(v+'T12:00:00Z');return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===v;
}
function publicUrl(v:unknown):v is string {
  if(typeof v!=='string'||v.length>2048)return false;
  try{const u=new URL(v);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password&&u.hostname.includes('.')&&!/^(?:\d+\.){3}\d+$|\.(?:local|localhost|internal|invalid)$/i.test(u.hostname);}catch{return false;}
}
function productUrl(v:string){const u=new URL(v);u.hash='';for(const k of [...u.searchParams.keys()])if(/^utm_|^(?:srsltid|gclid|fbclid)$/i.test(k))u.searchParams.delete(k);return u.href;}
const sameProduct=(a:PlannerOffer,b:PlannerOffer)=>a.id===b.id||(normalize(a.title)===normalize(b.title)&&productUrl(a.url)===productUrl(b.url));
function interestMatches(offer:PlannerOffer,term:string){
  const text=normalize([offer.title,...offer.tags??[]].join(' '));const words=normalize(term).split(' ').filter(w=>w.length>2&&!['the','our','keep','same','please','must','include'].includes(w));
  return words.length>0&&words.every(w=>text.split(' ').includes(w));
}
function evidenceIssue(o:PlannerOffer):string|null {
  if(!o.id?.trim()||!o.title?.trim()||!publicUrl(o.url)||!Number.isFinite(Date.parse(o.observedAt)))return 'The offer does not carry a usable product identity, public source and observation time.';
  if(o.amount!==null&&(!Number.isFinite(o.amount)||o.amount<0))return 'The source amount is invalid.';
  if(o.currency!==null&&!/^[A-Z]{3}$/i.test(o.currency))return 'The source currency is invalid.';
  return null;
}
function protectedProducts(x:AISelectionInput):PlannerOffer[]{
  const prior=x.previousPlan?.lines.flatMap(l=>l.offer?[l.offer]:[])??[];
  if(x.protectedOfferIds!==undefined)return prior.filter(o=>x.protectedOfferIds!.includes(o.id));
  if(!x.brief.pinnedInterests?.length)return [];
  return prior.filter(o=>x.brief.pinnedInterests.some(t=>interestMatches(o,t)));
}
function upgradeFor(x:AISelectionInput,base:TripPlan,pool:Map<string,PlannerOffer>,issues:SelectionIssue[]):UpgradeSuggestion|null {
  const request=x.selection.optionalUpgrade;if(!request)return null;
  if(typeof request!=='object'||typeof request.offerId!=='string'||typeof request.reason!=='string'){issues.push({code:'upgrade_shape',message:'Provide an actual upgrade offer ID and a supported explanation.'});return null;}
  const o=pool.get(request.offerId);const slot=o?.sourceSlot?sourceSlots(x.brief).find(s=>s.id===o.sourceSlot):undefined;const selected=o?base.lines.find(l=>l.kind===o.kind&&l.sourceSlot===o.sourceSlot):null;
  if(!o||!selected?.offer||selected.total===null){issues.push({code:'unknown_upgrade',message:'The optional improvement must refer to a sourced alternative for a selected, priced component.',offerId:request.offerId});return null;}
  const invalid=evidenceIssue(o);if(invalid){issues.push({code:'offer_evidence_invalid',message:invalid,offerId:o.id});return null;}
  if(x.brief.noExtras){issues.push({code:'extras_declined',message:'The traveler declined optional improvements.'});return null;}
  const replacement=plannerLine(slot?slotBrief(x.brief,slot):x.brief,o.kind,o);if(replacement.total===null||!base.complete){issues.push({code:'unpriced_upgrade',message:'The complete trip and alternative need comparable sourced totals before computing an upgrade premium.'});return null;}
  if(o.kind==='flight'){
    const a=selected.offer.fare,b=o.fare;
    if(!a||!b||!o.matched||!selected.offer.matched||o.fromPrice||selected.offer.fromPrice||!a.feesIncluded||!b.feesIncluded||!a.itineraryKey||a.itineraryKey!==b.itineraryKey||!a.conditionsKey||a.conditionsKey!==b.conditionsKey||normalize(a.origin)!==normalize(b.origin)||normalize(a.destination)!==normalize(b.destination)||a.outboundDate!==b.outboundDate||a.returnDate!==b.returnDate||a.travelers!==b.travelers||o.currency!==selected.offer.currency||o.basis!==selected.offer.basis){issues.push({code:'upgrade_comparison_unverified',message:'A close-price flight upgrade needs a genuinely comparable route, dates, party, operating itinerary and priced conditions.'});return null;}
  }
  const premium=(cents(replacement.total)-cents(selected.total))/100,total=(cents(base.subtotal)+cents(premium))/100;
  if(base.budget!==null&&total>base.budget){issues.push({code:'upgrade_exceeds_budget',message:`The optional improvement makes the trip ${base.currency} ${total.toFixed(2)}, above the traveler's budget.`});return null;}
  const reason=clean(request.reason??'');if(!reason){issues.push({code:'upgrade_reason_missing',message:'Explain the improvement using supported source facts.'});return null;}
  return {title:o.title,url:o.url,premium,estimatedNewTotal:total,benefit:reason,text:reason};
}

/** Reject unsupported actions with feedback for the model. A legitimate model
 * choice is retained verbatim; there is no cheapest-offer fallback or template itinerary. */
// Use the same dates that drove sourcing and room-night arithmetic. Model
// prose is not a reliable calendar for an open-jaw trip.
function datedSchedule(days:PlannerDay[], proposed:AIPlanDay[], slots:SourceSlot[], lines:PlannerLine[]):PlannerDay[] {
  const offers=new Map(lines.map(line=>[line.sourceSlot,line.offer]));
  const activities=new Map<string,string[]>();
  for(const slot of slots.filter(slot=>slot.mode==='experience')){
    const offer=offers.get(slot.id);
    if(!offer)continue;
    const eligible=days.filter(day=>day.date>=slot.startDate&&day.date<slot.endDate);
    const dated=offer.startsAt?.slice(0,10);
    const chosen=dated&&validDate(dated)
      ?eligible.find(day=>day.date===dated)
      :eligible.find(day=>proposed.some(item=>item.date===day.date&&item.offerIds?.includes(offer.id)))??eligible[1]??eligible[0];
    if(chosen)activities.set(chosen.date,[...(activities.get(chosen.date)??[]),`Suggested activity in ${slot.destination}: ${clean(offer.title)}.`]);
  }
  return days.map(({date})=>{
    const items:string[]=[];
    const add=(mode:SourceSlot['mode'],wording:(slot:SourceSlot)=>string,when:(slot:SourceSlot)=>boolean=slot=>slot.startDate===date)=>{
      for(const slot of slots.filter(slot=>slot.mode===mode&&when(slot)))items.push(wording(slot));
    };
    add('room',slot=>`Check out of ${slot.label}.`,slot=>slot.endDate===date);
    add('airport-departure',slot=>`Transfer from ${slot.destination} to the airport.`);
    add('oneway',slot=>`Planned flight from ${slot.origin} to ${slot.destination}.`);
    add('intercity',slot=>`Travel from ${slot.origin} to ${slot.destination}.`);
    add('airport-arrival',slot=>`Transfer from the airport into ${slot.destination}.`);
    add('room',slot=>`Check in to ${slot.label}.`);
    items.push(...(activities.get(date)??[]));
    if(!items.length){
      const city=slots.find(slot=>slot.mode==='room'&&slot.startDate<=date&&date<slot.endDate)?.destination;
      // Calendar tools own travel/check-in facts; they must not erase the
      // model's validated leisure suggestions on the remaining days.
      const suggestion=proposed.find(day=>day.date===date)?.description;
      items.push(suggestion?clean(suggestion):city?`Free time in ${city}.`:'Free time.');
    }
    return {date,description:items.join(' ')};
  });
}

type TransportMode='bus'|'rail'|'ferry'|'car'|'flight';
const modeOf=(word:string):TransportMode=>/^(?:bus|coach)$/i.test(word)?'bus':/^(?:train|rail|railway|metro|subway)$/i.test(word)?'rail':/^ferry$/i.test(word)?'ferry':/^(?:taxi|car)$/i.test(word)?'car':'flight';
export function sourcedTransportMode(offer:Pick<PlannerOffer,'title'|'semanticProof'>):TransportMode|null {
  // Prefer the product name to a longer source quote that may discuss alternatives.
  // Ambiguous/unmentioned modes remain unknown; a provider name is not a mode.
  for(const text of [offer.title,offer.semanticProof?.productQuote??'']){
    const modes=new Set([...text.matchAll(/\b(bus|coach|train|rail|railway|metro|ferry|taxi|car|plane|flight)\b/gi)].map(m=>modeOf(m[1])));
    if(modes.size===1)return [...modes][0];
    if(modes.size>1)return null;
  }
  return null;
}
function transportNarrativeIssues(selection:AIPlanSelection,slots:SourceSlot[],lines:PlannerLine[]):SelectionIssue[] {
  const intercity=slots.filter(slot=>slot.mode==='intercity').flatMap(slot=>{
    const offer=lines.find(line=>line.sourceSlot===slot.id)?.offer,mode=offer?sourcedTransportMode(offer):null;
    return offer&&mode?[{slot,offer,mode}]:[];
  });
  if(!intercity.length)return [];
  const issues:SelectionIssue[]=[],seen=new Set<string>();
  const prose:{text:string;date?:string}[]=[{text:typeof selection.reply==='string'?selection.reply:''},{text:typeof selection.rationale==='string'?selection.rationale:''},...selection.days.flatMap(day=>day&&typeof day.description==='string'?[{text:day.description,date:day.date}]:[])];
  for(const entry of prose)for(const clause of entry.text.split(/[.!?;\n]/)){
    // A separately proposed alternative or local excursion does not assert the
    // transport mode of the selected intercity component.
    const matches=[...clause.matchAll(/\b(bus|coach|train|rail|metro|subway|ferry|taxi|car|plane|flight)\s+(?:ride|journey|trip|transfer|crossing|connection|from|to|between)\b|\b(?:by|aboard|on|board(?:ing)?|catch(?:ing)?|tak(?:e|ing))\s+(?:(?:a|an|the|your|our|selected|smooth|comfortable|scenic|direct|overnight)\s+){0,3}(bus|coach|train|rail|metro|subway|ferry|taxi|car|plane|flight)\b/gi)];
    if(!matches.length)continue;
    // Bind each claim to its own transport phrase. A paragraph can correctly
    // describe an airport train AND a different intercity bus; neither lends
    // its mode to the other merely because both city names appear elsewhere.
    const boundaries=[...clause.matchAll(/,|\b(?:and|while|then)\b(?=\s+(?:(?:the|your|our|a|an)\s+)?(?:rail|train|bus|coach|metro|subway|shuttle|ferry|taxi|car|plane|flight|airport)\b)/gi)];
    for(const match of matches){
      const position=match.index!,before=boundaries.filter(b=>b.index!<position).at(-1),after=boundaries.find(b=>b.index!>position);
      const context=clause.slice(before?before.index!+before[0].length:0,after?.index??clause.length);
      if(/\b(?:optional|alternative|instead|consider)\b/i.test(context))continue;
      const claimed=modeOf(match[1]??match[2]);
      for(const leg of intercity){
        const routeNamed=normalize(context).includes(normalize(leg.slot.origin))&&normalize(context).includes(normalize(leg.slot.destination));
        const legDay=entry.date===leg.slot.startDate;
        if(!routeNamed&&/\b(?:day trip|excursion|local|sightseeing|airport|metro|subway)\b/i.test(context))continue;
        const legReference=/\b(?:intercity|onward|between\s+(?:(?:the|these|two|both)\s+)*cities|selected\s+(?:connection|transfer|journey))\b/i.test(context);
        const destination=normalize(leg.slot.destination);
        const destinationNamed=normalize(context).includes('to '+destination)||normalize(context).includes('into '+destination)||normalize(context).includes('towards '+destination);
        const uniqueDestination=destinationNamed&&intercity.filter(other=>normalize(other.slot.destination)===destination).length===1;
        if(!routeNamed&&!legDay&&!uniqueDestination&&!(intercity.length===1&&legReference))continue;
        // Outbound/return flight prose is not an unstated intercity claim.
        if(claimed==='flight'&&!routeNamed&&!legDay)continue;
        const key=leg.slot.id+':'+claimed;
        if(claimed!==leg.mode&&!seen.has(key)){
          seen.add(key);issues.push({code:'transport_mode_mismatch',message:`The selected ${leg.slot.origin} to ${leg.slot.destination} product is ${leg.mode} transport, not ${claimed}. Describe the selected source mode without changing the chosen offer.`,kind:'transfer',offerId:leg.offer.id});
        }
      }
    }
  }
  return issues;
}

export function validateAIPlanSelection(x:AISelectionInput):AISelectionResult {
  const issues:SelectionIssue[]=[];const {brief:b,selection:s}=x;
  const issue=(code:string,message:string,kind?:PlannerKind,offerId?:string)=>issues.push({code,message,...kind?{kind}:{},...offerId?{offerId}:{}});
  if(!s||typeof s!=='object'||!s.offerIds||typeof s.offerIds!=='object'||Array.isArray(s.offerIds)||!Array.isArray(s.days))return {ok:false,issues:[{code:'selection_shape',message:'Return offerIds and a model-written days array.'}]};
  if(!validDate(b.startDate)||!validDate(b.endDate)||b.endDate<=b.startDate||(Date.parse(b.endDate)-Date.parse(b.startDate))/86400000>365||!b.destination?.trim()||!Number.isInteger(b.adults)||!b.adults||b.adults<1)return {ok:false,issues:[{code:'brief_incomplete',message:'Dates, destination and adult party information are needed before assembling a priced itinerary.'}]};
  const wanted=[...new Set(b.categories?.length?b.categories:KINDS)];
  const candidates=sourceCandidateSlots(b);
  const pool=new Map<string,PlannerOffer>();
  for(const o of x.offers){if(pool.has(o.id)){if(JSON.stringify(pool.get(o.id))!==JSON.stringify(o))issue('ambiguous_offer_id','The source pool contains conflicting data for one ID.',o.kind,o.id);}else pool.set(o.id,o);}
  const slots=candidates.filter(slot=>!slot.requiresFlightSlot||Boolean(pool.get(s.offerIds[slot.requiresFlightSlot]??'')&&sourcedTransportMode(pool.get(s.offerIds[slot.requiresFlightSlot]??'')!)==='flight'));
  const bySlot=new Map(candidates.map(slot=>[slot.id,slot]));
  const wantedKeys=slots.length?slots.map(slot=>slot.id):wanted;
  for(const key of wantedKeys.filter(key=>!bySlot.get(key)?.requiresFlightSlot))if(!Object.prototype.hasOwnProperty.call(s.offerIds,key))issue('component_missing',`Choose a sourced ${key} ID, or explicitly return null and explain that this component is still unpriced.`,bySlot.get(key)?.kind??key as PlannerKind);
  const lines:PlannerLine[]=[];const selectedIds=new Set<string>();
  for(const [key,id] of Object.entries(s.offerIds)){
    if(!wantedKeys.includes(key)){if(bySlot.get(key)?.requiresFlightSlot&&id===null)continue;issue('unexpected_component','Only components requested in this brief belong in the selected trip.');continue;}
    const slot=bySlot.get(key),kind=slot?.kind??key as PlannerKind;
    const makeLine=(offer:PlannerOffer|null)=>{
      const line=plannerLine(slot?slotBrief(b,slot):b,kind,offer);
      return slot?{...line,label:slot.label,sourceSlot:slot.id}:line;
    };
    if(id===null){lines.push(makeLine(null));continue;}
    if(typeof id!=='string'||!pool.has(id)){issue('unknown_offer_id','Choose only an actual offer ID supplied by the source tools.',kind,typeof id==='string'?id:undefined);continue;}
    const offer=pool.get(id)!;
    if(offer.kind!==kind||offer.sourceSlot!==slot?.id){issue('offer_category_mismatch','The selected source product belongs to another component.',kind,id);continue;}
    const invalid=evidenceIssue(offer);if(invalid){issue('offer_evidence_invalid',invalid,kind,id);continue;}
    if(offer.startsAt&&validDate(offer.startsAt.slice(0,10))&&(offer.startsAt.slice(0,10)<b.startDate||offer.startsAt.slice(0,10)>b.endDate)){issue('offer_outside_dates','The source-listed product date is outside the trip.',kind,id);continue;}
    const sourceDate=offer.startsAt?.slice(0,10);
    if(slot&&sourceDate&&validDate(sourceDate)&&(sourceDate<slot.startDate||
      (slot.mode==='experience'?sourceDate>=slot.endDate:sourceDate>slot.startDate))){
      issue('offer_outside_slot_dates','The source-listed date conflicts with the planned component dates.',kind,id);continue;
    }
    selectedIds.add(id);lines.push(makeLine(structuredClone(offer)));
  }
  for(const slot of slots.filter(slot=>slot.requiresFlightSlot&&!Object.prototype.hasOwnProperty.call(s.offerIds,slot.id)))lines.push({...plannerLine(slotBrief(b,slot),slot.kind,null),label:slot.label,sourceSlot:slot.id});
  issues.push(...transportNarrativeIssues(s,slots,lines));
  const protectedOffers=protectedProducts(x);
  if(x.protectedOfferIds?.some(id=>!x.previousPlan?.lines.some(l=>l.offer?.id===id)))issue('unknown_protected_id','A protected ID must identify a previous selected product.');
  for(const previous of protectedOffers){
    const line=lines.find(l=>l.kind===previous.kind&&l.sourceSlot===previous.sourceSlot);
    if(!line?.offer||!sameProduct(previous,line.offer))issue('protected_product_changed',`Keep ${previous.title}. If its fresh price is unavailable, recheck that exact product or tell the traveler before replacing it.`,previous.kind,previous.id);
    else line.locked=true;
  }
  const days:PlannerDay[]=[];const seenDates=new Set<string>(),activityDays=new Map<string,string>();
  if(s.days.length>366)issue('too_many_days','The plan has more days than this trip can contain.');
  for(const d of s.days.slice(0,367)){
    if(!d||!validDate(d.date)||d.date<b.startDate||d.date>b.endDate){issue('day_outside_dates','Every itinerary day must use an actual date within the trip.');continue;}
    if(seenDates.has(d.date)){issue('duplicate_day','Combine suggestions for the same date into one itinerary day.');continue;}seenDates.add(d.date);
    if(typeof d.description!=='string'||!d.description.trim()||d.description.length>1800){issue('day_description_invalid','Write a concise, useful description for each proposed travel day.');continue;}
    if(d.offerIds!==undefined&&(!Array.isArray(d.offerIds)||d.offerIds.some(id=>typeof id!=='string'||!selectedIds.has(id))))issue('day_offer_not_selected','A scheduled product must reference one of the selected actual offer IDs.');
    if(Array.isArray(d.offerIds)&&new Set(d.offerIds).size!==d.offerIds.length)issue('day_offer_duplicate','Each selected product can appear only once within a travel day.');
    for(const id of Array.isArray(d.offerIds)?d.offerIds:[]){const offer=pool.get(id);if(offer?.kind==='activity'){if(activityDays.has(id))issue('activity_day_duplicate','One selected paid activity ticket cannot be scheduled on multiple days.',offer.kind,id);else activityDays.set(id,d.date);const slot=slots.find(slot=>slot.id===offer.sourceSlot);if(slot&&(d.date<slot.startDate||d.date>=slot.endDate))issue('activity_day_outside_slot','Schedule this activity inside its destination stay dates.',offer.kind,id);}if(offer?.startsAt&&validDate(offer.startsAt.slice(0,10))&&offer.startsAt.slice(0,10)!==d.date)issue('day_source_date_mismatch','The proposed day conflicts with the product date published by its source.',offer.kind,id);}
    if(/\b(?:we|i) (?:have |already )?(?:booked|reserved|confirmed)\b|\b(?:booking|reservation|seat|room|tour|flight)(?: has been| is| are) (?:confirmed|booked|reserved|guaranteed)\b/i.test(d.description))issue('reservation_claim_unsupported','No reservation tool has confirmed this proposed itinerary.');
    const movementDay=slots.some(slot=>slot.startDate===d.date||slot.mode==='room'&&slot.endDate===d.date);
    if(slots.length&&!movementDay&&/\bcheck[ -]?(?:in|out)\b|\b(?:fly|flight|return|head|travel)\s+(?:back\s+)?home\b|\bswitch\s+hotels?\b/i.test(d.description))issue('leisure_day_calendar_conflict','This date has no scheduled hotel change or return journey. Keep the existing bases and check-in/out dates; propose local leisure or an explicitly returning day trip instead.');
    days.push({date:d.date,description:clean(d.description)});
  }
  if(!days.length)issue('itinerary_missing','Write the proposed itinerary; do not rely on a server template.');
  const missingDates:string[]=[];
  for(let ms=Date.parse(b.startDate+'T12:00:00Z'),end=Date.parse(b.endDate+'T12:00:00Z');ms<=end;ms+=86400000){const date=new Date(ms).toISOString().slice(0,10);if(!seenDates.has(date))missingDates.push(date);}
  if(missingDates.length)issue('missing_calendar_days',`Write a suggested day for every calendar date of this trip. Missing: ${missingDates.slice(0,8).join(', ')}${missingDates.length>8?'…':''}. Do not fill dates outside the trip.`);
  const coherenceNotes=coherenceNotesFor(b,lines);
  const subtotal=lines.reduce((total,l)=>total+(l.total===null?0:cents(l.total)),0)/100;
  const complete=lines.length===wantedKeys.length&&lines.every(l=>l.total!==null);
  const budget=typeof b.budget==='number'&&Number.isFinite(b.budget)&&b.budget>=0?b.budget:null,currency=(b.currency??'').toUpperCase();
  if(!complete&&[s.reply,s.rationale].some(copy=>typeof copy==='string'&&unsupportedBudgetFit(copy)))issue('partial_budget_claim','The trip has unpriced required connections/components. Describe only a partial sourced subtotal and name the missing components; do not claim the full trip fits its budget.');
  if([s.reply,s.rationale,...s.days.map(day=>day?.description),s.optionalUpgrade?.reason].some(copy=>typeof copy==='string'&&contradictsToolBudgetComparison(copy,complete?subtotal:null,budget))){
    const fact=complete&&budget!==null?`The sourced trip estimate is ${currency} ${subtotal.toFixed(2)}, ${cents(subtotal)<cents(budget)?'below':cents(subtotal)>cents(budget)?'above':'equal to'} the ${currency} ${budget.toFixed(2)} cap.`:'The complete trip total or traveler cap is unknown; no numeric full-trip comparison is supported.';
    issue('budget_comparison_mismatch',fact+' Correct the comparison between {{trip_total}} and {{budget}} using these tool facts; preserve the chosen source products and do not invent prices.');
  }
  const remaining=complete&&budget!==null?(cents(budget)-cents(subtotal))/100:null;
  if(budget!==null&&subtotal>budget&&!x.allowOverBudget)issue('budget_exceeded',`The selected components total ${currency} ${subtotal.toFixed(2)}, exceeding the ${currency} ${budget.toFixed(2)} budget by ${((cents(subtotal)-cents(budget))/100).toFixed(2)}. Choose alternatives, request another search, or explain that no supported plan fits; do not claim this fits.`);
  const tripKey=JSON.stringify([b.origin,b.destination,b.startDate,b.endDate,b.adults,b.children??0,b.rooms??null,b.currency,b.stops??null,b.roomOccupancies??null]);
  const plan:AISelectedPlan={tripKey,budget,currency,lines,days:(slots.length?datedSchedule(days,s.days,slots,lines):days).sort((a,c)=>a.date.localeCompare(c.date)),subtotal,complete,remaining,withinBudget:remaining===null?null:remaining>=0,changes:[...coherenceNotes],optionalUpgrade:null,reply:[typeof s.reply==='string'?s.reply.trim():'',...coherenceNotes].filter(Boolean).join(' '),decisionSource:'ai',selectionRationale:typeof s.rationale==='string'?clean(s.rationale):'',selectedOfferIds:structuredClone(s.offerIds)};
  plan.optionalUpgrade=upgradeFor(x,plan,pool,issues);
  return issues.length?{ok:false,issues}:{ok:true,plan};
}

/** Bind explicit tool-placeholder comparisons to arithmetic, without rewriting
 * conversational prose or interpreting unrelated budget/style discussion. */
function contradictsToolBudgetComparison(copy:string,total:number|null,budget:number|null):boolean {
 const values={trip_total:total===null?null:cents(total),budget:budget===null?null:cents(budget)};
 const references=[...copy.matchAll(/\{\{(trip_total|budget)\}\}/g)];
 for(let index=0;index<references.length-1;index++){
  const left=references[index],right=references[index+1];if(left[1]===right[1])continue;
  const between=copy.slice(left.index!+left[0].length,right.index);
  if(between.length>180||/[.!?;\n{}]/.test(between))continue;
  const before=copy.slice(0,left.index).split(/[.!?;\n]/).at(-1)??'';
  const ending=copy.slice(right.index!+right[0].length).match(/[.!?;\n]/)?.[0];
  if(ending==='?'||/\b(?:if|whether|unless)\b[^.!?;\n]{0,60}$/i.test(before)||/\b(?:might|may|could)\b/i.test(between))continue;
  for(const match of between.matchAll(/\b(?:no more than|at most|at or below|no less than|at least|at or above|fits?(?:\s+(?:comfortably|well))?(?:\s+within)?|within|above|over|exceeds?|higher than|more than|greater than|below|under|less than|lower than|equal to|equals?|the same as)\b/gi)){
   const a=values[left[1] as keyof typeof values],b=values[right[1] as keyof typeof values];if(a===null||b===null)return true;
   const relation=match[0].toLowerCase();let trueRelation:boolean;
   if(/^(?:no more|at most|at or below|fit|within)/.test(relation))trueRelation=a<=b;
   else if(/^(?:no less|at least|at or above)/.test(relation))trueRelation=a>=b;
   else if(/^(?:above|over|exceed|higher|more|greater)/.test(relation))trueRelation=a>b;
   else if(/^(?:below|under|less|lower)/.test(relation))trueRelation=a<b;
   else trueRelation=a===b;
   const prefix=between.slice(0,match.index).trim();
   if(/\b(?:not|never|isn['’]t|aren['’]t|doesn['’]t|cannot|can['’]t)(?:\s+(?:necessarily|actually|currently|really))*$/i.test(prefix))trueRelation=!trueRelation;
   if(!trueRelation)return true;
  }
 }
 return false;
}

export function unsupportedBudgetFit(copy:string):boolean {
 // A coordinated noun list is still one research goal. Split a new subject
 // only when it introduces a predicate, not merely "and the food tour".
 return copy.split(/[.!?;\n]|(?:,\s+|,?\s+\b(?:but|and)\b\s+)(?=(?:we|I)\b|(?:the|this|our|your)\b[^,;.!?]{0,100}\b(?:fits?|is|are|comes?|falls?|stays?|remains?|(?:will|should|would|can)\s+be)\b)/i).some(sentence=>{
  const budgetClaim=/\b(?:fits?|within|under|affordable)\b[^.!?]*\bbudget\b|\bbudget\b[^.!?]*\b(?:fits?|sufficient|enough)\b/i.test(sentence);
  if(!budgetClaim||/\b(?:not|cannot|can't|can’t|unknown|unconfirmed|whether|if|until)\b/i.test(sentence))return false;
  // Search constraints describe what to find, not evidence that a current plan fits.
  // An affirmative result in that same clause still needs the usual proof.
  const criteria=sentence.replace(/^\s*(?:got it|understood|okay|ok)[,\s—–:-]+/i,'');
  const researching=/^\s*(?:(?:I|we)(?:[’']m|[’']re| am| are)\s+)?(?:researching|checking|building|exploring|planning|searching(?: for)?|looking for)\b|^\s*(?:I[’']ll|I will|we[’']ll|we will|we need to|I need to|let[’']s)\s+(?:look for|search for|find|seek|compare|research|check|build|explore|plan)\b/i.test(criteria);
  const resultClaim=/\b(?:plan|itinerary|selection|total|trip|hotel|flights?|options?|rooms?|packages?|fares?|stay|transfers?|activities|tour)\b\s+(?:(?:already|currently|still)\s+)?(?:fits?|is|are|comes?|falls?|stays?|remains?|(?:will|should|would|can)\s+be)\b[^,;]*\b(?:budget|within|under|affordable)\b|\bbudget\b[^,;]*\b(?:is|seems?)\s+(?:sufficient|enough)\b/i.test(criteria);
  return !researching||resultClaim;
 });
}

function coherenceNotesFor(b:PlannerBrief,lines:PlannerLine[]):string[]{
 const coherenceNotes:string[]=[];
 const slots=sourceSlots(b);
  for(const slot of slots.filter(slot=>slot.mode==='intercity')){
    const selected=lines.find(line=>line.sourceSlot===slot.id)?.offer;
    if(!selected||sourcedTransportMode(selected)!=='flight')continue;
    for(const [suffix,label] of [['to_airport',`${slot.origin} hotel → airport for intercity flight`],['from_airport',`${slot.destination} airport → hotel after intercity flight`]]){
      if(!lines.some(line=>line.sourceSlot===`${slot.id}_${suffix}`))lines.push({sourceSlot:`${slot.id}_${suffix}`,kind:'transfer',label,offer:null,total:null,calculation:'Airport access for the selected intercity flight has not been sourced or priced.',locked:false});
    }
    if(lines.some(line=>[`${slot.id}_to_airport`,`${slot.id}_from_airport`].includes(line.sourceSlot??'')&&line.total===null))coherenceNotes.push(`Airport access in ${slot.origin} and ${slot.destination} for the intercity flight still needs sourcing; the displayed amount is a partial subtotal.`);
  }
  for(const stop of b.stops??[]){
    const roomLines=slots.filter(slot=>slot.mode==='room'&&slot.destination===stop.city&&slot.startDate===stop.checkIn).flatMap(slot=>lines.filter(line=>line.sourceSlot===slot.id&&line.offer));
    if(roomLines.length>1&&new Set(roomLines.map(line=>line.offer!.semanticProof?.productUrl??line.offer!.url)).size>1)coherenceNotes.push(`Room options in ${stop.city} use separate listings. Staying together at one property is not verified.`);
  }
 return coherenceNotes;
}
/** Read-only projection also repairs completeness metadata of older saved plans. */
export function projectPlanCoherence(brief:PlannerBrief,original:TripPlan):TripPlan {
 const lines=structuredClone(original.lines),notes=coherenceNotesFor(brief,lines);
 if(!notes.length)return original;
 const complete=original.complete&&lines.every(line=>line.total!==null);
 const changes=[...new Set([...original.changes,...notes])];
 return {...original,lines,complete,remaining:complete?original.remaining:null,withinBudget:complete?original.withinBudget:null,optionalUpgrade:complete?original.optionalUpgrade:null,changes,reply:[complete?original.reply:original.reply.split(/(?<=[.!?])\s+/).filter(sentence=>!unsupportedBudgetFit(sentence)).join(' '),...notes.filter(note=>!original.reply.includes(note))].filter(Boolean).join(' ')};
}

/** The agent receives trusted prices and already-calculated component totals.
 * It chooses among these; order is source order and is not a hidden ranking. */
export function aiOfferCatalog(brief:PlannerBrief,offers:readonly PlannerOffer[]){
  const slots=sourceCandidateSlots(brief),scoped=(offer:PlannerOffer)=>{const slot=slots.find(slot=>slot.id===offer.sourceSlot);return slot?slotBrief(brief,slot):brief;};
  return offers.filter(o=>!evidenceIssue(o)).map(o=>({
    ...structuredClone(o),componentTotal:plannerLine(scoped(o),o.kind,o).total,
    calculation:plannerLine(scoped(o),o.kind,o).calculation,
  }));
}

/** An explicit AI decision can retain its existing plan for a budget-only edit.
 * Tools revalidate every selection and recompute totals; they never choose products. */
/** A newly worded protected request may reuse a product already selected and explicitly kept.
 * This proves existing coverage, not that two traveler phrases are aliases. */
export function retainedProtectedLabelCorrection(previousBrief:PlannerBrief,brief:PlannerBrief,prior:TripPlan|null,keepOfferIds:readonly string[]):boolean {
 if(!prior?.complete||previousBrief.budget===brief.budget)return false;
 if(JSON.stringify({...previousBrief,budget:null,pinnedInterests:null})!==JSON.stringify({...brief,budget:null,pinnedInterests:null}))return false;
 const before=previousBrief.pinnedInterests??[],after=brief.pinnedInterests??[];
 if(!before.length||before.length!==after.length||JSON.stringify(before)===JSON.stringify(after))return false;
 const selected=prior.lines.flatMap(line=>line.offer?[line.offer]:[]),ids=[...new Set(selected.map(o=>o.id))];
 if(!ids.length||new Set(keepOfferIds).size!==ids.length||ids.some(id=>!keepOfferIds.includes(id)))return false;
 const activities=selected.filter(o=>o.kind==='activity');
 const titleMatches=(o:PlannerOffer,t:string)=>{
  const label=normalize(t),words=label.split(' ').filter(w=>w&&!['the','our','keep','same','please','must','include','a','an','of','in','at','to','for','with','and'].includes(w));
  return !/(?:^|\s)(?:no|not|without|exclude|excluding|avoid|never)(?:\s|$)/.test(label)&&words.length>0&&words.every(w=>normalize(o.title).split(' ').includes(w));
 };
 const removed=before.filter(t=>!after.some(a=>normalize(a)===normalize(t)));
 const added=after.filter(t=>!before.some(a=>normalize(a)===normalize(t)));
 if(!removed.length||removed.length!==added.length)return false;
 const used=new Set<string>();
 for(const oldLabel of removed){
  // Already identified products cannot be relabelled into a different protected wish.
  if(activities.some(o=>titleMatches(o,oldLabel)))return false;
  const candidates=added.filter(label=>!used.has(label)&&activities.filter(o=>titleMatches(o,label)).length===1);
  if(candidates.length!==1)return false;
  used.add(candidates[0]);
 }
 return used.size===added.length;
}

export function retainAISelectedPlan(input:{previousBrief:PlannerBrief;brief:PlannerBrief;previousPlan:TripPlan|null;offers:readonly PlannerOffer[];keepOfferIds:readonly string[];reply:string;reason:string;pricesReadAt:number|null;now:number;priceLifetime:number}):AISelectedPlan|null {
 const {previousBrief,brief,previousPlan:prior}=input;
 if(!prior||!('selectedOfferIds' in prior)||brief.budget===previousBrief.budget||brief.budget===null||input.pricesReadAt===null||input.now-input.pricesReadAt>input.priceLifetime)return null;
 if(JSON.stringify({...previousBrief,budget:null})!==JSON.stringify({...brief,budget:null})&&!retainedProtectedLabelCorrection(previousBrief,brief,prior,input.keepOfferIds))return null;
 const ids=prior.lines.flatMap(line=>line.offer?[line.offer.id]:[]);
 if(!ids.length||new Set(input.keepOfferIds).size!==ids.length||ids.some(id=>!input.keepOfferIds.includes(id)))return null;
 if(prior.lines.some(line=>line.offer&&!input.offers.some(offer=>offer.id===line.offer!.id&&Number.isFinite(Date.parse(offer.observedAt))&&input.now-Date.parse(offer.observedAt)<=input.priceLifetime)))return null;
 const checked=validateAIPlanSelection({brief,offers:input.offers,previousPlan:prior,protectedOfferIds:input.keepOfferIds,selection:{offerIds:(prior as AISelectedPlan).selectedOfferIds,days:prior.days,reply:input.reply,rationale:input.reason,optionalUpgrade:null}});
 if(!checked.ok||checked.plan.subtotal>brief.budget)return null;
 // The existing AI schedule was already calendar-checked. Do not append its
 // flight/check-in annotations twice when retaining it.
 checked.plan.days=structuredClone(prior.days);
 return checked.plan;
}
