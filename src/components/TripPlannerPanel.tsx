import type { PlannerView } from '@/lib/trip-planner-session';
const money=(n:number,c:string|null)=>new Intl.NumberFormat('en-IE',{style:'currency',currency:c||'EUR'}).format(n);
const day=(s:string)=>new Date(s+'T12:00:00Z').toLocaleDateString('en-GB',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric'});
export default function TripPlannerPanel({view}:{view:PlannerView}){
 const {brief:b,plan:p}=view;
 const route=[b.origin,b.destination].filter(Boolean).join(' → ');
 const dates=b.startDate&&b.endDate?`${day(b.startDate)} – ${day(b.endDate)}`:null;
 return <section className="bu-card trip-planner" aria-label="Your travel plan">
  <header><p className="bu-eyebrow">{p?'Your itinerary':'Your trip so far'}</p><h2 className="bu-h">{route||'Let’s plan your trip'}</h2>
   <div className="bu-badge-row">{dates&&<span className="bu-badge">{dates}</span>}{!!b.adults&&<span className="bu-badge">{b.adults} adult{b.adults===1?'':'s'}{b.children?`, ${b.children} child${b.children===1?'':'ren'}`:''}</span>}{b.budget!=null&&<span className="bu-badge">Budget {money(b.budget,b.currency)}</span>}</div></header>
  {view.preferenceReviewPending&&<p className="bu-note bu-note-info">Your itinerary is kept. Newly shared preferences have not yet been checked against these options.</p>}
  {view.ai&&<p className="bu-xs bu-muted">AI travel planner · {view.ai.decisionReason}</p>}
  {!!b.interests.length&&<p className="bu-sm">Interests: {b.interests.join(' · ')}</p>}
  {!p?.complete&&!!view.sourcedOptions?.length&&<><h3 className="bu-h">Supplier prices found</h3>
   <p className="bu-xs bu-muted">These are separate options while your itinerary is being prepared. Check final prices and availability with each supplier.</p>
   <ul className="bu-plan-parts">{view.sourcedOptions.map(line=><li key={line.offer!.id}><div><span className="bu-eyebrow">{line.label}</span><strong>{line.offer!.title}</strong><small>{line.calculation}{line.offer!.matched?'':' · Published estimate'}</small><a target="_blank" rel="noreferrer" href={line.offer!.url}>View public source ↗</a></div><b>{line.total===null?money(line.offer!.amount!,line.offer!.currency)+' per unit':money(line.total,b.currency)}</b></li>)}</ul></>}
  {p&&<><div className="bu-plan-cost"><strong>{p.lines.some(l=>l.total!==null)?`${p.complete?'Estimated trip total':'Priced components'}: ${money(p.subtotal,p.currency)}`:'No published prices yet'}</strong><span>{p.remaining!==null?(p.remaining>=0?`${money(p.remaining,p.currency)} below your budget`:`${money(-p.remaining,p.currency)} above your budget`):'Some components still need a price.'}</span></div>
   <ul className="bu-plan-parts">{p.lines.map(l=><li key={l.sourceSlot??l.kind}><div><span className="bu-eyebrow">{l.label}{l.locked?' · Keep':''}</span><strong>{l.offer?.title||'Still to source'}</strong>{l.offer&&<><small>{l.calculation}</small>{l.offer.note&&<details><summary className="bu-xs">Price details</summary><small>{l.offer.note}</small></details>}<a target="_blank" rel="noreferrer" href={l.offer.url}>View public source ↗</a>{l.offer.relatedUrls?.filter(u=>u!==l.offer!.url).map((url,i)=><a key={url} target="_blank" rel="noreferrer" href={url}>Related source {i+1} ↗</a>)}</>}</div><b>{l.total===null?'Not priced':money(l.total,p.currency)}</b></li>)}</ul>
   <h3 className="bu-h">Suggested schedule</h3><ol className="bu-plan-days">{p.days.map(d=><li key={d.date}><b>{day(d.date)}</b> {d.description}</li>)}</ol>
   {p.optionalUpgrade&&<p className="bu-note bu-note-info">{p.optionalUpgrade.text} {money(Math.abs(p.optionalUpgrade.premium),p.currency)} {p.optionalUpgrade.premium<0?'less':'more'} for the trip; revised estimate {money(p.optionalUpgrade.estimatedNewTotal,p.currency)}. <a href={p.optionalUpgrade.url} target="_blank" rel="noreferrer">Compare fare ↗</a></p>}
   {view.pricesReadAt&&Date.now()-view.pricesReadAt>20*60_000?<p className="bu-note">This is your saved estimate. Ask me to refresh prices before choosing a supplier.</p>:null}
   <p className="bu-xs bu-muted">Based on public prices{view.pricesReadAt?' checked '+new Date(view.pricesReadAt).toLocaleString():''}. Confirm dates, availability and the final price with each supplier before paying.</p>
  </>}
 </section>;
}
