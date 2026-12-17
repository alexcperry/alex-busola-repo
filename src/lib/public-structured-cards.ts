/** Deterministic reading of already fetched structured product cards. This
 * supplies facts, not itinerary choices; unsupported cards stay with the
 * normal central source analyst. */
import {parse} from 'parse5';
import {selectedPriceCurrency} from './web-price-evidence';
import type {PublicPage} from './firecrawl-page';
import type {TripSourceInput,TripSourceOption} from './trip-planner-sources';
import type {PlannerBasis} from './trip-planner-types';
import {canonicalCityText} from './travel-city-names';
import {sourcePriceTokens,expiredOfferWindow,verifiedLocationEvidence,type PlannerLocationEvidence} from './trip-planner-extract';
import {publicWebUrl} from './firecrawl-page';
const flat=(s:string)=>s.replace(/\s+/g,' ').trim();
const object=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const type=(row:Record<string,any>,wanted:string)=>[row['@type']].flat().includes(wanted);
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function publicStructuredObjects(page:PublicPage):{value:Record<string,any>;quote:string;ownerHotel?:string}[]{
 const rows:{value:Record<string,any>;quote:string;ownerHotel?:string}[]=[],documents:{raw:string;root:unknown}[]=[];
 for(const script of page.html.slice(0,1250000).matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi))try{documents.push({raw:script[1],root:JSON.parse(script[1])});}catch{}
 const primaryNames=new Set<string>();
 const names=(value:unknown,depth=0)=>{if(depth>18)return;if(Array.isArray(value)){value.forEach(v=>names(v,depth+1));return;}if(!object(value))return;if(type(value,'Hotel')&&typeof value.name==='string'&&canonicalCityText(page.title).includes(canonicalCityText(value.name)))primaryNames.add(value.name);for(const v of Object.values(value))if(v&&typeof v==='object')names(v,depth+1);};documents.forEach(doc=>names(doc.root));
 for(const doc of documents){
  const walk=(value:unknown,depth=0,ownerHotel?:string)=>{
   if(depth>18)return;if(Array.isArray(value)){value.forEach(v=>walk(v,depth+1,ownerHotel));return;}if(!object(value))return;
   if(type(value,'Hotel'))ownerHotel=typeof value.name==='string'?value.name:undefined;
   if(type(value,'ItemList')&&!ownerHotel){const description=canonicalCityText(String(value.description??value.name??''));ownerHotel=[...primaryNames].find(name=>new RegExp('\\b(?:rooms?|rates?|offers?)\\s+(?:at|for|of)\\s+'+escape(canonicalCityText(name))+'(?:$|[^\\p{L}\\p{N}])','iu').test(description));}
   const quote=JSON.stringify(value);rows.push({value,quote:quote.length<=15000&&doc.raw.includes(quote)?quote:'',...(ownerHotel?{ownerHotel}:{})});
   for(const v of Object.values(value))if(v&&typeof v==='object')walk(v,depth+1,ownerHotel);
  };walk(doc.root);
 }
 return rows;
}
/** Product identity from an actual Event card discovers its own detail page;
 * Event type alone never establishes a per-person price. */
export function structuredEventLinks(page:PublicPage,destination:string):{url:string;title:string}[]{
 return [...new Map(publicStructuredObjects(page).flatMap(({value})=>{
  if(!type(value,'Event')||typeof value.name!=='string'||!object(value.location)||!mentions(String(value.location.name??''),destination)||!object(value.offers))return [];
  const url=publicWebUrl(value.url);if(!url||url===page.url||new URL(url).hostname!==new URL(page.url).hostname)return [];
  if(!Number.isFinite(Number(value.offers.price??value.offers.lowPrice))||typeof value.offers.priceCurrency!=='string')return [];
  return [{url,title:value.name}];
 }).map(row=>[row.url,row])).values()];
}
/** Follow only actually published priced activity cards. Reading an exact
 * product detail page does not perform checkout or establish ticket scope. */
