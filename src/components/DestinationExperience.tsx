'use client';
import {useEffect,useState} from 'react';
import type {PlannerBrief} from '@/lib/trip-planner-types';
import DestinationGlobe from './DestinationGlobe';
type Place={title:string;lat:number;lon:number;description:string|null;image:string|null;imageSource:string|null;credit:string|null;license:string|null;licenseUrl:string|null;source:string};
export default function DestinationExperience({brief}:{brief?:PlannerBrief}){
 const places=Array.from(new Set([...(brief?.stops?.map(s=>s.city)||[]),...(!brief?.stops?.length&&brief?.destination?[brief.destination]:[])])).slice(0,8);
 const names=JSON.stringify(places),[selected,setSelected]=useState(''),[place,setPlace]=useState<Place|null>(null),[paused,setPaused]=useState(false);
 useEffect(()=>{const next: string[]=JSON.parse(names);setSelected(current=>next.includes(current)?current:next[0]||'');},[names]);
 useEffect(()=>{setPlace(null);if(!selected)return;const controller=new AbortController();fetch('/api/destination?place='+encodeURIComponent(selected),{signal:controller.signal}).then(r=>r.ok?r.json():null).then(j=>{if(!controller.signal.aborted&&j&&Number.isFinite(j.lat)&&Number.isFinite(j.lon))setPlace(j);}).catch(()=>{});return()=>controller.abort();},[selected]);
 return <section className="bu-destination" aria-label="Explore your destinations">
  <div className={`bu-destination-scene${place?.image?' has-place':''}`}>
   <div className="bu-globe-wrap"><DestinationGlobe lat={place?.lat} lon={place?.lon} paused={paused}/></div>
   <div className="bu-destination-story"><h2>{selected?`Imagine yourself in ${selected}`:'Where will your next story begin?'}</h2><p>{place?.description|| (selected?'Your route is taking shape. Keep talking with Busola while your team explores the options.':'A place you’ve always wanted to see. A different pace. Tell Busola what you have in mind.')}</p>
    {places.length>1?<div className="bu-destination-stops" aria-label="Itinerary destinations">{places.map(name=><button type="button" key={name} aria-pressed={selected===name} onClick={()=>setSelected(name)}>{name}</button>)}</div>:null}
    <button type="button" className="bu-motion-control" onClick={()=>setPaused(v=>!v)}>{paused?'Resume globe motion':'Pause globe motion'}</button>
   </div>
   {place?.image?<figure className="bu-destination-photo" key={place.title}><img src={place.image} alt={`View of ${place.title}`} loading="lazy" referrerPolicy="no-referrer"/><figcaption><a href={place.imageSource||place.source} target="_blank" rel="noreferrer">Photo source &amp; credits</a><span>{place.credit} · {place.licenseUrl?<a href={place.licenseUrl} target="_blank" rel="noreferrer">{place.license}</a>:place.license}</span><span>Destination inspiration · not a booked property</span></figcaption></figure>:null}
  </div>
  <footer><span>{brief?.origin?`From ${brief.origin}`:'Your journey starts with a conversation'}</span><a href="https://threejs.org/examples/textures/planets/earth_atmos_2048.jpg" target="_blank" rel="noreferrer">Earth imagery: NASA / Three.js</a></footer>
 </section>;
}
