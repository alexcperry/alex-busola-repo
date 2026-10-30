/**
 * Busola Demo Sandbox - trip workspace and Trip Planning Agent (spec 4.2, 5.3).
 *
 * Builds and maintains a `TripWorkspace`: components, the status lifecycle, a
 * day by day itinerary, conflict detection and a budget summary.
 *
 * HARD RULE, enforced structurally in this file
 * ---------------------------------------------
 * `TripComponent.confirmationReference` is written in exactly one place, by
 * `applySupplierConfirmation`, from a reference the caller supplies. There is no
 * code path that invents, derives or formats a confirmation reference, and
 * `setComponentStatus` refuses to move a component to `confirmed` without one.
 * A handoff is not a confirmation (spec 14.5).
 *
 * Functions return new workspace objects rather than mutating the input, so the
 * store in `@/lib/store` stays the only holder of mutable trip state.
 */

import type { Category, InventoryResult, ItineraryDay, TripComponent, TripWorkspace } from '@/lib/contract';
import { hasTotalPrice } from './price-display';

export class TripWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TripWorkspaceError';
  }
}

export type ComponentStatus = TripComponent['status'];

/** Minutes below which a same airport connection is treated as impossible. */
export const MIN_CONNECTION_MINUTES = 45;

/** A transfer starting inside this window before a departure is a feeder. */
export const FEEDER_WINDOW_HOURS = 12;

/** Categories that occupy nights rather than a slot in the day. */
const LODGING_CATEGORIES: readonly Category[] = ['hotel', 'cruise', 'yacht'];
/** Categories that put the traveler in the air. */
const AIR_CATEGORIES: readonly Category[] = ['flight', 'private_jet', 'helicopter'];
/** Categories that move the traveler on the ground. */
const GROUND_CATEGORIES: readonly Category[] = ['transfer', 'car_rental', 'ground_transport'];

function isLodging(category: Category): boolean {
  return LODGING_CATEGORIES.includes(category);
}
function isAir(category: Category): boolean {
  return AIR_CATEGORIES.includes(category);
}
function isGround(category: Category): boolean {
  return GROUND_CATEGORIES.includes(category);
}

/* ------------------------------------------------------------------------- */
/* Identifiers and time helpers                                             */
/* ------------------------------------------------------------------------- */

/**
 * Deterministic, counter based identifiers. No Math.random anywhere in this
 * sandbox, so the same sequence of calls always produces the same ids.
 * `resetWorkspaceIds` is called by the store's `reset()`.
 */
let tripSequence = 0;
let componentSequence = 0;

export function resetWorkspaceIds(): void {
  tripSequence = 0;
  componentSequence = 0;
}

function nextTripId(): string {
  tripSequence += 1;
  return `trip_${String(tripSequence).padStart(4, '0')}`;
}

function nextComponentId(): string {
  componentSequence += 1;
  return `cmp_${String(componentSequence).padStart(4, '0')}`;
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}/;

