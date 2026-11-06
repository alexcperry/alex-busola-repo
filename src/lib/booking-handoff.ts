/**
 * Busola Demo Sandbox - booking handoff (spec 14.5).
 *
 * THE PLATFORM MUST NEVER IMPLY A BOOKING IS CONFIRMED UNLESS A SUPPLIER
 * CONFIRMATION WAS RECEIVED.
 *
 * That is the whole reason this file is separate from the trip workspace. A
 * handoff records that the traveler left for the supplier. It records nothing
 * about the outcome, because at the moment of handoff there is no outcome yet.
 * The status vocabulary keeps the two ideas apart:
 *
 *   handed_off           the traveler was sent to the supplier. Not a booking.
 *   quote_requested      a quote was requested. Not a booking.
 *   awaiting_supplier    a request to book was sent. Still not a booking.
 *   confirmed_by_supplier  the supplier confirmed. This one, and only this one,
 *                          may be presented to the traveler as confirmed.
 *
 * `isConfirmed` is the single guard every UI surface and every reply string must
 * use. Three of the four statuses are explicitly not confirmations. This sandbox
 * processes no payments and holds no supplier account, so in the demo the only
 * way a `confirmed_by_supplier` status appears is an operator supplying a real
 * reference to `markSupplierConfirmed`.
 */

import type { BookingActionType, BookingHandoffEvent, TripWorkspace } from '@/lib/contract';
import { TripWorkspaceError, applySupplierConfirmation, buildItinerary, type SupplierConfirmation } from '@/lib/trip-workspace';

export type HandoffStatus = BookingHandoffEvent['status'];

/**
 * Status a handoff starts in, per booking action. None of these mean confirmed.
 * A deep link or redirect sends the traveler away, so the platform knows only
 * that the traveler left.
 */
export const INITIAL_STATUS_BY_ACTION: Record<BookingActionType, HandoffStatus> = {
  deep_link: 'handed_off',
  redirect: 'handed_off',
  request_to_book: 'awaiting_supplier',
  quote_request: 'quote_requested',
};

/** Statuses that must never be rendered as a confirmed booking. */
export const UNCONFIRMED_STATUSES: readonly HandoffStatus[] = ['handed_off', 'quote_requested', 'awaiting_supplier', 'traveler_reported'];

/**
 * The single confirmation guard. True ONLY for a supplier confirmation. Do not
 * replace this with a truthiness check on a status string.
 */
export function isConfirmed(event: BookingHandoffEvent): boolean {
  return event.status === 'confirmed_by_supplier';
}

export function statusLabel(status: HandoffStatus): string {
  switch (status) {
    case 'handed_off':
      return 'Handed off to the supplier, not confirmed';
    case 'quote_requested':
      return 'Quote requested, not confirmed';
    case 'awaiting_supplier':
      return 'Awaiting the supplier response, not confirmed';
    case 'confirmed_by_supplier':
      return 'Confirmed by the supplier';
    case 'traveler_reported':
      return 'Booking reference saved; awaiting supplier verification';
    default:
      return 'Status unknown, treat as not confirmed';
  }
}

/** Deterministic, counter based ids. Reset by the store's `reset()`. */
let eventSequence = 0;

export function resetHandoffIds(): void {
  eventSequence = 0;
}

