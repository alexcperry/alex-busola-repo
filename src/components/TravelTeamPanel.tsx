import type {PlannerBrief,PlannerKind} from '@/lib/trip-planner-types';
import type {TravelTeamUpdate,SpecialistStatus} from '@/lib/travel-team-types';

const specialists:Record<PlannerKind,{name:string;purpose:string}>={
 flight:{name:'Flights',purpose:'Routes, fares and worthwhile cabin choices'},
 stay:{name:'Places to stay',purpose:'Rooms, dates and neighborhood fit'},
 transfer:{name:'Getting around',purpose:'Airport and city-to-city connections'},
 activity:{name:'Experiences',purpose:'Interests and experiences you want to keep'},
};
const statuses:Record<SpecialistStatus,string>={queued:'Waiting to begin',researching:'Checking sources',reasoning:'Comparing options',complete:'Findings shared',failed:'Needs another look'};
/** Budget/preferences can evolve during research; dates and party must still match. */
export function travelTeamScope(brief:PlannerBrief):string{
 return JSON.stringify([brief.origin?.trim().toLocaleLowerCase(),brief.destination?.trim().toLocaleLowerCase(),brief.startDate,brief.endDate,brief.adults,brief.children??0,brief.rooms,brief.currency,brief.stops??null,brief.roomOccupancies??null,(brief.categories?.length?brief.categories:['flight','stay','transfer','activity']).slice().sort()]);
}
function price(value:number|null,currency:string|null|undefined):string|null{
 if(value===null||!Number.isFinite(value)||!currency||!/^[A-Z]{3}$/.test(currency))return null;
 try{return new Intl.NumberFormat('en-IE',{style:'currency',currency}).format(value);}catch{return null;}
}
function sourceUrl(value:string):string|null{
 try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
export default function TravelTeamPanel({update,showOptions=true}:{update:TravelTeamUpdate|null;showOptions?:boolean}){
 if(!update)return null;
 const found=update.sourcedOptions.filter(line=>line.offer&&sourceUrl(line.offer.url));
 const heading=update.stage==='complete'?'Your team’s findings':update.stage==='coordinating'?'Bringing your trip together':'Your travel team is working';
 return <section className="bu-card" aria-label="Your collaborating travel team" data-job-id={update.jobId} data-sequence={update.sequence}>
  <header className="bu-card-head"><div><p className="bu-eyebrow">One trip · a coordinated team</p><h2 className="bu-h">{heading}</h2></div><span className="bu-badge">{update.stage==='complete'?'Research complete':update.stage==='coordinating'?'Checking the whole trip':'Research in progress'}</span></header>
  {update.stage!=='complete'&&<p className="bu-sm bu-muted">Keep talking with Busola. Your team shares its findings here as they arrive.</p>}
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',gap:12,marginBlockStart:12}}>
   {update.specialists.map(agent=><article key={agent.specialist} aria-label={`${specialists[agent.specialist].name} specialist`} className="bu-note" style={{margin:0}}>
    <div className="bu-card-head"><h3 className="bu-h" style={{fontSize:'1rem'}}>{specialists[agent.specialist].name}</h3><span className="bu-badge">{statuses[agent.status]}</span></div>
    <p className="bu-xs bu-muted">{specialists[agent.specialist].purpose}</p>
    {agent.summary&&<p className="bu-sm">{agent.summary}</p>}
    {agent.cautions.length>0&&<ul className="bu-xs">{agent.cautions.map((c,index)=><li key={index}>{c}</li>)}</ul>}
   </article>)}
  </div>
  {showOptions&&found.length>0&&<div aria-label="Options found so far" style={{marginBlockStart:18}}>
   <h3 className="bu-h">Options found so far</h3><p className="bu-xs bu-muted">Sourced options, not confirmed bookings. The team is checking how they fit together; these are not a final trip total.</p>
   <ul className="bu-plan-parts">{found.map(line=>{
    const offer=line.offer!;const amount=price(line.total,update.brief.currency);const unit=price(offer.amount,offer.currency);
    return <li key={`${line.sourceSlot??line.kind}:${offer.id}`}><div><span className="bu-eyebrow">{line.label}</span><strong>{offer.title}</strong><small>{line.calculation}{!offer.matched||offer.fromPrice?' · Published estimate':''}</small><a href={sourceUrl(offer.url)!} target="_blank" rel="noreferrer">View supplier source ↗</a></div><b>{amount??(unit?`${unit} · unit price`:'Not priced')}</b></li>;
   })}</ul>
  </div>}
 </section>;
}