export function pricedActivityLinks(page:PublicPage,destination:string):{url:string;title:string}[]{
 if(!mentions(page.title,destination))return [];
 const root=parse(page.html.slice(0,1250000)),out:{url:string;title:string}[]=[];
 const content=(node:any):string=>node.nodeName==='#text'?node.value:node.tagName==='script'||node.tagName==='style'?'':(node.childNodes??[]).map(content).join(' ');
 const visit=(node:any)=>{
  if(node.tagName==='a'){
   const href=node.attrs?.find((a:any)=>a.name==='href')?.value;let url:string|null=null;try{url=publicWebUrl(new URL(href??'',page.url).href);}catch{}
   const label=flat(content(node));
   if(url&&url!==page.url&&label.length<2500&&/\b(?:tour|cruise|ticket|experience|excursion|museum|sightseeing|guided|tasting)\b/i.test(label)&&/(?:[€£$]\s*\d|\b(?:USD|EUR|GBP)\s*\d)/.test(label)){
    const base=new URL(page.url).hostname.replace(/^www\./,''),host=new URL(url).hostname.replace(/^www\./,'');
    if((host===base||host.endsWith('.'+base))&&!out.some(row=>row.url===url))out.push({url,title:label.slice(0,300)});
   }
  }
  for(const child of node.childNodes??[])visit(child);
 };visit(root);return out.slice(0,20);
}
/** Per-card published tickets retain their own name/link and literal unit;
 * an index never lends one card's amount to a neighboring product. */