function nextEventId(): string {
  eventSequence += 1;
  return `hof_${String(eventSequence).padStart(4, '0')}`;
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

/**
 * Appends a handoff event to the workspace and returns it.
 *
 * This mutates the workspace it is given, by design: the signature returns the
 * event, and the store owns the workspace object it passes in. The component
 * moves to `handed_off` and its `confirmationReference` is left untouched, so
 * nothing in this path can make the component look confirmed.
 */
export function recordHandoff(
  trip: TripWorkspace,
  componentId: string,
  actionType: BookingActionType,
  now?: string,
): BookingHandoffEvent {
  const component = trip.components.find((candidate) => candidate.componentId === componentId);
  if (!component) throw new TripWorkspaceError(`Component ${componentId} is not on this trip.`);
  if (component.status === 'confirmed') {
    throw new TripWorkspaceError(
      `Component ${componentId} is already confirmed by the supplier. A further handoff would be misleading.`,
    );
  }
  const initialStatus = INITIAL_STATUS_BY_ACTION[actionType];
  if (!initialStatus) {
    throw new TripWorkspaceError(`Unknown booking action type: ${String(actionType)}.`);
  }

  const event: BookingHandoffEvent = {
    eventId: nextEventId(),
    tripId: trip.tripId,
    componentId,
    category: component.category,
    supplierName: component.supplierName,
    actionType,
    bookingUrl: component.resultRef.bookingUrl,
    status: initialStatus,
    createdAt: nowIso(now),
    priceAtHandoff: component.priceAmount,
    currency: component.currency,
    priceBasis: component.resultRef.priceBasis,
    ...(component.resultRef.priceEvidence ? { priceEvidence: { ...component.resultRef.priceEvidence } } : {}),
  };

  trip.bookingEvents.push(event);
  component.status = 'handed_off';
  trip.itinerary = buildItinerary(trip);
  trip.updatedAt = event.createdAt;
  return event;
}

/**
 * Records a supplier confirmation against an existing handoff event. The
 * reference must come from the supplier. Writing the reference is delegated to
 * `applySupplierConfirmation`, which is the only writer of
 * `TripComponent.confirmationReference`, so this file cannot invent one either.
 *
 * Returns a new workspace, unlike `recordHandoff`, because the component write
 * goes through that single writer.
 */
export function markSupplierConfirmed(
  trip: TripWorkspace,
  eventId: string,
  confirmation: SupplierConfirmation,
  now?: string,
): { trip: TripWorkspace; event: BookingHandoffEvent } {
  const source = trip.bookingEvents.find((candidate) => candidate.eventId === eventId);
  if (!source) throw new TripWorkspaceError(`Handoff event ${eventId} is not on this trip.`);
  if (!confirmation.reference.trim()) {
    throw new TripWorkspaceError(
      'A supplier confirmation reference is required. Without one the booking stays unconfirmed.',
    );
  }

  const nextTrip = applySupplierConfirmation(trip, source.componentId, confirmation, now);
  const event = nextTrip.bookingEvents.find((candidate) => candidate.eventId === eventId);
  if (!event) throw new TripWorkspaceError(`Handoff event ${eventId} was lost while applying the confirmation.`);
  event.status = 'confirmed_by_supplier';
  return { trip: nextTrip, event: { ...event } };
}

/** Moves a quote request forward without claiming any confirmation. */
export function markAwaitingSupplier(trip: TripWorkspace, eventId: string, now?: string): BookingHandoffEvent {
  const event = trip.bookingEvents.find((candidate) => candidate.eventId === eventId);
  if (!event) throw new TripWorkspaceError(`Handoff event ${eventId} is not on this trip.`);
  if (isConfirmed(event)) {
    throw new TripWorkspaceError('A confirmed event cannot be moved back to awaiting the supplier.');
  }
  event.status = 'awaiting_supplier';
  trip.updatedAt = nowIso(now);
  return event;
}

export function eventsForComponent(trip: TripWorkspace, componentId: string): BookingHandoffEvent[] {
  return trip.bookingEvents.filter((event) => event.componentId === componentId).map((event) => ({ ...event }));
}

export function latestEventForComponent(trip: TripWorkspace, componentId: string): BookingHandoffEvent | null {
  const events = eventsForComponent(trip, componentId);
  if (events.length === 0) return null;
  return events.reduce((latest, event) => (event.createdAt >= latest.createdAt ? event : latest));
}

export interface HandoffSummary {
  total: number;
  handedOff: number;
  quoteRequested: number;
  awaitingSupplier: number;
  confirmedBySupplier: number;
  /** One line the UI may render verbatim. It never overstates the state. */
  statement: string;
}

export function handoffSummary(trip: TripWorkspace): HandoffSummary {
  const counts: Record<HandoffStatus, number> = {
    handed_off: 0,
    quote_requested: 0,
    awaiting_supplier: 0,
    confirmed_by_supplier: 0,
    traveler_reported: 0,
  };

  const latest = new Map<string, BookingHandoffEvent>();
  for (const event of trip.bookingEvents) latest.set(event.componentId, event);
  // Current supplier outcomes belong to components. A booking may have been
  // completed outside Busola, and repeated checkout visits are still one item.
  for (const component of trip.components) {
    if (component.status === 'confirmed' && component.confirmationReference &&
        (!component.bookingVerification || component.bookingVerification.status === 'confirmed')) {
      counts.confirmed_by_supplier += 1;
    } else if (component.bookingVerification?.status !== 'cancelled') {
      const event = latest.get(component.componentId);
      if (component.bookingProof === 'traveler_reported') counts.traveler_reported += 1;
      else if (event) counts[event.status === 'confirmed_by_supplier' ? 'awaiting_supplier' : event.status] += 1;
    }
  }

  const confirmed = counts.confirmed_by_supplier;
  const pending = counts.handed_off + counts.quote_requested + counts.awaiting_supplier + counts.traveler_reported;
  const statement =
    confirmed === 0
      ? `No booking on this trip is confirmed. ${pending} handoff or handoffs are recorded, which is not the same as a booking.`
      : `${confirmed} booking or bookings are confirmed by a supplier. ${pending} further handoff or handoffs are recorded and remain unconfirmed.`;

  return {
    total: trip.bookingEvents.length,
    handedOff: counts.handed_off,
    quoteRequested: counts.quote_requested,
    awaitingSupplier: counts.awaiting_supplier,
    confirmedBySupplier: confirmed,
    statement,
  };
}
