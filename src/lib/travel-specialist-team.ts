/** Evidence-driven specialist collaboration, scoped to one research job.
 *
 * Four roles — flight, stay, transfer, activity — assess the SAME immutable
 * validated brief and the shared pool of already-sourced PlannerOffer
 * evidence (built upstream by sourceTripComponents/toPlannerOffers). Each
 * role performs its own bounded structured model call via the existing
 * Busola OmniRoute client (requestSandboxLLM), selecting ONLY among real
 * offer IDs and emitting rationale, cautions, and cross-role requirements.
 *
 * Roles run in parallel. The shared per-job board lets a later role observe
 * already-completed peer findings; no role sees in-flight peer state. The
 * final coordinator (recommendTravelPlan + validateAIPlanSelection) owns
 * schedule/budget/protected-tour reconciliation and all monetary arithmetic;
 * specialists do not invent prices, dates, titles, or URLs.
 *
 * Failure isolation: a role whose source lane returned no priced evidence
 * emits an explicit 'failed' finding rather than a successful empty one.
 * A model failure for one role does not stop its peers. An aborted signal
 * surfaces an AbortError to the caller.
 */
import type {PlannerBrief, PlannerKind, PlannerOffer} from './trip-planner-types';
import type {TravelAIModel} from './travel-ai-agent';
import type {PlannerLine} from './trip-planner-plan';
import type {SpecialistFinding, TravelTeamUpdate} from './travel-team-types';

const ROLES: readonly PlannerKind[] = ['flight', 'stay', 'transfer', 'activity'];
const LABEL: Record<PlannerKind, string> = {
  flight: 'Flights',
  stay: 'Stays',
  transfer: 'Transfers',
  activity: 'Experiences',
};

export interface SpecialistTeamInput {
  jobId: string;
  brief: PlannerBrief;
  offers: readonly PlannerOffer[];
  sourcedOptions: readonly PlannerLine[];
  signal: AbortSignal;
  /** Hermetic test seam. Falls back to the real gateway client. */
  runModel?: TravelAIModel;
  onUpdate?: (update: TravelTeamUpdate) => void;
  maxOutputTokens?: number;
  roleTimeoutMs?: number;
}

export interface SpecialistTeamResult {
  findings: SpecialistFinding[];
  /** Compact text lines to pass into the coordinator as additional notes. */
  coordinatorNotes: string[];
}

interface RoleOutput {
  offerIds: string[];
  rationale: string;
  cautions: string[];
  crossRoleRequirements: string[];
}

function roleOffers(offers: readonly PlannerOffer[], role: PlannerKind): PlannerOffer[] {
  return offers.filter(offer => offer.kind === role && typeof offer.id === 'string' && offer.id.trim().length > 0 && Number.isFinite(offer.amount) && offer.amount!==null && offer.amount>=0 && offer.semanticProof?.contract==='public-source-semantics-v1');
}

function activeRolesFor(brief: PlannerBrief): PlannerKind[] {
  if (brief.categories?.length) {
    const wanted = new Set(brief.categories);
    return ROLES.filter(role => wanted.has(role));
  }
  return [...ROLES];
}

function schemaFor(_role: PlannerKind, ids: string[]): Record<string, unknown> {
  const idSchema = ids.length
    ? {type: 'string', enum: ids}
    : {type: 'string', maxLength: 240};
  return {
    type: 'object',
    additionalProperties: false,
    required: ['offerIds', 'rationale', 'cautions', 'crossRoleRequirements'],
    properties: {
      offerIds: {
        type: 'array',
        maxItems: Math.min(6, Math.max(1, ids.length || 1)),
        items: idSchema,
      },
      rationale: {type: 'string', maxLength: 200},
      cautions: {type: 'array', maxItems: 2, items: {type: 'string', maxLength: 160}},
      crossRoleRequirements: {type: 'array', maxItems: 2, items: {type: 'string', maxLength: 160}},
    },
  };
}

