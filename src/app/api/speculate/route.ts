import {NextResponse} from 'next/server';
import {allowedOrigin,sandboxEnabled} from '@/lib/sandbox-guard.mjs';
import {withTravelerSession,travelerContext} from '@/lib/traveler-session';
import {conversationForTrip} from '@/lib/trip-conversation';
import {store} from '@/lib/store';
import {readPreferences} from '@/lib/traveler-memory';
import {speculatePlannerDecision,cancelSpeculation,reserveSpeculation,loadPlannerState} from '@/lib/trip-planner-session';
import {speculationScope} from '@/lib/speculation-scope';
import {withSandboxRequest} from '@/lib/sandbox-request-context.mjs';
export const dynamic='force-dynamic';export const runtime='nodejs';
const json=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(request:Request){
 if(process.env.BUSOLA_SPECULATIVE_ADVISER!=='1'||!sandboxEnabled(process.env))return json({status:'disabled'},404);
 if(!allowedOrigin(request.headers.get('origin'),process.env))return json({error:'Origin blocked'},403);
 return withTravelerSession(request,async()=>{
  try{
   const raw=await request.text();if(raw.length>20000)return json({error:'Too large'},413);
   const x=JSON.parse(raw);if(typeof x.text!=='string'||x.text.length>12000||x.tripId!==undefined&&typeof x.tripId!=='string'||x.conversationToken!==undefined&&typeof x.conversationToken!=='string'||x.supersedes!==undefined&&typeof x.supersedes!=='string')return json({error:'Invalid request'},400);
   if(x.tripId&&!store.getTrip(x.tripId))return json({error:'Unknown trip'},404);
   const context=conversationForTrip(x.tripId),snapshot=context.resume(),generation=context.captureGeneration();
   if(context.hasActiveTurn()||(snapshot?.conversationToken??undefined)!==x.conversationToken)return json({status:'superseded'});
   const scope=speculationScope(x.tripId,x.conversationToken,generation);
   if(x.cancel===true){cancelSpeculation(scope);return json({status:'cancelled'});}
   if(!x.text.trim())return json({status:'ignored'});
   const speculationReservation=reserveSpeculation(scope);
   const userTexts=[...(snapshot?.messages??[]).filter(m=>m.role==='user').map(m=>m.content),x.text.trim()];
   const prior=context.load(x.conversationToken,userTexts),effective=context.tokenFor(prior)??x.conversationToken;
   const recorded=prior?.exchanges??[],offset=userTexts.length-1-recorded.length;
   const messages=userTexts.flatMap((content,index)=>{const e=recorded[index-offset];return index<userTexts.length-1&&e?.user===content?[{role:'user' as const,content},{role:'assistant' as const,content:e.assistant}]:[{role:'user' as const,content}];});
   const profile=store.getProfile(),memoryScope=profile.memoryEnabled?travelerContext()?.scope:undefined;
   const shared=memoryScope?await(await import('@/lib/busola-brain-memory.mjs')).readSharedBrief(memoryScope,{tripId:x.tripId,signal:request.signal}):null;
   const {activeClientProfileNotes}=await import('@/lib/client-profile-repository.mjs');const notes=activeClientProfileNotes(profile.clientProfile);
   notes.push(...(await import('@/lib/scoped-voice-turn')).voiceTurnJournal(x.tripId).previewContextNotes(x.text.trim(),x.supersedes));
   if(process.env.BUSOLA_SPECIALIST_TEAM==='1')notes.push(...(await import('@/lib/travel-team-state')).teamAdvisorNotes(x.tripId,loadPlannerState(x.tripId,effective)?.view.brief));
   request.signal.throwIfAborted();
   const id=crypto.randomUUID();await withSandboxRequest(id,()=>speculatePlannerDecision({speculationReservation,userTexts,messages,priorToken:prior?effective:undefined,tripId:x.tripId,requestId:id,signal:request.signal,assistantPersona:'Busola',acceptedPreferences:profile.memoryEnabled?readPreferences(profile):null,advisorNotes:notes,sharedMemory:shared?.status==='found'?{brief:shared.memory.brief,notes:shared.memory.notes,plan:null,pricesReadAt:null}:null,sharedMemoryUpdatedAt:shared?.status==='found'?shared.memory.updatedAt:undefined,sharedMemoryVersion:shared?.status==='found'?shared.version:undefined,compactInitial:process.env.BUSOLA_COMPACT_INITIAL_DECISION==='1'&&!prior&&!x.conversationToken,consultationFirst:process.env.BUSOLA_CONSULTATION_FIRST==='1',incrementalDecision:process.env.BUSOLA_INCREMENTAL_DECISION==='1',deferResearch:process.env.BUSOLA_CONCURRENT_ADVISOR==='1',onConsultation:async()=>true},scope));
   return json({status:'started'});
  }catch{return json({status:'unavailable'});}
 });
}
