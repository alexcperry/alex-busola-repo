import type {TravelTeamUpdate} from './travel-team-types';
export interface AdvisorLedger {events:string[];published:number;lastPublishedAt?:number;lastAttemptAt?:number;idleAttempts?:{turn:number;count:number};pendingEvent?:{key:string;at:number};}
export function travelerTurnCount(messages:readonly {role:string;content:string}[]):number{return messages.filter(message=>message.role==='user').length;}
/** Meaningful events, not a polling clock or transport sequence, permit a turn. */
export function advisorEngagementEvent(team:TravelTeamUpdate,messages:readonly {role:string;content:string}[],ledger?:AdvisorLedger):{key:string;reason:'delegation'|'traveler_answer'|'findings'|'research_continues'}|null{
 if(!['researching','coordinating'].includes(team.stage))return null;
 if(ledger?.pendingEvent&&Date.now()-ledger.pendingEvent.at<35000)return null;
 const last=messages.at(-1);if(last?.role==='assistant'&&(/[?？]/u.test(last.content)||/\b(?:tell me|let me know|share with me|I[’']d love to hear)\b/i.test(last.content)))return null;
 let quiet=false;for(const message of messages.filter(message=>message.role==='user')){
  if(/^\s*(?:stop|no thanks|not now|please wait|hold on)[.!\s]*$/i.test(message.content)||/\b(?:no more questions|stop asking|do not ask|don't ask|just (?:research|work|wait)|leave me (?:alone|in peace)|prefer (?:quiet|silence)|rather not chat)\b/i.test(message.content))quiet=true;
  if(/\b(?:you can ask|ask me (?:more|a question|questions)|let[’']?s (?:chat|talk)|happy to (?:chat|answer)|resume (?:the )?conversation)\b/i.test(message.content))quiet=false;
 }if(quiet)return null;
 const count=travelerTurnCount(messages),findings=team.specialists.filter(agent=>agent.status==='complete'&&agent.offerIds.length).map(agent=>agent.specialist+':'+agent.offerIds.slice().sort().join(',')).sort().join('|');
 const key=JSON.stringify([team.jobId,count,findings]);if(ledger?.events.includes(key)){
  // A slow search must not silence the adviser forever. The clock only offers
  // the AI a turn; it never creates speech or a fictional traveler message.
  // At most two idle opportunities without a new traveler answer, and never
  // while a question is unanswered (checked above).
  const idle=ledger.idleAttempts?.turn===count?ledger.idleAttempts.count:0;
  if(!ledger.lastAttemptAt||Date.now()-ledger.lastAttemptAt<12000||idle>=2)return null;
  return {key:JSON.stringify([team.jobId,count,'continuity',idle]),reason:'research_continues'};
 }
 return {key,reason:findings?'findings':ledger?.events.length?'traveler_answer':'delegation'};
}
export function sameAcceptedTravelerTurns(a:readonly {role:string;content:string}[],b:readonly {role:string;content:string}[]):boolean{
 return JSON.stringify(a.filter(message=>message.role==='user').map(message=>message.content))===JSON.stringify(b.filter(message=>message.role==='user').map(message=>message.content));
}
