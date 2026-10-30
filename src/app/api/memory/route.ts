import { NextResponse } from 'next/server';
import { sandboxEnabled, allowedOrigin } from '@/lib/sandbox-guard.mjs';
import { store } from '@/lib/store';
import {
  patchProfile,
  writeProfile,
  deleteProfileField,
  deleteProfile,
  disableMemory,
  enableMemory,
  exportProfile,
  confirmConsent,
  rejectConsent,
  clearAllConsentRequests,
  redactProfileForLog,
  type ProfilePatch,
  type EditableProfileField,
} from '@/lib/traveler-memory';

/**
 * Traveler memory control centre. Every sensitive value is routed to
 * pendingConsent by patchProfile rather than stored, so this route cannot
 * store one even by accident. Nothing here is logged in the clear.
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

export async function GET(request: Request) {
  const refused = guard(request);
  if (refused) return refused;
  return json(store.getProfile());
}

export async function POST(request: Request) {
  const refused = guard(request);
  if (refused) return refused;

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 100000) return json({ error: 'Request too large.' }, 413);
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request.' }, 400);

  const current = store.getProfile();

  try {
    if (body.export === true) {
      return new NextResponse(exportProfile(current), {
        status: 200,
        headers: { ...noStore, 'Content-Type': 'application/json' },
      });
    }

    if (body.disable === true) return json(store.setProfile(disableMemory(current)));
    if (body.enable === true) return json(store.setProfile(enableMemory(current)));
    if (body.deleteAll === true) return json(store.setProfile(deleteProfile()));
    if (body.clearConsent === true) return json(store.setProfile(clearAllConsentRequests(current)));

    if (typeof body.deleteField === 'string') {
      return json(store.setProfile(deleteProfileField(current, body.deleteField as EditableProfileField)));
    }

    if (body.consent && typeof body.consent === 'object') {
      const consent = body.consent as { field?: unknown; value?: unknown; decision?: unknown };
      if (typeof consent.field !== 'string' || typeof consent.value !== 'string') {
        return json({ error: 'A consent decision needs the field and the exact pending value.' }, 400);
      }
      if (consent.decision !== 'confirm' && consent.decision !== 'reject') {
        return json({ error: 'A consent decision must be confirm or reject.' }, 400);
      }
      const outcome =
        consent.decision === 'confirm'
          ? confirmConsent(current, consent.field, consent.value)
          : rejectConsent(current, consent.field, consent.value);
      const profile = store.setProfile(outcome.profile);
      return json({ ...profile, consentResult: { stored: outcome.stored, message: outcome.message } });
    }

    if (body.profile && typeof body.profile === 'object') {
      const outcome = writeProfile(current, body.profile as Parameters<typeof writeProfile>[1]);
      const profile = store.setProfile(outcome.profile);
      console.info(JSON.stringify({ event: 'busola_memory_write', stored: outcome.stored, gated: outcome.gated.length, profile: redactProfileForLog(profile) }));
      return json({ ...profile, stored: outcome.stored, gated: outcome.gated, notes: outcome.notes });
    }

    if (body.patch && typeof body.patch === 'object') {
      const outcome = patchProfile(current, body.patch as ProfilePatch);
      const profile = store.setProfile(outcome.profile);
      console.info(JSON.stringify({ event: 'busola_memory_patch', stored: outcome.stored, gated: outcome.gated.length }));
      return json({ ...profile, stored: outcome.stored, gated: outcome.gated, notes: outcome.notes });
    }

    return json({ error: 'Send patch, profile, consent, deleteField, disable, enable, clearConsent, deleteAll or export.' }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Memory update failed.' }, 400);
  }
}
