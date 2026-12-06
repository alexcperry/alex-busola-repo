import {sameAcceptedTravelerTurns} from './travel-advisor-engagement';
/** Genuine specialist research with progressive evidence and bounded latest-brief reconciliation. */
import {NextResponse} from 'next/server';
import {withTravelerSession} from './traveler-session';
import {conversationForTrip} from './trip-conversation';
import {store} from './store';
import {loadPlannerState,savePlannerState,plannerTurn,cacheAdvisorResearch,type PlannerState} from './trip-planner-session';
import {createChatEventStream} from './chat-stream';
import {withSandboxRequest} from './sandbox-request-context.mjs';
import {compatibleResearch,saveTeamUpdate,teamWireUpdate} from './travel-team-state';
import type {PlannerOffer} from './trip-planner-types';
import type {TravelTeamUpdate} from './travel-team-types';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
const activitiesChanged=(a:PlannerState,b:PlannerState)=>b.view.ai?.action!=='answer'&&JSON.stringify([a.view.brief.interests,a.view.brief.pinnedInterests])!==JSON.stringify([b.view.brief.interests,b.view.brief.pinnedInterests]);
export async function handleTeamResearch(request:Request):Promise<Response>{
 return withTravelerSession(request,async()=>{
  let input:{conversationToken:string;tripId?:string};
  try {const raw=await request.text();if(raw.length>4096)throw Error();input=JSON.parse(raw);if(!input||typeof input.conversationToken!=='string'||input.tripId!==undefined&&typeof input.tripId!=='string')throw Error();}catch{return json({error:'Invalid research request.'},400);}
  if(input.tripId&&!store.getTrip(input.tripId))return json({error:'Trip not found.'},404);
  const context=conversationForTrip(input.tripId),initial=context.resume();
  if(!initial||initial.conversationToken!==input.conversationToken)return json({superseded:true},409);
  const initialState=loadPlannerState(input.tripId,initial.conversationToken);
  if(!initialState?.delegatedDecision)return json({error:'No research has been delegated.'},409);
  const generation=context.captureGeneration(),requestId=crypto.randomUUID(),leaseKey=`advisor-research-lease:${input.tripId??'general'}`;
  const lease=store.getConversation<{id:string;at:number}>(leaseKey);
  if(lease&&Date.now()-lease.at<280000)return json({error:'Research is already running.',researchStatus:'running',canResumeResearch:true,retryAfterMs:Math.max(1,280000-(Date.now()-lease.at))},429);
  store.saveConversation(leaseKey,{id:requestId,at:Date.now()});
  return createChatEventStream(request.signal,async(signal,progress,emitTeam)=>{
   const jobAbort=new AbortController();
   const deadline=AbortSignal.any([signal,jobAbort.signal,AbortSignal.timeout(260000)]);
   let checkpoint:Omit<PlannerState,'token'>|undefined,lastUpdate:TravelTeamUpdate|undefined,sequence=0;
   const stillOwned=()=>!deadline.aborted&&context.captureGeneration()===generation&&store.getConversation<{id:string}>(leaseKey)?.id===requestId;
   const update=(u:TravelTeamUpdate)=>{
    if(!stillOwned())return;
    const head=context.resume(),latest=head?loadPlannerState(input.tripId,head.conversationToken):null;
    if(latest&&!compatibleResearch(initialState.view.brief,latest.view.brief))return;
    // Root owns wire sequence across rebases; specialist passes remain independently testable.
    const next=teamWireUpdate({...u,stage:u.stage==='complete'?'coordinating':u.stage,jobId:requestId,sequence:++sequence});
    if(saveTeamUpdate(next,input.tripId,generation)){lastUpdate=next;emitTeam(next);}
   };
   const authorizationTimer=setInterval(()=>{
    if(context.captureGeneration()!==generation){jobAbort.abort(new Error('Trip context cleared.'));return;}
    const head=context.resume(),latest=head?loadPlannerState(input.tripId,head.conversationToken):null;
    if(latest&&(!latest.delegatedDecision||!compatibleResearch(initialState.view.brief,latest.view.brief)))jobAbort.abort(new Error('Research changed or was declined.'));
   },250);
   const retain=(next:Omit<PlannerState,'token'>)=>{if(stillOwned()){
    checkpoint=next;cacheAdvisorResearch(next);
    if(!lastUpdate&&next.view.sourcedOptions?.length)update({jobId:requestId,sequence:1,at:Date.now(),stage:'researching',brief:next.view.brief,sourcedOptions:next.view.sourcedOptions,specialists:(['flight','stay','transfer','activity'] as const).map(specialist=>({specialist,status:'queued' as const,summary:next.offers.some(o=>o.kind===specialist)?'Source evidence received; specialist comparison is pending.':'Awaiting source evidence.',offerIds:[],cautions:[],elapsedMs:0}))});
    else if(lastUpdate?.specialists.every(s=>s.status==='queued')&&next.view.sourcedOptions?.length)update({...lastUpdate,at:Date.now(),sourcedOptions:next.view.sourcedOptions,specialists:lastUpdate.specialists.map(s=>({...s,summary:next.offers.some(o=>o.kind===s.specialist)?'Source evidence received; specialist comparison is pending.':'Awaiting source evidence.'}))});
   }};
   class RebaseBeforeRecommendation extends Error {}
   const run=async(saved:PlannerState,snapshot:NonNullable<typeof initial>,reuseOnly=false)=>{
    let sourcePassCompleted=reuseOnly;let assistantBasisTokens=[snapshot.conversationToken];
    for(let revision=0;revision<3;revision++){
     try{
      const result=await withSandboxRequest(requestId,()=>plannerTurn({savedState:saved,resumeResearch:true,userTexts:snapshot.acceptedMessages.map(m=>m.content),messages:snapshot.messages,tripId:input.tripId,priorToken:snapshot.conversationToken,requestId,signal:deadline,reuseSourcedEvidenceOnly:sourcePassCompleted,onProgress:stage=>{if(stage==='building_itinerary')sourcePassCompleted=true;progress(stage);},onCheckpoint:retain,onTeamUpdate:update,
       beforeRecommendation:async()=>{
        const waitUntil=Date.now()+30000;
        while(context.hasActiveTurn()&&Date.now()<waitUntil){deadline.throwIfAborted();await new Promise<void>(resolve=>setTimeout(resolve,150));}
        const head=context.resume();
        if(head&&head.conversationToken!==snapshot.conversationToken&&!context.hasActiveTurn()&&sameAcceptedTravelerTurns(snapshot.messages,head.messages)){assistantBasisTokens.push(head.conversationToken);snapshot=head;return;}
        if(context.hasActiveTurn()||head?.conversationToken!==snapshot.conversationToken)throw new RebaseBeforeRecommendation();
       }}));
      return {...result,basis:snapshot,assistantBasisTokens:[...new Set(assistantBasisTokens)].slice(-8)};
     }catch(error){
      if(!(error instanceof RebaseBeforeRecommendation))throw error;
      const head=context.resume(),latest=head?loadPlannerState(input.tripId,head.conversationToken):null;
      if(!head||!latest?.delegatedDecision||!checkpoint||!compatibleResearch(initialState.view.brief,latest.view.brief))throw error;
      const changedActivities=activitiesChanged(saved,latest);
      if(changedActivities)sourcePassCompleted=false;
      saved={...latest,offers:checkpoint.offers.filter(o=>!changedActivities||o.kind!=='activity'),teamAssessment:checkpoint.teamAssessment,priceContract:checkpoint.priceContract,sourceTrace:checkpoint.sourceTrace,
       view:{...latest.view,plan:null,pricesReadAt:checkpoint.view.pricesReadAt,researchPending:true},previousPlan:latest.view.plan??latest.previousPlan};
      snapshot=head;assistantBasisTokens=[head.conversationToken];
     }
    }
    throw new Error('Trip brief is still changing; research remains resumable.');
   };
   try{
    update({jobId:requestId,sequence:0,at:Date.now(),stage:'researching',brief:initialState.view.brief,sourcedOptions:[],specialists:(['flight','stay','transfer','activity'] as const).map(specialist=>({specialist,status:'queued' as const,summary:'Research delegated; checking the traveler brief.',offerIds:[],cautions:[],elapsedMs:0}))});
    let basis=initial,sourceBasis=initialState,result=await run(initialState,basis);
    basis=result.basis;sourceBasis=loadPlannerState(input.tripId,basis.conversationToken)??sourceBasis;
    if(!stillOwned())return json({superseded:true},409);
    cacheAdvisorResearch(result.state);
    // New preferences/budget cannot discard compatible source work or let old plans overwrite new facts.
    for(let pass=0;pass<3;pass++){
     const waitUntil=Date.now()+30000;
     while(context.hasActiveTurn()&&Date.now()<waitUntil){
      deadline.throwIfAborted();await new Promise<void>(resolve=>setTimeout(resolve,150));
     }
     if(context.hasActiveTurn())return json({superseded:true,sourcesRetained:true,canResumeResearch:true,researchStatus:'resumable'},409);
     deadline.throwIfAborted();if(!stillOwned())return json({superseded:true},409);
     const head=context.resume();if(!head)return json({superseded:true,sourcesRetained:true},409);
     if(head.conversationToken!==basis.conversationToken&&sameAcceptedTravelerTurns(basis.messages,head.messages)){result.assistantBasisTokens.push(head.conversationToken);basis=head;}
     if(head.conversationToken!==basis.conversationToken){
      const latest=loadPlannerState(input.tripId,head.conversationToken);
      if(!latest||!latest.delegatedDecision||!compatibleResearch(initialState.view.brief,latest.view.brief))return json({superseded:true,sourcesRetained:true,canResumeResearch:true},409);
      const requireActivities=activitiesChanged(sourceBasis,latest);
      const offers=result.state.offers.filter((o:PlannerOffer)=>!requireActivities||o.kind!=='activity');
      const saved:PlannerState={...latest,offers,teamAssessment:result.state.teamAssessment,delegatedDecision:latest.delegatedDecision??initialState.delegatedDecision,
       sourceTrace:result.state.sourceTrace,priceContract:result.state.priceContract,
       view:{...latest.view,plan:null,pricesReadAt:result.state.view.pricesReadAt,researchPending:true},previousPlan:latest.view.plan??latest.previousPlan};
      basis=head;progress('building_itinerary');result=await run(saved,basis,!requireActivities);basis=result.basis;sourceBasis=loadPlannerState(input.tripId,basis.conversationToken)??latest;cacheAdvisorResearch(result.state);
      continue;
     }
     const token=result.response.researchPresentation==='silent_update'?basis.conversationToken:context.appendFinding({expectedToken:basis.conversationToken,generation,reply:result.response.reply,searchStatus:result.response.searchStatus??'results',options:result.response.options,intent:result.response.intent},deadline);
     if(token){savePlannerState(input.tripId,token,result.state);if(lastUpdate){const completed=teamWireUpdate({...lastUpdate,jobId:requestId,sequence:++sequence,stage:'complete',at:Date.now()});if(saveTeamUpdate(completed,input.tripId,generation))emitTeam(completed);}return json({...result.response,basisToken:basis.conversationToken,assistantBasisTokens:result.assistantBasisTokens,conversationToken:token,researchResult:true,researchStatus:'completed',priceTrace:result.traces});}
     // A foreground writer may own the same token. Do not bypass its active-turn fence.
     await new Promise<void>(resolve=>setTimeout(resolve,150));
    }
    return json({superseded:true,sourcesRetained:true,canResumeResearch:true,researchStatus:'resumable'},409);
   }catch(error){
    if(jobAbort.signal.aborted&&!signal.aborted)return json({superseded:true,cancelled:true,sourcesRetained:Boolean(checkpoint?.offers.length)},409);
    if(stillOwned()&&checkpoint){
     const head=context.resume(),latest=head?loadPlannerState(input.tripId,head.conversationToken):null;
     if(head&&latest?.delegatedDecision&&compatibleResearch(initialState.view.brief,latest.view.brief)){
      const changedActivities=activitiesChanged({...initialState,view:checkpoint.view},latest);
      const offers=checkpoint.offers.filter(o=>!changedActivities||o.kind!=='activity');
      const retainedIds=new Set(offers.map(o=>o.id));
      const retained={...latest,offers,teamAssessment:checkpoint.teamAssessment,priceContract:checkpoint.priceContract,sourceTrace:checkpoint.sourceTrace,pendingOperation:latest.pendingOperation??checkpoint.pendingOperation,
       view:{...latest.view,plan:null,pricesReadAt:checkpoint.view.pricesReadAt,researchPending:true,sourcedOptions:checkpoint.view.sourcedOptions?.filter(o=>Boolean(o.offer&&retainedIds.has(o.offer.id)))}};
      savePlannerState(input.tripId,head.conversationToken,retained);cacheAdvisorResearch(retained);
     }
    }
    if(deadline.aborted)throw error;
    console.warn(JSON.stringify({event:'busola_team_research_failed',requestId,code:error&&typeof error==='object'&&'code'in error?error.code:'unknown'}));
    return json({error:'The travel team could not finish. Your conversation and sourced findings are preserved.',requestId,researchStatus:'resumable',canResumeResearch:true,sourcesRetained:Boolean(checkpoint?.offers.length)},503);
   }finally{clearInterval(authorizationTimer);if(store.getConversation<{id:string}>(leaseKey)?.id===requestId)store.removeConversation(leaseKey);}
  });
 });
}
