import { NextResponse } from 'next/server';
import { sandboxEnabled, allowedOrigin } from '@/lib/sandbox-guard.mjs';
import { store } from '@/lib/store';
import { withTravelerSession } from '@/lib/traveler-session';
import {
  defaultAdminConfig,
  setAgentEnabled,
  setSupplierMode,
  setSupplierPriority,
  setWeights,
  setPlaceIntelligenceEnabled,
  setConciergeEscalation,
  type WeightKey,
} from '@/lib/admin-config';
import type { Category, ScoreComponents } from '@/lib/contract';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function guard(request: Request) {
  if (process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW === '1') return json({ error: 'Use the local operator console for supplier configuration.' }, 404);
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
  return json(store.getConfig());
}

export async function POST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  return withTravelerSession(request, () => handlePOST(request));
}

async function handlePOST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await request.text()) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }
  try {
    let config = store.getConfig();
    if (body.reset === true) config = defaultAdminConfig();
    if (body.agentsEnabled && typeof body.agentsEnabled === 'object') {
      for (const [category, enabled] of Object.entries(body.agentsEnabled as Record<string, unknown>)) {
        if (typeof enabled !== 'boolean') return json({ error: `Agent ${category} needs a boolean enabled value.` }, 400);
        config = setAgentEnabled(config, category as Category, enabled);
      }
    }
    if (body.supplierMode && typeof body.supplierMode === 'object') {
      for (const [supplier, mode] of Object.entries(body.supplierMode as Record<string, unknown>)) {
        if (mode !== 'mock' && mode !== 'live') return json({ error: `Invalid mode for ${supplier}.` }, 400);
        config = setSupplierMode(config, supplier, mode);
      }
    }
    if (body.supplierPriority && typeof body.supplierPriority === 'object') {
      for (const [category, suppliers] of Object.entries(body.supplierPriority as Record<string, unknown>)) {
        if (!Array.isArray(suppliers) || suppliers.some(value => typeof value !== 'string')) return json({ error: `Invalid supplier priority for ${category}.` }, 400);
        config = setSupplierPriority(config, category as Category, suppliers);
      }
    }
    if (body.weights && typeof body.weights === 'object') {
      config = setWeights(config, body.weights as Partial<Record<WeightKey, number>>);
    }
    if (body.placeIntelligenceEnabled && typeof body.placeIntelligenceEnabled === 'object') {
      config = setPlaceIntelligenceEnabled(config, body.placeIntelligenceEnabled as { tripadvisor?: boolean; foursquare?: boolean });
    }
    if (body.conciergeEscalation && typeof body.conciergeEscalation === 'object') {
      config = setConciergeEscalation(config, body.conciergeEscalation as { enabled?: boolean; categories?: Category[] });
    }
    return json(store.setConfig(config));
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Admin update failed.' }, 400);
  }
}
