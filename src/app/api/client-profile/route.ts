/** Current browser's structured client profile; no new login or signup flow. */
import {NextResponse} from 'next/server';
import {allowedOrigin,sandboxEnabled} from '@/lib/sandbox-guard.mjs';
import {withTravelerSession,travelerContext} from '@/lib/traveler-session';
import {store} from '@/lib/store';
import {reconcileTravelerProfile} from '@/lib/shared-traveler-profile';
import type {ClientProfileSnapshot} from '@/lib/client-profile-types';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const csv=(value:unknown)=>{let text=String(value??'');if(/^[=+@-]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};
export async function GET(request:Request){
 if(!sandboxEnabled(process.env))return NextResponse.json({error:'Sandbox is not enabled.'},{status:503});
 if(!allowedOrigin(request.headers.get('origin'),process.env))return NextResponse.json({error:'Cross-origin request blocked.'},{status:403});
 return withTravelerSession(request,async()=>{
  const reconciliation=await reconcileTravelerProfile(request.signal);
  const context=travelerContext()!,profile=context.repository.clientProfiles().read(context.scope)??store.getProfile().clientProfile??null;
  const snapshot=profile as ClientProfileSnapshot|null;
  if(new URL(request.url).searchParams.get('format')==='csv'){
   const columns=['fact_id','person','relationship','category','attribute','value','scope','trip_id','status','source_quote','source_interaction_id','observed_at'];
   const rows=snapshot?.facts.map(f=>{const person=snapshot.people.find(p=>p.personId===f.personId);return [f.factId,person?.displayName??f.personId,person?.relationship??'',f.category,f.attribute,f.value,f.scope,f.tripId??'',f.status,f.sourceQuote,f.sourceInteractionId,f.observedAt];})??[];
   return new Response('\uFEFF'+[columns,...rows].map(row=>row.map(csv).join(',')).join('\r\n'),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="busola-client-profile.csv"','Cache-Control':'no-store','X-Busola-Profile-Memory':reconciliation.sharedMemory.status}});
  }
  return NextResponse.json({schemaVersion:1,profile,memoryEnabled:store.getProfile().memoryEnabled,sharedMemory:reconciliation.sharedMemory},{headers:{'Cache-Control':'no-store','X-Busola-Profile-Memory':reconciliation.sharedMemory.status}});
 });
}
