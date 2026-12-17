import type { PlannerBrief, PlannerKind, PlannerOffer } from './trip-planner-types';

const ORDER: PlannerKind[] = ['flight','stay','transfer','activity'];
const LABEL: Record<PlannerKind,string> = {flight:'Round-trip flight',stay:'Stay',transfer:'Airport transport (both ways)',activity:'Activity'};
const CENTS = (n:number) => Math.round(n * 100);
const clean = (s:string) => s.replace(/[\u0000-\u001f]/g,' ').trim();
const words = (s:string) => clean(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
function money(n:number,c:string) { try { return new Intl.NumberFormat('en-IE',{style:'currency',currency:c,maximumFractionDigits:2}).format(n); } catch { return `${n.toFixed(2)} ${c}`; } }
function safeUrl(url:string) { try { const u=new URL(url);return (u.protocol==='https:'||u.protocol==='http:') && !u.username && !u.password && u.hostname.includes('.') && !/^(?:\d+\.){3}\d+$|\.(?:invalid|internal|localhost|local)$/i.test(u.hostname); } catch { return false; } }
const dateMs = (date:string|null) => { if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN; const ms=Date.parse(date+'T12:00:00Z');return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===date?ms:NaN; };
const dateAfter=(start:number,days:number) => new Date(start+days*86400000).toISOString().slice(0,10);
function nights(b:PlannerBrief) { return (dateMs(b.endDate)-dateMs(b.startDate))/86400000; }
function party(b:PlannerBrief) { return b.adults && Number.isInteger(b.adults)&&b.adults>0&&Number.isInteger(b.children??0)&&(b.children??0)>=0 ? b.adults+(b.children??0) : 0; }
const sameTripKey = (b:PlannerBrief) => JSON.stringify([b.origin,b.destination,b.startDate,b.endDate,b.adults,b.children??0,b.rooms??null,b.currency]);
export interface PlannerLine { sourceSlot?:string; kind:PlannerKind; label:string; offer:PlannerOffer|null; total:number|null; calculation:string; locked:boolean; }
export interface PlannerDay { date:string; description:string; }
export interface UpgradeSuggestion { title:string; url:string; premium:number; estimatedNewTotal:number; benefit:string; text:string; }
export interface TripPlan { tripKey:string; budget:number|null; currency:string; lines:PlannerLine[]; days:PlannerDay[]; subtotal:number; complete:boolean; remaining:number|null; withinBudget:boolean|null; changes:string[]; optionalUpgrade:UpgradeSuggestion|null; reply:string; }

/** Calculate a planning estimate only from a public unit price with an understood basis. */
export function plannerLine(b:PlannerBrief,k:PlannerKind,offer:PlannerOffer|null,locked=false):PlannerLine {
  const currency=(b.currency??'').toUpperCase(); const p=party(b); const n=nights(b);
  const out:PlannerLine={kind:k,label:LABEL[k],offer,total:null,calculation:'No sourced price for this component.',locked};
  if (!offer) return out;
  if (offer.currency?.toUpperCase()!==currency || !currency) { out.calculation=offer.amount===null?'Price not published.':`Not included: price in ${offer.currency??'an unknown currency'}, trip currency ${currency||'unspecified'}.`;return out; }
  if (offer.amount===null || !Number.isFinite(offer.amount)||offer.amount<0) {out.calculation='Price not published.';return out;}
  const price=money(offer.amount,currency); let units=0,detail='';
  if (offer.basis==='party_total') { units=1;detail=`${price} for the whole requested component`; }
  else if (k==='flight'&&offer.basis==='roundtrip_per_person'&&p) {units=p;detail=`${price} return fare × ${p} traveler${p===1?'':'s'}`;}
  else if (k==='flight'&&offer.basis==='oneway_per_person'&&offer.sourceSlot&&p) {units=p;detail=`${price} one way × ${p} travelers`;}
  else if (k==='flight'&&offer.basis==='oneway_per_person') { out.calculation=`${price} one way per traveler; the return fare is unknown.`;return out; }
  else if (k==='stay'&&offer.basis==='per_room_night'&&n>0&&n<=365&&p>0) {
    const rooms=b.rooms??(p<=2?1:0); if (rooms<=0||!Number.isInteger(rooms)) {out.calculation='Room count needed before multiplying the nightly rate.';return out;}
    units=n*rooms;detail=`${price} × ${n} night${n===1?'':'s'} × ${rooms} room${rooms===1?'':'s'}${b.rooms==null?' (assuming one shared room)':''}`;
  }
  else if (k==='stay'&&offer.basis==='per_person_night'&&n>0&&n<=365&&p>0) {units=n*p;detail=`${price} × ${n} nights × ${p} travelers`; }
  else if (k==='activity'&&offer.basis==='per_person'&&p) {units=p;detail=`${price} × ${p} traveler${p===1?'':'s'}`;}
  else if (k==='transfer'&&offer.basis==='transfer_oneway_per_person'&&p) {units=(offer.sourceSlot?1:2)*p;detail=`${price} × ${p} traveler${p===1?'':'s'}${offer.sourceSlot?'':' × 2 airport legs'}`;}
  else if (k==='transfer'&&offer.basis==='transfer_oneway_party') {units=offer.sourceSlot?1:2;detail=`${price} for the party${offer.sourceSlot?'':' × 2 airport legs'}`;}
  if (!units) {out.calculation=`${price} observed; no comparable whole-component basis.`;return out;}
  const cents=CENTS(offer.amount)*units;if(!Number.isSafeInteger(cents))return out;
  out.total=cents/100;out.calculation=detail;return out;
}
function matches(offer:PlannerOffer,interest:string) {
  const hay=words([offer.title,...(offer.tags??[])].join(' '));const parts=words(interest).split(/\s+/).filter(s=>s.length>1&&!['the','keep','an','and','my','tour','guided','activity'].includes(s));
  if(!parts.length)return false;
  const culinary=/\b(food|culinary|gastronom\w*|tasting|foodie)\b/.test(words(interest));
  return parts.every(s=>hay.split(' ').some(v=>v===s)) || (culinary && /\b(food|culinary|gastronom\w*|tasting|foodie)\b/.test(hay));
}
const lexBetter=(a:number[],b:number[])=>{for(let i=0;i<a.length;i++){if(a[i]!==b[i])return a[i]<b[i];}return false;};
function chronologicalDays(b:PlannerBrief,lines:PlannerLine[]):PlannerDay[] {
  const n=nights(b);if(!Number.isInteger(n)||n<1||n>365)return [];
  const day0=dateMs(b.startDate),out:PlannerDay[]=[];const kinds=new Set(lines.map(l=>l.kind));
  const activity=lines.find(l=>l.kind==='activity');const stay=lines.find(l=>l.kind==='stay');
  const isDatedActivity=activity?.offer?.startsAt?.slice(0,10);const activityDay=isDatedActivity && dateMs(isDatedActivity)>=day0&&dateMs(isDatedActivity)<=dateMs(b.endDate)?isDatedActivity:dateAfter(day0,n>=2?1:0);
  for(let offset=0;offset<=n;offset++) {
    const date=dateAfter(day0,offset);
    const steps:string[]=[];
    if(date===b.startDate){ if(kinds.has('flight'))steps.push(`fly ${b.origin??'out'} → ${b.destination??'destination'}`); if(kinds.has('transfer'))steps.push('transfer after landing');if(kinds.has('stay'))steps.push('check in'+(stay?.offer?' at '+clean(stay.offer.title):''));}
    if(activity&&date===activityDay)steps.push((activity.offer?clean(activity.offer.title):(b.pinnedInterests[0]??b.interests[0]??'requested activity'))+(isDatedActivity===date?' (source-listed date)':' (proposed; confirm its start time)'));
    if(date===b.endDate){if(kinds.has('stay'))steps.push('check out');if(kinds.has('transfer'))steps.push('transfer to the airport before departure');if(kinds.has('flight'))steps.push(`return to ${b.origin??'origin'}`);}
    if(!steps.length)steps.push('Flexible day for exploring at your own pace or resting; no paid activity included');
    out.push({date,description:steps.join(' → ')});
  }
  return out;
}
function cabinSuggestion(b:PlannerBrief,plan:TripPlan,all:PlannerOffer[]):UpgradeSuggestion|null {
  if(b.noExtras||!plan.complete||plan.withinBudget!==true||b.budget===null)return null;
  const base=plan.lines.find(l=>l.kind==='flight');const econ=base?.offer;const f=econ?.fare;
  if(!econ||!f||!base||base.total===null||f.cabin!=='economy'||!econ.matched||econ.fromPrice||!f.feesIncluded||!f.conditionsKey?.trim()||!f.itineraryKey?.trim()||!(f.travelers===party(b)&&words(f.origin)===words(b.origin??'')&&words(f.destination)===words(b.destination??'')&&f.outboundDate===b.startDate&&f.returnDate===b.endDate))return null;
  const compared:UpgradeSuggestion[]=[];
  for(const o of all){const g=o.fare;if(!g||o.kind!=='flight'||g.cabin!=='business'||!g.benefit?.trim()||!o.matched||o.fromPrice||!g.feesIncluded||g.conditionsKey!==f.conditionsKey||g.itineraryKey!==f.itineraryKey||o.currency!==econ.currency||o.basis!==econ.basis||words(g.origin)!==words(f.origin)||words(g.destination)!==words(f.destination)||g.outboundDate!==f.outboundDate||g.returnDate!==f.returnDate||g.travelers!==f.travelers)continue;
    const upgraded=plannerLine(b,'flight',o);if(upgraded.total===null)continue;const cents=CENTS(upgraded.total)-CENTS(base.total);const total=(CENTS(plan.subtotal)+cents)/100;
    if(cents>CENTS(base.total*.12) || (plan.currency==='EUR'&&cents>CENTS(50*party(b))) || total>b.budget)continue;
    const benefit=clean(g.benefit);const premium=cents/100;
    compared.push({title:clean(o.title),url:o.url,premium,estimatedNewTotal:total,benefit,text:`Optional: ${clean(o.title)} is ${cents>0?money(premium,plan.currency)+' more for the party':cents<0?money(-premium,plan.currency)+' less for the party':'the same price'}; ${benefit}. The trip estimate would be ${money(total,plan.currency)}. I’ve kept economy in your plan.`});}
  return compared.sort((x,y)=>x.premium-y.premium||x.title.localeCompare(y.title))[0]??null;
}
/** Pure: build from the observed evidence, or reprice the same pool after a budget-only change. */
export function assembleTripPlan(brief:PlannerBrief, offers:readonly PlannerOffer[], previous?:TripPlan|null):TripPlan {
  const tripKey=sameTripKey(brief);const prior=previous?.tripKey===tripKey?previous:null;
  const budget=typeof brief.budget==='number'&&Number.isFinite(brief.budget)&&brief.budget>=0?brief.budget:null;
  const currency=(brief.currency??'').toUpperCase(); const protectedInterests=(brief.pinnedInterests??[]).filter(Boolean);
  const kinds=ORDER.filter(k=>!brief.categories?.length||brief.categories.includes(k)||(k==='activity'&&protectedInterests.length>0));
  // Never let a low price on an off-date activity or business-class fare silently replace the requested choice.
  const pool=offers.filter(o=>o && o.id?.trim() && o.title?.trim() && safeUrl(o.url) && Number.isFinite(Date.parse(o.observedAt)));
  const withinDates=(o:PlannerOffer)=>{if(!o.startsAt)return true;const d=o.startsAt.slice(0,10);return (!brief.startDate||d>=brief.startDate)&&(!brief.endDate||d<=brief.endDate);};
  const eligible:PlannerLine[][]=kinds.map(k=>{
    const prev=prior?.lines.find(l=>l.kind===k)?.offer;
    const locked=k==='activity'&&protectedInterests.length>0;
    let rows=pool.filter(o=>o.kind===k&&withinDates(o)&&(k!=='flight'||!(o.fare?.cabin==='business'||(o.tags??[]).some(t=>/^(?:business|business[ -]class)$/i.test(t.trim()))||/\bbusiness[ -]class\b/i.test(o.title))));
    if(k==='activity'){
      if(locked&&prev&&protectedInterests.some(term=>matches(prev,term))){
        // Same item, not a different tour with the same generic descriptor; current evidence wins when supplied.
        const sameProduct=rows.filter(o=>o.url===prev.url&&o.title===prev.title);
        const identical=rows.find(o=>o.id===prev.id)??(sameProduct.length===1?sameProduct[0]:undefined);
        // Keep the experience and its link, never the old price when this lookup didn't recover it.
        rows=identical?[identical]:[{...prev,amount:null,basis:'unknown',matched:false,fromPrice:false,
          note:'Kept from the previous itinerary. This lookup did not recover a price for that exact experience; the old amount is excluded.'}];
      }else{
        const interests=locked?protectedInterests:brief.interests;
        if(interests.length){const matching=rows.filter(o=>interests.some(term=>matches(o,term)));if(locked||matching.length)rows=matching;}
      }
    }
    // Keep a bounded diverse set of first-ranked and low-cost options for combination selection.
    const candidates=rows.map(o=>plannerLine(brief,k,o,locked));
    const cheapest=[...candidates].filter(l=>l.total!==null).sort((a,b)=>a.total!-b.total!).slice(0,3);
    const kept=new Map<string,PlannerLine>();for(const l of [...candidates.slice(0,5),...cheapest])kept.set(l.offer!.id,l);
    return kept.size?[...kept.values()]:[plannerLine(brief,k,null,locked)];
  });
  let best:PlannerLine[]=[];let bestScore:number[]|null=null;
  function visit(i:number,selection:PlannerLine[],ranks:number){
    if(i<eligible.length){eligible[i].forEach((l,j)=>visit(i+1,[...selection,l],ranks+j));return;}
    const sum=selection.reduce((v,l)=>v+(l.total===null?0:CENTS(l.total)),0);
    const over=budget===null?0:Math.max(0,sum-CENTS(budget));
    const changes=prior?selection.reduce((v,l)=>v+(prior.lines.find(p=>p.kind===l.kind)?.offer?.id!==l.offer?.id?1:0),0):0;
    const unpriced=selection.filter(l=>l.total===null).length;
    const indicative=selection.filter(l=>l.offer && (!l.offer.matched||l.offer.fromPrice)).length;
    const score=[unpriced,over,changes,indicative,ranks,sum];
    if(!bestScore||lexBetter(score,bestScore)){bestScore=score;best=selection;}
  }
  visit(0,[],0);
  const subtotal=best.reduce((sum,l)=>sum+(l.total===null?0:CENTS(l.total)),0)/100;
  const complete=best.length>0&&best.every(l=>l.total!==null);
  const remaining=complete&&budget!==null?(CENTS(budget)-CENTS(subtotal))/100:null;
  const changes:string[]=[];
  if(prior){
    if(budget!==null&&prior.budget!==null&&budget!==prior.budget){const reduction=budget<prior.budget;changes.push(`Budget ${reduction?'lowered':'raised'} by ${money(Math.abs(CENTS(budget)-CENTS(prior.budget))/100,currency)}: ${money(prior.budget,currency)} → ${money(budget,currency)}.`);}
    for(const l of best){const old=prior.lines.find(x=>x.kind===l.kind);if(!old)continue;if(l.locked&&old.offer?.id===l.offer?.id&&l.offer){changes.push(`Kept ${clean(l.offer.title)}.`);continue;}
      if(old.offer?.id!==l.offer?.id)changes.push(`${l.label}: ${old.offer?clean(old.offer.title):'unpriced'} → ${l.offer?clean(l.offer.title):'unpriced'}${old.total!==null&&l.total!==null&&l.total!==old.total?` (${money(Math.abs(CENTS(old.total)-CENTS(l.total))/100,currency)} ${old.total>l.total?'less':'more'})`:''}.`);
      else if(old.total!==l.total)changes.push(`${l.label}: price ${l.total===null?'no longer known':`updated to ${money(l.total,currency)}`}.`);
    }
    if(complete&&prior.complete&&prior.subtotal>subtotal)changes.push(`The estimated trip total drops by ${money((CENTS(prior.subtotal)-CENTS(subtotal))/100,currency)}.`);
    if(complete&&prior.complete&&prior.subtotal===subtotal&&budget!==prior.budget&&remaining!==null&&remaining>=0)changes.push('The existing choices already fit the revised cap; no swap is needed.');
  }
  const plan:TripPlan={tripKey,budget,currency,lines:best,days:chronologicalDays(brief,best),subtotal,complete,remaining,withinBudget:remaining===null?null:remaining>=0,changes,optionalUpgrade:null,reply:''};
  plan.optionalUpgrade=cabinSuggestion(brief,plan,pool);
  const budgetLabel=budget===null?'':` against your ${money(budget,currency)} budget`;
  const cost=complete?`The published-price estimate for the party is ${money(subtotal,currency)}${budgetLabel}${remaining===null?'.':remaining>=0?`, leaving ${money(remaining,currency)} on this estimate.`:`. That is ${money(-remaining,currency)} over the target; I can’t offer it as within budget.`}`:
    (best.some(l=>l.total!==null)?`The priced components total ${money(subtotal,currency)}${budgetLabel}. `:'No comparable published total yet. ')+`A full trip total is still unknown because ${best.filter(l=>l.total===null).map(l=>l.label.toLowerCase()).join(', ')||'component prices'} ${best.filter(l=>l.total===null).length===1?'is':'are'} unpriced.`;
  const protectedMissing=best.some(l=>l.kind==='activity'&&l.locked&&!l.offer)?`I’ve kept ${protectedInterests.join(' and ')} in the itinerary as an unpriced request; I haven’t substituted another activity.`:'';
  plan.reply=[`${prior?'I’ve revised':'Here’s'} your ${brief.destination??'travel'} plan for ${party(brief)||'your'} ${party(brief)===1?'traveler':'travelers'} (${brief.startDate??'start date pending'} to ${brief.endDate??'end date pending'}).`,...changes,cost,protectedMissing,
    best.map(l=>`${l.label}: ${l.offer?clean(l.offer.title):'still to source'}${l.total!==null?` — ${money(l.total,currency)} estimated`:''}.`).join('\n'),
    (plan.days.length<=14?plan.days:plan.days.filter((d,i)=>i===0||i===plan.days.length-1||!d.description.startsWith('Flexible day'))).map(d=>`${d.date}: ${d.description}.`).join('\n'),
    'These are planning estimates, not reservations. Check the linked pages for your dates, times, final taxes and availability.',plan.optionalUpgrade?.text].filter(Boolean).join('\n\n');
  return plan;
}
