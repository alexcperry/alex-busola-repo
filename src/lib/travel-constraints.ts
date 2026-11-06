/** Explicit traveler constraints. Pure, deterministic, offline; no inferred supplier facts. */
import type {
  TravelConstraints, TravelConstraintField, TravelConstraintIssue, TravelProduct, TripIntent,
} from '@/lib/contract';

export interface ConstraintOptions {
  previous?: TravelConstraints;
  now?: Date;
  /** Parser observation from this turn, not a merged/default-backed previous intent. */
  parsedIntent?: TripIntent;
  turn?: number;
  /** Explicit bare party-size observation from the legacy parser, not its default. */
  explicitTravelerCount?: number | null;
}
const NUMBERS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
const COUNT = `(?:\\d{1,3}|${Object.keys(NUMBERS).join('|')})`;
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const MONTH = MONTHS.map(m => `${m}|${m.slice(0,3)}`).join('|');
const DAYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const number = (s: string): number => NUMBERS[s.toLowerCase()] ?? Number(s);
const isoDay = (date: Date): string => date.toISOString().slice(0,10);
const DAY = 86400000;
function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && isoDay(new Date(time)) === value;
}
function dated(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}
function empty(): TravelConstraints {
  return { version: 1, origin: null, destination: null, startDate: null, endDate: null,
    nights: null, dateWindow: null, travelerCount: null, adults: null, children: null,
    childAges: null, rooms: null, board: null, pace: null, dietaryRequirements: [],
    accessibilityNeeds: [], noEarlyDepartures: null, departureNotBefore: null,
    directOnly: null, budget: null, cabinClass: null, luxury: null, requestedProducts: [],
    editScope: null, evidence: {}, issues: [] };
}
export function startsNewTrip(text: string): boolean {
  return /\b(?:new|another|different|separate)\s+trip\b|\b(?:start over|forget (?:the |that |this )?(?:trip|plan))\b/i.test(text);
}

