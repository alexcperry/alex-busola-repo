'use client';
import type {PlannerBrief} from '@/lib/trip-planner-types';
export default function TripDetailsPanel({brief,onCorrect}:{brief?:PlannerBrief;onCorrect:(text:string)=>void}){
 const b=brief;
 const dates=[b?.startDate,b?.endDate].filter(Boolean).join(' → ');
 const budget=b?.budget!=null?`${b.currency||'Currency not specified'} ${b.budget.toLocaleString('en-GB')}`:null;
 const party=b?.adults!=null?`${b.adults} adult${b.adults===1?'':'s'}${b.children!=null?`, ${b.children} children`:''}`:null;
 const preferences=Array.from(new Set([...(b?.preferences||[]),...(b?.interests||[]),...(b?.pinnedInterests||[])]));
 const fields=[['From',b?.origin],['Destinations',b?.stops?.length?b.stops.map(s=>s.city).join(' → '):b?.destination],['Travel dates',dates],['Travelers',party],['Total trip budget',budget],['Rooms',b?.rooms!=null?String(b.rooms):null]];
 return <section className="bu-card" aria-label="Trip details" aria-live="polite">
  <div className="bu-card-head"><h2 className="bu-h">Your trip, taking shape</h2><button type="button" className="bu-btn bu-btn-sm" onClick={()=>onCorrect('I’d like to change ')}>Correct a detail</button></div>
  <p className="bu-xs bu-muted">These details fill in as we talk. Tell Busola whenever something changes.</p>
  <dl style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:'12px 20px',marginBlock:'16px'}}>{fields.map(([label,value])=><div key={label}><dt className="bu-xs bu-muted">{label}</dt><dd style={{margin:0,fontWeight:600}}>{value||'Not shared yet'}</dd></div>)}</dl>
  <div><span className="bu-xs bu-muted">Preferences and interests</span><div className="bu-badge-row">{preferences.length?preferences.map(value=><span className="bu-badge" key={value}>{value}</span>):<span className="bu-xs bu-muted">We’ll learn what matters to you along the way.</span>}</div></div>
 </section>;
}
