/** Public place hierarchy is retrieved only to disambiguate a hotel town
 * inside a requested region. It cannot supply prices or traveler facts. */
import type {PlannerLocationEvidence} from './trip-planner-extract';
import type {PublicPage} from './firecrawl-page';
import {directTripPage} from './trip-planner-public-read';
import {structuredHotelPlaces} from './public-structured-cards';
import {canonicalCityText} from './travel-city-names';
const cache=new Map<string,{at:number;value:Promise<PlannerLocationEvidence|null>}>();
const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export async function publicPlaceEvidenceForHotel(page:PublicPage,region:string,signal:AbortSignal):Promise<PlannerLocationEvidence[]>{
 const places=structuredHotelPlaces(page).filter(place=>canonicalCityText(place)!==canonicalCityText(region));
 const result=await Promise.all(places.slice(0,2).map(async place=>{
  const key=JSON.stringify([canonicalCityText(place),canonicalCityText(region)]),prior=cache.get(key);
  if(prior&&Date.now()-prior.at<240000)return prior.value;
  const value=(async()=>{
   const source=await directTripPage('https://en.wikipedia.org/wiki/'+encodeURIComponent(place),AbortSignal.any([signal,AbortSignal.timeout(5000)]));if(!source)return null;
   if(!canonicalCityText(source.title).includes(canonicalCityText(place)))return null;
   const relation=new RegExp('(?<![\\p{L}\\p{N}])'+escape(canonicalCityText(place))+'(?![\\p{L}\\p{N}])[\\s\\S]{0,280}?\\b(?:in|within|part of|capital of)\\s+(?:the\\s+)?(?:(?:historical?|geographical?|tourist)\\s+)?(?:region\\s+of\\s+)?'+escape(canonicalCityText(region))+'(?![\\p{L}\\p{N}])','iu');
   const quote=[...source.markdown.matchAll(/[^.!?\n]{12,450}[.!?]/g)].map(m=>m[0].trim()).find(copy=>! /\b(?:not|outside|instead of|rather than)\b/i.test(copy)&&relation.test(canonicalCityText(copy)));
   return quote?{page:source,place,region,quote}:null;
  })().catch(()=>null);
  cache.set(key,{at:Date.now(),value});if(cache.size>64)cache.delete(cache.keys().next().value!);return value;
 }));return result.filter((row):row is PlannerLocationEvidence=>row!==null);
}
