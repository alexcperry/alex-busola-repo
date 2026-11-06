/** A bounded feasibility check, not a route engine or an availability assertion. */
export interface FeasibilityEvidence {
  source: string;
  observedAt: string;
}
export interface TravelPlanItem {
  id: string;
  title: string;
  /** ISO timestamps with an explicit UTC offset. Local times without a zone stay unknown. */
  startDatetime?: string | null;
  endDatetime?: string | null;
  locationId?: string | null;
  /** Only when opening evidence applies to this exact local date and place. */
  openingWindows?: { startDatetime: string; endDatetime: string; evidence: FeasibilityEvidence }[];
  openingState?: 'unknown'|'open'|'closed';
  openingEvidence?: FeasibilityEvidence;
}
export interface TravelLegEvidence {
  fromItemId: string;
  toItemId: string;
  /** Observed or explicitly supplied route duration; never a speed/distance guess. */
  durationMinutes: number;
  bufferMinutes?: number;
  evidence: FeasibilityEvidence;
}
export interface FeasibilityIssue {
  code: 'missing_time'|'invalid_time'|'overlap'|'unknown_location'|'unknown_transfer'
    |'invalid_transfer'|'transfer_conflict'|'unknown_hours'|'closed'|'outside_hours';
  severity: 'conflict'|'unknown';
  itemIds: string[];
  message: string;
  evidence?: FeasibilityEvidence;
}
export interface TravelFeasibility {
  /** Feasible means only that the supplied schedule evidence passes these checks. */
  status: 'conflict'|'incomplete'|'feasible';
  issues: FeasibilityIssue[];
  checkedItems: number;
  availabilityChecked: false;
}
function timestamp(value: string | null | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time=Date.parse(value);
  // Date.parse otherwise silently normalizes February 30.
  const day=value.slice(0,10), calendar=Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time)&&Number.isFinite(calendar)&&new Date(calendar).toISOString().slice(0,10)===day?time:null;
}
function evidenceKnown(e: FeasibilityEvidence | undefined): e is FeasibilityEvidence {
  return Boolean(e?.source.trim() && e?.observedAt && Number.isFinite(Date.parse(e.observedAt)));
}

/** Preserves input order/state; compares only known absolute times and qualified evidence. */
export function assessTravelFeasibility(items: readonly TravelPlanItem[], legs: readonly TravelLegEvidence[]=[]): TravelFeasibility {
  const issues:FeasibilityIssue[]=[];
  const issue=(code:FeasibilityIssue['code'],severity:FeasibilityIssue['severity'],itemIds:string[],message:string,evidence?:FeasibilityEvidence)=>
    issues.push({code,severity,itemIds,message,...(evidence?{evidence}:{})});
  const scheduled:{item:TravelPlanItem,start:number,end:number}[]=[];
  for(const item of items) {
    const start=timestamp(item.startDatetime), end=timestamp(item.endDatetime);
    if(start===null||end===null) {
      issue('missing_time','unknown',[item.id],`${item.title}: exact start/end time and time zone are needed to check timing.`);
      continue;
    }
    if(end<start) {issue('invalid_time','conflict',[item.id],`${item.title}: end time is before start time.`);continue;}
    scheduled.push({item,start,end});
    if(item.openingState==='closed'&&evidenceKnown(item.openingEvidence)) {
      issue('closed','conflict',[item.id],`${item.title}: the supplied source reports it closed.`,item.openingEvidence);
    } else if(item.openingWindows?.length) {
      const windows=item.openingWindows.filter(w=>evidenceKnown(w.evidence)&&timestamp(w.startDatetime)!==null&&timestamp(w.endDatetime)!==null&&timestamp(w.endDatetime)!>=timestamp(w.startDatetime)!);
      const sameDate=windows.filter(w=>w.startDatetime.slice(0,10)===item.startDatetime!.slice(0,10));
      if(!sameDate.length) issue('unknown_hours','unknown',[item.id],`${item.title}: no opening evidence for the requested date.`);
      else if(!sameDate.some(w=>start>=timestamp(w.startDatetime)!&&end<=timestamp(w.endDatetime)!)) {
        issue('outside_hours','conflict',[item.id],`${item.title}: the planned visit is outside the sourced opening window.`,sameDate[0].evidence);
      }
    } else if(!(item.openingState==='open'&&evidenceKnown(item.openingEvidence))) {
      issue('unknown_hours','unknown',[item.id],`${item.title}: opening/operating hours are not verified.`);
    }
  }
  scheduled.sort((a,b)=>a.start-b.start||a.end-b.end||a.item.id.localeCompare(b.item.id));
  for(let i=1;i<scheduled.length;i++) {
    const previous=scheduled[i-1], current=scheduled[i];
    if(current.start<previous.end) {
      issue('overlap','conflict',[previous.item.id,current.item.id],`${previous.item.title} overlaps ${current.item.title}.`);
      continue;
    }
    if(!previous.item.locationId||!current.item.locationId) {
      issue('unknown_location','unknown',[previous.item.id,current.item.id],'A location is missing; transfer feasibility cannot be confirmed.');
      continue;
    }
    if(previous.item.locationId===current.item.locationId) continue;
    const candidates=legs.filter(leg=>leg.fromItemId===previous.item.id&&leg.toItemId===current.item.id);
    const known=candidates.filter(leg=>evidenceKnown(leg.evidence)&&Number.isFinite(leg.durationMinutes)&&leg.durationMinutes>=0&&Number.isFinite(leg.bufferMinutes??0)&&(leg.bufferMinutes??0)>=0);
    if(!known.length) {
      issue(candidates.length?'invalid_transfer':'unknown_transfer','unknown',[previous.item.id,current.item.id],'No valid sourced travel duration connects these locations; do not assume a generic transfer buffer.');
      continue;
    }
    // Conflicting duration sources do not silently become an optimistic route.
    if(new Set(known.map(leg=>leg.durationMinutes+(leg.bufferMinutes??0))).size>1) {
      issue('unknown_transfer','unknown',[previous.item.id,current.item.id],'Travel duration sources disagree; select a relevant route and source before confirming this connection.');
      continue;
    }
    const leg=known[0];
    if(current.start-previous.end<(leg.durationMinutes+(leg.bufferMinutes??0))*60000) {
      issue('transfer_conflict','conflict',[previous.item.id,current.item.id],`The sourced travel time${leg.bufferMinutes?' and stated buffer':''} does not fit between these items.`,leg.evidence);
    }
  }
  return {status:issues.some(i=>i.severity==='conflict')?'conflict':issues.length||items.length===0?'incomplete':'feasible',issues,checkedItems:items.length,availabilityChecked:false};
}