function compactOffer(offer: PlannerOffer) {
  return {
    id: offer.id,
    title: (offer.title ?? '').slice(0, 160),
    amount: offer.amount,
    currency: offer.currency,
    basis: offer.basis,
    matched: offer.matched,
    fromPrice: offer.fromPrice,
    tags: Array.isArray(offer.tags) ? offer.tags.slice(0, 8) : [],
    sourceSlot: offer.sourceSlot ?? null,
    startsAt: offer.startsAt ?? null,
    endsAt: offer.endsAt ?? null,
    note: (offer.note ?? '').slice(0, 300),
    ownProductEvidence: offer.semanticProof ? [offer.semanticProof.productQuote,offer.semanticProof.unitQuote,offer.semanticProof.applicabilityQuote].filter(Boolean).join(' | ').slice(0,1000) : null,
  };
}

function peerSummary(findings: readonly SpecialistFinding[]) {
  return findings.map(finding => ({
    specialist: finding.specialist,
    status: finding.status,
    summary: finding.summary,
    offerIds: finding.offerIds,
    cautions: finding.cautions,
  }));
}

function sanitizeProvider(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed.length || trimmed.length > 120) return undefined;
  // Never surface anything that resembles a bearer token or supplier secret.
  if (/\b(?:bearer|key|token|secret|api[-_]?key|password)\b/i.test(trimmed)) return undefined;
  return trimmed;
}

function cloneSourcedOptions(lines: readonly PlannerLine[]): PlannerLine[] {
  return lines.map(line => ({...line, offer: line.offer ? {...line.offer} : null}));
}

function validateRoleOutput(value: unknown, ids: string[]): RoleOutput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('specialist_output_invalid');
  const record = value as Record<string, unknown>;
  const rawIds = Array.isArray(record.offerIds) ? record.offerIds : null;
  if (!rawIds) throw new Error('specialist_output_invalid');
  if (!rawIds.every(id => typeof id === 'string' && ids.includes(id))) throw new Error('specialist_evidence_invalid');
  const unique = [...new Set(rawIds as string[])];
  if (unique.length !== rawIds.length) throw new Error('specialist_evidence_duplicate');
  const rationale = typeof record.rationale === 'string' ? record.rationale.trim() : '';
  if (!rationale||rationale.length>200||rawIds.length>6||Object.keys(record).some(k=>!['offerIds','rationale','cautions','crossRoleRequirements'].includes(k))) throw new Error('specialist_output_invalid');
  for(const field of ['cautions','crossRoleRequirements'])if(!Array.isArray(record[field])||(record[field] as unknown[]).length>2||(record[field] as unknown[]).some(v=>typeof v!=='string'||!v.trim()||v.length>160))throw new Error('specialist_output_invalid');
  const cautions = Array.isArray(record.cautions)
    ? record.cautions.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map(entry => entry.trim())
    : [];
  const crossRoleRequirements = Array.isArray(record.crossRoleRequirements)
    ? record.crossRoleRequirements.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map(entry => entry.trim())
    : [];
  return {offerIds: unique as string[], rationale, cautions, crossRoleRequirements};
}

function policy(role: PlannerKind, brief: PlannerBrief): string {
  const destination = brief.destination ?? 'the destination';
  return [
    `You are the ${LABEL[role]} specialist on a collaborative travel planning team.`,
    `Focus strictly on the ${role} role. Choose only among the supplied offer IDs. Never invent, rewrite, or alter prices, titles, URLs, dates or amounts; the coordinator and validator perform all arithmetic and final selection.`,
    `Prefer evidence with matched=true over fromPrice=true. Flag any weak evidence in cautions (unmatched dates, published starting rate, unknown basis, missing price).`,
    `Express cross-role needs in plain language (for example: "arrival transfer must match outbound flight landing in ${destination}"); the coordinator will reconcile them against protected offers and the budget.`,
    'Protected pinnedInterests require their FULL requested experience, not a cheaper category-only substitute. Compare defining features with each own product title/evidence; do not borrow another listing card or traveler request as proof. Prefer full matches. If no full match exists leave that slot unselected and name the missing requirement in cautions. Price coverage alone never proves semantic suitability.',
    'Peer findings describe decisions already completed by other role specialists for this same job. Use them for consistency; never override your own evidence rules based on them.',
    'Never claim a booking, availability or price guarantee. Published rates remain estimates.',
    'Return compact JSON only, without formatting or hidden reasoning. Keep rationale under12words, at most2cautions under12words each, and at most1cross-role requirement under12words. Do not narrate the whole trip or restate prices; the coordinator handles the complete itinerary.',
  ].join('\n');
}

