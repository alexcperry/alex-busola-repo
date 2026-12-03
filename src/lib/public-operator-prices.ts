import type {PublicPage} from './firecrawl-page';
import type {TripSourceInput,TripSourceOption} from './trip-planner-sources';
import type {PlannerBasis} from './trip-planner-types';
import {explicitAmount} from './web-price-evidence';

interface OperatorPage {
 url:string;
 directOnly?:boolean;
 read:(page:PublicPage)=>PublishedPrice[];
}
interface PublishedPrice {
 product:string;
 price:string;
 unit:string;
 basis:PlannerBasis;
}

const fold=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/\blisboa\b/g,'lisbon').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const flat=(text:string)=>text.replace(/\s+/g,' ').trim();
const sections=(page:PublicPage,heading:number)=>page.markdown.split(new RegExp(`(?=^#{${heading}}\\s+)`,'m'));
const money='(?:€\\s*\\d+(?:[,.]\\d{1,2})?|\\d+(?:[,.]\\d{1,2})?\\s*€|£\\s*\\d+(?:[,.]\\d{1,2})?)';
const one=(p:PublishedPrice|null)=>p?[p]:[];

function roomRates(page:PublicPage,city:string,occupancy:number):PublishedPrice[] {
 if(!fold(page.title+' '+page.markdown.slice(0,1500)).includes(fold(city)))return [];
 return sections(page,3).flatMap(section=>{
  const heading=section.match(/^###\s+([^\n]+)/)?.[1]?.trim();
  if(!heading)return [];
  const block=flat(section.slice(0,1200));
  const single=/\bsingle room\b/i.test(heading)||/\bmax\.?\s*1\s+(?:person|guest)\b/i.test(block);
  const double=(/\bdouble(?: deluxe)? room\b/i.test(heading)||/\bmax\.?\s*2\s+(?:people|persons|guests)\b/i.test(block)&&/\bdouble bed\b/i.test(block))&&!/\b(?:single use|triple|family|extra bed)\b/i.test(heading);
  if(occupancy===1?!single:occupancy===2?!double||single:true)return [];
  const rates=[...block.matchAll(new RegExp(`(?:From\\s+)?(${money})\\s*per night`,'gi'))];
  if(rates.length!==1)return [];
  return [{product:heading,price:rates[0][1],unit:rates[0][0],basis:'per_room_night' as const}];
 });
}

function busRate(page:PublicPage,origin:string,destination:string):PublishedPrice|null {
 const heading=page.markdown.match(/^#\s+([^\n]+)/m);
 if(!heading||!fold(heading[1]).includes(`${fold(origin)} to ${fold(destination)}`))return null;
 const adjacent=page.markdown.slice(heading.index!+heading[0].length).trimStart();
 const price=adjacent.match(new RegExp(`^from\\s+(${money})`,'i'));
 if(!price||!/^cheap bus tickets/i.test(heading[1]))return null;
 return {product:heading[1],price:price[1],unit:price[0],basis:'transfer_oneway_per_person'};
}

function airportRate(page:PublicPage,city:string):PublishedPrice|null {
 const published=page.markdown;
 if(city==='madrid'){
  const section=sections(page,2).find(value=>/^##\s+Airport Express Ticket\b/i.test(value));
  const exactHtml=page.html.match(/<h2\b[^>]*>(?:(?!<\/h2>)[\s\S])*?Airport Express Ticket(?:(?!<\/h2>)[\s\S])*?<\/h2>[\s\S]{0,5000}?(?=<h2\b|$)/i)?.[0];
  const text=flat(section??exactHtml?.replace(/<[^>]+>/g,' ').replace(/&euro;|&#8364;/gi,'€')??'');
  const match=text.match(new RegExp(`(Valid for one trip on the Airport Express bus[^.]*\\.)\\s*(${money})(?![\\d.,])`,'i'));
  return match&&/airport terminals|aeropuerto/i.test(text)?{product:'Airport Express Ticket',price:match[2],unit:match[1],basis:'transfer_oneway_per_person'}:null;
 }
 if(!/airport to the city centre|Aeroporto Saldanha/i.test(published)||!fold(page.title).includes('lisbon'))return null;
 const match=flat(published).match(new RegExp(`(${money})\\s*per journey\\s*Tap and go`,'i'));
 return match?{product:'Lisbon Airport Metro contactless fare',price:match[1],unit:match[0],basis:'transfer_oneway_per_person'}:null;
}

function tourRate(page:PublicPage):PublishedPrice|null {
 const section=sections(page,5).find(value=>/^#####\s+Alfama Food Tour\b/i.test(value));
 if(!section)return null;
 const text=flat(section);
 const match=text.match(new RegExp(`18 Tastings\\s+(${money})\\s+4 hours`,'i'));
 return match?{product:'Alfama Food Tour (18 tastings)',price:match[1],unit:match[0],basis:'per_person'}:null;
}

function airlineRate(page:PublicPage,origin:string,destination:string,date:string):PublishedPrice|null {
 const heading=page.markdown.match(/^#\s+([^\n]+)/m)?.[1];
 if(!heading||!fold(heading).includes(`${fold(origin)} to ${fold(destination)}`)||!/one[- ]way.*per person|prices? per person.*one[- ]way/i.test(flat(page.markdown)))return null;
 const month=new Date(date+'T12:00:00Z').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
 const matches=[...flat(page.markdown).matchAll(new RegExp(`\\b${month}\\s+(${money})`,'gi'))];
 if(matches.length!==1)return null;
 return {product:heading.split(/\s+from\s+[£€]/i)[0],price:matches[0][1],unit:matches[0][0],basis:'oneway_per_person'};
}

function recentOneWayExample(page:PublicPage,origin:string,destination:string):PublishedPrice|null {
 const text=flat(page.markdown);
 const matches=[...text.matchAll(new RegExp(`The best one-way flight to ([^.]{2,80}?) from ([^.]{2,80}?) in the past 72 hours is (${money})\\.`,'gi'))];
 const city=(value:string)=>fold(value).replace(/ airport$/,'');
 const match=matches.find(row=>city(row[1])===city(destination)&&city(row[2])===city(origin));
 if(!match)return null;
 return {product:match[0].split(' in the past')[0],price:match[3],unit:match[0],basis:'oneway_per_person'};
}

// Catalog entries describe public products and parsers. Prices are read anew
// from each supplier page and remain estimates for the requested party/dates.
export function publicOperatorPages(i:TripSourceInput):OperatorPage[]{
 const slot=i.slot;
 if(!slot||(i.children??0)>0)return [];
 const city=fold(i.destination),origin=fold(i.origin);
 if(slot.mode==='room'&&(slot.occupancy===1||slot.occupancy===2)){
  const occupancy=slot.occupancy;
  const url=city==='lisbon'?'https://www.lishotels.pt/en/baixa/rooms/':city==='madrid'?'https://www.hostal-madrid.info/en/rooms/':'';
  return url?[{url,read:p=>roomRates(p,city,occupancy)}]:[];
 }
 if(slot.mode==='airport-arrival'&&city==='lisbon')return [{url:'https://www.metrolisboa.pt/en/lisboa-by-metro-from-airport/',read:p=>one(airportRate(p,city))}];
 if(slot.mode==='airport-departure'&&city==='madrid')return [
  {url:'https://www.esmadrid.com/en/airport-express-shuttle',read:page=>{
   const text=flat(page.markdown);
   const fare=text.match(/a single ticket on the Airport Express Shuttle costs ( €[0-9]+(?:[.,][0-9]{1,2})?|€[0-9]+(?:[.,][0-9]{1,2})?)/i);
   return fare&&/from Madrid to Barajas Airport/i.test(text)
    ?[{product:'Madrid Airport Express Shuttle',price:fare[1].trim(),unit:fare[0],basis:'transfer_oneway_per_person'}]:[];
  }},
  {url:'https://www.emtmadrid.es/ViajarenBus/Titulosytarifas.aspx?lang=en-GB',read:p=>one(airportRate(p,city))}
 ];
 if(slot.mode==='intercity'&&/^[a-z]+(?: [a-z]+)*$/.test(origin)&&/^[a-z]+(?: [a-z]+)*$/.test(city)){
  return [
   {url:`https://www.momondo.co.uk/flights/${origin.replaceAll(' ','-')}/${city.replaceAll(' ','-')}`,read:p=>{const fare=recentOneWayExample(p,origin,city);return fare?[{...fare,basis:'transfer_oneway_per_person'}]:[];}},
   {url:`https://global.flixbus.com/bus-routes/bus-${origin.replaceAll(' ','-')}-${city.replaceAll(' ','-')}`,read:p=>one(busRate(p,origin,city))}
  ];
 }
 const experience=[...(i.interests??[]),...(i.pinnedInterests??[])].join(' ');
 if(slot.mode==='experience'&&city==='lisbon'&&/\balfama\b/i.test(experience)&&/food|culinary|tastings?/i.test(experience)){
  return [{url:'https://treasuresoflisboa.com/',read:p=>one(tourRate(p))}];
 }
 if(slot.mode==='oneway'&&[origin,city].every(value=>/^[a-z]+(?: [a-z]+)*$/.test(value))){
  const airlineSlug=(value:string)=>value.replaceAll(' ','-');
  const fareSiteSlug=(value:string)=>value==='london gatwick'?'gatwick-airport-lgw':airlineSlug(value);
  return [
   {url:`https://www.easyjet.com/en/cheap-flights/${airlineSlug(origin)}/${airlineSlug(city)}`,directOnly:true,read:p=>one(airlineRate(p,origin,city,i.startDate))},
   {url:`https://www.momondo.co.uk/flights/${fareSiteSlug(origin)}/${fareSiteSlug(city)}`,read:p=>one(recentOneWayExample(p,origin,city))}
  ];
 }
 return [];
}

export function verifyOperatorPrices(input:TripSourceInput,entry:OperatorPage,page:PublicPage):TripSourceOption[]{
 if(!input.slot||!Number.isFinite(Date.parse(page.observedAt)))return [];
 const expected=new URL(entry.url),actual=new URL(page.url);
 if(actual.origin!==expected.origin||actual.pathname.replace(/\/$/,'').toLowerCase()!==expected.pathname.replace(/\/$/,'').toLowerCase()||actual.search!==expected.search)return [];
 const quantity=input.slot.mode==='room'?(Date.parse(input.endDate)-Date.parse(input.startDate))/86400000:input.travelers;
 if(!Number.isSafeInteger(quantity)||quantity<1)return [];
 return entry.read(page).flatMap(row=>{
  const currency=row.price.includes('€')?'EUR':row.price.includes('£')?'GBP':'';
  const amount=explicitAmount(row.price.replace(/[€£]/g,'').trim(),currency);
  if(amount===null)return [];
  const evidenceText=[row.product,row.unit].join(' | ');
  return [{component:input.slot!.kind,title:row.product,url:page.url,sourceHost:actual.hostname,observedAt:page.observedAt,
    unitPrice:amount,currency,basis:row.basis,quantity,estimatedTotal:Math.round(amount*100)*quantity/100,match:'advertised' as const,fromPrice:true,
    tags:[],evidenceText,assumptions:[actual.hostname==='www.momondo.co.uk'?'Recent one-way fare example. The requested travel date and party availability are unverified.':'Published supplier rate. Confirm availability and the price for the requested date and party before booking.'],
    semanticProof:{contract:'public-source-semantics-v1' as const,sourceUrl:page.url,productUrl:page.url,observedAt:page.observedAt,
      priceRole:'base_product' as const,basis:row.basis,amount,currency,productQuote:row.product,priceQuote:row.price,
      unitQuote:row.unit,applicabilityQuote:row.unit,readerProvider:'supplier-page'}
  }];
 });
}
