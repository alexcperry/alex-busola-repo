/** Read-only travel research runs independently of the foreground conversation. */
import {NextResponse} from 'next/server';
import {allowedOrigin,sandboxEnabled} from '@/lib/sandbox-guard.mjs';
import {withTravelerSession} from '@/lib/traveler-session';
import {conversationForTrip} from '@/lib/trip-conversation';
import {store} from '@/lib/store';
import {loadPlannerState,savePlannerState,plannerTurn,cacheAdvisorResearch} from '@/lib/trip-planner-session';
import {withSandboxRequest} from '@/lib/sandbox-request-context.mjs';
import {createChatEventStream} from '@/lib/chat-stream';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(request:Request){
 if(!sandboxEnabled(process.env)||process.env.BUSOLA_CONCURRENT_ADVISOR!=='1')return json({error:'Concurrent advisor is not enabled.'},404);
 if(!allowedOrigin(request.headers.get('origin'),process.env))return json({error:'Cross-origin request blocked.'},403);
 if(process.env.BUSOLA_SPECIALIST_TEAM==='1')return (await import('@/lib/travel-team-research-route')).handleTeamResearch(request);
 return withTravelerSession(request,async()=>{
  let input:{conversationToken?:unknown;tripId?:string};
  try{const raw=await request.text();if(raw.length>4096)return json({error:'Request too large.'},413);input=JSON.parse(raw);if(!input||typeof input!=='object'||typeof input.conversationToken!=='string'||input.tripId!==undefined&&typeof input.tripId!=='string')throw Error();}catch{return json({error:'Invalid research request.'},400);}
  if(input.tripId&&!store.getTrip(input.tripId))return json({error:'Trip not found.'},404);
  const context=conversationForTrip(input.tripId),snapshot=context.resume();
  if(!snapshot||snapshot.conversationToken!==input.conversationToken)return json({superseded:true},409);
  const state=loadPlannerState(input.tripId,snapshot.conversationToken);
  if(!state?.delegatedDecision)return json({error:'No research has been delegated.'},409);
  const generation=context.captureGeneration(),requestId=crypto.randomUUID();
  const leaseKey='advisor-research-lease:'+ (input.tripId??'general');
  const lease=store.getConversation<{id:string;at:number}>(leaseKey);
  if(lease&&Date.now()-lease.at<280000)return json({error:'Research is already running.',researchStatus:'running',canResumeResearch:true,retryAfterMs:Math.max(1,280000-(Date.now()-lease.at))},429);
  store.saveConversation(leaseKey,{id:requestId,at:Date.now()});
  const execute=async(signal:AbortSignal,progress:(stage:string)=>void)=>{
   let checkpoint:Omit<import('@/lib/trip-planner-session').PlannerState,'token'>|undefined;
   const retainCheckpoint=(next:Omit<import('@/lib/trip-planner-session').PlannerState,'token'>)=>{
    if(signal.aborted||context.captureGeneration()!==generation)return;
    checkpoint=next;cacheAdvisorResearch(next);
   };
   try{
    const result=await withSandboxRequest(requestId,()=>plannerTurn({savedState:state,resumeResearch:true,userTexts:snapshot.acceptedMessages.map(m=>m.content),messages:snapshot.messages,tripId:input.tripId,priorToken:snapshot.conversationToken,requestId,signal:AbortSignal.any([signal,AbortSignal.timeout(260000)]),onProgress:progress,onCheckpoint:retainCheckpoint}));
    signal.throwIfAborted();
    if(context.captureGeneration()!==generation)return json({superseded:true},409);
    // Preserve source work even when the traveler supplies another preference.
    // Never let an older job replace newer dates, budget, notes or transcript.
    cacheAdvisorResearch(result.state);
    const current=context.resume();
    if(current?.conversationToken!==snapshot.conversationToken)return json({superseded:true,sourcesRetained:true},409);
    if(context.hasActiveTurn())return json({superseded:true,sourcesRetained:true,canResumeResearch:true},409);
    const token=result.response.researchPresentation==='silent_update'?snapshot.conversationToken:context.appendFinding({expectedToken:snapshot.conversationToken,generation,reply:result.response.reply,searchStatus:result.response.searchStatus??'results',options:result.response.options,intent:result.response.intent},signal);
    if(!token)return json({superseded:true,sourcesRetained:true,canResumeResearch:true},409);
    savePlannerState(input.tripId,token,result.state);
    return json({...result.response,conversationToken:token,researchResult:true,researchStatus:'completed',priceTrace:result.traces});
   }catch(error){
    signal.throwIfAborted();
    if(checkpoint&&context.captureGeneration()===generation&&context.resume()?.conversationToken===snapshot.conversationToken){
     savePlannerState(input.tripId,snapshot.conversationToken,{...state,...checkpoint,delegatedDecision:state.delegatedDecision,view:{...checkpoint.view,researchPending:true}});
    }
    console.warn(JSON.stringify({event:'busola_background_research_failed',requestId,code:error&&typeof error==='object'&&'code'in error?error.code:'unknown'}));
    return json({error:'The research could not finish. Your conversation and source work are preserved. Resume when ready.',requestId,researchStatus:'resumable',canResumeResearch:true,sourcesRetained:Boolean(checkpoint?.offers.length)},503);
   }finally{if(store.getConversation<{id:string}>(leaseKey)?.id===requestId)store.removeConversation(leaseKey);}
  };
  return createChatEventStream(request.signal,execute);
 });
}
