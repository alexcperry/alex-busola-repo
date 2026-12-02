'use client';
import type {ScoredOption} from '@/lib/contract';
import OptionCard,{optionId} from './OptionCard';
export interface TravelOptionsViewProps {
 options:ScoredOption[];compareIds:string[];tripComponentKeys?:string[];busyId?:string|null;
 onToggleCompare:(option:ScoredOption)=>void;onAddToTrip?:(option:ScoredOption)=>void;onHandoff?:(option:ScoredOption)=>void;
 loading:boolean;partialFailure?:boolean;
}
/** One view, all returned choices. Conversation and the itinerary explain recommendations. */
export default function TravelOptionsView({options,compareIds,tripComponentKeys=[],busyId,onToggleCompare,onAddToTrip,onHandoff,loading,partialFailure}:TravelOptionsViewProps){
 const inTrip=new Set(tripComponentKeys);
 return <section className="bu-stack" aria-label="Your travel options">
  <div className="bu-card"><div className="bu-card-head"><h2 className="bu-h">Your travel options</h2>{options.length?<span className="bu-badge">{options.length} options</span>:null}</div>
   {!options.length?<p className="bu-empty">{loading?'Checking options for your trip.':'Your trip and sourced options will appear here as we plan.'}</p>:null}
   {partialFailure?<p className="bu-note bu-note-warn">Some sources could not be checked. The available choices are shown below.</p>:null}
  </div>
  {options.map(option=><OptionCard key={optionId(option)} option={option} mode="discovery" compareChecked={compareIds.includes(optionId(option))} onToggleCompare={onToggleCompare} onAddToTrip={onAddToTrip} onHandoff={onHandoff} busy={busyId===optionId(option)} inTrip={inTrip.has(optionId(option))}/>)}
 </section>;
}
