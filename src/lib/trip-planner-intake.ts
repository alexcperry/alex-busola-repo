/** Fold only traveler-authored turns into a replayable, trip-scoped brief. Never trust assistant text as a source of traveler facts. */
import { detectCategories, detectInterests, detectPlaces, explicitTravelerCount } from './intent';
import { resolveTravelConstraints, startsNewTrip } from './travel-constraints';
import type { Category, TravelConstraints } from './contract';
import type { PlannerBrief, PlannerKind } from './trip-planner-types';

export interface IntakeBrief {
  origin: string; destination: string; startDate: string; endDate: string; nights: number | null;
  travelerCount: number; adults: number | null; children: number | null; rooms: number | null;
  budget: {amount:number;currency:string} | null; interests:string[]; protectedInterests:string[];
  preferences:string[]; categories:Category[]; noExtras:boolean; dateWindow:string;
}
type Field = 'destination'|'origin'|'startDate'|'endDate'|'travelerCount'|'adults'|'budget'|'currency';
export interface PlannerIntake { active:boolean; ready:boolean; question:string; missing:Field[]; brief:IntakeBrief }
const empty = ():IntakeBrief => ({origin:'', destination:'', startDate:'', endDate:'', nights:null,
  travelerCount:0, adults:null, children:null, rooms:null,budget:null,interests:[],protectedInterests:[],preferences:[],categories:[],noExtras:false,dateWindow:''});
