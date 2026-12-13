import {readStructuredPublicCards,readPricedActivityCards,structuredEventLinks,pricedActivityLinks,isActivityProductListing} from './public-structured-cards';
import {publicPlaceEvidenceForHotel} from './public-place-evidence';
import {createPublicSourceWorkLimit} from './public-source-work-limit';
import {canonicalCityText} from './travel-city-names';
/** Public travel pricing: queries find sources, only freshly read product pages supply money. */
import { createHash } from 'node:crypto';
import {publicOperatorPages,verifyOperatorPrices} from './public-operator-prices';
import { directTripPage } from './trip-planner-public-read';
import { readPlannerPage } from './planner-browser';
import { publicWebUrl, readPublicBrowserPage, scrapePublicPage, searchPublicPages, type PublicPage, type PublicSearchRow } from './firecrawl-page';
import { explicitAmount, extractWebPrices } from './web-price-evidence';
import type {SourceSlot} from './trip-source-slots';
import type { PlannerBasis, PlannerKind, PlannerOffer, PlannerSemanticProof } from './trip-planner-types';

export interface TripSourceInput {
  origin: string; destination: string; startDate: string; endDate: string; travelers: number; slot?:SourceSlot;
  protectedProducts?:{title:string;url:string;kind:PlannerKind}[];
  discoveryHints?:{url:string;title:string;city:string}[];
  adults?: number; children?: number; rooms?: number; currency?: string; interests?: string[]; pinnedInterests?: string[]; preferences?: string[]; categories?: PlannerKind[];
}
export interface TripSourceOption {
  component: PlannerKind; title: string; url: string; observedAt: string; sourceHost: string;
  unitPrice: number|null; currency: string|null; basis: PlannerBasis; quantity: number|null; estimatedTotal: number|null;
  match: 'dated'|'advertised'|'unpriced'; assumptions: string[]; evidenceText: string; fromPrice: boolean;
  cabin?: 'economy'|'business'; tags: string[]; relatedUrls?: string[];
  originalPrice?: {amount:number; currency:string; rate:number; date:string; sourceUrl:string};
  fare?: PlannerOffer['fare']; semanticProof?:PlannerSemanticProof;
}
export interface SourceTrace {kind: PlannerKind; phase:'search'|'read'|'direct'|'browser'|'conversion'|'reuse'; url?:string; query?:string; elapsedMs:number; outcome:string}
export interface TripSourceReport {components:Record<PlannerKind,TripSourceOption[]>;traces:SourceTrace[];elapsedMs:number;cached:boolean}
/** Bound diagnostics fairly across source slots. A busy early hotel cannot
 * erase the only rejection/deadline evidence from a later flight or transfer. */