/** Latest explicit field corrections win. Unmentioned facts survive; a new trip resets them. */
export function resolveTravelConstraints(raw: string, options: ConstraintOptions = {}): TravelConstraints {
  const text = raw.normalize('NFKC').replace(/[–—]/g,'-').toLowerCase().trim();
  // In "not X but Y", the rejected phrase must not create a positive constraint.
  const positive = text.replace(/\bnot\s+[^,;.!?]{1,70}?\s+(?:but|rather)\s+/g, '');
  const c: TravelConstraints = options.previous && !startsNewTrip(text)
    ? JSON.parse(JSON.stringify(options.previous)) : empty();
  c.editScope = null;
  const changed = new Set<TravelConstraintField>();
  const turn = options.turn ?? 0;
  function set<K extends TravelConstraintField>(key: K, value: TravelConstraints[K], quote = raw): void {
    c[key] = value;
    c.evidence[key] = { source: 'user', text: quote.slice(0,500), turn };
    changed.add(key);
    c.issues = c.issues.filter(issue => issue.field !== key);
  }
  function issue(field: TravelConstraintField, code: TravelConstraintIssue['code'], message: string): void {
    c.issues = c.issues.filter(i => i.field !== field || i.code !== code);
    c.issues.push({ field, code, message });
  }
  function countField(field: 'adults'|'children'|'rooms', pattern: RegExp): void {
    const matches = [...positive.matchAll(pattern)];
    const match = matches.at(-1);
    if (!match) return;
    const value = number(match[1]);
    const limit = field === 'rooms' ? 30 : 60;
    set(field, Number.isInteger(value) && value >= 0 && value <= limit ? value : null, match[0]);
    if (c[field] === null || (field === 'rooms' && value === 0)) {
      set(field, null, match[0]); issue(field, 'invalid', `Please specify a valid ${field} count.`);
    }
  }

  countField('adults', new RegExp(`\\b(${COUNT})\\s+adults?\\b`, 'g'));
  countField('children', new RegExp(`\\b(${COUNT})\\s+(?:children|kids?|infants?)\\b`, 'g'));
  countField('rooms', new RegExp(`\\b(${COUNT})\\s+(?:rooms?|bedrooms?)\\b`, 'g'));
  if (/\b(?:no|without)\s+(?:children|kids|infants)\b|\badults? only\b/.test(text)) {
    set('children', 0); set('childAges', []);
  }
  if (/\b(?:just me|solo|on my own|one person)\b/.test(positive)) set('travelerCount', 1);
  const total = [...positive.matchAll(new RegExp(`\\b(${COUNT})\\s+(?:people|persons?|travel+ers?|guests?|passengers?|pax)\\b|\\b(?:party|family|group) of (${COUNT})\\b`, 'g'))].at(-1);
  if (!total && /\bfor\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/.test(positive) && !/\b(?:adults?|children|kids?|infants?)\b/.test(positive) && options.explicitTravelerCount != null) {
    set('travelerCount',options.explicitTravelerCount);
  }
  if (total) {
    const value = number(total[1] ?? total[2]);
    set('travelerCount', value > 0 && value <= 60 ? value : null, total[0]);
    if (c.travelerCount === null) issue('travelerCount','invalid','Please specify a valid party size.');
  }
  const agePrefix = /\b(?:children|kids|child|kid)\b[^.;!?]{0,35}?\b(?:aged?|ages?)\s+/.exec(positive)
    ?? /\b(?:their ages? (?:are|is)|ages? (?:are|is))\s+/.exec(positive);
  const ageSequence = agePrefix && /^\d{1,3}(?!\d)(?!\s+(?:rooms?|nights?|adults?|days?)\b)(?:\s*(?:,|&|and|-)\s*\d{1,3}(?!\d)(?!\s+(?:rooms?|nights?|adults?|days?)\b))*/.exec(positive.slice(agePrefix.index+agePrefix[0].length));
  const ageText = agePrefix && ageSequence ? [agePrefix[0]+ageSequence[0], ageSequence[0]] : null;
  if (agePrefix && !ageSequence) {
    set('childAges',null,agePrefix[0]); issue('childAges','ambiguous','Please give the age of each child.');
  }
  if (ageText) {
    const list = ageText[1].trim().replace(/(?:\s+and|,)\s*$/,'');
    if (/\d\s*-\s*\d/.test(list)) {
      set('childAges', null, ageText[0]); issue('childAges','ambiguous','Please give each child’s age, not an age range.');
    } else {
      const ages = (list.match(/\d+/g) ?? []).map(Number);
      set('childAges', ages.length && ages.every(age => age >= 0 && age <= 17) ? ages : null, ageText[0]);
      if (c.childAges === null) issue('childAges','invalid','Child ages must be individual ages between 0 and 17.');
      else if (c.children === null) set('children', ages.length, ageText[0]);
    }
  }
  if (changed.has('children') && !changed.has('childAges') && c.childAges?.length !== c.children) set('childAges', null);
  if (c.children !== null && c.childAges !== null && c.children !== c.childAges.length) {
    issue('childAges','conflict','Please give one age for each child in the party.');
  }
  if (changed.has('adults') && c.children === null && !changed.has('travelerCount')) set('travelerCount',c.adults);
  if (changed.has('children') && c.adults === null && !changed.has('travelerCount')) set('travelerCount',c.children);
  if (c.adults !== null && c.children !== null && (changed.has('adults') || changed.has('children'))) {
    const sum = c.adults + c.children;
    if (changed.has('travelerCount') && c.travelerCount !== sum) issue('travelerCount','conflict','Party total conflicts with the stated adults and children.');
    else set('travelerCount', sum > 0 && sum <= 60 ? sum : null);
  }

  if (c.adults !== null && c.children !== null && c.travelerCount !== null && c.travelerCount !== c.adults + c.children) {
    issue('travelerCount','conflict','Please reconcile the party total with the stated adults and children.');
  } else if (changed.has('travelerCount') || changed.has('adults') || changed.has('children')) {
    c.issues=c.issues.filter(i=>i.field!=='travelerCount'||i.code!=='conflict');
  }

  // Explicit dates only. Month-only or a missing year is a window, not an exact quote date.
  const dates: string[] = [];
  let datePhrase = '';
  const isoMatches = [...positive.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)];
  if (isoMatches.length) { dates.push(...isoMatches.map(m => m[0])); datePhrase = isoMatches.map(m => m[0]).join(' to '); }
  else {
    const range = new RegExp(`\\b(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|to|through)\\s*(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`).exec(positive)
      ?? new RegExp(`\\b(\\d{1,2})\\s*(?:-|to|through)\\s*(\\d{1,2})\\s+(${MONTH})\\s+(\\d{4})\\b`).exec(positive);
    if (range) {
      const monthFirst = /[a-z]/.test(range[1]);
      const monthName = monthFirst ? range[1] : range[3];
      const month = MONTHS.findIndex(m => m.startsWith(monthName)) + 1;
      dates.push(dated(+range[4], month, +(monthFirst ? range[2] : range[1])), dated(+range[4], month, +(monthFirst ? range[3] : range[2])));
      datePhrase = range[0];
    } else {
      const patterns = [new RegExp(`\\b(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'g'),
        new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})\\s+(\\d{4})\\b`, 'g')];
      const values: {index:number,date:string,phrase:string}[] = [];
      patterns.forEach((pattern, index) => {
        for (const m of positive.matchAll(pattern)) {
          const month = MONTHS.findIndex(v => v.startsWith(index ? m[2] : m[1])) + 1;
          values.push({ index:m.index!, date:dated(+m[3],month,+(index ? m[1] : m[2])), phrase:m[0] });
        }
      });
      values.sort((a,b) => a.index-b.index);
      dates.push(...values.map(v=>v.date)); datePhrase = values.map(v=>v.phrase).join(' to ');
    }
  }
  if (dates.length) {
    const endOnly = dates.length === 1 && /\b(?:return(?:ing)?|check[ -]?out|end(?:ing)?|until)\b/.test(positive);
    set(endOnly ? 'endDate' : 'startDate', validDate(dates[0]) ? dates[0] : null, datePhrase);
    if (dates.length > 1) set('endDate', validDate(dates[1]) ? dates[1] : null, datePhrase);
    c.dateWindow = null;
    if (dates.some(d=>!validDate(d))) issue(endOnly ? 'endDate':'startDate','invalid','That calendar date is invalid; please confirm the exact dates.');
    if (dates.length > 2) issue('startDate','ambiguous','Several dates were supplied; please identify the trip’s departure and return.');
  } else if (/\b(?:today|tomorrow|tonight|day after tomorrow)\b/.test(positive)) {
    const now = options.now ?? new Date();
    if (Number.isFinite(now.getTime())) {
      const days = /day after tomorrow/.test(positive) ? 2 : /tomorrow/.test(positive) ? 1 : 0;
      set('startDate', isoDay(new Date(Date.parse(`${isoDay(now)}T00:00:00Z`) + days*DAY))); c.dateWindow = null;
    }
  } else {
    const weekday = new RegExp(`\\b(next|this|on)\\s+(${DAYS.join('|')})\\b`).exec(positive);
    if (weekday) {
      const now = options.now ?? new Date();
      const delta = (DAYS.indexOf(weekday[2])-now.getUTCDay()+7)%7;
      if (Number.isFinite(now.getTime())) set('startDate',isoDay(new Date(Date.parse(`${isoDay(now)}T00:00:00Z`)+(delta || (weekday[1]==='next' ? 7:0))*DAY)),weekday[0]);
      c.dateWindow = null;
    } else {
      const window = new RegExp(`\\b(?:${MONTH})(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?\\b|\\b(?:next|this) (?:week|month|weekend)\\b`).exec(positive);
      if (window) {
        c.dateWindow = window[0]; set('startDate',null,window[0]); set('endDate',null,window[0]);
      }
    }
  }
  if (/\b(?:dates? (?:are )?(?:unknown|undecided|flexible)|not sure (?:of |about )?(?:the )?dates|no dates yet)\b/.test(text)) {
    set('startDate',null); set('endDate',null); c.dateWindow = 'dates undecided';
  }
  const nights = [...positive.matchAll(new RegExp(`\\b(${COUNT})[ -]*nights?\\b`, 'g'))].at(-1);
  if (nights) {
    const value = number(nights[1]); set('nights', value > 0 && value <= 365 ? value : null,nights[0]);
    if (c.nights === null) issue('nights','invalid','Please specify a valid number of nights.');
  }
  if ((changed.has('startDate') || changed.has('nights')) && c.startDate && c.nights !== null && !changed.has('endDate')) {
    set('endDate',isoDay(new Date(Date.parse(`${c.startDate}T00:00:00Z`)+c.nights*DAY)));
  }
  if (changed.has('startDate') && !changed.has('endDate') && c.startDate && options.previous?.startDate && options.previous?.endDate && c.nights === null) {
    // A date correction preserves the previously explicit duration, not a default stay.
    const prior = Date.parse(options.previous.endDate)-Date.parse(options.previous.startDate);
    if (prior >= 0) set('endDate',isoDay(new Date(Date.parse(`${c.startDate}T00:00:00Z`)+prior)));
  }
  if (c.startDate && c.endDate && c.endDate < c.startDate) issue('endDate','conflict','The return/check-out date is before the start; please correct it.');
  else if (changed.has('startDate') || changed.has('endDate')) c.issues=c.issues.filter(i=>i.field!=='endDate'||i.code!=='conflict');

  if (c.startDate && c.endDate && c.endDate >= c.startDate && (changed.has('startDate') || changed.has('endDate'))) {
    const length=(Date.parse(c.endDate)-Date.parse(c.startDate))/DAY;
    if (changed.has('nights') && c.nights !== length) issue('nights','conflict','The stated number of nights does not match these dates.');
    else if (!changed.has('nights')) set('nights',length,datePhrase||raw);
  }

  const boards = [ ['room_only', /\b(?:room only|without meals|no meals)\b/], ['breakfast', /\b(?:breakfast included|bed and breakfast|breakfast only|b&b)\b/],
    ['half_board', /\bhalf[ -]board\b/], ['full_board', /\bfull[ -]board\b/], ['all_inclusive', /\ball[ -]inclusive\b/] ] as const;
  const boardHits = boards.flatMap(([value,regex])=>{const m=regex.exec(positive);return m?[{value,index:m.index,text:m[0]}]:[];}).sort((a,b)=>a.index-b.index);
  const board = boardHits.at(-1); if (board) set('board',board.value,board.text);
  const pace = /\b(?:relaxed|slow paced|easy pace|take it slow)\b/.test(positive) ? 'relaxed'
    : /\b(?:packed|fast paced|busy itinerary)\b/.test(positive) ? 'packed' : /\bbalanced pace\b/.test(positive) ? 'balanced' : null;
  if (pace) set('pace',pace);
  function listField(field: 'dietaryRequirements'|'accessibilityNeeds', rules: [string, RegExp][], clear: RegExp): void {
    if (clear.test(text)) { set(field,[]); return; }
    let values = [...c[field]];
    let touched=false;
    for (const [tag, regex] of rules) {
      const hit = regex.exec(positive);
      if (!hit) continue;
      const before = positive.slice(Math.max(0,hit.index-30),hit.index);
      const negative = /(?:not|no longer|don'?t need|do not need|without)\s*$/.test(before);
      values=values.filter(value=>value!==tag);
      if (!negative) values.push(tag);
      touched=true;
    }
    if (touched) set(field,values);
  }
  listField('dietaryRequirements', [['vegetarian',/\bvegetarian\b/],['vegan',/\bvegan\b/],['gluten-free',/\bgluten[ -]free\b/],['dairy-free',/\bdairy[ -]free\b/],['halal',/\bhalal\b/],['kosher',/\bkosher\b/],['nut-free',/\b(?:nut[ -]free|nut allergy|allergic to nuts)\b/]], /\b(?:no dietary restrictions|no dietary requirements|remove (?:all )?dietary restrictions)\b/);
  listField('accessibilityNeeds', [['wheelchair-accessible',/\b(?:wheelchair|wheelchair accessible)\b/],['step-free',/\bstep[ -]free\b/],['limited-walking',/\b(?:limited walking|avoid stairs|cannot walk far|can'?t walk far)\b/],['hearing-access',/\b(?:hearing loop|hearing accessible)\b/]], /\b(?:no accessibility needs|remove (?:all )?accessibility requirements)\b/);
  if (/\b(?:no|avoid|without) early (?:flights|departures)\b/.test(text)) set('noEarlyDepartures',true);
  if (/\bearly (?:flights|departures) (?:are )?(?:ok|okay|fine)\b/.test(text)) set('noEarlyDepartures',false);
  const before = /\b(?:no (?:flights|departures) before|depart (?:after|no earlier than))\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/.exec(text);
  if (before) {
    let hour=+before[1]; const minute=+(before[2]??0);
    if (before[3]) { if(hour<1||hour>12) hour=99; else hour=hour%12+(before[3]==='pm'?12:0); }
    set('departureNotBefore',hour<24&&minute<60?`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`:null,before[0]);
    if (c.departureNotBefore===null) issue('departureNotBefore','invalid','Please confirm the earliest acceptable departure time.');
  }
  if (/\b(?:not direct only|connections? (?:are )?(?:ok|okay|fine)|layovers? (?:are )?(?:ok|okay|fine))\b/.test(text)) set('directOnly',false);
  else if (/\b(?:direct only|nonstop|non-stop|no (?:stops|connections|layovers))\b/.test(positive)) set('directOnly',true);
  if (/\b(?:not luxury|no luxury|avoid luxury|standard instead)\b/.test(text)) set('luxury',false);
  else if (/\b(?:luxury|ultra luxury|five star|5-star)\b/.test(positive)) set('luxury',true);
  if (/\b(?:no budget limit|remove (?:the )?budget|budget is unknown)\b/.test(text)) set('budget',null);
  else if (options.parsedIntent?.budget && /\b(?:under|below|max|maximum|budget|up to|less than|no more than|around|about)\b/.test(positive)) {
    const explicitCurrency=/[$€£₺]|\b(?:usd|eur|gbp|try|aed|chf|dollars?|euros?|pounds?|lira|dirhams?|francs?)\b/.test(positive);
    set('budget',{...options.parsedIntent.budget,currency:explicitCurrency?options.parsedIntent.budget.currency:null});
  }
  if (/\b(?:first class|business class|premium economy|economy|coach class)\b/.test(positive) && options.parsedIntent?.cabinClass) set('cabinClass',options.parsedIntent.cabinClass);
  if (options.parsedIntent?.origin) set('origin',options.parsedIntent.origin);
  if (options.parsedIntent?.destination && options.parsedIntent.destination !== 'near your hotel') set('destination',options.parsedIntent.destination);
  const products: TravelProduct[] = [...(options.parsedIntent?.categories??[])];
  if (/\b(?:restaurant|restaurants|dinner|lunch|dining|seafood|cuisine)\b/.test(positive)) products.push('dining');
  if (/\b(?:concert|match|festival|event|artist|fixture)\b/.test(positive)) products.push('event');
  if (/\b(?:package|package holiday|all-inclusive holiday)\b/.test(positive)) products.push('package');
  if (products.length) set('requestedProducts', [...new Set(/\bonly\b/.test(positive) ? products : [...c.requestedProducts,...products])]);
  const edit = /\b(?:change|replace|swap|edit) (?:only |just )?(?:the )?(dinner|lunch|restaurant|hotel|flight|activity)\b/.exec(positive);
  if (edit) c.editScope={component:/dinner|lunch|restaurant/.test(edit[1])?'dining':edit[1] as 'hotel'|'flight'|'activity',reference:edit[0]};
  return c;
}

export interface TravelClarification {
  field: TravelConstraintField | 'categories'; question: string; reason: 'discovery'|'quote'|'conflict';
}
export interface ClarificationOptions {
  purpose?: 'discovery'|'quote';
  /** Supplier-specific required fields; defaults do not assert that every supplier needs them. */
  requiredFields?: readonly TravelConstraintField[];
  maxQuestions?: number;
}
const QUESTIONS: Partial<Record<TravelConstraintField,string>> = {
  origin:'Which city or airport are you departing from?', destination:'Where would you like to travel?',
  startDate:'What is your exact departure or check-in date, including the year?',
  endDate:'What is your return or check-out date?', travelerCount:'How many travelers are going?',
  adults:'How many adults are traveling?', children:'How many children are traveling, if any?',
  childAges:'What is the age of each child?', rooms:'How many rooms do you need?', board:'Which meal plan would you like?',
};
/** Return only the next blocking question by default; ordinary discovery does not require a quote intake. */
export function getTravelClarifications(intent: TripIntent, options: ClarificationOptions = {}): TravelClarification[] {
  const c=intent.constraints;
  const limit=Math.max(0,Math.min(options.maxQuestions??1,5));
  const result: TravelClarification[]=[];
  const add=(value:TravelClarification)=>{if(!result.some(v=>v.field===value.field))result.push(value);};
  for (const missing of intent.missing) {
    if (missing==='categories') add({field:'categories',question:'What would you like help finding or planning?',reason:'discovery'});
    else if (missing==='destination'||missing==='origin') add({field:missing,question:QUESTIONS[missing]!,reason:'discovery'});
  }
  if (c) for(const issue of c.issues) add({field:issue.field,question:issue.message,reason:'conflict'});
  if(options.purpose==='quote') {
    const defaults:TravelConstraintField[]=['startDate','travelerCount'];
    if(intent.categories.some(v=>['hotel','yacht','cruise','car_rental'].includes(v)))defaults.push('endDate');
    const fields=[...(options.requiredFields??defaults)];
    if(c?.children && c.children>0)fields.push('childAges');
    for(const field of fields) {
      const value=c?.[field];
      if(value===null||value===undefined||(field==='childAges'&&(!Array.isArray(value)||value.length!==c?.children))) {
        add({field,question:QUESTIONS[field]??`Please confirm ${field}.`,reason:'quote'});
      }
    }
  }
  return result.slice(0,limit);
}
