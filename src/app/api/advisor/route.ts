import {withSandboxRequest} from '@/lib/sandbox-request-context.mjs';
/** Bounded event-driven adviser consultation; never a fabricated traveler turn. */
import {NextResponse} from 'next/server';
import {allowedOrigin,sandboxEnabled} from '@/lib/sandbox-guard.mjs';
import {withTravelerSession} from '@/lib/traveler-session';
import {conversationForTrip} from '@/lib/trip-conversation';
import {store} from '@/lib/store';
import {loadPlannerState,savePlannerState} from '@/lib/trip-planner-session';
import {currentTeam,compatibleResearch} from '@/lib/travel-team-state';
import {advisorEngagementEvent,type AdvisorLedger} from '@/lib/travel-advisor-engagement';
import {composeTeamCheckIn} from '@/lib/travel-advisor-checkin';
import {parseIntentFromMessages} from '@/lib/intent';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
export const dynamic='force-dynamic';export const runtime='nodejs';
export async function POST(request:Request){
 if(!sandboxEnabled(process.env)||process.env.BUSOLA_SPECIALIST_TEAM!=='1')return json({error:'Specialist advisor is not enabled.'},404);
 if(!allowedOrigin(request.headers.get('origin'),process.env))return json({error:'Cross-origin request blocked.'},403);
 return withTravelerSession(request,async()=>{
  let input:{conversationToken:string;jobId:string;tripId?:string};
  try{const raw=await request.text();if(raw.length>4096)throw Error();input=JSON.parse(raw);if(typeof input?.conversationToken!=='string'||typeof input?.jobId!=='string'||input.jobId.length>100||input.tripId!==undefined&&typeof input.tripId!=='string')throw Error();}catch{return json({error:'Invalid check-in request.'},400);}
  const context=conversationForTrip(input.tripId),snapshot=context.resume(),team=currentTeam(input.tripId);
  if(!snapshot||snapshot.conversationToken!==input.conversationToken||context.hasActiveTurn()||!team||team.jobId!==input.jobId||!['researching','coordinating'].includes(team.stage))return json({status:'superseded'});
  const last=snapshot.messages.at(-1);
  if(last?.role==='assistant'&&last.content.includes('?'))return json({status:'waiting'});
  const state=loadPlannerState(input.tripId,snapshot.conversationToken);
  if(!state||!compatibleResearch(state.view.brief,team.brief))return json({status:'waiting'});
  const lease=store.getConversation<{id:string}>(`advisor-research-lease:${input.tripId??'general'}`);
  if(lease?.id!==team.jobId)return json({status:'superseded'});
  const ledgerKey=`advisor-engagement:${team.jobId}`,ledger=store.getConversation<AdvisorLedger>(ledgerKey)??{events:[],published:0};
  const event=advisorEngagementEvent(team,snapshot.messages,ledger);if(!event)return json({status:'waiting'});
  // Reserve this exact event synchronously, before any inference awaits.
  store.saveConversation(ledgerKey,{...ledger,events:[...ledger.events,event.key].slice(-12),lastAttemptAt:Date.now(),...(event.reason==='research_continues'?{idleAttempts:{turn:snapshot.messages.filter(message=>message.role==='user').length,count:(ledger.idleAttempts?.turn===snapshot.messages.filter(message=>message.role==='user').length?ledger.idleAttempts.count:0)+1}}:{}),pendingEvent:{key:event.key,at:Date.now()}});
  const started=performance.now(),requestId=crypto.randomUUID();
  const generation=context.captureGeneration();
  try{
   const {activeClientProfileNotes}=await import('@/lib/client-profile-repository.mjs');
   const modelStarted=performance.now();
   const reply=await withSandboxRequest(requestId,()=>composeTeamCheckIn({brief:state.view.brief,team,messages:snapshot.messages,engagementReason:event.reason,profileNotes:activeClientProfileNotes(store.getProfile().clientProfile),signal:AbortSignal.any([request.signal,AbortSignal.timeout(32000)])}));
   const modelMs=Math.round(performance.now()-modelStarted);
   if(!reply)return json({status:'waiting',requestId,modelMs,elapsedMs:Math.round(performance.now()-started)});
   const current=currentTeam(input.tripId),activeLease=store.getConversation<{id:string}>(`advisor-research-lease:${input.tripId??'general'}`);
   if(!current||current.jobId!==team.jobId||!['researching','coordinating'].includes(current.stage)||activeLease?.id!==team.jobId)return json({status:'superseded'});
   if(context.resume()?.conversationToken!==snapshot.conversationToken||context.captureGeneration()!==generation||context.hasActiveTurn())return json({status:'superseded'});
   const token=context.appendFinding({expectedToken:snapshot.conversationToken,generation,reply,searchStatus:'not_run',options:[],intent:parseIntentFromMessages(snapshot.messages)},request.signal);
   if(!token)return json({status:'superseded'});
   const latestState=loadPlannerState(input.tripId,snapshot.conversationToken);
   if(latestState)savePlannerState(input.tripId,token,latestState);
   const reserved=store.getConversation<AdvisorLedger>(ledgerKey)??ledger;
   store.saveConversation(ledgerKey,{...reserved,published:reserved.published+1,lastPublishedAt:Date.now()});
   return json({status:'published',basisToken:snapshot.conversationToken,conversationToken:token,reply,requestId,modelMs,elapsedMs:Math.round(performance.now()-started),engagementReason:event.reason});
  }catch{return json({status:'waiting'});}
  finally{const latest=store.getConversation<AdvisorLedger>(ledgerKey);if(latest?.pendingEvent?.key===event.key)store.saveConversation(ledgerKey,{...latest,pendingEvent:undefined});}
 });
}