/** Run the four-role specialist collaboration once for a single research job.
 *  Idempotent; safe to call again with the same inputs. */
export async function runSpecialistTeam(input: SpecialistTeamInput): Promise<SpecialistTeamResult> {
  const {jobId, brief, offers, sourcedOptions, signal, onUpdate} = input;
  signal.throwIfAborted();

  const active = activeRolesFor(brief);
  const anyEvidence = offers.some(offer => active.includes(offer.kind));
  if (!active.length || !anyEvidence) return {findings: [], coordinatorNotes: []};

  const findings = new Map<PlannerKind, SpecialistFinding>();
  for (const role of active) {
    findings.set(role, {
      specialist: role,
      status: 'queued',
      summary: '',
      offerIds: [],
      cautions: [],
      elapsedMs: 0,
    });
  }

  let sequence = 0;
  const emit = (stage: TravelTeamUpdate['stage']) => {
    if (!onUpdate) return;
    sequence += 1;
    onUpdate({
      jobId,
      sequence,
      at: Date.now(),
      stage,
      specialists: [...findings.values()].map(finding => ({...finding, cautions: [...finding.cautions], offerIds: [...finding.offerIds]})),
      brief,
      sourcedOptions: cloneSourcedOptions(sourcedOptions),
    });
  };

  // Initial queued snapshot. This reflects actual state — no role has done
  // any work yet — and lets the UI render the team before any role starts.
  emit('researching');

  const caller: TravelAIModel = input.runModel ?? (async (messages, cancel, options) => {
    const module = await import('./busola-omniroute.mjs');
    return module.requestSandboxLLM(messages, cancel, options);
  });
  // Some admitted providers count their reasoning inside the output budget.
  // Leave room for a complete structured answer rather than truncating after thought.
  const maxTokens = input.maxOutputTokens ?? 1200;

  const runRole = async (role: PlannerKind): Promise<void> => {
    const started = performance.now();
    const current = findings.get(role)!;
    const pool = roleOffers(offers, role);
    const ids = pool.map(offer => offer.id);

    current.status = 'researching';
    emit('researching');

    if (!ids.length) {
      current.status = 'failed';
      current.summary = `No ${role} evidence was returned by the public sources for this trip.`;
      current.cautions = [`No ${role} sources produced priced evidence; this role is explicitly unavailable on this turn.`];
      current.elapsedMs = Math.round(performance.now() - started);
      emit('researching');
      return;
    }

    signal.throwIfAborted();
    try {
      const completedPeers = [...findings.values()].filter(finding => finding.specialist !== role && (finding.status === 'complete' || finding.status === 'failed'));
      const payload = {
        role,
        brief,
        offers: pool.map(compactOffer),
        allowedOfferIds: ids,
        peerFindings: peerSummary(completedPeers),
      };
      const messages = [
        {role: 'system', content: policy(role, brief)},
        {role: 'user', content: 'DATA\n' + JSON.stringify(payload)},
        {role: 'user', content: `As the ${LABEL[role]} specialist, pick the best existing ${role} IDs covering the relevant source slots (at most one per slot), with a very short rationale and only essential cautions/cross-role requirements. Return JSON only.`},
      ];
      current.status = 'reasoning';
      emit('researching');
      const roleSignal=AbortSignal.any([signal,AbortSignal.timeout(Math.max(1,Math.min(30000,input.roleTimeoutMs??25000)))]);
      let onAbort:()=>void=()=>{};
      const aborted=new Promise<never>((_resolve,reject)=>{onAbort=()=>reject(roleSignal.reason);if(roleSignal.aborted)onAbort();else roleSignal.addEventListener('abort',onAbort,{once:true});});
      let response:Awaited<ReturnType<TravelAIModel>>;
      try{response=await Promise.race([caller(messages,roleSignal,{maxTokens,jsonSchema:schemaFor(role,ids),reasoningEffort:'low'}),aborted]);}
      finally{roleSignal.removeEventListener('abort',onAbort);}
      signal.throwIfAborted();
      if (!response || typeof response.content !== 'string' || !response.content.trim()) {
        throw new Error('specialist_output_invalid');
      }
      let value: unknown;
      try {
       const trimmed=response.content.trim(),fenced=/^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
       const candidate=fenced?fenced[1]:trimmed;
       try{value=JSON.parse(candidate);}catch{value=JSON.parse(candidate.replace(/\\'/g,"'"));}
      }
      catch { throw new Error('specialist_output_invalid'); }
      let parsed:RoleOutput;
      try{parsed=validateRoleOutput(value,ids);}
      catch(error){await (response as {reportQuality?:(ok:boolean,reason?:string)=>Promise<void>}).reportQuality?.(false,'model_evidence_invalid');throw error;}
      await (response as {reportQuality?:(ok:boolean,reason?:string)=>Promise<void>}).reportQuality?.(true,'accepted');
      current.offerIds = parsed.offerIds;
      current.summary = parsed.rationale.slice(0, 600);
      current.cautions = [
        ...parsed.cautions.slice(0, 6),
        ...parsed.crossRoleRequirements.slice(0, 6).map(line => `Needs: ${line}`),
      ];
      const provider = sanitizeProvider(response.provider);
      if (provider) current.provider = provider;
      current.status = 'complete';
      current.elapsedMs = Math.round(performance.now() - started);
      emit('researching');
    } catch (error) {
      // Re-raise an abort so Promise.all rejects deterministically and the
      // caller can surface a single AbortError. Isolated role failure, on
      // the other hand, must never block peers.
      if (signal.aborted) throw error;
      current.status = 'failed';
      current.elapsedMs = Math.round(performance.now() - started);
      const message = error instanceof Error && typeof error.message === 'string' ? error.message : 'unknown error';
      current.summary = `The ${role} specialist could not assess the evidence this turn (${message.slice(0, 160)}).`;
      if (!current.cautions.length) current.cautions = [`${role} evidence could not be reconciled on this turn.`];
      current.offerIds = [];
      emit('researching');
    }
  };

  // Two background assessments at a time leave capacity for the foreground.
  // Later roles read completed peer findings instead of every role seeing an empty board.
  let cursor=0;
  await Promise.all(Array.from({length:Math.min(2,active.length)},async()=>{
   for(;;){signal.throwIfAborted();const index=cursor++;if(index>=active.length)return;await runRole(active[index]);}
  }));
  signal.throwIfAborted();

  emit('coordinating');

  const outFindings = [...findings.values()].map(finding => ({
    ...finding,
    cautions: [...finding.cautions],
    offerIds: [...finding.offerIds],
  }));

  const coordinatorNotes = outFindings.map(finding => {
    const head = finding.status === 'complete'
      ? `${LABEL[finding.specialist]} specialist (team): ${finding.summary}`
      : `${LABEL[finding.specialist]} specialist (team) unavailable: ${finding.summary}`;
    const picks = finding.offerIds.length ? ` Preferred offer IDs: ${finding.offerIds.join(', ')}.` : '';
    const cautions = finding.cautions.length ? ` Cautions: ${finding.cautions.join(' | ')}` : '';
    return `${head}${picks}${cautions}`;
  });

  // Only the research route may declare completion after coordinated plan validation and CAS.
  return {findings: outFindings, coordinatorNotes};
}
