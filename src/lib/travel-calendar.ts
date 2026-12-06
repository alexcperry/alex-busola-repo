/** UTC calendar facts and conservative checks of explicit English calendar claims.
 * Unknown syntax, hypothetical/negated clauses and ambiguous years are skipped. */
import type {PlannerBrief} from './trip-planner-types';
const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const months=['January','February','March','April','May','June','July','August','September','October','November','December'];
const monthPattern='(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const weekPattern='(?:Sun(?:day)?|Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:rs(?:day)?)?|Fri(?:day)?|Sat(?:urday)?)';
const validISO=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T12:00:00Z'))&&new Date(s+'T12:00:00Z').toISOString().slice(0,10)===s;
const iso=(year:number,month:number,day:number)=>{const date=`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;return validISO(date)?date:undefined;};
const addDay=(date:string,n:number)=>new Date(Date.parse(date+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
export function tripCalendar(brief:Pick<PlannerBrief,'startDate'|'endDate'|'stops'>){
 const dates:{date:string;weekday:string}[]=[];
 if(validISO(brief.startDate)&&validISO(brief.endDate)&&brief.endDate>=brief.startDate){
  const length=(Date.parse(brief.endDate)-Date.parse(brief.startDate))/86400000;
  if(length<=365)for(let i=0;i<=Math.min(length,59);i++){const date=addDay(brief.startDate,i);dates.push({date,weekday:weekdays[new Date(date+'T12:00:00Z').getUTCDay()]});}
 }
 return {source:'server_utc_calendar' as const,dates,stops:(brief.stops??[]).filter(s=>validISO(s.checkIn)).map(s=>({city:s.city,checkIn:s.checkIn,firstFullMorning:addDay(s.checkIn,1)}))};
}
function resolvedYear(month:number,day:number,explicit:number|undefined,brief:Pick<PlannerBrief,'startDate'|'endDate'>,today:string):number|undefined{
 if(explicit!==undefined)return explicit;
 if(validISO(brief.startDate)&&validISO(brief.endDate)){
  const first=Number(brief.startDate.slice(0,4)),last=Number(brief.endDate.slice(0,4));if(last<first||last-first>2)return;
  const fitting=[];for(let year=first;year<=last;year++){const date=iso(year,month,day);if(date&&date>=brief.startDate&&date<=brief.endDate)fitting.push(year);}
  if(fitting.length===1)return fitting[0];if(fitting.length>1)return;
  return first===last?first:undefined;
 }
 const start=validISO(brief.startDate)?brief.startDate:undefined,end=validISO(brief.endDate)?brief.endDate:undefined;
 if(start||end){
  const boundary=start??end!,year=Number(boundary.slice(0,4)),fitting:number[]=[];
  // One known boundary still supplies trip context. Resolve only a unique
  // candidate within the existing maximum365-day directional trip window.
  for(let candidateYear=year-1;candidateYear<=year+1;candidateYear++){
   const date=iso(candidateYear,month,day);if(!date)continue;
   const delta=(Date.parse(date)-Date.parse(boundary))/86400000;
   if(start?delta>=0&&delta<=365:delta<=0&&delta>=-365)fitting.push(candidateYear);
  }
  return fitting.length===1?fitting[0]:undefined;
 }
 return validISO(today)?Number(today.slice(0,4)):undefined;
}
export function calendarClaimIssues(reply:string,brief:Pick<PlannerBrief,'startDate'|'endDate'|'stops'>,today=new Date().toISOString().slice(0,10)):string[]{
 try{
  const issues:string[]=[];
  let text=reply.replace(/[*_]/g,'').replace(new RegExp('\\b(Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)\\.(?=\\s+\\d)','gi'),'$1');
  // Shared-month ranges: make each endpoint independently explicit.
  text=text.replace(new RegExp('\\b('+weekPattern+')\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:to|[-–—])\\s*('+weekPattern+')\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+('+monthPattern+')\\b','gi'),'$1 $2 $5 to $3 $4 $5');
  const explicitReplyDates=new Set<string>();
  const dateTokens=new RegExp('\\b('+monthPattern+')\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+([12]\\d{3}))?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?('+monthPattern+')(?:,?\\s+([12]\\d{3}))?\\b','gi');
  for(const m of text.matchAll(dateTokens)){const name=m[1]??m[5],month=months.findIndex(v=>v.slice(0,3).toLowerCase()===name.slice(0,3).toLowerCase())+1,day=Number(m[2]??m[4]),year=resolvedYear(month,day,m[3]||m[6]?Number(m[3]??m[6]):undefined,brief,today);if(year!==undefined){const date=iso(year,month,day);if(date)explicitReplyDates.add(date);}}
  const ordinalAnchorSafe=explicitReplyDates.size===1&&!/\b(?:if|suppose|assuming|imagine|hypothetically)\b/i.test(text);
  let previousDate:string|undefined,anchorChars=0;
  for(const clause of text.split(/[.!?;\n]+/)){

   // A single recent dated sentence (at most 600 intervening characters) can anchor an exact
   // 'That ... morning in <known city>' assertion; no temporal-shift or multi-date pronoun resolution.
   for(const stop of brief.stops??[]){if(!ordinalAnchorSafe||!previousDate||anchorChars>600||!validISO(stop.checkIn))continue;const escaped=stop.city.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');const claim=new RegExp('^\\s*That\\s+(?:is|would be)\\s+(?:your|the)\\s+(first|second|third|fourth|fifth)\\s+(?:full\\s+)?morning\\s+in\\s+'+escaped+'\\b','i').exec(clause);if(claim){const n=['first','second','third','fourth','fifth'].indexOf(claim[1].toLowerCase())+1,expected=addDay(stop.checkIn,n);if(previousDate!==expected)issues.push(`The ${claim[1].toLowerCase()} full morning in ${stop.city} is ${expected}; the preceding date is ${previousDate}. Rewrite from the server trip calendar.`);}}
   const years=[...clause.matchAll(/\b([12]\d{3})\b/g)].map(m=>Number(m[1])),unique=[...new Set(years)];
   const dates:{start:number;end:number;month:number;day:number;year?:number}[]=[];
   const pattern=new RegExp('\\b('+monthPattern+')\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+([12]\\d{3}))?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?('+monthPattern+')(?:,?\\s+([12]\\d{3}))?\\b','gi');
   for(const m of clause.matchAll(pattern)){const name=m[1]??m[5],month=months.findIndex(v=>v.slice(0,3).toLowerCase()===name.slice(0,3).toLowerCase())+1;dates.push({start:m.index!,end:m.index!+m[0].length,month,day:Number(m[2]??m[4]),year:m[3]||m[6]?Number(m[3]??m[6]):unique.length===1?unique[0]:undefined});}
   const days=[...clause.matchAll(new RegExp('\\b('+weekPattern+')\\b','gi'))].map(m=>({start:m.index!,end:m.index!+m[0].length,weekday:weekdays.findIndex(v=>v.slice(0,3).toLowerCase()===m[1].slice(0,3).toLowerCase()),word:m[1]}));
   const aggregateDays=new Set<number>();
   for(let i=1;i<days.length;i++){const left=days[i-1],right=days[i];if(/^\s*(?:and|to|through|&|[-–—/,])\s*$/i.test(clause.slice(left.end,right.start))){aggregateDays.add(left.start);aggregateDays.add(right.start);}}
   const resolvedDates:string[]=[];
   for(const date of dates){
    if(date.year===undefined&&unique.length>1)continue;
    const year=resolvedYear(date.month,date.day,date.year,brief,today);if(year===undefined)continue;
    const actual=iso(year,date.month,date.day);if(!actual)continue;resolvedDates.push(actual);
    const candidates=days.filter(w=>{if(aggregateDays.has(w.start))return false;
     // A bare aggregate date range cannot safely bind a single weekday.
     if(w.end<=date.start&&/^\s*(?:[,/&–—-]|and\b|to\b|through\b)\s*\d{1,2}\b/i.test(clause.slice(date.end)))return false;
     if(['sat','wed','sun'].includes(w.word)&&/\b(?:we|they|i|you|he|she)\s*$/i.test(clause.slice(0,w.start)))return false;
     const lo=Math.min(w.end,date.end),hi=Math.max(w.start,date.start),between=w.end<=date.start?clause.slice(w.end,date.start):clause.slice(date.end,w.start),before=clause.slice(0,Math.min(w.start,date.start));const linked=w.end<=date.start?/^\s*(?:(?:morning|afternoon|evening|night)\s*)?[,([]?\s*$/i.test(between):/^\s*[),]*\s*(?:(?:is|falls on|lands on)\s+)?(?:a\s+)?[(]?\s*$/i.test(between);return linked&&!/\b(?:if|suppose|assuming|imagine|hypothetically)\b/i.test(before)&&!/\b(?:not|never)\s+(?:on\s*)?$/i.test(before)&&!dates.some(d=>d!==date&&d.start>=lo&&d.end<=hi)&&!days.some(other=>other!==w&&other.start>=lo&&other.end<=hi);}).sort((a,b)=>Math.min(Math.abs(a.end-date.start),Math.abs(a.start-date.end))-Math.min(Math.abs(b.end-date.start),Math.abs(b.start-date.end)));
    if(candidates.length&&!(candidates.length>1&&Math.abs(candidates[0].start-date.start)===Math.abs(candidates[1].start-date.start))){const stated=candidates[0].weekday,correct=new Date(actual+'T12:00:00Z').getUTCDay();if(stated!==correct)issues.push(`${months[date.month-1]} ${date.day}, ${year} is a ${weekdays[correct]}, not a ${weekdays[stated]}. Rewrite every weekday and date claim from the server trip calendar.`);}
    // Bounded exact ordinal claim; no inference about fuzzy 'next morning'.
    for(const stop of brief.stops??[]){if(!validISO(stop.checkIn)||/\b(?:if|suppose|assuming|imagine|hypothetically)\b/i.test(clause.slice(0,date.start)))continue;const escaped=stop.city.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');const claim=new RegExp('^\\s*(?:is|would be)\\s+(?:the\\s+)?(first|second|third|fourth|fifth)\\s+(?:full\\s+)?morning\\s+in\\s+'+escaped+'\\b','i').exec(clause.slice(date.end));if(!claim)continue;const n=['first','second','third','fourth','fifth'].indexOf(claim[1].toLowerCase())+1,expected=addDay(stop.checkIn,n);if(actual!==expected)issues.push(`The ${claim[1].toLowerCase()} full morning in ${stop.city} is ${expected}; its check-in is ${stop.checkIn}. Rewrite from the server trip calendar.`);}
   }
   if(resolvedDates.length){previousDate=resolvedDates.length===1&&!/\b(?:if|suppose|assuming|imagine|hypothetically)\b/i.test(clause)?resolvedDates[0]:undefined;anchorChars=0;}else{anchorChars+=clause.length;if(/\b(?:(?:next|following)\s+(?:day|morning|afternoon|evening|night)|tomorrow|yesterday)\b/i.test(clause))previousDate=undefined;}
  }
  return [...new Set(issues)];
 }catch{console.warn(JSON.stringify({event:'busola_calendar_parser_skipped'}));return [];}
}