export function readPricedActivityCards(input:TripSourceInput,page:PublicPage):TripSourceOption[]{
 if(input.slot?.kind!=='activity'||!mentions(page.title,input.destination)||(input.children??0)>0)return [];
 const currency=selectedPriceCurrency(page)?.code,root=parse(page.html.slice(0,1250000)),rows:TripSourceOption[]=[];
 const text=(node:any):string=>node.nodeName==='#text'?node.value:/^(?:script|style|del|s)$/.test(node.tagName??'')?'':(node.childNodes??[]).map(text).join(' ');
 const heading=(node:any):string=>/^h[1-6]$/.test(node.tagName??'')?flat(text(node)):(node.childNodes??[]).map(heading).find(Boolean)??'';
 const visit=(node:any)=>{
  if(node.tagName==='a'){
   const href=node.attrs?.find((a:any)=>a.name==='href')?.value;let url:string|null=null;try{url=publicWebUrl(new URL(href??'',page.url).href);}catch{}
   const label=flat(text(node)),name=heading(node);
   if(url&&url!==page.url&&(mentions(name,input.destination)||mentions(new URL(url).pathname,input.destination))&&name.length>5&&name.length<300&&label.length<2500&&/\b(?:tour|cruise|ticket|experience|excursion|museum|sightseeing|guided|tasting|workshop)\b/i.test(name)){
    const units=[...label.matchAll(/(?:from\s+)?(?:[€£$]\s*\d[\d.,]*|(?:USD|EUR|GBP)\s*\d[\d.,]*)\s+per\s+(?:adult|person|participant)\b/gi)];
    if(units.length===1){const unit=units[0][0],money=sourcePriceTokens(unit,currency);if(money.length===1&&!expiredOfferWindow(label,page.observedAt)){
     const price=money[0],proof={contract:'public-source-semantics-v1' as const,sourceUrl:page.url,productUrl:url,observedAt:page.observedAt,priceRole:'base_product' as const,basis:'per_person' as const,amount:price.amount,currency:price.currency,productQuote:name,priceQuote:unit,unitQuote:unit,applicabilityQuote:label.slice(0,450),readerProvider:'public-priced-product-card'};
     rows.push({component:'activity',title:name,url,sourceHost:new URL(url).hostname,observedAt:page.observedAt,unitPrice:price.amount,currency:price.currency,basis:'per_person',quantity:input.travelers,estimatedTotal:Math.round(price.amount*100)*input.travelers/100,match:'advertised',fromPrice:/\bfrom\b/i.test(unit),tags:[],assumptions:['Published individual adult-ticket estimate from this named supplier product card; requested dates and final availability remain unconfirmed.'],evidenceText:name+' | '+unit,semanticProof:proof});
    }}
   }
  }
  for(const child of node.childNodes??[])visit(child);
 };visit(root);return [...new Map(rows.map(row=>[row.url,row])).values()].slice(0,12);
}
export function isActivityProductListing(page:PublicPage,destination:string):boolean{
 const canonical=(url:string)=>new URL(url).origin+new URL(url).pathname.replace(/\/$/,'');
 if(publicStructuredObjects(page).some(({value})=>(type(value,'Event')||type(value,'Product')||type(value,'TouristTrip'))&&typeof value.name==='string'&&typeof value.url==='string'&&publicWebUrl(value.url)&&canonical(value.url)===canonical(page.url)&&canonicalCityText(page.title).includes(canonicalCityText(value.name))))return false;
 return new Set([...structuredEventLinks(page,destination),...pricedActivityLinks(page,destination)].map(row=>row.url)).size>1;
}
export function structuredHotelPlaces(page:PublicPage):string[]{
 return [...new Set(publicStructuredObjects(page).filter(({value})=>type(value,'Hotel')&&typeof value.name==='string'&&canonicalCityText(page.title).includes(canonicalCityText(value.name))&&object(value.address)&&typeof value.address.addressLocality==='string').map(({value})=>String(value.address.addressLocality).trim()))];
}
function samePlace(a:string,b:string){return canonicalCityText(a).trim()===canonicalCityText(b).trim();}
function mentions(text:string,place:string){return new RegExp('(?:^|[^\\p{L}\\p{N}])'+escape(canonicalCityText(place))+'(?:$|[^\\p{L}\\p{N}])','iu').test(canonicalCityText(text));}
function quotedLocation(page:PublicPage,input:TripSourceInput,locations:PlannerLocationEvidence[]):PlannerLocationEvidence|undefined{
 const places=structuredHotelPlaces(page);if(places.length!==1||samePlace(places[0],input.destination))return undefined;
 return locations.find(e=>verifiedLocationEvidence(e,places[0],input.destination)!==null);
}
export function readStructuredPublicCards(input:TripSourceInput,page:PublicPage,locations:PlannerLocationEvidence[]=[]):TripSourceOption[]{
 const slot=input.slot;if(!slot||!publicWebUrl(page.url)||!Number.isFinite(Date.parse(page.observedAt)))return [];
 const records=publicStructuredObjects(page),text=flat(page.markdown),rows:TripSourceOption[]=[];
 const emit=(amount:number,currency:string,basis:PlannerBasis,productQuote:string,priceQuote:string,unitQuote:string,geographicContext?:PlannerLocationEvidence)=>{
  if(!Number.isFinite(amount)||amount<=0||!/^[A-Z]{3}$/.test(currency)||expiredOfferWindow([priceQuote,unitQuote].join(' '),page.observedAt))return;
  const quantity=basis==='per_room_night'?(Date.parse(input.endDate)-Date.parse(input.startDate))/86400000*(input.rooms??1):input.travelers;
  if(!Number.isSafeInteger(quantity)||quantity<1)return;
  const proof={contract:'public-source-semantics-v1' as const,sourceUrl:page.url,productUrl:page.url,observedAt:page.observedAt,priceRole:'base_product' as const,basis,amount,currency,productQuote,priceQuote,unitQuote,applicabilityQuote:unitQuote,readerProvider:'public-structured-card',...(geographicContext?{geographicContext:{place:geographicContext.place,region:geographicContext.region,sourceUrl:geographicContext.page.url,observedAt:geographicContext.page.observedAt,quote:geographicContext.quote}}:{})};
  rows.push({component:slot.kind,title:page.title,url:page.url,sourceHost:new URL(page.url).hostname,observedAt:page.observedAt,unitPrice:amount,currency,basis,quantity,estimatedTotal:Math.round(amount*100)*quantity/100,match:'advertised',fromPrice:true,tags:[],assumptions:['Published source-card estimate; requested dates, party availability and final supplier total are unconfirmed.','Source product label, amount, currency and fare/room unit were read from the same product card.',...slot.mode==='oneway'||slot.mode==='intercity'?['Cabin is unconfirmed by this published price; this is not a verified business or premium-economy fare.']:[]],evidenceText:[productQuote,priceQuote,unitQuote].join(' | '),semanticProof:proof});
 };
 if(slot.mode==='room'){
  const cities=structuredHotelPlaces(page),geo=quotedLocation(page,input,locations);
  if(cities.length!==1||!samePlace(cities[0],input.destination)&&!geo)return [];
  for(const {value,quote,ownerHotel}of records){
   if(!ownerHotel||!records.some(record=>type(record.value,'Hotel')&&record.value.name===ownerHotel&&canonicalCityText(page.title).includes(canonicalCityText(ownerHotel))))continue;
   if(!quote||!type(value,'Offer')||!object(value.itemOffered)||!type(value.itemOffered,'HotelRoom')||typeof value.itemOffered.name!=='string')continue;
   const label=flat(value.itemOffered.name),currency=value.priceCurrency,amount=Number(value.price);
   if(slot.occupancy===2&&!/\bdouble|twin\b/i.test(label)||slot.occupancy===1&&!/\bsingle\b/i.test(label))continue;
   if(!/\b(?:single|double|twin)\s+room\b/i.test(label)||typeof currency!=='string')continue;
   const pattern=new RegExp('\\b'+escape(label)+'\\b','gi');
   for(const match of text.matchAll(pattern)){
    const block=text.slice(match.index!,match.index!+190),next=block.slice(label.length).search(/\b(?:single|double|twin|classic|standard|superior|deluxe|executive|king|queen)\s+room\b/i),card=next<0?block:block.slice(0,label.length+next);
    if(slot.occupancy===2&&/\b(?:1|one)\s+(?:twin|single)\s+bed\b/i.test(card)&&!/\b(?:2|two)\s+(?:guests?|adults?|persons?|people)\b/i.test(card))continue;
    if(!/\bnightly\b|\bper (?:room per )?night\b|\/night\b/i.test(card)||/\btaxi|mini[ -]?cab|spa|parking|deposit|breakfast only\b/i.test(card))continue;
    const prices=sourcePriceTokens(card,['USD','CAD','AUD','NZD','SGD','HKD'].includes(currency)?currency:undefined);
    if(!prices.some(p=>p.currency===currency&&Math.abs(p.amount-amount)<=.5))continue;
    emit(amount,currency,'per_room_night',page.title,quote,card,geo);break;
   }
  }
 }
 if(slot.mode==='oneway'||slot.mode==='intercity'){
  const condition=/\b(?:this is the cheapest|the best) one[ -]way flight (?:price )?[^.!?]{0,250}(?:from|flight from) [^.!?]{0,180}/gi;
  for(const match of text.matchAll(condition)){
   const unit=text.slice(Math.max(0,match.index!-170),Math.min(text.length,match.index!+match[0].length+20));
   const origin=escape(canonicalCityText(input.origin)),destination=escape(canonicalCityText(input.destination));
   if(!new RegExp('(?:flight\\s+)?from\\s+'+origin+'(?:\\s+(?:airport|logan intl|logan international))?\\s+to\\s+'+destination+'(?:\\s+airport)?(?:\\s|$)','i').test(canonicalCityText(unit)))continue;
   for(const {value}of records){
    if(!type(value,'Flight')||!object(value.departureAirport)||!object(value.arrivalAirport))continue;
    if(!mentions(String(value.departureAirport.name??''),input.origin)||!mentions(String(value.arrivalAirport.name??''),input.destination))continue;
    for(const offer of [value.offers].flat()){
     if(!object(offer)||!type(offer,'Offer')||typeof offer.priceCurrency!=='string')continue;
     const amount=Number(offer.price),currency=offer.priceCurrency,quote=records.find(r=>r.value===offer)?.quote;if(!quote)continue;
     const prices=sourcePriceTokens(unit,['USD','CAD','AUD','NZD','SGD','HKD'].includes(currency)?currency:undefined);
     if(!prices.some(p=>p.currency===currency&&p.amount===amount))continue;
     emit(amount,currency,slot.kind==='flight'?'oneway_per_person':'transfer_oneway_per_person',page.title,quote,unit);
    }
   }
  }
 }
 return [...new Map(rows.map(row=>[row.title+'|'+row.unitPrice+'|'+row.currency+'|'+row.basis,row])).values()];
}
