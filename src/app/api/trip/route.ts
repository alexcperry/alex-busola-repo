import { NextResponse } from 'next/server';
import { sandboxEnabled, allowedOrigin } from '@/lib/sandbox-guard.mjs';
import { store } from '@/lib/store';
import {
  createTrip,
  updateTrip,
  addComponent,
  removeComponent,
  setComponentStatus,
  applySupplierConfirmation,
  recomputeTrip,
  budgetSummary,
  tripConflicts,
  type ComponentStatus,
} from '@/lib/trip-workspace';
import { recordHandoff, handoffSummary } from '@/lib/booking-handoff';
import type { BookingActionType, InventoryResult, ScoredOption, TripWorkspace } from '@/lib/contract';

/**
 * Trip workspace. A handoff is recorded here; a confirmation is not invented
 * here. `applySupplierConfirmation` is the only writer of a confirmation
 * reference and it requires a supplier-supplied reference, so there is no code
 * path in this route that can make an unconfirmed booking look confirmed.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store' };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

function guard(request: Request) {
  if (!sandboxEnabled(process.env)) return json({ error: 'Sandbox configuration is not enabled.' }, 503);
  if (!allowedOrigin(request.headers.get('origin'), process.env)) {
    return json({ error: 'Cross-origin requests are blocked. Open the test UI at its 127.0.0.1 address.' }, 403);
  }
  return null;
}

function withDerived(trip: TripWorkspace) {
  return { ...trip, budget_summary: budgetSummary(trip), conflicts: tripConflicts(trip), handoffs: handoffSummary(trip) };
}

function resolveTrip(tripId: unknown): TripWorkspace | null {
  if (typeof tripId === 'string' && tripId) return store.getTripRef(tripId);
  const trips = store.listTrips();
  if (!trips.length) return null;
  const ref = store.getTripRef(trips[trips.length - 1].tripId);
  return ref;
}

function resultFrom(input: unknown): InventoryResult | null {
  if (!input || typeof input !== 'object') return null;
  const candidate = input as Partial<ScoredOption> & Partial<InventoryResult>;
  if (candidate.result && typeof candidate.result === 'object') return candidate.result as InventoryResult;
  if (typeof candidate.category === 'string' && typeof candidate.supplierName === 'string') return input as InventoryResult;
  return null;
}

export async function GET(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const tripId = new URL(request.url).searchParams.get('tripId');
  if (tripId) {
    const trip = store.getTrip(tripId);
    return trip ? json(withDerived(trip)) : json({ error: 'No such trip.' }, 404);
  }
  const trips = store.listTrips();
  const latest = trips.at(-1);
  return json(latest ? withDerived(latest) : { trips: [], error: null });
}

export async function POST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 400000) return json({ error: 'Request too large.' }, 413);
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request.' }, 400);

  try {
    if (body.create && typeof body.create === 'object') {
      const created = createTrip(body.create as Parameters<typeof createTrip>[0]);
      return json(withDerived(store.putTrip(created)), 201);
    }

    const trip = resolveTrip(body.tripId);

    if (body.add !== undefined) {
      const result = resultFrom(body.add);
      if (!result) return json({ error: 'Send a scored option or a normalized inventory result.' }, 400);
      const target =
        trip ??
        store.putTrip(
          createTrip({
            title: `${result.destination || 'Trip'} plan`,
            destination: result.destination,
            startDate: result.startDatetime.slice(0, 10),
            endDate: result.endDatetime.slice(0, 10),
            travelers: result.travelerCount,
          }),
        );
      const status = typeof body.status === 'string' ? (body.status as ComponentStatus) : undefined;
      const outcome = addComponent(target, { result, status }, undefined);
      return json(withDerived(store.putTrip(outcome.trip)), 201);
    }

    if (!trip) return json({ error: 'No trip exists yet. Send create or add first.' }, 404);

    if (body.handoff && typeof body.handoff === 'object') {
      const request_ = body.handoff as { componentId?: unknown; actionType?: unknown };
      if (typeof request_.componentId !== 'string') return json({ error: 'A handoff needs a componentId.' }, 400);
      const component = trip.components.find(c => c.componentId === request_.componentId);
      if (!component) return json({ error: 'No such component on this trip.' }, 404);
      const actionType = (typeof request_.actionType === 'string' ? request_.actionType : component.resultRef.bookingActionType) as BookingActionType;
      // recordHandoff mutates the workspace it is given, which is the stored ref.
      const event = recordHandoff(trip, request_.componentId, actionType);
      const saved = store.putTrip(recomputeTrip(trip));
      return json({ ...withDerived(saved), event }, 201);
    }

    if (body.confirmation && typeof body.confirmation === 'object') {
      // A confirmation reference must come from the supplier. This route only
      // forwards it to the single writer, which rejects an empty reference.
      const payload = body.confirmation as { componentId?: unknown } & Record<string, unknown>;
      if (typeof payload.componentId !== 'string') return json({ error: 'A confirmation needs a componentId.' }, 400);
      const next = applySupplierConfirmation(
        trip,
        payload.componentId,
        payload as unknown as Parameters<typeof applySupplierConfirmation>[2],
      );
      return json(withDerived(store.putTrip(next)));
    }

    if (body.status && typeof body.status === 'object') {
      const change = body.status as { componentId?: unknown; status?: unknown };
      if (typeof change.componentId !== 'string' || typeof change.status !== 'string') {
        return json({ error: 'A status change needs componentId and status.' }, 400);
      }
      return json(withDerived(store.putTrip(setComponentStatus(trip, change.componentId, change.status as ComponentStatus))));
    }

    if (typeof body.remove === 'string') {
      return json(withDerived(store.putTrip(removeComponent(trip, body.remove))));
    }

    if (body.patch && typeof body.patch === 'object') {
      return json(withDerived(store.putTrip(updateTrip(trip, body.patch as Parameters<typeof updateTrip>[1]))));
    }

    return json({ error: 'Send create, add, handoff, confirmation, status, remove or patch.' }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Trip update failed.' }, 400);
  }
}
