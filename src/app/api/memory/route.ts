import { NextResponse } from 'next/server';
import { sandboxEnabled, allowedOrigin } from '@/lib/sandbox-guard.mjs';
import { store } from '@/lib/store';
import { withTravelerSession, travelerContext } from '@/lib/traveler-session';
import { RepositoryError } from '@/lib/traveler-repository.mjs';
import { emptyProfile, type TravelerProfile } from '@/lib/contract';
import {reconcileTravelerProfile,publishTravelerProfile} from '@/lib/shared-traveler-profile';
import { prepareProfileReplacement } from '@/lib/profile-replacement';
import { patchProfile, writeProfile, deleteProfileField, disableMemory, enableMemory, exportProfile,
  confirmConsent, rejectConsent, clearAllConsentRequests, type ProfilePatch, type EditableProfileField } from '@/lib/traveler-memory';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const noStore = { 'Cache-Control': 'no-store' };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function guard(request: Request) {
  if (!sandboxEnabled(process.env)) return json({ error: 'Sandbox configuration is not enabled.' }, 503);
  if (!allowedOrigin(request.headers.get('origin'), process.env)) return json({ error: 'Cross-origin requests are blocked.' }, 403);
  return null;
}
export async function GET(request: Request) {
  const refused = guard(request); if (refused) return refused;
  return withTravelerSession(request, async () => {const result=await reconcileTravelerProfile(request.signal);return json({...result.profile,sharedMemory:result.sharedMemory});});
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
      const {profile:current}=await reconcileTravelerProfile(request.signal,body.enable===true);
      if (body.export === true) return new NextResponse(exportProfile(current), { status: 200, headers: { ...noStore, 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="busola-travel-preferences.json"' } });
      if (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 0) throw new RepositoryError('Reload your preferences before editing; expectedVersion is required.', 428, 'expected_version_required');
      const version = Number(body.expectedVersion);
      if (current.storageVersion !== version) throw new RepositoryError('Your preferences changed. Reload before editing.', 409, 'version_conflict');
      const save = async (profile: TravelerProfile) => {const accepted={...profile,updatedAt:new Date(Math.max(Date.now(),Date.parse(current.updatedAt)+1,Date.parse(profile.updatedAt))).toISOString()};const saved=store.setProfile(accepted,version);const sharedMemory=await publishTravelerProfile(saved,request.signal);return {...saved,sharedMemory};};
      if (body.deleteAll === true) {
        const tripIds=store.listTrips().map(trip=>trip.tripId);
        const erased=store.eraseProfile(version);
        // Durable local erase boundary survives a temporarily unavailable shared
        // service; re-enabling memory cannot resurrect older shared facts.
        store.saveConversation('shared-memory-erased-at:v1',{at:Date.now()});
        const scope=process.env.NODE_ENV==='test'?undefined:travelerContext?.()?.scope;
        let sharedMemory:unknown={status:'local_only'};
        if(scope){const {clearSharedBrief}=await import('@/lib/busola-brain-memory.mjs');const {clearSharedProfile}=await import('@/lib/busola-profile-memory.mjs');const outcomes=await Promise.all([clearSharedProfile(scope,{signal:request.signal}),...[undefined,...tripIds].map(tripId=>clearSharedBrief(scope,{tripId,signal:request.signal}))]);sharedMemory={status:outcomes.every(v=>['saved','unchanged','superseded'].includes(v.status))?'cleared':'unconfirmed',records:outcomes.map(v=>({status:v.status,recordId:v.recordId,...('version' in v?{version:v.version}:{})}))};}
        return json({...erased,sharedMemory});
      }
      if (body.disable === true) return json(await save(disableMemory(current)));
      if (body.enable === true) return json(await save(enableMemory(current)));
      if (body.clearConsent === true) return json(await save(clearAllConsentRequests(current)));
      if (typeof body.deleteField === 'string') {
        const fields = Object.keys(emptyProfile()).filter(key => !['version', 'storageVersion', 'updatedAt', 'pendingConsent'].includes(key));
        if (!fields.includes(body.deleteField)) return json({ error: 'Unknown editable preference field.' }, 400);
        const updated = deleteProfileField(current, body.deleteField as EditableProfileField);
        updated.pendingConsent = updated.pendingConsent.filter(item => item.field !== body.deleteField);
        return json(await save(updated));
      }
      if (plain(body.consent)) {
        const consent = body.consent;
        if (typeof consent.field !== 'string' || typeof consent.value !== 'string' || !['confirm', 'reject'].includes(String(consent.decision))) return json({ error: 'A consent decision needs the exact pending field/value and confirm or reject.' }, 400);
        const outcome = consent.decision === 'confirm' ? confirmConsent(current, consent.field, consent.value) : rejectConsent(current, consent.field, consent.value);
        return json({ ...await save(outcome.profile), consentResult: { stored: outcome.stored, message: outcome.message } });
      }
      if (plain(body.profile)) {
        if ('memoryEnabled' in body.profile && typeof body.profile.memoryEnabled !== 'boolean') return json({ error: 'memoryEnabled must be true or false.' }, 400);
        // Pending consent and versions are server-owned, never imported from client JSON.
        const incoming = { ...emptyProfile(), ...body.profile, pendingConsent: current.pendingConsent, version: current.version, storageVersion: current.storageVersion } as TravelerProfile;
        const outcome = writeProfile(current, incoming);
        return json({ ...await save(outcome.profile), stored: outcome.stored, gated: outcome.gated, notes: outcome.notes });
      }
      if (plain(body.patch)) {
        const replacement = body.replaceFields === true ? prepareProfileReplacement(current, body.patch) : { base: current, patch: body.patch };
        const outcome = patchProfile(replacement.base, replacement.patch as ProfilePatch);
        return json({ ...await save(outcome.profile), stored: outcome.stored, gated: outcome.gated, notes: outcome.notes });
      }
      return json({ error: 'Send patch, profile, consent, deleteField, disable, enable, clearConsent, deleteAll or export.' }, 400);
    } catch (error) {
      if (error instanceof RepositoryError) return json({ error: error.message, code: error.code }, error.status);
      return json({ error: 'The preference update could not be completed. Check the submitted fields.' }, 400);
    }
  });
}
