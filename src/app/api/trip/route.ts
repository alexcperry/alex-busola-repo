import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { sandboxEnabled, allowedOrigin } from '@/lib/sandbox-guard.mjs';
import { store } from '@/lib/store';
import { withTravelerSession, travelerRepository, serverTenantId } from '@/lib/traveler-session';
import { RepositoryError } from '@/lib/traveler-repository.mjs';
import { resolveOptionReceipt } from '@/lib/option-receipts';
import { verifySupplierBooking, type SupplierBookingScope } from '@/lib/supplier-api-registry';
import { conversationForTrip, inheritDraftConversation } from '@/lib/trip-conversation';
import { createTrip, updateTrip, addComponent, removeComponent, setComponentStatus,
  recomputeTrip, budgetSummary, tripConflicts, type ComponentStatus } from '@/lib/trip-workspace';
import { recordHandoff, handoffSummary } from '@/lib/booking-handoff';
import type { TripComponent, TripWorkspace } from '@/lib/contract';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
function guard(request: Request) {
  if (!sandboxEnabled(process.env)) return json({ error: 'Sandbox configuration is not enabled.' }, 503);
  if (!allowedOrigin(request.headers.get('origin'), process.env)) return json({ error: 'Cross-origin requests are blocked.' }, 403);
  return null;
}
function withDerived(trip: TripWorkspace) {
  return { ...trip, budget_summary: budgetSummary(trip), conflicts: tripConflicts(trip), handoffs: handoffSummary(trip) };
}
function expected(body: Record<string, unknown>): number {
  if (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 0) throw new RepositoryError('Reload the trip before editing; expectedVersion is required.', 428, 'expected_version_required');
  return Number(body.expectedVersion);
}
function plain(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function expectedBookingScope(trip: TripWorkspace, component: TripComponent): SupplierBookingScope {
  const date = (value: string) => {
    const day = value.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day ? day : undefined;
  };
  // A hotel stay can inherit known trip dates. A flight/activity/transfer with
  // no selected service date must not inherit the entire trip duration.
  const startDate = date(component.startDatetime) || (component.category === 'hotel' ? date(trip.startDate) : undefined);
  const endDate = date(component.endDatetime) || (component.category === 'hotel' ? date(trip.endDate) : undefined);
  const party = component.resultRef.travelerCount > 0 ? component.resultRef.travelerCount : trip.travelers;
  return { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}),
    ...(Number.isSafeInteger(party) && party > 0 ? { travelers: party } : {}) };
}
function validDraft(input: Record<string, unknown>, creating = false): void {
  for (const field of ['title', 'destination', 'startDate', 'endDate']) {
    if ((creating || field in input) && (typeof input[field] !== 'string' || String(input[field]).length > 500)) throw new RepositoryError(`Invalid ${field}.`);
  }
  for (const key of ['startDate', 'endDate']) {
    const value = input[key];
    if (typeof value === 'string' && value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) throw new RepositoryError(`Invalid ${key}; use a real YYYY-MM-DD date or leave it empty.`);
  }
  if ((creating || 'travelers' in input) && (!Number.isSafeInteger(input.travelers) || Number(input.travelers) < 0 || Number(input.travelers) > 10000)) throw new RepositoryError('Travelers must be a whole number from 0 to 10000; zero means not specified.');
  if ('budget' in input && input.budget !== null) {
    const budget = input.budget;
    if (!plain(budget) || typeof budget.amount !== 'number' || !Number.isFinite(budget.amount) || budget.amount < 0 || budget.amount > 1e9 || typeof budget.currency !== 'string' || !/^[A-Z]{3}$/.test(budget.currency)) throw new RepositoryError('Budget needs a valid amount and three-letter currency, or null.');
  }
}
function failure(error: unknown): Response {
  if (error instanceof RepositoryError) return json({ error: error.message, code: error.code }, error.status);
  if (error instanceof Error && error.name === 'TripWorkspaceError') return json({ error: error.message }, 400);
  return json({ error: 'The trip update could not be completed.' }, 400);
}

export async function GET(request: Request) {
  const refused = guard(request); if (refused) return refused;
  const query = new URL(request.url).searchParams;
  if (query.has('share')) {
    const shared = travelerRepository().shared(query.get('share'), serverTenantId());
    return shared ? json(shared) : json({ error: 'This shared trip has expired, was revoked, or is unavailable.' }, 404);
  }
  return withTravelerSession(request, () => {
    try {
      const tripId = query.get('tripId');
      if (tripId) {
        const trip = store.getTrip(tripId);
        if (!trip) return json({ error: 'No such trip.' }, 404);
        if (query.get('versions') === '1') return json({ versions: store.getTripVersions(tripId) });
        return json(withDerived(trip));
      }
      const trips = store.listTrips();
      if (query.get('list') === '1') return json({ trips: trips.map(withDerived) });
      const latest = trips.at(-1);
      return json(latest ? withDerived(latest) : { trips: [], error: null });
    } catch (error) { return failure(error); }
  });
}