const norm = (s:string) => s.normalize('NFKC').replace(/[–—]/g,'-').replace(/[’‘]/g,"'").trim();
const unique = (items:string[]) => [...new Set(items.filter(Boolean))];
const numbers:Record<string,number> = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
const count = (s:string) => numbers[s.toLowerCase()] ?? Number(s);
const month = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const monthNumber = (s:string) => 1+['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(s.toLowerCase().slice(0,3));
const pad = (v:number) => String(v).padStart(2,'0');
function normalizeDates(text:string):string {
  // Cross-month natural ranges sometimes contain the year only once. Respect the supplied year, including Dec -> Jan.
  const point='(?:('+month+')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?|(\\d{1,2})(?:st|nd|rd|th)?\\s+('+month+')\\.?)';
  const range=new RegExp('\\b'+point+'(?:,?\\s+(20\\d\\d))?\\s*(?:to|until|through|-)\\s*'+point+'(?:,?\\s+(20\\d\\d))?\\b','ig');
  text=text.replace(range,(all,...a:string[])=>{
    const m1=monthNumber(a[0]||a[3]),m2=monthNumber(a[5]||a[8]),d1=+(a[1]||a[2]),d2=+(a[6]||a[7]);
    if(!a[4]&&!a[9]) return all; const year1=a[4]?+a[4]:+a[9]-(m1>m2?1:0),year2=a[9]?+a[9]:year1+(m1>m2?1:0);
    return [year1,pad(m1),pad(d1)].join('-')+' to '+[year2,pad(m2),pad(d2)].join('-');
  });
  // Explicit slashes in year/month/day order have no locale ambiguity. Leave 06/07 ambiguous.
  text=text.replace(/\b(20\d\d)\/(\d{1,2})\/(\d{1,2})\b/g,(_m,y,m,d)=>y+'-'+pad(+m)+'-'+pad(+d));
  return text.replace(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/g,(all,a,b,y)=>
    +a>12&&+b<=12 ? y+'-'+pad(+b)+'-'+pad(+a) : +b>12&&+a<=12 ? y+'-'+pad(+a)+'-'+pad(+b) : all);
}
const currencyWords:Record<string,string> = {euros:'EUR',euro:'EUR','€':'EUR','£':'GBP',pound:'GBP',pounds:'GBP',sterling:'GBP',
  'us dollars':'USD','us dollar':'USD','u.s. dollars':'USD','u.s. dollar':'USD','canadian dollars':'CAD','australian dollars':'AUD','$':'USD',dollars:'USD',dollar:'USD','₺':'TRY',lira:'TRY',eur:'EUR',usd:'USD',gbp:'GBP',cad:'CAD',aud:'AUD',chf:'CHF',pln:'PLN',czk:'CZK',ron:'RON',try:'TRY',sek:'SEK',dkk:'DKK',nok:'NOK',jpy:'JPY'};
const cc='(?:€|£|\\$|₺|\\b(?:(?:u\\.s\\.|us) dollars?|canadian dollars|australian dollars|eur(?:os?)?|usd|gbp|pounds?|dollars?|sterling|cad|aud|chf|pln|czk|ron|sek|dkk|nok|jpy)\\b)';
const qty='\\d+(?:(?:[,.]\\d+)|(?:[ \\u00a0]\\d{3}\\b))*';
const money=new RegExp('('+cc+')\\s*('+qty+')\\s*([kK])?\\b|\\b('+qty+')(?:\\s*([kK]))?\\s*('+cc+')','gi');
function amount(s:string):number {
  const compact=s.replace(/\s/g,''); const match=/^(.*)([.,])(\d{1,2})$/.exec(compact);
  return Number(match ? match[1].replace(/[.,]/g,'')+'.'+match[3] : compact.replace(/[.,]/g,''));
}
/** Normalize spoken amounts only beside an explicit currency, never dates or party counts. */
export function normalizeSpokenMoney(text:string):string {
  const small:Record<string,number>={zero:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,seventeen:17,eighteen:18,nineteen:19,twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90};
  const words=Object.keys(small).join('|')+'|hundred|thousand|million|point';
  const expression=new RegExp('\\b((?:'+words+')(?:[ -]+(?:and[ -]+)?(?:'+words+'))*)\\s+(?='+cc+')','gi');
  const integer=(parts:string[]):number|null=>{
    let total=0,group=0,previous='',scale=Infinity;
    for(const word of parts){
      if(word==='hundred'){
        if(group<1||group>99||previous==='hundred')return null;
        group*=100;
      }else if(word==='thousand'||word==='million'){
        const unit=word==='thousand'?1000:1000000;
        if(!group||unit>=scale)return null;
        total+=group*unit;group=0;scale=unit;
      }else{
        const n=small[word];
        if(n===undefined||previous in small && !(small[previous]>=20&&small[previous]%10===0&&n<10))return null;
        group+=n;
      }
      previous=word;
    }
    return parts.length?total+group:null;
  };
  const replaceAmount=(all:string,phrase:string,offset:number,source:string)=>{
    // Never reinterpret the suffix of an unsupported compound amount.
    if(/\b(?:point|half|quarter)\s*$/i.test(source.slice(0,offset)))return all;
    const parts=phrase.toLowerCase().split(/[ -]+/).filter(w=>w!=='and');
    const point=parts.indexOf('point');let value:number|null;
    if(point>=0){
      const left=integer(parts.slice(0,point)),fraction=parts.slice(point+1);
      const tail=fraction.at(-1),scale=tail==='thousand'?1000:tail==='million'?1000000:1;
      if(scale!==1)fraction.pop();
      if(left===null||!fraction.length||fraction.some(w=>small[w]===undefined||small[w]>9))return all;
      value=(left+Number('0.'+fraction.map(w=>small[w]).join('')))*scale;
    }else value=integer(parts);
    return value!==null&&value>0&&value<=10000000?String(Math.round(value*100)/100)+' ':all;
  };
  const suffixed=text.replace(expression,(all,phrase:string,offset:number)=>replaceAmount(all,phrase,offset,text));
  const prefixed=new RegExp('('+cc+')\\s+\\b((?:'+words+')(?:[ -]+(?:and[ -]+)?(?:'+words+'))*)\\b','gi');
  return suffixed.replace(prefixed,(all,currency:string,phrase:string,offset:number)=>{
    // A following party/date unit is not part of a monetary amount. Do not
    // absorb 'and two travelers' into 'ten thousand' as 10002.
    const after=suffixed.slice(offset+all.length);
    if(/^\s+(?:adults?|travell?ers?|people|persons?|rooms?|nights?|days?)\b/i.test(after)||/^\s+(?:(?:and\s+)?(?:a\s+)?)?(?:half|halves|quarters?|thirds?|fourths?|fifths?|sixths?|eighths?|tenths?|hundredths?)\b/i.test(after))return all;
    const converted=replaceAmount(phrase,phrase,offset+all.indexOf(phrase),suffixed);
    return converted===phrase?all:currency+' '+converted.trim();
  });
}

function updateMoney(b:IntakeBrief,text:string,asked:Field|undefined):string {
  text=normalizeSpokenMoney(text);
  const matches=[...text.matchAll(money)]; const currencies=text.match(new RegExp(cc,'ig')) ?? [];
  if(!matches.length && b.budget && !b.budget.currency && currencies.length && asked==='currency')
    b.budget={...b.budget,currency:currencyWords[currencies[0]!.toLowerCase()]};
  const bare=/^\s*(\d[\d,.]*(?:\s\d{3})*)\s*[.!]?\s*$/.exec(text);
  const prefix=/\b(?:budget(?:\s+(?:is|of|to))?|under|up to|cap(?:ped)? at|cut(?:\s+(?:the |our |my )?budget)?(?:\s+by)?|reduce(?:\s+(?:the |our |my )?budget)?\s+by)\s+(\d[\d,.]*)/i.exec(text);
  const correction=/\bfrom\s+.+?\s+to\b/i.test(text);
  const budgetIndex=text.search(/\b(?:budget|reduce|cut|lower|trim|overall|up to|total cap)\b/i);
  const found=correction?matches.at(-1):budgetIndex<0?matches[0]:[...matches].sort((a,c)=>Math.abs(a.index!-budgetIndex)-Math.abs(c.index!-budgetIndex))[0]; const quantity=found?amount(found[2]||found[4])*((found[3]||found[5])?1000:1):prefix?amount(prefix[1]):asked==='budget'&&bare?amount(bare[1]):null;
  if(quantity===null||!Number.isFinite(quantity)||quantity<=0) return '';
  const currency=found?currencyWords[(found[1]||found[6]).toLowerCase()]:b.budget?.currency||'';
  const reduction=/\b(?:cut|reduce|lower|trim|slash|shave|knock|take|bring down|drop)\b|\b(?:less|off)\s+(?:our |my |the )?budget\b/i.test(text);
  const addition=/\b(?:increase|raise|add|boost)\b/i.test(text) && /\bbudget\b/i.test(text);
  const absolute=/\b(?:budget|it|cap|limit|total)\s+(?:down\s+)?to\b|\b(?:reduce|cut|raise|increase|lower|trim)\s+to\b|\bfrom\s+.+?\s+to\b/i.test(text);
  const delta=(reduction||addition)&&!absolute;
  if(delta&&(!b.budget||!b.budget.currency||currency!==b.budget.currency))
    return 'What total trip budget and currency should I use after that change?';
  // An incidental ticket price isn't the traveler's total budget.
  const singleTripAmount=matches.length===1 && !/\b(?:per person|per night|per adult|each|pp|tour costs?|room costs?|ticket costs?)\b/i.test(text) &&
    !!found && (/^\s*[,;.!]?\s*$/.test(text.slice(found.index!+found[0].length)) || /[,;:]\s*$/.test(text.slice(0,found.index)) || /\b(?:for|have)\s*$/i.test(text.slice(0,found.index)));
  if(!delta&&!absolute&&asked!=='budget'&&!singleTripAmount&&!/\b(?:budget|total|all[- ]in|spend|cap|under|limit|altogether|maximum|up to|afford)\b/i.test(text))return '';
  const value=delta?Math.round((b.budget!.amount+(reduction?-1:1)*quantity)*100)/100:quantity;
  if(value<=0)return 'That cut would leave no positive trip budget. What new total should I use?';
  b.budget={amount:value,currency};return '';
}
const notPlace=/^(?:i|we|hi|hello|hey|actually|sure|okay|yes|no|not|idk|maybe|surprise|random|anywhere|skip|haven.t|don.t|thanks|stop|find|show|help|can|could|book|what|when|where|please|looking|those|one|food|activities|adults?|travelers?|people|two|one|three|four|food|tour|hotel|flight|the|our|my|your|us|plan|trip|march|april|may|june|september|november|anywhere|unknown|flexible|undecided|either|no idea)\b/i;
function city(fragment:string):string {
  const stop=new RegExp("\\s+(?:to|from|on|in|for|with|under|between|and|but|please|budget|instead|departing|leaving|flying|return(?:ing)?|next|this|"+month+"|\\d)\\b",'i');
  const raw=fragment.trim().replace(/^(?:the city of|the airport in|city of)\s+/i,'').split(/[,.!?;:€$£\n]/)[0].split(stop)[0].trim();
  if(notPlace.test(raw)||!/^([\p{L}][\p{L}'’.()-]*(?: [\p{L}][\p{L}'’.()-]*){0,3})$/u.test(raw)||raw.length>64)return '';
  return raw.replace(/(^|[\s-])(\p{Ll})/gu,(_m:string,space:string,c:string)=>space+c.toUpperCase());
}
function places(text:string,b:IntakeBrief,asked:Field|undefined):void {
  const explicitOrigin=/\b(?:from|out of|departure city(?: is)?|origin(?: is)?|departing(?: from)?|leaving from)\s+(.+)/i.exec(text);
  const explicitDest=/\b(?:destination(?: is| to)?|(?:travel(?:ing)?|trip|visit|fly(?:ing)?|head(?:ing)?|go(?:ing)?)\s+to|vacation in|holiday in|staying in)\s+(.+)/i.exec(text)
    ?? (explicitOrigin?/\bto\s+(.+)/i.exec(text):null);
  const origin=explicitOrigin?city(explicitOrigin[1]):'';
  let dest=explicitDest?city(explicitDest[1]):'';
  const detected=detectPlaces(text); const rawPlace=city(text);
  if(origin)b.origin=origin;
  else if(detected.origin&&!notPlace.test(detected.origin))b.origin=detected.origin;
  if(!dest && detected.destination && !notPlace.test(detected.destination) && (!b.destination||/\b(?:instead|destination|to|trip|visit|staying)\b/i.test(text)))dest=detected.destination;
  if(asked==='origin' && !b.origin && !explicitDest && rawPlace && (text.startsWith(rawPlace)||text.toLowerCase().startsWith(rawPlace.toLowerCase()))){
    b.origin=rawPlace; if(dest?.toLowerCase()===rawPlace.toLowerCase())dest='';
  } else if(asked==='destination'&&!b.destination&&!dest&&!explicitOrigin&&rawPlace)dest=rawPlace;
  if(dest)b.destination=dest;
}
const protectedVerb=/\b(?:keep(?:ing)?|retain(?:ing)?|preserv(?:e|ing)|must[- ]have|do not drop|don't drop|must include|non[- ]negotiable)\s+(?:the |our |my |a |an )?([^,.;!?]{2,80})/i;
function interests(b:IntakeBrief,text:string):void {
  const extracted=detectInterests(text);
  const options=['food tour','walking tour','wine tasting','cooking class','museum visit','boat tour','street food tour','bike tour','concert','hiking','snorkeling','art museum','wheelchair access','walkable hotel','food market','vegetarian','vegan'];
  const pin=protectedVerb.exec(text)??/\bleave (?:the |our |a )?([^,.;!?]{2,60}?) (?:in (?:the |our )?(?:plan|itinerary)|in\b|unchanged\b|as is\b)/i.exec(text);
  const pins = pin ? pin[1].split(/\s+(?:but|and (?:cut|lower|reduce|change|spend|revise)|under|even if|when|as is|in (?:the|our) itinerary)\b/i)[0].trim().toLowerCase().replace(/\s+(?:please|unchanged)$/i,'') : '';
  for(const term of options.filter(t=>text.toLowerCase().includes(t))) {
    if(new RegExp("(?:remove|skip|drop|without|cancel) (?:the |a |our )?"+term,'i').test(text)&&!pins.includes(term)){
      b.interests=b.interests.filter(t=>t!==term); b.protectedInterests=b.protectedInterests.filter(t=>t!==term);
    }else b.interests=unique([...b.interests,term]);
  }
  if(pins && !/^(?:it |this |that |within |under |(?:the )?budget|cost|price|spending|all costs)/i.test(pins)){
    b.protectedInterests=unique([...b.protectedInterests,pins]);b.interests=unique([...b.interests,pins]);
  }
  b.interests=unique([...b.interests,...extracted]);
  for(const clause of text.split(/[,;.!?\n]+/)){
    if(/\b(?:prefer|need|want|love|avoid|wheelchair|walkable|allerg|dietary|vegetarian|vegan|step[- ]free|relaxed|nonstop|direct only|early flights|close to|near the)\b/i.test(clause) && !/\b(?:budget|reduce|cut)\b/i.test(clause))
      b.preferences=unique([...b.preferences,clause.trim().slice(0,250)]);
  }
}
function missing(b:IntakeBrief):Field[] {
  const result:Field[]=[]; if(!b.destination)result.push('destination');if(!b.origin&&(!b.categories.length||b.categories.includes('flight')))result.push('origin');
  if(!b.startDate)result.push('startDate');if(!b.endDate || (b.startDate&&b.endDate<=b.startDate))result.push('endDate');
  if(!b.travelerCount)result.push('travelerCount');else if(!b.adults)result.push('adults');
  if(!b.budget)result.push('budget');else if(!b.budget.currency)result.push('currency');
  return result;
}
function prompt(field:Field|undefined,b:IntakeBrief):string {
  switch(field){
    case 'destination':return 'Where would you like to go?';
    case 'origin':return 'Which city or airport will you be leaving from?';
    case 'startDate':return b.dateWindow && new RegExp(month,'i').test(b.dateWindow) ? (/\d/.test(b.dateWindow)&&!/(?:19|20)\d\d/.test(b.dateWindow)?'I have '+b.dateWindow+'. Which year is that?':'I have '+b.dateWindow+'. Which days work for you?') : b.endDate?'What date will you leave?':'What dates are you thinking, or when would you like to leave and for how many nights?';
    case 'endDate':return 'When will you return, or how many nights would you like to stay?';
    case 'travelerCount':return 'Who is traveling—how many adults and children?';
    case 'adults':return 'Of your '+b.travelerCount+' travelers, how many are adults?';
    case 'budget':return 'What total budget and currency should I plan around for everyone?';
    case 'currency':return 'Which currency is your '+b.budget!.amount.toLocaleString('en-US')+' budget in?';
    default:return '';
  }
}
export function toPlannerBrief(b:IntakeBrief):PlannerBrief & {noExtras:boolean; preferences:string[]} {
  const map:Partial<Record<Category,PlannerKind>>={flight:'flight',hotel:'stay',transfer:'transfer',activity:'activity',ground_transport:'transfer'};
  const kinds=b.categories.map(k=>map[k]).filter((k):k is PlannerKind=>!!k);
  return {origin:b.origin||null,destination:b.destination||null,startDate:b.startDate||null,endDate:b.endDate||null,
    adults:b.adults,children:b.children,rooms:b.rooms,budget:b.budget?.amount??null,currency:b.budget?.currency||null,
    interests:[...b.interests],pinnedInterests:[...b.protectedInterests],categories:kinds.length?[...new Set(kinds)]:undefined,noExtras:b.noExtras,preferences:[...b.preferences]};
}

export function readTripPlannerIntake(messages:readonly {role:string;content:string}[],now=new Date()):PlannerIntake {
  let b=empty(),active=false, asked:Field|undefined, previous:TravelConstraints|undefined,issue='',deferred=new Set<Field>(),last='',generalPlan=false,excluded=new Set<Category>();
  for(const msg of messages){
    if(msg.role!=='user'||typeof msg.content!=='string'||!msg.content.trim())continue;
    const text=norm(msg.content);last=text;
    if(startsNewTrip(text)){b=empty();active=false;asked=undefined;previous=undefined;issue='';deferred=new Set();generalPlan=false;excluded=new Set();}
    const askedBefore=asked;
    const categories=detectCategories(text).filter(k=>k!=='activity'||/\b(?:activit(?:y|ies)|tours?|museums?|concerts?|shows?|theat(?:er|re)|tickets?|hiking|excursions?|tastings?|classes)\b/i.test(text.replace(/^show (?:me )?/i,'')));
    const planning=/\b(?:trip|plan(?:ning)? (?:me |us |my |our |a |an |the )?(?:trip|itinerary|holiday|vacation)|trip (?:to|from|for)|itinerary|multi[- ]part|city break|travel plan|travel(?:ing)? to|holiday (?:in|to)|vacation (?:in|to))\b/i.test(text);
    const greeting=/^(?:hi|hey|hello|good morning|good evening)[ !.,]*$/i.test(text);
    generalPlan=generalPlan||planning||greeting;
    active=active||planning||(new Set([...b.categories,...categories]).size>=2)||greeting;
    places(text,b,asked??(!b.destination?'destination':undefined));
    const composedJourney=!!b.origin&&!!b.destination&&/\b(?:nights?|trip|itinerary|stay|return|round[- ]?trip)\b/i.test(text)&&/\b(?:adults?|travell?ers?|people|budget|total|round[- ]?trip|stay)\b/i.test(text);
    if(composedJourney){active=true;generalPlan=true;}
    if(b.destination&&!active && (city(text).toLowerCase()===b.destination.toLowerCase()&&/^[\p{L} .'-]{1,45}[.!]?$/u.test(text)&&!categories.length || /\b(?:nights?|adults?|travelers?|budget)\b/i.test(text)&&categories.length!==1))active=true;
    const partialDate=new RegExp('\\b(?:'+month+')\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\s*(?:-|to|through)\\s*\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s*(?:-|to|through)\\s*\\d{1,2}(?:st|nd|rd|th)?\\s+(?:'+month+')\\b','i').exec(text);
    let dateInput=text;
    const year=/^\s*(?:in |year )?(20\d\d)[.!]?$/i.exec(text);
    if(b.dateWindow&&year)dateInput=b.dateWindow+' '+year[1];
    const rangeOnly=/^\s*(\d{1,2})(?:st|nd|rd|th)?\s*(?:-|to|through)\s*(\d{1,2})(?:st|nd|rd|th)?[.!]?$/i.exec(text);
    const monthWindow=b.dateWindow && new RegExp('('+month+')\\s+(20\\d\\d)','i').exec(b.dateWindow);
    if(rangeOnly&&monthWindow)dateInput=monthWindow[1]+' '+rangeOnly[1]+'-'+rangeOnly[2]+' '+monthWindow[2];
    const dateText=normalizeDates(dateInput).replace(/\b(one|1) child\b/i,'$1 children');
    const soloDate=dateText.match(/\b\d{4}-\d{2}-\d{2}\b/g);
    const datesForParser=asked==='endDate' && (soloDate?.length===1 || new RegExp('(?:'+month+')\\.?\\s+\\d{1,2},?\\s+20\\d\\d|\\d{1,2}\\s+(?:'+month+')\\s+20\\d\\d','i').test(dateText)) && !/\b(?:start|depart|leave|check.in|outbound|change)\b/i.test(text) ? 'return '+dateText : dateText;
    const c=resolveTravelConstraints(datesForParser,{previous,now,explicitTravelerCount:explicitTravelerCount(text)});
    if(!c.startDate && c.dateWindow){const window=new RegExp('\\b(?:'+month+')\\s+(?:20\\d\\d)\\b','i').exec(text);b.dateWindow=partialDate?.[0]??window?.[0]??(year?dateInput:c.dateWindow);}
    else if(c.startDate)b.dateWindow='';
    b.startDate=c.startDate||'';b.endDate=c.endDate||'';b.nights=c.nights;b.adults=c.adults;b.children=c.children;b.rooms=c.rooms;b.travelerCount=c.travelerCount||0;
    const bareParty=/^(?:we are |there are |just )?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?: of us| total)?[.!]?$/i.exec(text);
    if(asked==='adults'&&bareParty&&count(bareParty[1])>0&&count(bareParty[1])<=b.travelerCount){
      c.adults=b.adults=count(bareParty[1]);c.children=b.children=b.travelerCount-b.adults;
    }else if(asked==='travelerCount'&&bareParty&&count(bareParty[1])>0)c.travelerCount=b.travelerCount=count(bareParty[1]);
    if(c.adults===null&&c.children!==null&&c.travelerCount!==null&&c.travelerCount>c.children)c.adults=b.adults=c.travelerCount-c.children;
    if(c.adults===null&&/\b(?:solo|just me|on my own|my partner and I|my spouse and I)\b/i.test(text)){
      c.adults=b.adults=/\band I\b/i.test(text)?2:1;c.travelerCount=b.travelerCount=b.adults;c.children=b.children=0;
    }
    previous=c;
    if(c.dateWindow && !c.startDate && /\b(?:flexible|undecided|not sure|don't know|not decided)\b/i.test(text)){deferred.add('startDate');deferred.add('endDate');}
    if(askedBefore && /\b(?:not sure|don't know|unknown|undecided|not decided|haven't decided|skip (?:that|this)|no idea)\b/i.test(text))deferred.add(askedBefore);
    const priorBudget=b.budget; const moneyIssue=updateMoney(b,text,asked);
    if(moneyIssue)issue=moneyIssue;
    else if(b.budget!==priorBudget || /\b(?:never mind|nevermind|leave (?:the |our |my )?budget unchanged|keep (?:the |our |my )?(?:original|same) budget)\b/i.test(text))issue='';
    const componentWords:Record<string,Category>={flights:'flight',flight:'flight',hotel:'hotel',hotels:'hotel',accommodation:'hotel',transfer:'transfer',transfers:'transfer',activities:'activity',activity:'activity',tours:'activity',tour:'activity'};
    for(const m of text.matchAll(/\b(?:without|exclude|skip|no|drop|don't want|do not want) (?:the |any )?(flights?|hotels?|accommodation|transfers?|activit(?:y|ies)|tours?)\b/gi))excluded.add(componentWords[m[1].toLowerCase()]);
    for(const m of text.matchAll(/\b(?:include|add|want) (?:the |a |some )?(flights?|hotels?|accommodation|transfers?|activit(?:y|ies)|tours?)\b/gi))if(!/(?:don't |do not )$/i.test(text.slice(0,m.index)))excluded.delete(componentWords[m[1].toLowerCase()]);
    const specific=/\b(?:only|just) (?:a |the )?(?:flights?|hotels?|accommodation|transfers?|activit(?:y|ies)|tours?)\b/i.test(text);
    if(specific){generalPlan=false;b.categories=[];}
    if(/\b(?:no (?:more )?(?:extras|upgrades|add[- ]?ons|upsells?)|without extras|no thanks to extras|don'?t (?:upsell|offer extras)|do not (?:upsell|offer extras))\b/i.test(text))b.noExtras=true;
    if(/\b(?:open to|please suggest|show|include|suggest) (?:some |any )?(?:extras|upgrades|add[- ]?ons)\b/i.test(text))b.noExtras=false;
    b.categories=[...new Set([...(generalPlan?['flight','hotel','transfer','activity'] as Category[]:[]),...b.categories,...categories])].filter(k=>!excluded.has(k));interests(b,text);
    const needs=missing(b);
    asked=needs.find(f=>!deferred.has(f));
  }
  const needs=missing(b), next=needs.find(f=>!deferred.has(f));
  const conflict=previous?.issues.find(i=>i.code==='invalid'||i.code==='conflict');
  const clarification=issue||conflict?.message||'';
  const focus=next?prompt(next,b):needs.length?'I can check actual prices once you have the remaining trip details.':'';
  const recap=[b.origin && b.destination ? b.origin+' to '+b.destination : b.destination||b.origin,
    b.startDate&&(b.endDate?b.startDate+' to '+b.endDate:'departing '+b.startDate),
    b.adults!==null?b.adults+' adult'+(b.adults===1?'':'s')+(b.children?' and '+b.children+' child'+(b.children===1?'':'ren'):''):b.travelerCount?b.travelerCount+' travelers':'',
    b.budget?String(b.budget.amount)+(b.budget.currency?' '+b.budget.currency:'')+' total':'',
    ...b.protectedInterests.map(i=>'keeping '+i)].filter(Boolean).join(', ');
  const conversational=/^(?:thanks?(?: you)?|thank you|stop|cancel|no thanks?|bye|goodbye)[ .!]*$/i.test(last);
  return {active:active&&!conversational,ready:active&&!conversational&&!needs.length&&!clarification,missing:needs,brief:b,
    question:(recap?'I have '+recap+'. ':'')+(clarification||focus||'I have what I need to look up the trip.')};
}

/** A complete, explicit two-stop request can start source reads without an
 * intake model call. Free-form changes and incomplete requests stay with AI. */
export function explicitOpenJawBrief(text:string):PlannerBrief|null {
  if(!/^\s*(?:search|look up|find)\b/i.test(text) ||
     !/\b(?:suggest|propose|choose)\s+(?:the\s+)?(?:split|division)\s+of\s+nights\b/i.test(text) ||
     /\b(?:instead|maybe|not sure|either|flexible dates|business class|avoid|wheelchair|allerg\w*)\b/i.test(text))return null;
  const route=/\bfrom\s+([^,.;!?]+?)\s+to\s+([^,.;!?]+?),\s*return(?:ing)?\s+from\s+([^,.;!?]+?)\s+to\s+([^,.;!?]+?)(?=[,.;!?])/i.exec(text);
  if(!route)return null;
  const place=(s:string)=>s.trim().replace(/\s+/g,' ');
  const [origin,arrival,departure,returnTo]=route.slice(1).map(place);
  if(![origin,arrival,departure,returnTo].every(p=>/^[\p{L}][\p{L} .'-]{0,63}$/u.test(p)) ||
    origin.toLowerCase()!==returnTo.toLowerCase()||arrival.toLowerCase()===departure.toLowerCase())return null;
  const intake=readTripPlannerIntake([{role:'user',content:text}]);
  const b=toPlannerBrief(intake.brief);
  // Require unambiguous explicit dates, party, currency, and room allocation.
  const dates=normalizeDates(norm(text)).match(/\b20\d\d-\d\d-\d\d\b/g);
  if(!dates||dates.length!==2||dates[0]!==b.startDate||dates[1]!==b.endDate||
     !b.startDate||!b.endDate||!b.budget||!b.currency||
     !/\b(?:budget|cap)\b/i.test(text)||!/\b(?:one|1)\s+double(?: room)?\s+and\s+(?:one|1)\s+single room\b/i.test(text)||
     !/\b(?:three|3)\s+adults\b/i.test(text)||b.adults!==3||b.children)return null;
  const nights=(Date.parse(b.endDate)-Date.parse(b.startDate))/86400000;
  if(!Number.isInteger(nights)||nights<2||nights>365)return null;
  const secondCheckIn=new Date(Date.parse(b.startDate)+Math.floor(nights/2)*86400000).toISOString().slice(0,10);
  return {...b,origin,destination:`${arrival} and ${departure}`,rooms:2,roomOccupancies:[2,1],
    stops:[{city:arrival,checkIn:b.startDate},{city:departure,checkIn:secondCheckIn}]};
}