/** Calendar day of an ISO datetime, taken from the string so no zone shift. */
export function datePart(iso: string): string {
  const match = DATE_KEY.exec(iso);
  if (match) return match[0];
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

/** Wall clock HH:MM of an ISO datetime, taken from the string. */
export function timePart(iso: string): string {
  if (iso.length >= 16 && iso.charAt(10) === 'T') return iso.slice(11, 16);
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return new Date(ms).toISOString().slice(11, 16);
}

function parseMs(iso: string): number {
  return Date.parse(iso);
}

function addDays(dateKey: string, days: number): string {
  const ms = Date.parse(`${dateKey}T00:00:00.000Z`);
  if (Number.isNaN(ms)) return dateKey;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

function enumerateDates(startDate: string, endDate: string): string[] {
  const start = datePart(startDate);
  const end = datePart(endDate);
  if (!start) return [];
  if (!end || end < start) return [start];
  const dates: string[] = [];
  let cursor = start;
  // Guard against a malformed range producing an unbounded loop.
  for (let guard = 0; guard < 400 && cursor <= end; guard += 1) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return dates;
}

function minutesBetween(fromIso: string, toIso: string): number {
  return (parseMs(toIso) - parseMs(fromIso)) / 60_000;
}

function cloneComponent(component: TripComponent): TripComponent {
  return {
    ...component,
    resultRef: { ...component.resultRef, imageUrls: [...component.resultRef.imageUrls], ...(component.resultRef.priceEvidence ? { priceEvidence: { ...component.resultRef.priceEvidence } } : {}) },
  };
}

function cloneTrip(trip: TripWorkspace): TripWorkspace {
  return {
    ...trip,
    budget: trip.budget ? { ...trip.budget } : null,
    components: trip.components.map(cloneComponent),
    shortlist: [...trip.shortlist],
    itinerary: trip.itinerary.map((day) => ({
      date: day.date,
      entries: day.entries.map((entry) => ({ ...entry })),
      conflicts: [...day.conflicts],
    })),
    bookingEvents: trip.bookingEvents.map((event) => ({ ...event, ...(event.priceEvidence ? { priceEvidence: { ...event.priceEvidence } } : {}) })),
    monitors: trip.monitors.map((monitor) => ({
      ...monitor,
      condition: { ...monitor.condition },
      alerts: monitor.alerts.map((alert) => ({ ...alert })),
    })),
  };
}

/* ------------------------------------------------------------------------- */
/* Create and update                                                        */
/* ------------------------------------------------------------------------- */

export interface CreateTripInput {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  /** Zero is an unspecified party size in a draft, not a supplier-confirmed count. */
  travelers: number;
  budget?: { amount: number; currency: string } | null;
  /** Supply only to keep a seed deterministic. Otherwise an id is generated. */
  tripId?: string;
}

export function createTrip(input: CreateTripInput, now?: string): TripWorkspace {
  if (!input.title.trim()) throw new TripWorkspaceError('A trip needs a title.');
  if (!Number.isSafeInteger(input.travelers) || input.travelers < 0 || input.travelers > 10000) throw new TripWorkspaceError('Traveler count must be a whole number from 0 to 10000; zero means not specified.');
  const start = datePart(input.startDate);
  const end = datePart(input.endDate);
  if (start && end && end < start) {
    throw new TripWorkspaceError('The trip end date must not fall before the start date.');
  }
  const timestamp = nowIso(now);
  const trip: TripWorkspace = {
    tripId: input.tripId ?? nextTripId(),
    title: input.title.trim(),
    destination: input.destination.trim(),
    startDate: input.startDate,
    endDate: input.endDate,
    travelers: input.travelers,
    budget: input.budget ? { ...input.budget } : null,
    components: [],
    shortlist: [],
    itinerary: [],
    bookingEvents: [],
    monitors: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  return recomputeTrip(trip, timestamp);
}

export type TripPatch = Partial<
  Pick<TripWorkspace, 'title' | 'destination' | 'startDate' | 'endDate' | 'travelers' | 'budget'>
>;

export function updateTrip(trip: TripWorkspace, patch: TripPatch, now?: string): TripWorkspace {
  const next = cloneTrip(trip);
  if (patch.title !== undefined) {
    if (!patch.title.trim()) throw new TripWorkspaceError('A trip needs a title.');
    next.title = patch.title.trim();
  }
  if (patch.destination !== undefined) next.destination = patch.destination.trim();
  if (patch.startDate !== undefined) next.startDate = patch.startDate;
  if (patch.endDate !== undefined) next.endDate = patch.endDate;
  if (patch.travelers !== undefined) {
    if (!Number.isSafeInteger(patch.travelers) || patch.travelers < 0 || patch.travelers > 10000) throw new TripWorkspaceError('Traveler count must be a whole number from 0 to 10000; zero means not specified.');
    next.travelers = patch.travelers;
  }
  if (patch.budget !== undefined) next.budget = patch.budget ? { ...patch.budget } : null;

  const start = datePart(next.startDate);
  const end = datePart(next.endDate);
  if (start && end && end < start) {
    throw new TripWorkspaceError('The trip end date must not fall before the start date.');
  }
  return recomputeTrip(next, nowIso(now));
}

/* ------------------------------------------------------------------------- */
/* Components                                                               */
/* ------------------------------------------------------------------------- */

export interface AddComponentInput {
  result: InventoryResult;
  status?: ComponentStatus;
  /** Supply only to keep a seed deterministic. */
  componentId?: string;
  titleOverride?: string;
}

/** Builds a component from a normalized inventory result. Never confirmed. */
export function componentFromResult(input: AddComponentInput): TripComponent {
  const status = input.status ?? 'suggested';
  if (status === 'confirmed') {
    throw new TripWorkspaceError(
      'A component cannot be added as confirmed. A confirmation is only applied from a supplier confirmation.',
    );
  }
  const result = input.result;
  return {
    componentId: input.componentId ?? nextComponentId(),
    category: result.category,
    title: (input.titleOverride ?? result.title).trim(),
    supplierName: result.supplierName,
    startDatetime: result.startDatetime,
    endDatetime: result.endDatetime,
    priceAmount: result.priceAmount,
    currency: result.currency,
    status,
    // Always null at creation. Only applySupplierConfirmation may set this.
    confirmationReference: null,
    resultRef: { ...result, imageUrls: [...result.imageUrls], ...(result.priceEvidence ? { priceEvidence: { ...result.priceEvidence } } : {}) },
  };
}

export function addComponent(
  trip: TripWorkspace,
  input: AddComponentInput,
  now?: string,
): { trip: TripWorkspace; component: TripComponent } {
  const component = componentFromResult(input);
  const next = cloneTrip(trip);
  if (next.components.some((existing) => existing.componentId === component.componentId)) {
    throw new TripWorkspaceError(`Component ${component.componentId} is already on this trip.`);
  }
  next.components.push(component);
  if (component.status === 'shortlisted' && !next.shortlist.includes(component.componentId)) {
    next.shortlist.push(component.componentId);
  }
  return { trip: recomputeTrip(next, nowIso(now)), component: cloneComponent(component) };
}

export function removeComponent(trip: TripWorkspace, componentId: string, now?: string): TripWorkspace {
  const next = cloneTrip(trip);
  const index = next.components.findIndex((component) => component.componentId === componentId);
  if (index < 0) throw new TripWorkspaceError(`Component ${componentId} is not on this trip.`);
  const component = next.components[index];
  if (component.status === 'confirmed') {
    throw new TripWorkspaceError(
      'A confirmed component cannot be removed from the workspace. Cancel it with the supplier first.',
    );
  }
  next.components.splice(index, 1);
  next.shortlist = next.shortlist.filter((id) => id !== componentId);
  // The contract links a monitor to a component only by `targetLabel`, so a
  // matching monitor is deactivated rather than deleted. Its history stays
  // readable and no unrelated monitor is destroyed by a label collision.
  next.monitors = next.monitors.map((monitor) =>
    monitor.targetLabel === component.title ? { ...monitor, active: false } : monitor,
  );
  return recomputeTrip(next, nowIso(now));
}

export function findComponent(trip: TripWorkspace, componentId: string): TripComponent | null {
  const found = trip.components.find((component) => component.componentId === componentId);
  return found ? cloneComponent(found) : null;
}

/** Allowed status moves. `confirmed` is terminal and needs a supplier reference. */
export const STATUS_TRANSITIONS: Record<ComponentStatus, readonly ComponentStatus[]> = {
  suggested: ['shortlisted', 'selected'],
  shortlisted: ['suggested', 'selected'],
  selected: ['shortlisted', 'handed_off'],
  handed_off: ['selected', 'confirmed'],
  confirmed: [],
};

export function canTransition(from: ComponentStatus, to: ComponentStatus): boolean {
  return STATUS_TRANSITIONS[from].includes(to);
}

/**
 * Moves a component through the lifecycle. A move to `confirmed` is refused
 * here: use `applySupplierConfirmation`, which requires a supplier reference.
 */
export function setComponentStatus(
  trip: TripWorkspace,
  componentId: string,
  status: ComponentStatus,
  now?: string,
): TripWorkspace {
  if (status === 'confirmed') {
    throw new TripWorkspaceError(
      'A component is only marked confirmed by applySupplierConfirmation, with a reference supplied by the supplier.',
    );
  }
  const next = cloneTrip(trip);
  const component = next.components.find((candidate) => candidate.componentId === componentId);
  if (!component) throw new TripWorkspaceError(`Component ${componentId} is not on this trip.`);
  if (component.status === status) return recomputeTrip(next, nowIso(now));
  if (!canTransition(component.status, status)) {
    throw new TripWorkspaceError(
      `A component cannot move from ${component.status} to ${status}. Allowed moves: ${
        STATUS_TRANSITIONS[component.status].join(', ') || 'none'
      }.`,
    );
  }
  component.status = status;
  if (status === 'shortlisted') {
    if (!next.shortlist.includes(componentId)) next.shortlist.push(componentId);
  } else {
    next.shortlist = next.shortlist.filter((id) => id !== componentId);
  }
  return recomputeTrip(next, nowIso(now));
}

/** A confirmation that actually arrived from a supplier. Never synthesized. */
export interface SupplierConfirmation {
  /** The reference string the supplier returned. Required and non empty. */
  reference: string;
  supplierName: string;
  receivedAt: string;
}

/**
 * The ONLY writer of `confirmationReference`. The reference must be supplied by
 * the caller from a real supplier response. Nothing here generates one, and an
 * empty reference is rejected so a blank value cannot pass as a confirmation.
 */
export function applySupplierConfirmation(
  trip: TripWorkspace,
  componentId: string,
  confirmation: SupplierConfirmation,
  now?: string,
): TripWorkspace {
  const reference = confirmation.reference.trim();
  if (!reference) {
    throw new TripWorkspaceError(
      'A supplier confirmation reference is required. The platform must not mark a component confirmed without one.',
    );
  }
  if (!confirmation.supplierName.trim()) {
    throw new TripWorkspaceError('A supplier confirmation must name the supplier that issued it.');
  }
  const next = cloneTrip(trip);
  const component = next.components.find((candidate) => candidate.componentId === componentId);
  if (!component) throw new TripWorkspaceError(`Component ${componentId} is not on this trip.`);
  if (component.status !== 'handed_off' && component.status !== 'confirmed') {
    throw new TripWorkspaceError(
      `Component ${componentId} is ${component.status}. A confirmation only follows a recorded handoff.`,
    );
  }
  component.confirmationReference = reference;
  component.status = 'confirmed';
  next.shortlist = next.shortlist.filter((id) => id !== componentId);
  return recomputeTrip(next, nowIso(now));
}

/* ------------------------------------------------------------------------- */
/* Conflicts                                                                */
/* ------------------------------------------------------------------------- */

export interface ItineraryConflict {
  /** Calendar day the conflict is shown on. */
  date: string;
  componentIds: string[];
  kind:
    | 'invalid_window'
    | 'overlap'
    | 'lodging_overlap'
    | 'feeder_too_late'
    | 'booked_while_in_the_air'
    | 'impossible_connection';
  message: string;
}

/**
 * Timing conflicts and physically impossible connections across the components
 * that are actually part of the plan. Suggestions are ignored, because a
 * suggestion the traveler has not taken is not a clash.
 */
export function detectConflicts(components: readonly TripComponent[]): ItineraryConflict[] {
  const planned = components.filter((component) => component.status !== 'suggested');
  const conflicts: ItineraryConflict[] = [];

  for (const component of planned) {
    const start = parseMs(component.startDatetime);
    const end = parseMs(component.endDatetime);
    if (Number.isNaN(start) || Number.isNaN(end)) {
      conflicts.push({
        date: datePart(component.startDatetime),
        componentIds: [component.componentId],
        kind: 'invalid_window',
        message: `${component.title} has a time that could not be read, so its place in the day is unknown.`,
      });
      continue;
    }
    if (end < start) {
      conflicts.push({
        date: datePart(component.startDatetime),
        componentIds: [component.componentId],
        kind: 'invalid_window',
        message: `${component.title} is recorded as ending before it starts.`,
      });
    }
  }

  const usable = planned.filter(
    (component) => !Number.isNaN(parseMs(component.startDatetime)) && !Number.isNaN(parseMs(component.endDatetime)),
  );
  const sorted = [...usable].sort((a, b) => parseMs(a.startDatetime) - parseMs(b.startDatetime));

  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const first = sorted[i];
      const second = sorted[j];
      const firstStart = parseMs(first.startDatetime);
      const firstEnd = parseMs(first.endDatetime);
      const secondStart = parseMs(second.startDatetime);
      const secondEnd = parseMs(second.endDatetime);
      const overlaps = firstStart < secondEnd && secondStart < firstEnd;

      if (overlaps) {
        if (isLodging(first.category) && isLodging(second.category)) {
          conflicts.push({
            date: datePart(second.startDatetime),
            componentIds: [first.componentId, second.componentId],
            kind: 'lodging_overlap',
            message: `${first.title} and ${second.title} both cover the same nights, so one of them is being paid for twice.`,
          });
        } else if (!isLodging(first.category) && !isLodging(second.category)) {
          // A booking inside a flight window is the sharper statement, so it
          // takes precedence over the generic overlap message.
          const airFirst = isAir(first.category) && !isAir(second.category);
          const airSecond = isAir(second.category) && !isAir(first.category);
          if (airFirst || airSecond) {
            const flight = airFirst ? first : second;
            const other = airFirst ? second : first;
            conflicts.push({
              date: datePart(other.startDatetime),
              componentIds: [other.componentId, flight.componentId],
              kind: 'booked_while_in_the_air',
              message: `${other.title} is booked while the traveler is in the air on ${flight.title}, which cannot be attended.`,
            });
          } else {
            conflicts.push({
              date: datePart(second.startDatetime),
              componentIds: [first.componentId, second.componentId],
              kind: 'overlap',
              message: `${first.title} overlaps ${second.title}, so the two cannot both happen as planned.`,
            });
          }
        }
      }

      // A ground transfer that feeds a departure must land before it departs.
      if (isGround(first.category) && isAir(second.category)) {
        const leadMinutes = minutesBetween(first.startDatetime, second.startDatetime);
        if (leadMinutes > 0 && leadMinutes <= FEEDER_WINDOW_HOURS * 60 && firstEnd > secondStart) {
          conflicts.push({
            date: datePart(first.startDatetime),
            componentIds: [first.componentId, second.componentId],
            kind: 'feeder_too_late',
            message: `${first.title} arrives after ${second.title} departs, so the traveler would miss the departure.`,
          });
        }
      }
    }
  }

  // Impossible connections between consecutive air segments.
  const airLegs = sorted.filter((component) => isAir(component.category));
  for (let i = 0; i < airLegs.length - 1; i += 1) {
    const inbound = airLegs[i];
    const outbound = airLegs[i + 1];
    const gap = minutesBetween(inbound.endDatetime, outbound.startDatetime);
    if (gap < 0) continue; // Already reported as an overlap above.
    if (gap < MIN_CONNECTION_MINUTES) {
      conflicts.push({
        date: datePart(outbound.startDatetime),
        componentIds: [inbound.componentId, outbound.componentId],
        kind: 'impossible_connection',
        message: `The connection from ${inbound.title} to ${outbound.title} leaves ${Math.round(
          gap,
        )} minutes, which is below the ${MIN_CONNECTION_MINUTES} minute minimum and is not achievable.`,
      });
    }
  }

  return dedupeConflicts(conflicts);
}

function dedupeConflicts(conflicts: readonly ItineraryConflict[]): ItineraryConflict[] {
  const seen = new Set<string>();
  const out: ItineraryConflict[] = [];
  for (const conflict of conflicts) {
    const key = `${conflict.kind}|${[...conflict.componentIds].sort().join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(conflict);
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Itinerary                                                                */
/* ------------------------------------------------------------------------- */

const STATUS_DETAIL: Record<ComponentStatus, string> = {
  suggested: 'Suggested, not yet shortlisted',
  shortlisted: 'On the shortlist',
  selected: 'Selected for booking',
  handed_off: 'Handed off to the supplier, not confirmed',
  confirmed: 'Confirmed by the supplier',
};

/** Day by day itinerary with conflicts attached to the day they occur on. */
export function buildItinerary(trip: TripWorkspace): ItineraryDay[] {
  const planned = trip.components.filter((component) => component.status !== 'suggested');
  const conflicts = detectConflicts(trip.components);

  const dateKeys = new Set<string>(enumerateDates(trip.startDate, trip.endDate));
  for (const component of planned) {
    const start = datePart(component.startDatetime);
    const end = datePart(component.endDatetime);
    if (start) dateKeys.add(start);
    if (end) dateKeys.add(end);
  }
  for (const conflict of conflicts) {
    if (conflict.date) dateKeys.add(conflict.date);
  }

  const days: ItineraryDay[] = [...dateKeys]
    .filter((date) => date !== '')
    .sort((a, b) => a.localeCompare(b))
    .map((date) => ({ date, entries: [], conflicts: [] }));

  const dayByDate = new Map(days.map((day) => [day.date, day]));

  for (const component of planned) {
    const startDate = datePart(component.startDatetime);
    const endDate = datePart(component.endDatetime);
    const startDay = dayByDate.get(startDate);
    if (startDay) {
      startDay.entries.push({
        time: timePart(component.startDatetime),
        title: isLodging(component.category) ? `Check in: ${component.title}` : component.title,
        category: component.category,
        detail: `${component.supplierName}. ${STATUS_DETAIL[component.status]}.`,
      });
    }
    if (endDate && endDate !== startDate) {
      const endDay = dayByDate.get(endDate);
      if (endDay) {
        endDay.entries.push({
          time: timePart(component.endDatetime),
          title: isLodging(component.category) ? `Check out: ${component.title}` : `${component.title} ends`,
          category: component.category,
          detail: `${component.supplierName}. ${STATUS_DETAIL[component.status]}.`,
        });
      }
    }
  }

  for (const conflict of conflicts) {
    const day = dayByDate.get(conflict.date) ?? days[0];
    if (day && !day.conflicts.includes(conflict.message)) day.conflicts.push(conflict.message);
  }

  for (const day of days) {
    day.entries.sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
    if (day.entries.length === 0) {
      day.entries.push({
        time: '',
        title: 'Nothing planned yet',
        category: 'note',
        detail: 'No selected or shortlisted component falls on this day.',
      });
    }
  }

  return days;
}

/** Rebuilds the itinerary and stamps `updatedAt`. Called by every mutator here. */
export function recomputeTrip(trip: TripWorkspace, now?: string): TripWorkspace {
  const next = cloneTrip(trip);
  next.itinerary = buildItinerary(next);
  next.updatedAt = nowIso(now);
  return next;
}

export function tripConflicts(trip: TripWorkspace): ItineraryConflict[] {
  return detectConflicts(trip.components);
}

/* ------------------------------------------------------------------------- */
/* Budget                                                                   */
/* ------------------------------------------------------------------------- */

export interface BudgetSummary {
  /** Currency the totals are stated in. Values in other currencies are excluded. */
  currency: string;
  byCategory: Partial<Record<Category, number>>;
  /** Quoted subtotal only when complete is false. */
  total: number;
  complete: boolean;
  unpricedComponentIds: string[];
  budgetAmount: number | null;
  remaining: number | null;
  overBudget: boolean;
  /** Components left out of the total because their currency differs. */
  excludedComponentIds: string[];
  /** Other currencies present on the trip, so the UI can say so plainly. */
  otherCurrencies: string[];
  /** Statuses counted. Suggestions are excluded from the committed total. */
  countedStatuses: ComponentStatus[];
}

const COUNTED_STATUSES: readonly ComponentStatus[] = ['shortlisted', 'selected', 'handed_off', 'confirmed'];

/**
 * Totals the plan by category. Two currencies are never added together: the
 * trip currency wins and anything else is reported as excluded.
 */
export function budgetSummary(trip: TripWorkspace): BudgetSummary {
  const counted = trip.components.filter((component) => COUNTED_STATUSES.includes(component.status));
  const currency = trip.budget?.currency ?? dominantCurrency(counted);

  const byCategory: Partial<Record<Category, number>> = {};
  const excludedComponentIds: string[] = [];
  const otherCurrencies = new Set<string>();
  let total = 0;
  const unpricedComponentIds: string[] = [];

  for (const component of counted) {
    if (!hasTotalPrice({ ...component.resultRef, priceAmount: component.priceAmount, currency: component.currency })) {
      unpricedComponentIds.push(component.componentId);
      continue;
    }
    if (currency !== '' && component.currency !== currency) {
      excludedComponentIds.push(component.componentId);
      otherCurrencies.add(component.currency);
      continue;
    }
    const amount = component.priceAmount;
    byCategory[component.category] = round2((byCategory[component.category] ?? 0) + amount);
    total += amount;
  }

  total = round2(total);
  const budgetAmount = trip.budget?.amount ?? null;
  const complete = unpricedComponentIds.length === 0 && excludedComponentIds.length === 0;
  const remaining = budgetAmount === null || !complete ? null : round2(budgetAmount - total);

  return {
    currency,
    byCategory,
    total,
    complete,
    unpricedComponentIds,
    budgetAmount,
    remaining,
    overBudget: remaining !== null && remaining < 0,
    excludedComponentIds,
    otherCurrencies: [...otherCurrencies],
    countedStatuses: [...COUNTED_STATUSES],
  };
}

function dominantCurrency(components: readonly TripComponent[]): string {
  const counts = new Map<string, number>();
  for (const component of components) {
    counts.set(component.currency, (counts.get(component.currency) ?? 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [currency, count] of counts) {
    if (count > bestCount || (count === bestCount && currency.localeCompare(best) < 0)) {
      best = currency;
      bestCount = count;
    }
  }
  return best;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Short, traveler facing summary of the plan. No confirmation is implied. */
export function describeTrip(trip: TripWorkspace): string[] {
  const budget = budgetSummary(trip);
  const confirmed = trip.components.filter((component) => component.status === 'confirmed').length;
  const handedOff = trip.components.filter((component) => component.status === 'handed_off').length;
  const conflictCount = trip.itinerary.reduce((sum, day) => sum + day.conflicts.length, 0);
  return [
    `${trip.title}: ${trip.destination}, ${datePart(trip.startDate)} to ${datePart(trip.endDate)}, ${trip.travelers > 0 ? `${trip.travelers} traveler or travelers` : 'traveler count not specified'}.`,
    `Components: ${trip.components.length}. Shortlisted: ${trip.shortlist.length}. Handed off: ${handedOff}. Confirmed by a supplier: ${confirmed}.`,
    budget.currency
      ? `${budget.complete ? 'Planned spend' : 'Quoted subtotal only; complete trip price unavailable'}: ${budget.total} ${budget.currency}${
          budget.budgetAmount === null ? '' : ` against a budget of ${budget.budgetAmount} ${budget.currency}`
        }.`
      : 'Planned spend: nothing counted yet.',
    conflictCount === 0 ? 'No timing conflicts detected.' : `Timing conflicts detected: ${conflictCount}.`,
  ];
}