export async function POST(request: Request) {
  const refused = guard(request); if (refused) return refused;
  return withTravelerSession(request, async () => {
    try {
      const raw = await request.text();
      if (raw.length > 100000) return json({ error: 'Request too large.' }, 413);
      let body: Record<string, unknown>;
      try { const parsed: unknown = JSON.parse(raw); if (!plain(parsed)) throw Error(); body = parsed; }
      catch { return json({ error: 'Invalid request.' }, 400); }
      if ('tenantId' in body || 'travelerId' in body) return json({ error: 'Traveler scope is server-owned.' }, 400);
      if ('confirmation' in body) return json({ error: 'Supplier confirmation must be verified through a configured supplier adapter. You can report your own booking reference separately.' }, 403);
      if (plain(body.create)) {
        validDraft(body.create, true);
        const created = createTrip({ ...body.create, tripId: `trip_${randomUUID()}` } as Parameters<typeof createTrip>[0]);
        return json(withDerived(store.putTrip(created, 0)), 201);
      }
      const suppliedId = typeof body.tripId === 'string' ? body.tripId : undefined;
      let trip = suppliedId ? store.getTrip(suppliedId) : store.listTrips().at(-1) ?? null;
      if (suppliedId && !trip) return json({ error: 'No such trip.' }, 404);
      if (body.add !== undefined) {
        const result = resolveOptionReceipt(plain(body.add) ? body.add.selectionToken : null);
        if (!result) return json({ error: 'This option has expired or is unavailable. Search again before adding it.', code: 'option_receipt_required' }, 400);
        const creating = !trip;
        const version = trip ? expected(body) : 0;
        trip ??= createTrip({ tripId: `trip_${randomUUID()}`, title: `${result.destination || 'Trip'} plan`, destination: result.destination,
          startDate: result.startDatetime.slice(0, 10), endDate: result.endDatetime.slice(0, 10), travelers: result.travelerCount });
        const desired = typeof body.status === 'string' ? body.status : 'suggested';
        if (!['suggested', 'shortlisted', 'selected'].includes(desired)) return json({ error: 'An added option is not a confirmed booking.' }, 400);
        const outcome = addComponent(trip, { result, status: desired as ComponentStatus, componentId: `cmp_${randomUUID()}` });
        const saved = store.putTrip(outcome.trip, version);
        if (creating) inheritDraftConversation(saved.tripId);
        return json(withDerived(saved), 201);
      }
      if (!trip) return json({ error: 'No trip exists yet. Create a trip or add an option first.' }, 404);
      const version = expected(body);
      // Check before an external verification or any visible handoff side effect.
      if (trip.version !== version) throw new RepositoryError('This trip changed. Reload before editing.', 409, 'version_conflict');
      if (plain(body.share)) {
        return json(store.shareTrip(trip.tripId, version, typeof body.share.expiresInSeconds === 'number' ? body.share.expiresInSeconds : undefined), 201);
      }
      if (typeof body.revokeShare === 'string') return json({ revoked: store.revokeShare(trip.tripId, body.revokeShare, version) });
      if (body.delete === true || body.deleteTrip === true) {
        const deleted = store.removeTrip(trip.tripId, version);
        if (deleted) conversationForTrip(trip.tripId).clear();
        return json({ deleted });
      }
      if (body.export === true) return json({ trip, versions: store.getTripVersions(trip.tripId) });
      if (plain(body.handoff)) {
        const handoff = body.handoff;
        const component = trip.components.find(c => c.componentId === handoff.componentId);
        if (!component) return json({ error: 'No such component on this trip.' }, 404);
        // A browser click is an outbound supplier link only, never request-to-book execution.
        const event = recordHandoff(trip, component.componentId, 'redirect');
        event.eventId = `hof_${randomUUID()}`;
        return json({ ...withDerived(store.putTrip(recomputeTrip(trip), version)), event }, 201);
      }
      if (plain(body.reportBooking)) {
        const report = body.reportBooking;
        const component = trip.components.find(c => c.componentId === report.componentId);
        if (!component) return json({ error: 'No such component on this trip.' }, 404);
        const reference = body.reportBooking.reference;
        if (typeof reference !== 'string' || !reference.trim() || reference.length > 128 || /[\r\n\x00]/.test(reference)) return json({ error: 'Enter a booking reference of up to 128 characters.' }, 400);
        if (component.bookingProof === 'supplier_confirmed' && component.confirmationReference === reference.trim()) return json(withDerived(trip));
        if (component.status === 'confirmed') component.status = 'selected';
        component.confirmationReference = null;
        component.bookingVerification = undefined;
        component.bookingReceipt = undefined;
        component.bookingProof = 'traveler_reported';
        component.travelerReportedReference = reference.trim();
        const priorEvent = [...trip.bookingEvents].reverse().find(e => e.componentId === component.componentId);
        if (priorEvent) { priorEvent.status = 'traveler_reported'; priorEvent.travelerReportedReference = reference.trim(); }
        return json(withDerived(store.putTrip(recomputeTrip(trip), version)));
      }
      if (plain(body.verifyBooking)) {
        const verification = body.verifyBooking;
        const component = trip.components.find(c => c.componentId === verification.componentId);
        if (!component) return json({ error: 'No such component on this trip.' }, 404);
        const reference = component.travelerReportedReference || component.confirmationReference;
        if (!reference) return json({ error: 'Enter your booking reference first.' }, 400);
        request.signal.throwIfAborted();
        const outcome = await verifySupplierBooking({ supplierId: component.resultRef.supplierName,
          reference, tripId: trip.tripId, componentId: component.componentId,
          supplierProductId: component.resultRef.supplierProductId,
          expectedScope: expectedBookingScope(trip, component) }, { signal: request.signal });
        request.signal.throwIfAborted();
        const messages = {
          confirmed: 'The supplier confirmed this booking.', pending: 'The supplier has not confirmed this booking yet.',
          not_found: 'The supplier could not find this booking reference.', cancelled: 'The supplier reports this booking cancelled.',
          not_configured: 'This supplier does not yet support automatic booking verification here. Your reference remains traveler-reported.',
          unavailable: 'The supplier verification service is unavailable. Your booking is not currently verified here.',
          mismatched: 'The supplier response did not match this booking. It was not accepted as confirmation.',
        };
        component.bookingVerification = { status: outcome.status, checkedAt: outcome.checkedAt, message: messages[outcome.status] };
        const latestEvent = [...trip.bookingEvents].reverse().find(e => e.componentId === component.componentId);
        if (outcome.status === 'confirmed') {
          // This trusted outcome comes only from the configured server-side adapter;
          // neither client fields nor a supplied reference alone can reach this branch.
          component.status = 'confirmed'; component.bookingProof = 'supplier_confirmed';
          component.confirmationReference = outcome.reference;
          component.bookingReceipt = {
            supplierId: outcome.supplierId, reference: outcome.reference,
            supplierProductId: outcome.supplierProductId, checkedAt: outcome.checkedAt,
            ...(outcome.supplierCheckedAt ? { supplierCheckedAt: outcome.supplierCheckedAt } : {}),
            ...(outcome.confirmationId ? { confirmationId: outcome.confirmationId } : {}),
            ...(outcome.bookedScope ? { bookedScope: { ...outcome.bookedScope } } : {}),
          };
          if (latestEvent) latestEvent.status = 'confirmed_by_supplier';
        } else {
          // A previous receipt remains in immutable private trip history. Do not
          // present it as a current confirmation after cancellation/uncertainty.
          if (component.status === 'confirmed') component.status = 'selected';
          component.bookingProof = component.travelerReportedReference ? 'traveler_reported' : 'unconfirmed';
          component.confirmationReference = null;
          component.bookingReceipt = undefined;
          if (latestEvent?.status === 'confirmed_by_supplier') latestEvent.status = component.travelerReportedReference ? 'traveler_reported' : 'awaiting_supplier';
        }
        return json({ ...withDerived(store.putTrip(recomputeTrip(trip), version)), verification: component.bookingVerification });
      }
      if (plain(body.status)) {
        const change = body.status;
        if (typeof change.componentId !== 'string' || typeof change.status !== 'string' || !['suggested', 'shortlisted', 'selected'].includes(change.status)) return json({ error: 'Use the supplier link or booking report action to update booking evidence.' }, 400);
        return json(withDerived(store.putTrip(setComponentStatus(trip, change.componentId, change.status as ComponentStatus), version)));
      }
      if (typeof body.remove === 'string') return json(withDerived(store.putTrip(removeComponent(trip, body.remove), version)));
      if (plain(body.patch)) { validDraft(body.patch); return json(withDerived(store.putTrip(updateTrip(trip, body.patch), version))); }
      return json({ error: 'Send create, add, handoff, reportBooking, status, remove, patch, share, revokeShare, export or delete.' }, 400);
    } catch (error) { return failure(error); }
  });
}
