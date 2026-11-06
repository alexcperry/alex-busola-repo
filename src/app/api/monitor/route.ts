import { NextResponse } from 'next/server';
import { sandboxEnabled, allowedOrigin } from '@/lib/sandbox-guard.mjs';
import { store } from '@/lib/store';
import { withTravelerSession } from '@/lib/traveler-session';
import { createMonitor, checkAll, simulateProviderValue, type MonitorKind } from '@/lib/monitoring';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
function guard(request: Request) {
  if (!sandboxEnabled(process.env)) return json({ error: 'Sandbox configuration is not enabled.' }, 503);
  if (!allowedOrigin(request.headers.get('origin'), process.env)) return json({ error: 'Cross-origin requests are blocked.' }, 403);
  return null;
}

export async function GET(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  return withTravelerSession(request, () => handleGET(request));
}

async function handleGET(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  const tripId = new URL(request.url).searchParams.get('tripId') ?? undefined;
  return json(store.listMonitors(tripId));
}

export async function POST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  return withTravelerSession(request, () => handlePOST(request));
}

async function handlePOST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  if (process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW === '1' || process.env.BUSOLA_SUPPLIER_MODE === 'live') {
    return json({ error: 'Automatic price monitoring is not connected for public-web results. Search again to check published prices.' }, 409);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await request.text()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }
  try {
    const tripId = typeof body.tripId === 'string' ? body.tripId : undefined;
    const trip = tripId ? store.getTripRef(tripId) : store.getState().trips.at(-1) ?? null;
    if (!trip) return json({ error: 'No trip exists. Add an option before creating a monitor.' }, 404);

    if (body.create && typeof body.create === 'object') {
      const draft = body.create as { componentId?: unknown; condition?: unknown; kind?: unknown; materialThreshold?: unknown; currency?: unknown; targetLabel?: unknown };
      const componentId = typeof draft.componentId === 'string' ? draft.componentId : trip.components[0]?.componentId;
      const component = trip.components.find(item => item.componentId === componentId);
      if (!component) return json({ error: 'Select a trip component to monitor.' }, 400);
      const conditionInput = (draft.condition && typeof draft.condition === 'object' ? draft.condition : draft) as { kind?: unknown; baselineValue?: unknown; materialThreshold?: unknown; currency?: unknown };
      if (typeof conditionInput.kind !== 'string') return json({ error: 'A monitor needs a condition kind.' }, 400);
      createMonitor(trip, component, {
        kind: conditionInput.kind as MonitorKind,
        baselineValue: typeof conditionInput.baselineValue === 'number' ? conditionInput.baselineValue : undefined,
        materialThreshold: typeof conditionInput.materialThreshold === 'number' ? conditionInput.materialThreshold : undefined,
        currency: typeof conditionInput.currency === 'string' ? conditionInput.currency : undefined,
      }, { targetLabel: typeof draft.targetLabel === 'string' ? draft.targetLabel : undefined });
      store.putTrip(trip);
      return json(store.listMonitors(trip.tripId), 201);
    }

    if (body.check === true) {
      const monitors = store.listMonitors(trip.tripId);
      const values: Record<string, number> = {};
      for (const monitor of monitors) values[monitor.monitorId] = simulateProviderValue(monitor, Date.now());
      const liveTrip = store.getTripRef(trip.tripId);
      if (liveTrip) {
        const outcomes = checkAll(liveTrip.monitors, values);
        for (const outcome of outcomes) store.recordMonitorCheck(outcome.record);
        store.putTrip(liveTrip);
      }
      return json(store.listMonitors(trip.tripId));
    }
    return json({ error: 'Send create or check.' }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Monitor update failed.' }, 400);
  }
}