export function boundSourceTraces<T extends SourceTrace>(traces:readonly T[],maximum=120):T[]{
 if(traces.length<=maximum)return [...traces];
 const groups=new Map<string,number[]>();
 traces.forEach((trace,index)=>{const slot=(trace as T&{sourceSlot?:string}).sourceSlot;const key=slot??trace.kind;const group=groups.get(key)??[];group.push(index);groups.set(key,group);});
 const candidates=[...groups.values()].map(indices=>{
  const firstSearch=indices.find(index=>traces[index].phase==='search')??indices[0];
  const lastFailure=indices.slice().reverse().find(index=>/reject|deadline|cancel|unavailable|incomplete|invalid|fail|web_/i.test(traces[index].outcome));
  return [...new Set([firstSearch,indices.at(-1)!,...(lastFailure===undefined?[]:[lastFailure]),...indices.slice().reverse()])];
 });
 const kept=new Set<number>();
 for(let depth=0;kept.size<maximum;depth++){
  let found=false;for(const group of candidates){if(group[depth]!==undefined){kept.add(group[depth]);found=true;if(kept.size===maximum)break;}}if(!found)break;
 }
 return [...kept].sort((a,b)=>a-b).map(index=>traces[index]);
}
type SemanticReader=(x:import('./trip-planner-extract').PlannerBatchInput)=>Promise<TripSourceOption[]>;
type Transport = { search:typeof searchPublicPages; read:typeof scrapePublicPage; browser:typeof readPublicBrowserPage; fx:typeof euroRates;semantic?:SemanticReader;direct?:typeof directTripPage;render?:typeof readPlannerPage;planQuery?:(input:TripSourceInput,pages:PublicPage[],previousQueries:string[],signal:AbortSignal)=>Promise<string|null> };
const categories = ['flight','stay','transfer','activity'] as const;
const cat = {flight:'flight', stay:'hotel', transfer:'transfer', activity:'activity'} as const;
const safe = (s:string) => s.replace(/[\r\n]/g,' ').replace(/(?:-?site|inurl|allinurl|intitle|allintitle|filetype)\s*:\s*\S+/gi,'').slice(0,120).trim();
const clean = (s:string) => s.replace(/&#(?:x([a-f\d]+)|(\d+));/gi,(_m,h,d)=>{const n=parseInt(h??d,h?16:10);return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';}).replace(/<[^>]*>/g,' ').replace(/\[([^\]]+)\]\(([^)]*)\)/g,'$1').replace(/[*_`#]/g,'').replace(/&nbsp;|&#160;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const normalize=(s:string)=>clean(s).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
// Common city endonyms on local operator pages. Only normalize names, never prices, routes or venues.
const cityText=(s:string)=>canonicalCityText(normalize(s));
const has=(text:string,needle:string)=>cityText(text).includes(cityText(needle));
const money=(v:number)=>Math.round(v*100)/100;
const unique=<T>(xs:T[])=>[...new Set(xs)];
const nights=(i:TripSourceInput)=>Math.round((Date.parse(i.endDate)-Date.parse(i.startDate))/86400000);
const wordsFood=/\b(food|culinary|gourmet|gastronom|tasting|gastron[oó]mic[ao]|gastronom[ií]a|gastronomia)/i;
const dateOK=(s:string)=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const interest=(i:TripSourceInput)=>[...new Set(i.slot?.mode==='experience'&&i.pinnedInterests?.length
 ?i.pinnedInterests
 :[...(i.pinnedInterests??[]),...(i.interests??[])])].map(safe).filter(s=>s&&!/[\w.+-]+@[\w.-]+|(?:https?:|www\.)|\+?\d[\d ()-]{6,}\d|\b(?:passport|card number|confirmation number|medical record)\b/i.test(s)).slice(0,4).join(' ');
/** Translate preferences into whitelisted public search terms; never submit the free-text preference record. */
export function lookupHints(i:Pick<TripSourceInput,'preferences'>,k:PlannerKind):string {
  const prefs=(i.preferences??[]).join(' ').slice(0,2000);
  const terms:[PlannerKind[],RegExp,string][]=[
    [['stay','activity'],/walkable|walkability|walking distance|centrally located|city cent(?:re|er)/i,'central walkable location'],
    [['flight'],/non[- ]?stop|direct.only|direct flights?/i,'nonstop direct flight'],
    [['stay','transfer','activity'],/wheelchair|step[- ]free|accessible|limited mobility|mobility access/i,'step-free accessible'],
    [['activity'],/vegetarian/i,'vegetarian options'],[['activity'],/vegan/i,'vegan options'],[['activity'],/gluten[- ]free/i,'gluten-free options'],
    [['stay'],/quiet|low noise/i,'quiet room'],[['stay'],/breakfast included/i,'breakfast included'],
    [['stay','activity','transfer'],/family friendly|family-friendly/i,'family friendly'],[['transfer'],/public transport|metro|train instead/i,'public transport ticket'],
  ];
  return terms.filter(([ks,match])=>ks.includes(k)&&match.test(prefs)).map(t=>t[2]).slice(0,3).join(' ');
}
const cur=(s?:string)=>/^[A-Z]{3}$/.test(s??'')?s!:'EUR';
const fmtDate=(s:string)=>new Date(s+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
interface Lane {kind:PlannerKind; cabin?:'economy'|'business'; reverse?:boolean}
function requestedCabin(i:TripSourceInput,l:Lane):string {
 const preference=(i.preferences??[]).join(' ').toLowerCase();
 const relaxed=preference.replace(/\b(?:no|not|without|don't need|do not need)\s+(?:a\s+)?first\s+class\b|\bfirst\s+class\s+(?:is\s+)?(?:not\s+(?:necessary|required|needed)|unnecessary)\b/g,'');
 const business=/\bbusiness(?:[ -]class)?\b/.test(relaxed),premium=/\bpremium[ -]economy\b/.test(relaxed);
 if(business&&premium)return 'business or premium economy';
 if(premium)return 'premium economy';
 if(business)return 'business class';
 if(/\bfirst[ -]class\b/.test(relaxed))return 'first class';
 return l.cabin??'economy';
}
export function buildTripSourceQuery(i:TripSourceInput,l:Lane):string {
  const orig=safe(i.origin),dest=safe(i.destination),who=`${i.travelers} travelers ${cur(i.currency)}`, dates=`${fmtDate(i.startDate)} to ${fmtDate(i.endDate)}`;
  const hint=lookupHints(i,l.kind);
  if(i.slot){
    const date=fmtDate(i.startDate), p=i.slot.occupancy;
    if(i.slot.mode==='oneway')return `flights ${orig} to ${dest} ${date} official airline one-way ${requestedCabin(i,l)} fare per passenger ${who} ${hint}`;
    if(i.slot.mode==='room')return `"${dest.replaceAll('"','')}" hotel ${p===1?'single room':p===2?'double room':p?`room for ${p} guests`:'room'} nightly room prices per room per night ${p?`for ${p} guests`:''} ${hint}`;
    if(i.slot.mode==='intercity')return `${orig} to ${dest} ${/\b(?:trains?|rail)\b/i.test((i.preferences??[]).join(' '))?'train rail tickets cost':'transport travel options cost'}`;
    if(i.slot.mode==='airport-arrival'||i.slot.mode==='airport-departure')return `${dest} airport city centre train bus metro official single ticket fare`;
    if(i.slot.mode==='experience')return `${dest} ${interest(i)||'walking tour'} local day activity tickets adult price per person`;
  }
  switch(l.kind){
    case 'flight':return l.reverse?`flights ${dest} to ${orig} ${fmtDate(i.endDate)} one-way airline fare per passenger ${who} ${hint}`:`flights ${orig} to ${dest} ${dates} official airline round trip ${requestedCabin(i,l)} class return fare per passenger ${who} ${hint}`;
    case 'stay':return `${dest} city centre hotel accommodation ${dates} ${i.rooms??1} room ${who} price per room per night published rates ${hint}`;
    case 'transfer':return `${dest} metro from the airport price per journey contactless ${cur(i.currency)} ${hint}`;
    case 'activity':return `${dest} ${wordsFood.test(interest(i))?'food walking tour':interest(i)||'walking tour'} official local tour operator adult price per person ${dates} ${who} ${hint}`;
  }
}
const noPrice=/\b(?:average(?:ly)?|averages?|typical|usually cost|save up to|discount code|was formerly|previous price|sold out|unavailable|child(?:ren)?'s price|deposit|membership|baggage fee|luggage fee|booking fee|city tax|per mile|reward points|miles only|strike.?through)\b|~~/i;
const currencyPattern=/(?:\b(EUR|GBP|USD|CAD|AUD|CHF|PLN|CZK|DKK|NOK|SEK|HUF|RON|BRL|MXN|JPY|AED|INR|NZD|SGD|HKD)\b|([€£]|US\$|C\$|A\$|NZ\$))\s*(\d+(?:[,.]\d+)*)|(\d+(?:[,.]\d+)*)\s*(EUR|GBP|USD|CAD|AUD|CHF|PLN|CZK|DKK|NOK|SEK|HUF|RON|BRL|MXN|JPY|AED|INR|NZD|SGD|HKD|[€£])/gi;
const symbols:Record<string,string>={'€':'EUR','£':'GBP','US$':'USD','C$':'CAD','A$':'AUD','NZ$':'NZD'};
function datedExcerpt(s:string,i:TripSourceInput):boolean {
  // Never infer date match from the query or URL. Both explicit calendar dates and party must be attached to the price.
  const dateWords=(d:string)=>[d,fmtDate(d),new Date(d+'T12:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})];
  return dateWords(i.startDate).some(d=>has(s,d))&&dateWords(i.endDate).some(d=>has(s,d))&&new RegExp('\\b'+i.travelers+'\\s+(?:adults?|travelers?|travellers?|guests?|passengers?)\\b','i').test(s);
}
function cabin(text:string):TripSourceOption['cabin'] {
  if(/\b(premium economy|mixed cabin|economy and business|business and economy)\b/i.test(text))return undefined;
  const b=/\bbusiness(?:[-\s]+class)?\b/i.test(text),e=/\b(?:economy|coach)(?:[-\s]+class)?\b/i.test(text);
  return b!==e?(b?'business':'economy'):undefined;
}
function routeOK(title:string,p:PublicPage,i:TripSourceInput,l:Lane):boolean {
  // Destination/route must be on the actual page, never only in the search snippet or query.
  const top=[p.title,new URL(p.url).pathname.replace(/[-_/]/g,' '),p.markdown.slice(0,700),title].join(' ');
  if(!has(top,i.destination))return false;
  if(l.kind==='flight'){
    if(!has(top,i.origin))return false;
    // A page about an unrelated pair may list requested cities separately in navigation; require route binding.
    const norm=normalize([p.title,title,p.markdown.slice(0,850)].join(' ')); const first=normalize(l.reverse?i.destination:i.origin),last=normalize(l.reverse?i.origin:i.destination);
    const a=norm.indexOf(first), b=norm.indexOf(last,Math.max(0,a+first.length)); return a>=0&&b>=a&&b-a<=105;
  }
  if(l.kind==='activity'&&wordsFood.test(interest(i))&&!wordsFood.test(p.title+' '+title+' '+p.markdown.slice(0,280)))return false;
  if(l.kind==='transfer'&&!/airport|aeroporto|aeropuerto/i.test(top+' '+p.markdown.slice(0,24000)+' '+[...p.html.matchAll(/\balt=["']([^"']{1,300})["']/gi)].map(m=>m[1]).join(' ')))return false;
  return true;
}
function airportStation(p:PublicPage):string|null {
  if(!/metro|rail|transit|airport|aeroport/i.test(new URL(p.url).hostname+' '+p.title))return null;
  const text=p.markdown+' '+[...p.html.matchAll(/\balt=["']([^"'<>]{0,220})["']/gi)].map(m=>m[1]).join(' ');
  return text.match(/(?:airport|aeroporto|aeropuerto)\s+(?:(?:metro|train|rail|bus)\s+)?station\b|(?:metro|train|rail) station (?:at|in) the airport/i)?.[0]??null;
}
function classify(i:TripSourceInput,l:Lane,text:string,unit:string):PlannerBasis {
  const s=normalize(unit+' '+text);
  if(l.kind==='flight'){
    const qty=i.travelers===2?'(?:2|two|both)':String(i.travelers);
    if(new RegExp('(?:total (?:party|group) price|(?:total|return|round.trip) (?:price|fare) for '+qty+' (?:travelers?|passengers?|adults?))','i').test(s)&&new RegExp('(?:both|'+String(i.travelers)+'|'+qty+') (?:travelers?|passengers?|adults?)','i').test(s)&&!/(?:per|each) (?:person|passenger|adult)/i.test(s))return 'party_total';
    if(/group|total party|for (?:all|both|\d+) (?:passengers|adults|travelers)/i.test(s)&&!/(?:per|each) (?:person|passenger|adult)/i.test(s))return 'unknown';
    if(/round[- ]?trip|return (?:fare|flight|ticket)|outbound and return|return journey|volta e ida|ida e volta|aller.retour/i.test(s))return 'roundtrip_per_person';
    if(/one[- ]?way|single journey|outbound fare/i.test(s))return 'oneway_per_person';
    return 'unknown';
  }
  if(l.kind==='stay'){
    if(/per person|per adult|per guest|per bed|dormitory bed/i.test(s))return 'unknown';
    if(/\bper night|\/night|nightly(?:\s+room)?\s+rate|room.night|1 night(?:\s*[,·;–-]\s*\d+\s*(?:adults?|guests?))|por noite|por noche|par nuit|a night/i.test(s))return 'per_room_night';
    if(datedExcerpt(text,i)&&/total(?: stay)?(?: price)?|full stay/i.test(s))return 'party_total';
    return 'unknown';
  }
  if(l.kind==='transfer'){
    if(/round[- ]?trip|return (?:ticket|journey|transfer)/i.test(s))return 'unknown'; // avoid multiplying a return fare twice
    const tariff=/bank card.{0,48}(?:metro|rail) journey|single journey on the (?:metro|rail|transit) network|per trip|per (?:metro )?journey|per (?:metro )?trip|metro journey|per ride|both directions|either direction|to and from|from and to|bidirectional|each way|fixed (?:fare|price|rate)|flat (?:fare|price|rate)|single (?:ticket|journey fare)|standard (?:adult )?fare/i.test(s);
    if(!tariff)return 'unknown';
    if(/bank card.{0,48}(?:metro|rail) journey|single journey on the (?:metro|rail|transit) network|per trip|per person|per adult|per passenger|per (?:metro )?journey|per (?:metro )?trip|metro journey|per ride|single (?:ticket|journey|trip|fare)|one[- ]way (?:ticket|fare)|\/person/i.test(s))return 'transfer_oneway_per_person';
    if(/per vehicle|per car|per taxi|per group|\/vehicle/i.test(s))return 'transfer_oneway_party';
    return 'unknown';
  }
  if(/(?:^|[|\n])\s*adults?\s*(?:\([^|]{0,30}\))?\s*[|:]|per adult|per person|per participant|per ticket|\/adult|\/person|adult price|adult ticket|adults?\s*\((?:from|aged?|over|[0-9])|price per guest|por pessoa|por persona|par personne/i.test(s))return 'per_person';
  return 'unknown';
}
const priceIdentity=(v:TripSourceOption)=>[v.component,v.url,v.title,v.unitPrice,v.currency,v.basis,v.cabin].join('|');
const ownPrimaryProduct=(row:TripSourceOption)=>!!row.semanticProof?.productUrl&&row.semanticProof.productUrl===row.semanticProof.sourceUrl;
/** Preserve distinct verified products; discovery titles are only one page identity. */
export function prioritizeSourceCandidates(rows:readonly TripSourceOption[]):TripSourceOption[]{
 const distinct=[...new Map(rows.map(row=>[priceIdentity(row),row])).values()];
 const proof=(row:TripSourceOption)=>row.semanticProof?.contract==='public-source-semantics-v1'&&row.semanticProof.priceRole==='base_product';
 const provenPages=new Set(distinct.filter(proof).map(row=>row.component+'|'+row.url));
 const seen=new Set<string>();
 return distinct.sort((a,b)=>Number(proof(b))-Number(proof(a))||Number(ownPrimaryProduct(b))-Number(ownPrimaryProduct(a))||Number(b.estimatedTotal!==null)-Number(a.estimatedTotal!==null)).filter(row=>{
  if(proof(row))return true;
  const key=row.component+'|'+row.url;
  if(provenPages.has(key)||seen.has(key))return false;
  seen.add(key);return true;
 });
}
function product(i:TripSourceInput,l:Lane,p:PublicPage,title:string,amount:number,currency:string,unit:string,excerpt:string,from:boolean):TripSourceOption|null {
  if(l.kind==='transfer'&&/zapping|stored.value|top.up|prepaid card/i.test(excerpt))return null;
  if(l.kind==='transfer'&&/metro journey/i.test(excerpt)&&!/bank card|contactless/i.test(excerpt))return null;
  if(l.kind==='flight'&&!localRoutesMatch(title+' | '+excerpt,i,l))return null;
  if(l.kind==='activity'&&wordsFood.test(interest(i))&&!/food.{0,22}(?:tour|walk)|culinary (?:walking )?tour|tasting tour|gastronom(?:ic|y|ia) (?:walking )?tour|gastronomico/i.test(title+' '+p.title))return null;
  if(!publicWebUrl(p.url)||!Number.isFinite(Date.parse(p.observedAt))||!routeOK(title,p,i,l)||!Number.isFinite(amount)||amount<=0)return null;
  if(l.kind==='stay'){
    const needed=Math.ceil(i.travelers/(i.rooms??1));const text=clean(title+' '+excerpt);
    const cap=text.match(/(?:sleeps|maximum(?: of)?|capacity (?:for|of)|for up to|occupancy(?: of)?)\s+(?:up to )?(one|two|three|four|five|six|[1-9]\d?)\s*(?:guests?|people|persons?|adults?|travell?ers?)?/i);
    const words:Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6};const max=cap?(words[cap[1].toLowerCase()]??Number(cap[1])):null;
    if((max!==null&&max<needed)||(needed>1&&/single (?:room|occupancy)|room for one|one guest only|single-use/i.test(text)))return null;
    const property=p.title.split(/\s*[|·]\s*/).find(t=>/\b(?:hotel|guesthouse|hostel|inn|resort|lodge)\b/i.test(t)&&!/^(?:hotels|best|top|rooms and suites)/i.test(t));
    if(property&&title!==p.title&&!has(title,property))title=`${property} — ${title.replace(/^(?:rooms? (?:and|&) suites?|accommodations?)\s*[—–-]\s*/i,'')}`;
  }
  const basis=classify(i,l,excerpt,unit), matched=datedExcerpt(excerpt,i), assumptions:string[]=[];
  // Do not let a per-person amount silently serve as a room price, a one-way flight become a round trip, or an excursion cover a private group.
  const children=i.children??0, persons=i.travelers, qty=basis==='per_room_night'?nights(i)*(i.rooms??1):basis==='per_person'||basis==='roundtrip_per_person'?persons:basis==='transfer_oneway_per_person'?2*persons:basis==='transfer_oneway_party'?2:basis==='party_total'?1:null;
  if(!matched)assumptions.push('Published price, not confirmed for these travel dates or party.');
  if(from)assumptions.push('Advertised starting price.');
  if(basis==='per_room_night')assumptions.push(`${nights(i)} nights × ${i.rooms??1} room(s); using the displayed nightly price for each night, subject to occupancy and rate changes.`);
  if(basis==='roundtrip_per_person'||basis==='per_person')assumptions.push(`${persons} travelers at the displayed unit price.`);
  if(l.kind==='transfer'&&airportStation(p))assumptions.push(`The source identifies an airport station (${airportStation(p)}).`);
  if(basis.startsWith('transfer_oneway'))assumptions.push('Planning estimate for outbound and return airport journeys at the published single-journey rate; verify direction, time and any supplements.');
  if(basis==='oneway_per_person')assumptions.push('One-way fare only; a return fare is still needed.');
  if(!/all (?:taxes (?:and|&) fees|mandatory fees) included|includes all taxes and fees/i.test(excerpt))assumptions.push('Mandatory fees, taxes and final availability are not verified.');
  if(basis==='unknown')assumptions.push('Price basis is not sufficient to extend this amount to the whole party/stay.');
  if(children>0)assumptions.push('Age-specific rates and room occupancy have not been verified.');
  const fields=p.title+' '+title+' '+excerpt; const cabinLabel=l.kind==='flight'?cabin(excerpt)||cabin(title)||cabin(p.title):undefined;
  const fare = l.kind==='flight' && cabinLabel && matched && basis==='roundtrip_per_person' ? evidencedFare(i,excerpt,cabinLabel) : undefined;
  return {fare,component:l.kind,title:clean(title).slice(0,150),url:p.url,sourceHost:new URL(p.url).hostname,observedAt:p.observedAt,unitPrice:amount,currency,basis,quantity:qty,estimatedTotal:qty===null?null:money(qty*amount),match:matched?'dated':'advertised',assumptions,evidenceText:clean(excerpt).slice(0,550),fromPrice:from,cabin:cabinLabel,tags:unique([...(cabinLabel?[cabinLabel]:[]),...(l.kind==='activity'&&wordsFood.test(fields)?['food tour']:[]),...(l.reverse?['inbound']:[])])};
}
export { product as qualifyExtractedTripProduct };
function localRoutesMatch(text:string,i:TripSourceInput,l:Lane):boolean {
  const from=l.reverse?i.destination:i.origin, to=l.reverse?i.origin:i.destination;
  for(const part of text.split(/[\n|—–]|(?:→)/).map(clean)){
    const pairs=[...part.matchAll(/(?:\b(?:flights?|fares?|fly|airline tickets?)\s+(?:from\s+)?|\bfrom\s+)([\p{L}][\p{L}.'() -]{0,55}?)\s+to\s+([\p{L}][\p{L}.'() -]{0,55})/giu)];
    for(const p of pairs)if(!has(p[1],from)||!normalize(p[2]).startsWith(normalize(to)))return false;
    if(/(?:travel|tickets|flights|fares) to /i.test(part)&&!has(part,to))return false;
  }
  return true;
}
function evidencedFare(i:TripSourceInput,excerpt:string,cabin:'economy'|'business'):PlannerOffer['fare'] {
  const feesIncluded=!/(?:not|excludes?|excluding|extra|additional|without)\s+(?:all\s+)?(?:taxes|fees)|(?:taxes|fees)[^.;]{0,22}(?:not included|excluded|extra|additional)/i.test(excerpt)&&/includes all taxes and (?:mandatory )?fees|all taxes and (?:mandatory )?fees included/i.test(excerpt);
  const bags=excerpt.match(/\b(?:no checked bags?|\d+ checked bags?(?: of \d+ ?kg)?)\b/i)?.[0];
  const changes=excerpt.match(/\b(?:no changes permitted|changes included|changes not permitted|changes (?:for|with) (?:a )?fee (?:of )?(?:(?:EUR|GBP|USD)|[€£])\s*\d+(?:[.,]\d+)?)\b/i)?.[0];
  const refunds=excerpt.match(/\b(?:non[- ]refundable|fully refundable|not refundable)\b/i)?.[0];
  // Both operating sectors must be explicitly identified; route/date alone do not identify flights.
  const ids=unique(Array.from(excerpt.matchAll(/\b(?!(?:EUR|USD|GBP|CAD|AUD)\b)([A-Z][A-Z0-9]\s?\d{2,4})\b/g)).map(m=>m[1].replace(/\s/g,'')));
  const benefit=[...excerpt.matchAll(/\b(?:lounge access|lie-flat seat|priority boarding)\b/gi)].find(m=>!/(?:no|not|without|excludes?|supplement|extra cost)\s+(?:free |complimentary )?$/i.test(excerpt.slice(Math.max(0,m.index-35),m.index))&&!/^(?: is)?\s*(?:not included|excluded|costs extra|for a fee|available at extra cost)/i.test(excerpt.slice(m.index+m[0].length)))?.[0];
  return {cabin,origin:i.origin,destination:i.destination,outboundDate:i.startDate,returnDate:i.endDate,travelers:i.travelers,feesIncluded,
    conditionsKey:bags&&changes&&refunds?normalize([bags,changes,refunds].join('|')):'',itineraryKey:ids.length===2?ids.join('|'):undefined,benefit};
}
function offerLineProducts(i:TripSourceInput,l:Lane,p:PublicPage):TripSourceOption[] {
  // Named operator page / offering plus a locally associated unit price. Exclude average/marketing/fees, mixed or previous amounts.
  const results:TripSourceOption[]=[]; const labeled = l.kind==='flight' ? [...p.html.matchAll(/aria-label=["']([^"'<>]{20,550})["']/gi)].map(m=>m[1]).filter(t=>/round.trip|one.way|return fare/i.test(t)&&/\d+[.,]?\d*\s*(?:EUR|GBP|USD|€|£)|(?:EUR|GBP|USD|€|£)\s*\d/i.test(t)).slice(0,100):[];
  const raw=[...labeled.map(t=>'# '+t),...p.markdown.slice(0,125000).split(/\n/)].map(t=>t.replace(/(\d)\s+([,.])\s*(\d{2})/g,'$1$2$3').replace(/\beuros?\b/ig,'EUR')).filter(t=>t.trim()).slice(0,2400); let heading='';
  for(let ix=0;ix<raw.length;ix++){
    const line=clean(raw[ix]); if(!line||line.length>1200)continue;
    if(/^#{1,5}\s/.test(raw[ix]))heading=line.slice(0,180);
    if(l.kind==='activity'&&/^(?:youth|children?|child|infant|teen|student)\b/i.test(heading))continue;
    if(noPrice.test(line)||/\b(?:up to|at most)\b.{0,16}(?:EUR|€)/i.test(line))continue;
    const values=[...line.matchAll(currencyPattern)];if(values.length!==1)continue;
    const amountScope=line.slice(Math.max(0,values[0].index!-10),values[0].index!+values[0][0].length+10);
    if(/[-–—]\s*(?:€|£|EUR|GBP|USD)\s*\d|(?:€|£|EUR|GBP|USD)\s*\d+[.,]?\d*\s*[-–—]\s*\d|\bbetween\b/i.test(amountScope))continue;
    const m=values[0],token=(m[1]||m[2]||m[5]||'').toUpperCase(),code=symbols[token]??token; const value=explicitAmount(m[3]||m[4],code); if(value===null)continue;
    const nearby=[clean(raw[ix-1]??''),line,clean(raw[ix+1]??'')];
    const ageBand=l.kind==='activity'?raw.slice(Math.max(0,ix-5),ix).map(clean).reverse().find(t=>/^(?:adult|adults|youth|child|children|infant)(?:\s*\([^)]*\))?$/i.test(t)):undefined;
    if(ageBand&&!/^adults?\b/i.test(ageBand))continue;
    if(ageBand)nearby.unshift(ageBand+' '+(nearby[0]??''));
    const context=unique([heading,line,...nearby.filter(s=>s!==line&&s.length<125&&!/[€£$]|\b(?:EUR|GBP|USD)\b/i.test(s))]).join(' | ');
    if(noPrice.test(context)||(!/\b(?:from|price|fare|rate|ticket|room|night|adult|person|round.trip|return|one.way|vehicle|transfer|tour|journey|ride|metro|contactless|trip|class|por pessoa|por noite)\b/i.test(context)))continue;
    const title=p.title||heading;if(!title)continue;
    if(l.kind==='flight'&&/^From\s/i.test(line)&&/fare type|round.trip/i.test(line)&&!localRoutesMatch(line,i,l))continue;
    // An explicit foreign route in an ancillary heading is not an offer for this route. A block about an unrelated add-on is not the headline product.
    if(/\b(?:parking|breakfast|rental car|souvenir|deposit|discount|luggage|meal supplement|resort fee|tax only|gift card|child price|extra night|optional extra)\b/i.test(heading+' '+line))continue;
    if(l.kind==='flight'&&!/return|round.trip|one.way/i.test(line+' '+heading+' '+nearby[0]+' '+nearby[2]))continue;
    if(l.kind==='flight'&&/(?:flights?|fares?) (?:to|from) [A-Za-z]/i.test(heading)&&!has(heading,i.destination)&&!has(heading,i.origin))continue;
    if(l.kind==='activity'&&wordsFood.test(interest(i))&&!wordsFood.test([title,heading].join(' ')))continue;
    const row=product(i,l,p,title,value,code,'',context,/\bfrom\b|starting/i.test(context)); if(row&&row.basis!=='unknown')results.push(row);
  }
  return results;
}
function editorialOrStale(title:string,url:string):boolean {
  const u=new URL(url), path=u.pathname.toLowerCase(),host=u.hostname.toLowerCase();
  if(/(?:^|\.)community\.|(?:^|\.)forum\.|(?:^|\.)reddit\.|(?:^|\.)tripadvisor\..*\/ShowTopic/i.test(host))return true;
  if(/forum|showtopic[-/]|travel-board|discussion|(?:^|[-_/])guide(?:[-./]|$)|(?:^|[-_/])tips(?:[-./]|$)|(?:^|[-_/])advice(?:[-./]|$)|travel.?guide|dh20\d{2}|msrconf|issbd/.test(path+' '+host))return true;
  if(/\b(?:forum|community discussion|travel advice|travel board|what (?:a room|it) (?:really )?costs|tourist guide|tickets, lines and map|getting from |ways to get|transportation options compared|dh20\d{2})\b/i.test(title))return true;
  return /\b(?:preferential rates|united nations|corporate contract|city guide|travel guide|cost of living|best \d+|best guided|what to expect|travel tips|travel news|conference|symposium|delegate rates|dh20[0-9]{2}|average (?:cost|price))\b/i.test(title)||/\/(?:city-guides?|travel-guides?|guides?|blog|stories?|news|articles?)(?:\/|$)/i.test(new URL(url).pathname);}
function publicLinks(page:PublicPage):{url:string;label:string}[]{
 const out:{url:string;label:string}[]=[];for(const m of page.html.matchAll(/<a\b[^>]*?href=["']([^"'<>]{1,1600})["'][^>]*>([\s\S]{0,650}?)<\/a>/gi)){let u='';try{u=publicWebUrl(new URL(m[1].replace(/&amp;/g,'&'),page.url).href)||'';}catch{continue;}if(u&&!out.some(x=>x.url===u))out.push({url:u,label:clean(m[2])});if(out.length>=350)break;}return out;
}
/** Follow only pricing/room links actually supplied by this public property. */
export function relatedStayLinks(page:PublicPage,occupancy?:number):{url:string;label:string}[]{
 const host=(url:string)=>new URL(url).hostname.replace(/^www\./,'');
 const wanted=occupancy===1?/\bsingle\b/i:occupancy===2?/\b(?:double|twin)\b/i:/\broom\b/i;
 const score=(link:{url:string;label:string})=>{
  const path=new URL(link.url).pathname;let nearPrice=false,from=0;
  for(let n=0;n<8;n++){const at=page.html.indexOf(path,from);if(at<0)break;from=at+path.length;
   const context=clean(page.html.slice(Math.max(0,at-850),at+850).replace(/&euro;/gi,'€'));
   if(/(?:EUR|GBP|USD|[€£$])\s*\d|\d[\d,.]*\s*[€£]/i.test(context)){nearPrice=true;break;}
  }
  return Number(wanted.test(link.label+' '+path))*40+Number(nearPrice)*20+Number(/stay|save|deal|promo|discount/i.test(path))*8+Number(/rate|price|offer|tariff/i.test(path+link.label))*5;
 };
 return publicLinks(page).filter(link=>link.url.replace(/\/$/,'')!==page.url.replace(/\/$/,'')&&host(link.url)===host(page.url)&&/room|offer|rate|price|tariff|package|special|stay|save|deal|promo/i.test(link.label+' '+new URL(link.url).pathname)&&!/checkout|payment|cart|account|login/i.test(new URL(link.url).pathname))
  .sort((a,b)=>score(b)-score(a)).slice(0,2);
}

export function qualifyTripPage(i:TripSourceInput,l:Lane,page:PublicPage):TripSourceOption[] {
  if(!publicWebUrl(page.url)||!Number.isFinite(Date.parse(page.observedAt)))return [];
  // News, TripAdvisor-style price summaries and citywide averages are not bookable products.
  if(editorialOrStale(page.title,page.url))return [];
  const rows=extractWebPrices(page,cat[l.kind]).flatMap(o=>{const e=o.evidence; const row=product(i,l,page,o.title,e.amount,e.currency,e.basis,e.excerpt,e.isFromPrice);return row?[row]:[];});
  const supplemental=offerLineProducts(i,l,page);
  return [...new Map([...rows,...supplemental].map(v=>[priceIdentity(v),v])).values()].filter(v=>l.cabin==='business'?v.cabin==='business':v.cabin!=='business').slice(0,8);
}
const ecbUrl='https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
async function euroRates(signal:AbortSignal):Promise<{date:string;rates:Record<string,number>}|null>{
  try {
    const x=await fetch(ecbUrl,{signal:AbortSignal.any([signal,AbortSignal.timeout(3200)]),redirect:'error',headers:{Accept:'application/xml'},cache:'no-store'});
    if(!x.ok||Number(x.headers.get('content-length')||0)>20000)return null;
    const t=await x.text();if(t.length>20000)return null;
    const date=t.match(/\btime=['"](\d{4}-\d\d-\d\d)['"]/i)?.[1];if(!date||!dateOK(date)||Date.now()-Date.parse(date)>8*864e5||Date.parse(date)>Date.now()+864e5)return null;
    const rates:Record<string,number>={EUR:1};for(const m of t.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g)){const n=Number(m[2]);if(Number.isFinite(n)&&n>0)rates[m[1]]=n;}
    return {date,rates};
  } catch{return null;}
}
const transport:Transport={search:searchPublicPages,read:scrapePublicPage,browser:readPublicBrowserPage,fx:euroRates,semantic:async x=>(await import('./trip-planner-extract')).extractPlannerBatchOffers(x)};
export function normalizedPreferenceHints(preferences?:string[]):string[] {return categories.map(k=>lookupHints({preferences},k));}
const withinWebLimit=createPublicSourceWorkLimit(2);
function alternateQuery(i:TripSourceInput,l:Lane):string {
  if(l.kind==='stay')return `${i.destination} hotel rooms official "from" "per night" room rates`;
  if(l.kind==='activity')return `${i.destination} ${wordsFood.test(interest(i))?'"food tour"':interest(i)||'walking tour'} price per person euro adult tickets official`;
  if(l.kind==='transfer')return i.slot?.mode==='intercity'?`${i.origin} to ${i.destination} airline train coach official one-way ticket fare ${cur(i.currency)}`:`${i.destination} metro official airport single ticket contactless airport to city fare`;
  return `airline flights from ${l.reverse?i.destination:i.origin} to ${l.reverse?i.origin:i.destination} ${requestedCabin(i,l)} ${l.reverse?'one-way':'round trip'} airline fares ${cur(i.currency)}`;
}
function checkoutPage(i:TripSourceInput,l:Lane):PublicSearchRow|null {
  // Explicit-date deep links are additional candidates; URL parameters are not proof of an available price.
  if(l.kind==='stay'){
    const q=new URLSearchParams({ss:i.destination,checkin:i.startDate,checkout:i.endDate,group_adults:String(i.adults??i.travelers-(i.children??0)),group_children:String(i.children??0),no_rooms:String(i.rooms??1),selected_currency:cur(i.currency)});
    return {url:`https://www.booking.com/searchresults.html?${q}`,title:`Stays in ${i.destination}`,description:'Search requested dates and occupancy.'};
  }
  if(l.kind==='flight'&&!l.reverse){
    const q=new URLSearchParams({q:`${requestedCabin(i,l)} round-trip flights from ${i.origin} to ${i.destination} departing ${i.startDate} returning ${i.endDate} for ${i.travelers} adults`,curr:cur(i.currency),hl:'en'});
    return {url:`https://www.google.com/travel/flights?${q}`,title:`Flights from ${i.origin} to ${i.destination}`,description:'Search requested dates on the public flight comparison page.'};
  }
  return null;
}
function supplierDiscoveryQuery(i:TripSourceInput):string {
  const origin=safe(i.origin),destination=safe(i.destination);
  switch(i.slot?.mode){
    case 'oneway':return `${origin} to ${destination} cheap flights airline low fare calendar one way`;
    case 'room':return `${destination} hotel ${i.slot.occupancy===1?'single room':i.slot.occupancy===2?'double room':'room'} nightly offers price per night`;
    case 'intercity':return `${origin} to ${destination} ${/\b(?:train|rail)\b/i.test((i.preferences??[]).join(' '))?'train rail official tickets fare':'flight train bus official tickets fare'}`;
    case 'airport-arrival':
    case 'airport-departure':return `${destination} airport official public transport ticket tariff adult single journey price`;
    case 'experience':return `${destination} ${[...new Set(interest(i).split(' '))].join(' ')} tour operator tickets price`;
    default:return '';
  }
}
function rankHit(i:TripSourceInput,l:Lane,r:PublicSearchRow):number {
  const s=normalize(r.title+' '+r.description),url=r.url.toLowerCase();let score=0;
  if(has(s,i.destination))score+=3;if(l.kind==='flight'&&has(s,i.origin))score+=3;
  if(l.cabin==='business'&&/business.class/.test(s))score+=5;
  if(l.kind==='activity'&&wordsFood.test(interest(i))&&wordsFood.test(r.title))score+=5;
  if(l.kind==='transfer'&&/airport|shuttle|aeroporto/.test(s))score+=3;
  if(l.kind==='stay'&&/hotel|guesthouse|apartment/.test(r.title.toLowerCase()))score+=3;
  if(/[€£]|\bEUR\b/i.test(r.description))score+=2;
  // A visible amount ranks a page for inspection; only its fetched product
  // evidence can qualify money. Do not bury priced property pages beneath
  // generic room descriptions which publish no rates.
  if(l.kind==='stay'&&/(?:[$€£]\s*\d|\b(?:USD|EUR|GBP)\s*\d)/i.test(r.title+' '+r.description)&&/\b(?:room|nightly|night|from)\b/i.test(s))score+=14;
  if(/tripadvisor|reddit|pinterest|instagram|youtube|quora|facebook|wikipedia|wikivoyage|\/city-guides?\/|\/travel-guides?\/|\/stor(?:y|ies)\//.test(url))score-=12;
  if(l.kind==='transfer'&&/\.aero$/i.test(new URL(url).hostname)&&/airport|aeroporto|aeropuerto/i.test(s))score+=20;
  if(l.kind==='transfer'&&/metro|airport|transit|shuttle/.test(new URL(url).hostname)){score+=6;if(/airport|aeroporto/.test(new URL(url).pathname))score+=8;}
  if(editorialOrStale(r.title,r.url)||/\b(?:conference|congress|symposium|delegates?)\b/i.test(s))score-=30;
  if(l.kind==='stay'&&/(?:guesthouse|double room|room rates|per night|double rooms)/i.test(s))score+=4;
  if(l.kind==='activity'&&/food|tours?|culinary/.test(new URL(url).hostname)&&!url.includes('guide'))score+=3;
  if(l.kind==='stay'&&/hotel|hostel|inn|pension|guesthouse/.test(new URL(url).hostname))score+=3;
  if(l.kind==='flight'&&/airline|airways|air\.|fly|aviation|flights-from/.test(url)&&has(r.title,i.origin)&&has(r.title,i.destination))score+=6;
  if(/average|travel guide|cost of living|blog|forum|review of/.test(s))score-=4;
  if(/round.trip|return fare|nightly rate|per (?:person|adult|night)|starting at|tickets from|single ticket/.test(s))score+=2;
  if(i.slot){
    const {hostname,pathname}=new URL(r.url);
    const propertyPath=/\/(?:hotel\/[^/]+|[^/]+(?:\.mhd|\.)\d+\.ksp)\/?$/i.test(pathname);
    const comparison=!propertyPath&&/\b(?:compare|best hotels|hotels in|top hotels|find and compare|hotel deals|price comparison)\b/i.test(s);
    if(comparison&&l.kind==='stay')score-=12;
    if(l.kind==='stay'&&/\/(?:rooms?|accommodation|habitaciones|quartos)(?:[/-]|$)/i.test(pathname)&&!comparison)score+=12;
    if(l.kind==='stay'&&/\b(?:rates?|tariffs?|prices?|preisliste|cenik|cennik)\b/i.test(pathname.replace(/[-_]/g,' '))&&!comparison)score+=16;
    if(l.kind==='stay'&&!comparison&&/\b(?:price list|rooms? (?:and|&) prices|tariffs?|cenik|cennik)\b/i.test(canonicalCityText(r.title)))score+=16;
    if(l.kind==='flight'&&/\/(?:cheap-flights|low-fare-calendar|flights-from|vuelos-baratos)\//i.test(pathname)&&!/(?:comparison|reviews)/i.test(s))score+=8;
    if(i.slot.mode==='intercity'&&/\/(?:bus-routes|coach-routes|bus-tickets)\//i.test(pathname))score+=14;
    if(i.slot.mode==='intercity'){const title=canonicalCityText(r.title),forward=canonicalCityText(i.origin)+' to '+canonicalCityText(i.destination),reverse=canonicalCityText(i.destination)+' to '+canonicalCityText(i.origin);if(title.startsWith(forward))score+=30;if(new RegExp('^'+forward.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:\\s*[-–—:|]|$)').test(title))score+=30;if(title.startsWith(reverse))score-=40;}
    if(l.kind==='activity'&&hostname.includes('tour')&&!/activities|tourradar|tripadvisor|guide|viator/.test(hostname))score+=6;
  }
  return score;
}
function pairFlights(i:TripSourceInput,rows:TripSourceOption[],reverse:TripSourceOption[]):TripSourceOption[] {
  const pairs:TripSourceOption[]=[];
  for(const go of rows.filter(x=>x.basis==='oneway_per_person'&&!x.tags.includes('inbound'))){
    for(const back of reverse.filter(x=>x.basis==='oneway_per_person')){
      if((i.children??0)>0&&(go.match!=='dated'||back.match!=='dated'))continue;
      if(!go.unitPrice||!back.unitPrice||!go.currency||go.currency!==back.currency||go.cabin!==back.cabin||go.url===back.url)continue;
      const price=money(go.unitPrice+back.unitPrice);
      pairs.push({...go,title:`${i.origin} → ${i.destination} and return · two one-way fares`,basis:'roundtrip_per_person',match:'advertised',unitPrice:price,quantity:i.travelers,estimatedTotal:money(price*i.travelers),relatedUrls:[back.url],fromPrice:go.fromPrice||back.fromPrice,
        semanticProof:go.semanticProof&&back.semanticProof?{...go.semanticProof,basis:'roundtrip_per_person',amount:price,currency:go.currency,components:[go.semanticProof,back.semanticProof],calculation:{operation:'sum_one_way_fares',amount:price,currency:go.currency}}:undefined,
        originalPrice:undefined,assumptions:unique([...go.assumptions,...back.assumptions,`Outbound: ${go.title}, ${go.currency} ${go.unitPrice} per passenger. Return: ${back.title}, ${back.currency} ${back.unitPrice} per passenger. These are separate advertised fares, not a through ticket or confirmed dates.`]),evidenceText:`Outbound: ${go.evidenceText} • Return: ${back.evidenceText}`,tags:unique([...go.tags,'separate one-way fares'])});
    }
  }
  return pairs;
}
async function publicHtmlDiscovery(query:string,signal:AbortSignal):Promise<PublicSearchRow[]>{
  const url='https://html.duckduckgo.com/html/?'+new URLSearchParams({q:query,kl:'uk-en'});const page=await directTripPage(url,signal);if(!page)return [];
  const rows:PublicSearchRow[]=[];for(const m of page.html.matchAll(/<a\b([^>]*class=["'][^"']*result__a[^"']*["'][^>]*)>([\s\S]{0,550}?)<\/a>/gi)){
    const raw=m[1].match(/href=["']([^"'<>]+)["']/i)?.[1];if(!raw)continue;let target='';try{const link=new URL(raw.replace(/&amp;/g,'&'),url);target=publicWebUrl(link.searchParams.get('uddg')??link.href)??'';}catch{continue;}
    if(target&&!/duckduckgo\.com$/.test(new URL(target).hostname)&&!rows.some(x=>x.url===target))rows.push({url:target,title:clean(m[2]),description:''});if(rows.length>=6)break;
  }return rows;
}
const reportCache=new Map<string,{at:number;report:TripSourceReport}>();
// Short-lived retrieval work, not a second traveler memory. Reuse source pages
// in the missing-slot refinement pass without repeating its initial searches.
type DiscoveryWork={locations?:import('./trip-planner-extract').PlannerLocationEvidence[];at:number;bytes:number;interpretation:'not_started'|'completed'|'interrupted';report:TripSourceReport;pages:{page:PublicPage;kinds:PlannerKind[];lanes:string[];priority:number}[]};
const discoveryWork=new Map<string,DiscoveryWork>();
const DISCOVERY_BYTES=16*1024*1024;
function saveDiscoveryWork(key:string,report:TripSourceReport,pages:DiscoveryWork['pages'],interpretation:DiscoveryWork['interpretation'],locations:NonNullable<DiscoveryWork['locations']>=[]){
 const bytes=pages.reduce((total,entry)=>total+entry.page.html.length+entry.page.markdown.length,0);
 if(bytes>DISCOVERY_BYTES/2)return;
 discoveryWork.delete(key);discoveryWork.set(key,{at:Date.now(),bytes,interpretation,locations,report:structuredClone(report),pages});
 let total=[...discoveryWork.values()].reduce((sum,row)=>sum+row.bytes,0);
 while(discoveryWork.size>24||total>DISCOVERY_BYTES){const oldest=discoveryWork.keys().next().value!;total-=discoveryWork.get(oldest)!.bytes;discoveryWork.delete(oldest);}
}
export async function sourceTripComponents(input:TripSourceInput,options:{signal?:AbortSignal;currency?:string;forceRefresh?:boolean;phase?:'coverage'|'refinement';workId?:string;semanticReader?:SemanticReader;onPartial?:(report:TripSourceReport)=>void}={}, deps:Transport=transport):Promise<TripSourceReport>{
  const began=performance.now(), components:TripSourceReport['components']={flight:[],stay:[],transfer:[],activity:[]}, traces:SourceTrace[]=[];
  const publishPartial=()=>options.onPartial?.(structuredClone({components,traces,elapsedMs:Math.round(performance.now()-began),cached:false}));
  if(((!input.categories?.length||input.categories.includes('flight'))&&!input.origin?.trim())||!input.destination?.trim()||!dateOK(input.startDate)||!dateOK(input.endDate)||nights(input)<(input.slot?0:1)||nights(input)>365||!Number.isInteger(input.travelers)||input.travelers<1||input.travelers>60)throw new Error('Trip sourcing requires a route, valid stay dates, and traveler count.');
  const i={...input,origin:safe(input.origin??''),destination:safe(input.destination),currency:cur(options.currency??input.currency)};
  const key=createHash('sha256').update(JSON.stringify([i.origin,i.destination,i.startDate,i.endDate,i.travelers,i.children??0,i.rooms??1,i.currency,interest(i),categories.map(k=>lookupHints(i,k)),(i.preferences??[]).map(value=>value.trim().toLowerCase()).sort(),i.categories?.slice().sort(),i.slot,i.protectedProducts])).digest('hex');
  const previous=deps===transport?reportCache.get(key):null;
  if(options.signal?.aborted)throw options.signal.reason;
  if(!options.forceRefresh&&!i.discoveryHints?.length&&previous&&Date.now()-previous.at<240_000)return {...previous.report,cached:true,elapsedMs:Math.round(performance.now()-began),traces:[...previous.report.traces,{kind:'flight',phase:'reuse',elapsedMs:0,outcome:'Reused the same route, dates, party, currency and interests within four minutes; original observation timestamps retained.'}]};
  const sourceWorkKey=createHash('sha256').update(key+'\0'+(options.workId??'')).digest('hex');
  const cachedDiscovery=options.phase==='refinement'?discoveryWork.get(sourceWorkKey):undefined;
  const reuseDiscovery=!!cachedDiscovery&&Date.now()-cachedDiscovery.at<240_000;
  const deadline=AbortSignal.timeout(25_000);const signal=options.signal?AbortSignal.any([options.signal,deadline]):deadline;
  const locations:import('./trip-planner-extract').PlannerLocationEvidence[]=reuseDiscovery?[...(cachedDiscovery!.locations??[])]:[];
  const readCache=new Map<string,Promise<Awaited<ReturnType<typeof scrapePublicPage>>>>(); const httpCache=new Map<string,Promise<PublicPage|null>>();
  if(reuseDiscovery){for(const kind of categories)components[kind].push(...structuredClone(cachedDiscovery!.report.components[kind]));traces.push(...cachedDiscovery!.report.traces,{kind:i.categories?.[0]??'flight',phase:'reuse',elapsedMs:0,outcome:'Reused this source pass’s actual pages for missing-slot refinement; original observation times retained.'});}
  const followedEventLinks=new Set<string>(),activityListings=new Set<string>();
  let activityItemRendered=false;
  let browserReads=0;const localKinds=new Set<PlannerKind>();
  const pages=new Map<string,{page:PublicPage;kinds:Set<PlannerKind>;lanes:Set<string>;priority:number}>();
  const remember=(page:PublicPage,l:Lane,priority=0)=>{// Unverified regex hits must not promote ancillary prices over actual room pages.
    const lane=l.kind+':'+(l.reverse?'inbound':l.cabin==='business'?'business':'outbound'),prior=pages.get(page.url);if(prior){prior.page=page;prior.kinds.add(l.kind);prior.lanes.add(lane);prior.priority=Math.max(prior.priority,priority);}else pages.set(page.url,{page,kinds:new Set([l.kind]),lanes:new Set([lane]),priority});};
  if(reuseDiscovery)for(const entry of cachedDiscovery!.pages){pages.set(entry.page.url,{page:entry.page,kinds:new Set(entry.kinds),lanes:new Set(entry.lanes),priority:entry.priority});if(entry.kinds.includes('activity')&&isActivityProductListing(entry.page,i.destination))activityListings.add(entry.page.url);}
  // Fetch conversion evidence in parallel with public retrieval; semantic interpretation gets its own deadline.
  const fxSignal=AbortSignal.any([options.signal??new AbortController().signal,AbortSignal.timeout(3200)]);
  const fxTask=deps.fx(fxSignal).catch(()=>null);
  const reserveActivityItemRender=(l:Lane,url:string)=>{
    if(l.kind!=='activity'||!/\/(?:items?|activities|activity|experiences?|tours?|products?)\/[^/]+\/?$/i.test(new URL(url).pathname))return true;
    if(activityItemRendered||followedEventLinks.size>=2)return false;
    activityItemRendered=true;followedEventLinks.add(url);return true;
  };
  // Search may land directly on the product detail, including during the one
  // bounded refinement query. Its actual item CTA needs the same discovery
  // path as homepage -> detail; never require a particular entry-page order.
  async function followActivityProducts(page:PublicPage,l:Lane,activeSignal:AbortSignal):Promise<TripSourceOption[]>{
    if(l.kind!=='activity'||activeSignal.aborted||followedEventLinks.size>=2)return [];
    const found:TripSourceOption[]=[],cardPrices=readPricedActivityCards(i,page);
    const protectedCardGap=(i.pinnedInterests??[]).some(request=>{const name=canonicalCityText(request);return !name||!cardPrices.some(row=>row.semanticProof&&row.estimatedTotal!==null&&[row.title,row.semanticProof.productQuote].some(copy=>canonicalCityText(copy).includes(name)));});
    if(cardPrices.length&&!protectedCardGap)return found;
    const {primaryActivityDetailLinks,publicActivityItemLinks}=await import('./trip-planner-extract');
    const primary=primaryActivityDetailLinks(page),primaryUrls=new Set(primary.map(link=>link.url));
    const readItem=async(product:PublicPage,title:string)=>{
      if(activityItemRendered||followedEventLinks.size>=2||activeSignal.aborted)return;
      const item=publicActivityItemLinks(product,title)[0],render=deps.render??(deps===transport?readPlannerPage:undefined);
      if(!item||!render||followedEventLinks.has(item.url)||!reserveActivityItemRender(l,item.url))return;
      const at=performance.now();
      const rendered=await withinWebLimit(activeSignal,()=>render(item.url,{signal:activeSignal,timeoutMs:10000}));
      if(rendered.ok){remember(rendered.page,l,60);found.push(...readPricedActivityCards(i,rendered.page));}
      traces.push({kind:'activity',phase:'browser',url:item.url,elapsedMs:Math.round(performance.now()-at),outcome:rendered.ok?'Read published own-product public item landing; price, unit and date applicability need independent proof':rendered.code});
    };
    // Prefer an explicitly bound own primary detail when this is a listing.
    // Otherwise a directly discovered detail can supply its own literal CTA.
    if(!primary.length&&!isActivityProductListing(page,i.destination))await readItem(page,page.title);
    const requested=(i.interests??[]).join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word=>word.length>3);
    const details=[...primary,...structuredEventLinks(page,i.destination),...pricedActivityLinks(page,i.destination)].sort((a,b)=>Number(primaryUrls.has(b.url))-Number(primaryUrls.has(a.url))||requested.filter(word=>b.title.toLowerCase().includes(word)).length-requested.filter(word=>a.title.toLowerCase().includes(word)).length);
    for(const link of details.slice(0,2)){
      if(followedEventLinks.has(link.url)||followedEventLinks.size>=2||!primaryUrls.has(link.url)&&((i.pinnedInterests??[]).length>0||followedEventLinks.size>=1)||activeSignal.aborted)continue;
      followedEventLinks.add(link.url);const at=performance.now(),direct=deps.direct??(deps===transport?directTripPage:undefined);let detail=direct?await direct(link.url,activeSignal):null;
      if(!detail){const fetched=await withinWebLimit(activeSignal,()=>deps.read(link.url,{signal:activeSignal,timeoutMs:6200}));if(fetched.ok)detail=fetched.page;}
      if(detail){remember(detail,l,40);found.push(...readPricedActivityCards(i,detail));if(primaryUrls.has(link.url))await readItem(detail,link.title);}
      traces.push({kind:'activity',phase:'read',url:link.url,elapsedMs:Math.round(performance.now()-at),outcome:detail?(primaryUrls.has(link.url)?'Read own priced primary product detail; its price and ticket unit require independent proof':'Read exact named Event product; adult/individual ticket unit still requires verification'):'Named Event product could not be read'});
    }
    return found;
  }
  async function lane(l:Lane):Promise<TripSourceOption[]>{
    if(signal.aborted)return [];
    const query=i.slot?buildTripSourceQuery(i,l):deps===transport&&l.kind==='stay'?`${i.destination} hotel rooms official "from" "per night" double room`:deps===transport&&l.kind==='activity'&&wordsFood.test(interest(i))?`${i.destination} "food tour" operator official price per person adults ${i.currency}`:buildTripSourceQuery(i,l),start=performance.now();
    const reply=await withinWebLimit(signal,()=>deps.search(query,{signal,limit:6,timeoutMs:7800}));
    traces.push({kind:l.kind,phase:'search',query,elapsedMs:Math.round(performance.now()-start),outcome:reply.ok?`${reply.results.length} candidate links`:reply.code});
    const discoveryRows=(reply.ok?reply.results:deps===transport?await publicHtmlDiscovery(query,signal):[]).filter(r=>!editorialOrStale(r.title,r.url));
    if(!discoveryRows.length&&!reply.ok){return [];}
    const byDomain=new Set<string>(),ranked=[...discoveryRows].filter(r=>publicWebUrl(r.url)).sort((a,b)=>rankHit(i,l,b)-rankHit(i,l,a));
    const ordered=ranked.filter(r=>{const d=new URL(r.url).hostname;if(byDomain.has(d))return false;byDomain.add(d);return true;});
    const fallback=i.slot&&l.kind!=='stay'?null:checkoutPage(i,l);if(fallback&&!ranked.some(r=>r.url===fallback.url))ordered.push(fallback);
    const discovery=(r:PublicSearchRow):TripSourceOption=>({component:l.kind,title:r.title||new URL(r.url).hostname,url:r.url,sourceHost:new URL(r.url).hostname,observedAt:new Date().toISOString(),unitPrice:null,currency:null,basis:'unknown',quantity:null,estimatedTotal:null,match:'unpriced',assumptions:['Public discovery link; no qualified price was read.'],evidenceText:'',tags:[],fromPrice:false});
    const qualifyRead=async(page:PublicPage):Promise<TripSourceOption[]>=>{
      const listing=l.kind==='activity'&&isActivityProductListing(page,i.destination);if(listing)activityListings.add(page.url);
      const cardPrices=l.kind==='activity'?readPricedActivityCards(i,page):[];
      const hints=listing?[]:qualifyTripPage(i,l,page);
      if(l.kind==='transfer'){const {verifyPublishedSingleJourneyTickets}=await import('./trip-planner-extract');hints.push(...verifyPublishedSingleJourneyTickets(i,page,options.signal??signal));}
      cardPrices.push(...await followActivityProducts(page,l,signal));

      if(deps!==transport)return [...cardPrices,...hints];
      const {verifyLiteralPlannerOptions}=await import('./trip-planner-extract');
      if(i.slot?.mode==='room')for(const evidence of await publicPlaceEvidenceForHotel(page,i.destination,signal)){
        if(!locations.some(row=>row.place===evidence.place&&row.region===evidence.region&&row.page.url===evidence.page.url)){locations.push(evidence);traces.push({kind:'stay',phase:'read',url:evidence.page.url,elapsedMs:Math.round(performance.now()-began),outcome:`Verified public place hierarchy: ${evidence.place} is within ${evidence.region}; no price transferred.`});}
      }
      return listing?cardPrices:[...cardPrices,...hints,...verifyLiteralPlannerOptions(i,page,hints,options.signal??new AbortController().signal),...readStructuredPublicCards(i,page,locations)];
    };
    async function read(r:PublicSearchRow,mayBrowser:boolean,directOnly=false):Promise<TripSourceOption[]>{
      if(signal.aborted)return [];
      const t=performance.now();
      if(deps===transport){let net=httpCache.get(r.url);if(!net){net=directTripPage(r.url,signal);httpCache.set(r.url,net);}const actual=await net;if(actual)remember(actual,l,rankHit(i,l,r));let direct=actual?await qualifyRead(actual):[];
        traces.push({kind:l.kind,phase:'direct',url:r.url,elapsedMs:Math.round(performance.now()-t),outcome:actual?`${direct.length} priced options on ${actual.title.slice(0,90)}`:'No admissible public HTML'});
        if(actual&&l.kind==='stay'&&i.slot?.mode==='room'){
          const confirmed=direct.filter(row=>row.semanticProof);
          if(!confirmed.some(row=>row.estimatedTotal!==null)){
            const related=await Promise.all(relatedStayLinks(actual,i.slot.occupancy).map(async link=>{
              let task=httpCache.get(link.url);if(!task){task=directTripPage(link.url,signal);httpCache.set(link.url,task);}
              const page=await task;if(page)remember(page,l,rankHit(i,l,r)-8);
              let found=page?await qualifyRead(page):[];
              traces.push({kind:l.kind,phase:'direct',url:link.url,elapsedMs:Math.round(performance.now()-t),outcome:page?'Read a linked property room/offer page':'Linked property page unavailable'});
              if(mayBrowser&&!directOnly&&!localKinds.has(l.kind)&&!signal.aborted&&!found.some(v=>v.semanticProof&&v.estimatedTotal!==null)&&/reservations?|booking|availability/i.test(new URL(link.url).pathname)){
                localKinds.add(l.kind);const beganBrowser=performance.now();
                const rendered=await readPlannerPage(link.url,{signal,timeoutMs:9000});
                if(rendered.ok){remember(rendered.page,l,rankHit(i,l,r)-8);found=[...found,...await qualifyRead(rendered.page)];}
                traces.push({kind:l.kind,phase:'browser',url:link.url,elapsedMs:Math.round(performance.now()-beganBrowser),outcome:rendered.ok?'Rendered linked public availability page':rendered.code});
              }
              return found;
            }));direct.push(...related.flat());
          }
        }
        if(direct.some(v=>v.semanticProof&&v.estimatedTotal!==null))return direct;
        if(actual&&l.kind==='transfer'&&/metro|airport|aeroport|transit/i.test(new URL(actual.url).hostname)){
          const destHost=new URL(actual.url).hostname.replace(/^www\./,'');const ds=publicLinks(actual).filter(x=>x.url!==actual.url&&/airport|aeroporto|aeropuerto/i.test(x.label+' '+new URL(x.url).pathname)&&new URL(x.url).hostname.replace(/^www\./,'')===destHost).sort((a,b)=>Number(/metro.*airport|airport.*metro/i.test(b.url+b.label))-Number(/metro.*airport|airport.*metro/i.test(a.url+a.label))).slice(0,2);
          const linked=await Promise.all(ds.map(async x=>{let t=httpCache.get(x.url);if(!t){t=directTripPage(x.url,signal);httpCache.set(x.url,t);}const page=await t;if(page)remember(page,l,rankHit(i,l,r)+2);const found=page?await qualifyRead(page):[];traces.push({kind:l.kind,phase:'direct',url:x.url,elapsedMs:Math.round(performance.now()-start),outcome:`${found.length} priced options from linked operator airport page`});return found;}));direct=linked.flat();if(direct.some(v=>v.semanticProof&&v.estimatedTotal!==null))return direct;
        }


        // A full, readable page has already been inspected: don't scrape the same HTML again or spend a browser slot on it.
        if(directOnly||actual&&actual.markdown.trim().length>1000&&!/enable javascript|turn on javascript|loading availability/i.test(actual.markdown.slice(0,450)))return direct;
        if(mayBrowser&&!localKinds.has(l.kind)&&(l.kind==='stay'||localKinds.size<1||localKinds.has('stay')&&localKinds.size<2)&&!signal.aborted&&reserveActivityItemRender(l,r.url)){localKinds.add(l.kind);const b=performance.now(),br=await readPlannerPage(r.url,{signal,timeoutMs:6500});if(br.ok)remember(br.page,l,rankHit(i,l,r));const parsed=br.ok?await qualifyRead(br.page):[];traces.push({kind:l.kind,phase:'browser',url:r.url,elapsedMs:Math.round(performance.now()-b),outcome:br.ok?`${parsed.length} priced options from ${br.page.browserProvider==='browserbase'?'Browserbase':'local Chrome'}`:br.code});if(br.ok)return parsed;}
      }
      let task=readCache.get(r.url);if(!task){task=withinWebLimit(signal,()=>deps.read(r.url,{signal,timeoutMs:6200}));readCache.set(r.url,task);}
      const out=await task;if(out.ok)remember(out.page,l,rankHit(i,l,r));let rows=out.ok?await qualifyRead(out.page):[];
      traces.push({kind:l.kind,phase:'read',url:r.url,elapsedMs:Math.round(performance.now()-t),outcome:out.ok?`${rows.length} priced options`:out.code});
      if(!rows.some(v=>v.semanticProof&&v.estimatedTotal!==null)&&deps===transport&&mayBrowser&&!localKinds.has(l.kind)&&(l.kind==='stay'||localKinds.size<1||localKinds.has('stay')&&localKinds.size<2)&&!signal.aborted&&performance.now()-began<23000&&reserveActivityItemRender(l,r.url)){localKinds.add(l.kind);const b=performance.now();const br=await readPlannerPage(r.url,{signal,timeoutMs:9000});if(br.ok){remember(br.page,l,rankHit(i,l,r));rows=[...rows,...await qualifyRead(br.page)];}traces.push({kind:l.kind,phase:'browser',url:r.url,elapsedMs:Math.round(performance.now()-b),outcome:br.ok?`${rows.length} priced options from ${br.page.browserProvider==='browserbase'?'Browserbase':'local Chrome'}`:br.code});}
      if(!rows.some(v=>v.semanticProof&&v.estimatedTotal!==null)&&out.ok&&out.page.scrapeId&&mayBrowser&&browserReads<2&&!signal.aborted&&reserveActivityItemRender(l,r.url)){
        browserReads++;const bt=performance.now(),br=await withinWebLimit(signal,()=>deps.browser(out.page,{signal,timeoutMs:4700}));if(br.ok){remember(br.page,l,rankHit(i,l,r));rows=[...rows,...await qualifyRead(br.page)];}
        traces.push({kind:l.kind,phase:'browser',url:r.url,elapsedMs:Math.round(performance.now()-bt),outcome:br.ok?`${rows.length} priced options`:br.code});
      }
      return rows;
    }
    const extra=deps===transport&&!l.reverse?(async()=>{const q=i.slot?supplierDiscoveryQuery(i):l.kind==='stay'?buildTripSourceQuery(i,l):alternateQuery(i,l);const b=performance.now();const x=await withinWebLimit(signal,()=>deps.search(q,{signal,limit:6,timeoutMs:6500}));traces.push({kind:l.kind,phase:'search',query:q,elapsedMs:Math.round(performance.now()-b),outcome:x.ok?`${x.results.length} additional source candidates`:x.code});return x.ok?x.results:[];})():Promise.resolve([] as PublicSearchRow[]);
    const airportSlot=l.kind==='transfer'&&['airport-arrival','airport-departure'].includes(i.slot?.mode??'');
    const targeted=!signal.aborted&&((deps===transport&&(l.kind==='stay'||!i.slot&&l.kind==='transfer'))||airportSlot)?(async()=>{const q=l.kind==='stay'?`"${i.destination.replaceAll('"','')}" hotel ${i.slot?.occupancy===1?'single room':i.slot?.occupancy===2?'double room':'room'} official tariff nightly rates`: `${i.destination} airport city official metro public transport contactless single journey fare price`;const b=performance.now();const x=await withinWebLimit(signal,()=>deps.search(q,{signal,limit:6,timeoutMs:6000}));traces.push({kind:l.kind,phase:'search',query:q,elapsedMs:Math.round(performance.now()-b),outcome:x.ok?`${x.results.length} targeted source candidates`:x.code});return x.ok?x.results:await publicHtmlDiscovery(q,signal);})():Promise.resolve([] as PublicSearchRow[]);
    const extraRows=(await Promise.all([extra,targeted])).flat(); const uniqRows=new Map([...ordered,...extraRows.filter(r=>publicWebUrl(r.url)&&!editorialOrStale(r.title,r.url))].map(r=>[r.url,r]));
    ordered.splice(0,ordered.length,...[...uniqRows.values()].sort((a,b)=>rankHit(i,l,b)-rankHit(i,l,a)));
    // Read a diverse set directly in the first wave. Don't hold operator sources behind paid scrape retries for blocked aggregators.
    let rows:TripSourceOption[]=[]; const recover=async(p:Promise<TripSourceOption[]>)=>{try{return await p;}catch{return [];}};
    if(deps===transport){
      const quick=ordered.slice(0,9);rows=(await Promise.all(quick.map(r=>recover(read(r,false,true))))).flat();
      if(!rows.some(x=>x.semanticProof&&x.estimatedTotal!==null)&&!signal.aborted){
        const more=ordered.slice(9,14);rows.push(...(await Promise.all(more.map(r=>recover(read(r,false,true))))).flat());
      }
      if(!rows.some(x=>x.semanticProof&&x.estimatedTotal!==null)&&!signal.aborted&&performance.now()-began<25500){
        // Reserve a render slot for a plausible dynamic property page. Editorial/conference URLs have already been removed.
        const candidates=ordered.slice(0,8);const missing=await Promise.all(candidates.map(async r=>({r,page:await httpCache.get(r.url)})));
        const best=missing.sort((a,b)=>Number(!b.page||b.page.markdown.length<1000)-Number(!a.page||a.page.markdown.length<1000)).slice(0,2);
        rows.push(...(await Promise.all(best.map(({r},ix)=>recover(read(r,ix===0))))).flat());
      }
    }else rows=(await Promise.all(ordered.slice(0,4).map((r,ix)=>recover(read(r,ix===0))))).flat();
    return [...rows,...ranked.slice(0,2).map(discovery)];
  }
  // Recheck protected identities first. These are URLs/titles only: old price
  // values, proofs and observation timestamps are never copied into this pass.
  const protectedProducts=(i.protectedProducts??[]).filter(p=>categories.includes(p.kind)&&publicWebUrl(p.url)&&(!i.categories?.length||i.categories.includes(p.kind))).slice(0,4);
  if(!reuseDiscovery)for(const product of protectedProducts){
    if(signal.aborted)break;
    let page:PublicPage|null=null;const at=performance.now();
    try{
      if(deps===transport)page=await directTripPage(product.url,signal);
      if(!page&&!signal.aborted){const fetched=await withinWebLimit(signal,()=>deps.read(product.url,{signal,timeoutMs:6200}));if(fetched.ok)page=fetched.page;}
    }catch{options.signal?.throwIfAborted();}
    if(page){httpCache.set(product.url,Promise.resolve(page));remember(page,{kind:product.kind},100000);}
    traces.push({kind:product.kind,phase:'read',url:product.url,elapsedMs:Math.round(performance.now()-at),outcome:page?'Re-read protected product page; its fresh price still requires qualification':'Protected product page unavailable; no prior price was reused'});
  }
  // A sibling's URL is discovery only. Re-read and prove this requested leg independently.
  const hintUrls=new Set<string>();
  const airportHints=['airport-arrival','airport-departure'].includes(i.slot?.mode??'')?(i.discoveryHints??[]).filter(hint=>hint.city.trim().toLocaleLowerCase()===i.destination.trim().toLocaleLowerCase()&&publicWebUrl(hint.url)&&!hintUrls.has(hint.url)&&Boolean(hintUrls.add(hint.url))).slice(0,2):[];
  for(const hint of airportHints){
    if(signal.aborted)break;
    let page:PublicPage|null=null;const at=performance.now();
    try{
      if(deps===transport)page=await directTripPage(hint.url,signal);
      if(!page&&!signal.aborted){const fetched=await withinWebLimit(signal,()=>deps.read(hint.url,{signal,timeoutMs:6200}));if(fetched.ok)page=fetched.page;}
    }catch{options.signal?.throwIfAborted();}
    if(page){httpCache.set(hint.url,Promise.resolve(page));remember(page,{kind:'transfer'},90000);const {verifyPublishedSingleJourneyTickets}=await import('./trip-planner-extract');const proven=verifyPublishedSingleJourneyTickets(i,page,options.signal??signal);if(proven.length){components.transfer.push(...proven);publishPartial();}}
    traces.push({kind:'transfer',phase:'read',url:hint.url,elapsedMs:Math.round(performance.now()-at),outcome:page?'Re-read same-city airport discovery hint; this journey still requires its own source proof':'Same-city airport discovery hint unavailable; no prior price reused'});
  }
  const wanted=categories.filter(k=>!i.categories?.length||i.categories.includes(k));
  const jobs:Lane[]=wanted.flatMap((k):Lane[]=>k==='flight'&&!i.slot?[{kind:'flight',cabin:'economy'},{kind:'flight',cabin:'economy',reverse:true},{kind:'flight',cabin:'business'}]:[{kind:k}]);
  const tasks=reuseDiscovery?jobs.map(async()=>[] as TripSourceOption[]):jobs.map(async l=>{
    // Start this slot's primary search before admitting its extra reads.
    const discovery=lane(l);
    const operators=(async()=>{
      if(deps!==transport||!i.slot)return;
      for(const entry of publicOperatorPages(i)){
        let page=await directTripPage(entry.url,signal);
        if(!page&&!entry.directOnly&&!signal.aborted){
          const result=await withinWebLimit(signal,()=>deps.read(entry.url,{signal,timeoutMs:6200}));
          if(result.ok)page=result.page;
        }
        if(page)remember(page,l,rankHit(i,l,{url:page.url,title:page.title,description:''}));
        const verified=page?verifyOperatorPrices(i,entry,page):[];
        traces.push({kind:l.kind,phase:'read',url:entry.url,elapsedMs:Math.round(performance.now()-began),outcome:verified.length?`Verified ${verified.length} published product rates`:'No verifiable published operator rate'});
        if(verified.length){components[l.kind].push(...verified);publishPartial();if(!(i.slot.mode==='intercity'&&/\b(?:trains?|rail)\b/i.test((i.preferences??[]).join(' '))))break;}
      }
    })();
    const settled=await Promise.allSettled([discovery,operators]);
    if(options.signal?.aborted)throw options.signal.reason;
    if(settled[0].status==='fulfilled')return settled[0].value as TripSourceOption[];
    traces.push({kind:l.kind,phase:'read',elapsedMs:Math.round(performance.now()-began),outcome:'Public lookup incomplete'});return [];
  });
  const completed=await Promise.all(tasks);if(options.signal?.aborted)throw options.signal.reason;
  // Regex outputs are discovery hints only. Neither their prices nor their unit guesses enter inventory.
  const asDiscovery=(row:TripSourceOption):TripSourceOption=>({...row,unitPrice:null,currency:null,basis:'unknown',quantity:null,estimatedTotal:null,match:'unpriced',fromPrice:false,fare:undefined,semanticProof:undefined,assumptions:['Public discovery link; no semantic product/price evidence has been accepted.'],evidenceText:''});
  completed.forEach((rows,ix)=>components[jobs[ix].kind].push(...rows.map(row=>row.semanticProof?.contract==='public-source-semantics-v1'?row:asDiscovery(row))));
  publishPartial();
  const sortedPages=[...pages.values()].sort((a,b)=>b.priority-a.priority);
  // Preserve independent supplier coverage before spending the bounded reader
  // on several promotions/room links from the same property or comparison site.
  const counts=new Map<string,number>(),primary:typeof sortedPages=[],overflow:typeof sortedPages=[];
  for(const entry of sortedPages){const host=new URL(entry.page.url).hostname.replace(/^www\./,'');const count=counts.get(host)??0;counts.set(host,count+1);(count<2?primary:overflow).push(entry);}
  const rankedPages=[...primary,...overflow];
  const selected:typeof rankedPages=[];
  for(const kind of wanted){
    if(kind==='flight'&&!i.slot)for(const lane of ['flight:outbound','flight:inbound','flight:business']){const row=rankedPages.find(p=>p.lanes.has(lane));if(row&&!selected.includes(row))selected.push(row);}
    else for(const row of rankedPages.filter(p=>p.kinds.has(kind)).slice(0,2))if(!selected.includes(row))selected.push(row);
  }
  for(const row of rankedPages)if(selected.length<10&&!selected.includes(row))selected.push(row);
  const batchPages=selected.slice(0,10).map(p=>({page:p.page,kinds:[...p.kinds]}));
  // Literal product cards with explicit units can be verified by tools before
  // dispatching expensive semantic reads. Missing/ambiguous coverage still goes
  // through the normal central AI reader; no provider is selected here.
  if(deps===transport){
    const {verifyLiteralPlannerOptions}=await import('./trip-planner-extract');
    for(const entry of rankedPages)for(const kind of entry.kinds){
      if(kind==='activity'&&activityListings.has(entry.page.url))continue;
      const literal=verifyLiteralPlannerOptions(i,entry.page,qualifyTripPage(i,{kind},entry.page),options.signal??new AbortController().signal);
      components[kind].push(...literal);
    }
  }
  publishPartial();
  const prefersRail=i.slot?.mode==='intercity'&&/\b(?:trains?|rail)\b/i.test((i.preferences??[]).join(' '));
  // Money for a different card is not evidence that a named protected experience is covered.
  // Literal own-product identity is only a conservative skip-read optimization;
  // ambiguous speech references remain the bounded source analyst's decision.
  const protectedActivityPriceMissing=()=>(i.pinnedInterests??[]).some(request=>{const name=canonicalCityText(request);return !name||!components.activity.some(row=>row.semanticProof&&row.estimatedTotal!==null&&[row.title,row.semanticProof.productQuote].some(copy=>canonicalCityText(copy).includes(name)));});
  const protectedActivityGap=protectedActivityPriceMissing();
  const missingKinds=wanted.filter(kind=>prefersRail&&kind==='transfer'||kind==='activity'&&protectedActivityGap||!components[kind].some(row=>row.semanticProof&&row.estimatedTotal!==null)||protectedProducts.some(p=>p.kind===kind&&!components[kind].some(row=>row.url===p.url&&row.semanticProof&&row.estimatedTotal!==null)));
  const semanticPages=batchPages.map(entry=>({...entry,kinds:entry.kinds.filter(kind=>missingKinds.includes(kind)&&!(kind==='activity'&&activityListings.has(entry.page.url)))})).filter(entry=>entry.kinds.length);
  let interpretation:DiscoveryWork['interpretation']='not_started';
  if(options.phase==='coverage')saveDiscoveryWork(sourceWorkKey,{components,traces,elapsedMs:Math.round(performance.now()-began),cached:false},selected.slice(0,10).map(entry=>({page:entry.page,kinds:[...entry.kinds],lanes:[...entry.lanes],priority:entry.priority})),interpretation,locations);
  const semanticReader=options.semanticReader??deps.semantic;
  if(semanticReader&&semanticPages.length&&!(reuseDiscovery&&i.slot?.mode==='room'&&cachedDiscovery!.interpretation==='completed')){
    const start=performance.now();let semantic:TripSourceOption[]=[];
    // Reserve time for a focused room-rate query instead of exhausting the
    // entire leg budget on ambiguous initial property pages.
    // The central proof reader starts its per-call guard after its own FIFO
    // admission. Do not spend that guard while waiting for another proof.
    const interpretationSignal=options.signal??AbortSignal.timeout(60000);
    try{semantic=await semanticReader({input:i,pages:semanticPages,locationEvidence:locations,signal:interpretationSignal,onRead:(kind,url,outcome)=>traces.push({kind,phase:'read',url,elapsedMs:Math.round(performance.now()-start),outcome})});interpretation='completed';}catch(error){interpretation='interrupted';if(options.signal?.aborted)throw error;}
    const proven=semantic.filter(row=>row.semanticProof?.contract==='public-source-semantics-v1'&&row.semanticProof.priceRole==='base_product');
    for(const row of proven)if(wanted.includes(row.component))components[row.component].push(row);
    for(const kind of wanted)traces.push({kind,phase:'read',elapsedMs:Math.round(performance.now()-start),outcome:`${proven.filter(row=>row.component===kind).length} semantically verified base product rates from one shared central AI batch; absent components remain unpriced.`});
  }
  // If normal discovery left a room rate or protected activity unit unpriced,
  // let the AI choose one materially different public search. Existing priced components are untouched.
  publishPartial();
  const refinementKind:PlannerKind|null=i.slot?.mode==='room'&&!components.stay.some(row=>row.semanticProof&&row.estimatedTotal!==null)?'stay':i.slot?.mode==='experience'&&(i.pinnedInterests??[]).length>0&&protectedActivityPriceMissing()?'activity':null;
  if(options.phase!=='coverage'&&(deps===transport||deps.planQuery)&&refinementKind&&options.signal&&!options.signal.aborted&&performance.now()-began<80000){
    const refine=AbortSignal.any([options.signal,AbortSignal.timeout(35000)]);
    try{
      const {planMissingPriceQuery}=await import('./trip-planner-extract');
      const query=await (deps.planQuery??planMissingPriceQuery)(i,[...pages.values()].map(row=>row.page),traces.flatMap(trace=>trace.query?[trace.query]:[]),refine);
      if(query){
        const at=performance.now(),search=await withinWebLimit(refine,()=>deps.search(query,{signal:refine,limit:8,timeoutMs:10000}));
        traces.push({kind:refinementKind,phase:'search',query,elapsedMs:Math.round(performance.now()-at),outcome:search.ok?`${search.results.length} AI-refined public source candidates`:search.code});
        const newPages:PublicPage[]=[];
        if(search.ok)await Promise.all(search.results.filter(row=>!pages.has(row.url)&&!editorialOrStale(row.title,row.url)).slice(0,8).map(async row=>{
          refine.throwIfAborted();
          const direct=deps.direct??(deps===transport?directTripPage:undefined);
          let page=direct?await direct(row.url,refine):null;
          if(!page&&!refine.aborted){const result=await withinWebLimit(refine,()=>deps.read(row.url,{signal:refine,timeoutMs:6200}));if(result.ok)page=result.page;}
          if(page){
            newPages.push(page);
            if(refinementKind==='activity'){remember(page,{kind:'activity'},30);components.activity.push(...await followActivityProducts(page,{kind:'activity'},refine));}
          }
        }));
        if(newPages.length&&semanticReader){
          for(const page of newPages)if(refinementKind==='stay'){for(const evidence of await publicPlaceEvidenceForHotel(page,i.destination,refine))if(!locations.some(row=>row.place===evidence.place&&row.region===evidence.region))locations.push(evidence);components.stay.push(...readStructuredPublicCards(i,page,locations));}
          const semanticPages=refinementKind==='activity'?[...new Map([...newPages,...[...pages.values()].filter(entry=>entry.kinds.has('activity')&&entry.priority>=40).map(entry=>entry.page)].map(page=>[page.url,page])).values()]:newPages;
          const refined=refinementKind==='stay'&&components.stay.some(row=>row.estimatedTotal!==null)?[]:await semanticReader({input:i,pages:semanticPages.map(page=>({page,kinds:[refinementKind]})),locationEvidence:locations,signal:refine,onRead:(kind,url,outcome)=>traces.push({kind,phase:'read',url,elapsedMs:Math.round(performance.now()-at),outcome})});
          components[refinementKind].push(...refined.filter(row=>row.component===refinementKind&&row.semanticProof?.contract==='public-source-semantics-v1'&&row.semanticProof.priceRole==='base_product'));
        }
      }
    }catch{options.signal.throwIfAborted();traces.push({kind:refinementKind,phase:'read',elapsedMs:Math.round(performance.now()-began),outcome:refinementKind==='stay'?'Room-rate refinement did not return a verified rate within its budget':'Protected-activity refinement did not return a verified price and unit within its budget'});}
  }
  const all=Object.values(components).flat();
  if(all.some(v=>v.unitPrice&&v.currency!==i.currency)&&!options.signal?.aborted){
    const ft=performance.now(),fx=await fxTask;traces.push({kind:'flight',phase:'conversion',url:ecbUrl,elapsedMs:Math.round(performance.now()-ft),outcome:fx?`ECB reference rates ${fx.date}`:'No current ECB exchange rate; original currencies retained.'});
    if(fx)for(const v of all){
      if(!v.currency||v.currency===i.currency||v.unitPrice===null||!fx.rates[i.currency]||!fx.rates[v.currency])continue;
      const rate=fx.rates[i.currency]/fx.rates[v.currency],original=v.unitPrice;v.originalPrice={amount:original,currency:v.currency,rate,date:fx.date,sourceUrl:ecbUrl};
      if(v.semanticProof)v.semanticProof={...v.semanticProof,conversion:{originalAmount:original,originalCurrency:v.currency,targetCurrency:i.currency,rate,date:fx.date,sourceUrl:ecbUrl}};
      v.assumptions.push(`Source ${v.currency} ${original}; converted at ECB reference ${rate.toFixed(6)} ${i.currency}/${v.currency} (${fx.date}; ${ecbUrl}). Card charges and later rate changes excluded.`);
      v.unitPrice=money(original*rate);v.currency=i.currency;if(v.quantity!==null)v.estimatedTotal=money(v.unitPrice*v.quantity);
    }
  }
  // Combine only after any original currencies have been converted by the same evidenced FX tool.
  const sourcedFlights=components.flight.filter(row=>row.semanticProof?.contract==='public-source-semantics-v1');
  if(!i.slot)components.flight.push(...pairFlights(i,sourcedFlights.filter(row=>row.tags.includes('outbound')),sourcedFlights.filter(row=>row.tags.includes('inbound'))));
  for(const k of categories){
    const sorted=prioritizeSourceCandidates(components[k]).sort((a,b)=>Number(!!b.semanticProof)-Number(!!a.semanticProof)||Number(ownPrimaryProduct(b))-Number(ownPrimaryProduct(a))||Number(b.match==='dated')-Number(a.match==='dated')||Number(b.estimatedTotal!==null)-Number(a.estimatedTotal!==null)||Number(b.currency===i.currency)-Number(a.currency===i.currency)||(a.estimatedTotal??Infinity)-(b.estimatedTotal??Infinity));
    // A discovery stub is a page identity, not a separate product. Once this
    // same page supplies a verified price, keep its priced products and retire
    // only the unqualified stub (never merge distinct priced room/fare cards).
    const pricedPages=new Set(sorted.filter(v=>v.semanticProof&&v.unitPrice!==null).map(v=>v.url));
    const candidates=sorted.filter(v=>v.semanticProof||!pricedPages.has(v.url));
    // Keep distinct economy/business alternatives even when one category returns many public rate cards.
    const business=k==='flight'?candidates.filter(v=>v.cabin==='business').slice(0,3):[];
    const protectedRows=candidates.filter(row=>row.semanticProof&&row.unitPrice!==null&&protectedProducts.some(product=>product.kind===k&&product.url===row.url&&product.title===row.title));
    components[k]=[...new Set([...protectedRows,...candidates])].slice(0,8);
    components[k]=[...new Set([...components[k],...business])];
  }
  const report={components,traces,elapsedMs:Math.round(performance.now()-began),cached:false};
  if(options.phase==='coverage')saveDiscoveryWork(sourceWorkKey,report,selected.slice(0,10).map(entry=>({page:entry.page,kinds:[...entry.kinds],lanes:[...entry.lanes],priority:entry.priority})),interpretation,locations);
  if(deps===transport&&wanted.every(k=>components[k].some(v=>v.estimatedTotal!==null))){reportCache.set(key,{at:Date.now(),report});if(reportCache.size>60)reportCache.delete(reportCache.keys().next().value!);}
  return report;
}
export function toPlannerOffers(report:TripSourceReport):PlannerOffer[]{return prioritizeSourceCandidates(Object.values(report.components).flat()).map(v=>{
  const admitted=v.semanticProof?.contract==='public-source-semantics-v1'&&v.semanticProof.priceRole==='base_product';
  return {id:createHash('sha256').update(priceIdentity(v)).digest('hex').slice(0,22),kind:v.component,title:v.title,url:v.url,observedAt:v.observedAt,amount:admitted?v.unitPrice:null,currency:admitted?v.currency:null,basis:admitted?v.basis:'unknown',matched:admitted&&v.match==='dated',fromPrice:admitted&&v.fromPrice,note:[...v.assumptions,...(admitted&&v.evidenceText?[`Source: ${v.evidenceText}`]:[])].join(' '),tags:v.tags,fare:admitted?v.fare:undefined,relatedUrls:v.relatedUrls,...admitted?{semanticProof:v.semanticProof}:{}};
});}
