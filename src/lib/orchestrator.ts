/**
 * Orchestrator Agent (spec 5.1).
 *
 * Parses intent, selects specialist agents, runs them IN PARALLEL with Promise.allSettled,
 * respects AbortSignal and per-agent timeout, merges results, scores and ranks via ranking.ts,
 * enriches hotel/activity/restaurant results with place-intelligence, resolves conflicts,
 * populates activeAgents with actual runs (including elapsedMs, errors, mode),
 * sets dataModeSummary from real isLiveData values, and produces concise reply and spokenReply.
 *
 * Timing is recorded into timing.phases.
 */

import type { TripIntent, Category, ScoredOption, InventoryResult, SpecialistAgent, AgentRunOptions, AgentRunResult, TravelerProfile, PlaceIntelligence, OptionLabel } from '@/lib/contract';
import { parseIntentFromMessages } from '@/lib/intent';
import { getTravelClarifications } from '@/lib/travel-constraints';
import { classifyTurnPurpose, conversationFallback } from '@/lib/turn-purpose';
import { nearbyPlaces, resolvePlace } from '@/lib/place-intelligence';
import {
  resolveWeights,
  scoreOption,
  rankOptions,
  type ScoreWeights,
} from '@/lib/ranking';
import { DEFAULT_WEIGHTS, CATEGORIES } from '@/lib/contract';
import { agentFor } from '@/lib/suppliers';
import { generateClarifyingQuestions, explainOption } from '@/lib/explain';
import { selectAgents } from '@/lib/agents/registry';
import { hasQuotedPrice, hasDisplayPrice, formatQuotedPrice, priceEvidenceSummary } from '@/lib/price-display';
import { publicSearchIntent, searchRealTravel } from '@/lib/real-travel-search';
import type { OrchestratorResponse, SearchStatus } from '@/lib/contract';

export interface OrchestratorOptions {
  /** Public demo: configured API adapters first, real public-web fallback. */
  realData?: boolean;
  /** AbortSignal for the whole operation. */
  signal?: AbortSignal;
  /** Maximum time for any single agent to run (ms). */
  timeout?: number;
  /** Optional defaults for callers that use an options object. */
  adminConfig?: AdminConfigInput;
}

export interface AdminConfigInput {
  agentsEnabled?: Record<Category, boolean>;
  supplierMode?: Record<string, 'mock' | 'live'>;
  supplierPriority?: Partial<Record<Category, string[]>>;
  weights?: Partial<Record<keyof typeof DEFAULT_WEIGHTS, number>>;
  placeIntelligenceEnabled?: { tripadvisor: boolean; foursquare: boolean };
  conciergeEscalation?: { enabled: boolean; categories: Category[] };
}

function defaultSignal(): AbortSignal {
  return new AbortController().signal;
}

function isAdminEnabled(adminConfig: AdminConfigInput, category: Category): boolean {
  return adminConfig.agentsEnabled?.[category] !== false;
}

function modeFor(category: Category, agent: SpecialistAgent, adminConfig: AdminConfigInput): 'mock' | 'live' {
  // Any supplier for this agent in live mode switches the whole agent to live.
  if (adminConfig.supplierMode) {
    for (const name of agent.supplierNames) {
      if (adminConfig.supplierMode[name] === 'live') return 'live';
    }
  }
  return adminConfig.supplierMode?.[category] ?? 'mock';
}

function aborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'Agent failed without a message';
}

async function runWithTimeout(
  agent: SpecialistAgent,
  intent: TripIntent,
  runOptions: AgentRunOptions,
  timeoutMs: number,
): Promise<AgentRunResult> {
  const started = Date.now();
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  runOptions.signal.addEventListener('abort', forwardAbort, { once: true });
  if (runOptions.signal.aborted) controller.abort();

  const childOptions: AgentRunOptions = { ...runOptions, signal: controller.signal };
  const timeout = Math.max(1, timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      agent.search(intent, childOptions),
      new Promise<AgentRunResult>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve({
            category: agent.category,
            results: [],
            error: { code: 'AGENT_TIMEOUT', message: `Agent timed out after ${timeout} ms` },
            elapsedMs: Date.now() - started,
            mode: childOptions.mode,
          });
        }, timeout);
      }),
    ]);
    return {
      ...result,
      category: agent.category,
      elapsedMs: Math.max(result.elapsedMs, Date.now() - started),
      mode: result.mode ?? childOptions.mode,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    runOptions.signal.removeEventListener('abort', forwardAbort);
  }
}

function placeForResult(result: InventoryResult, enabled: boolean, near: string, rawText: string): PlaceIntelligence | null {
  // This resolver contains demo fixtures, not verified facts about live discoveries.
  if (!enabled || result.isLiveData) return null;
  const isPlaceShaped = result.category === 'hotel' || result.category === 'activity';
  if (!isPlaceShaped) return null;
  const restaurantIntent = /restaurant|seafood|dining|food|cuisine|waterfront seating/i.test(rawText);
  const category = result.category === 'hotel' ? 'hotel' : restaurantIntent ? 'restaurant' : 'activity';
  // Supplier titles are not canonical place records, so first try exact
  // resolution and then deterministic nearby fixture enrichment. A miss stays
  // null and ranking degrades honestly rather than inventing a rating.
  const resolved = resolvePlace(result.title, category, { label: near });
  if (resolved.ok) return resolved.data.place;
  const nearby = nearbyPlaces({ label: result.destination || near }, category, 1);
  if (nearby.ok && nearby.data.places[0]) return nearby.data.places[0];
  // Requests such as "near my hotel" can resolve the remembered neighborhood
  // but not a city. The fixture set uses London as the demo profile's home
  // city, so fall back to that known city centroid rather than claiming a
  // precise hotel anchor that was never supplied.
  const cityFallback = nearbyPlaces({ city: 'London' }, category, 1);
  return cityFallback.ok ? cityFallback.data.places[0] ?? null : null;
}

function refinementHint(priorAssistant: string): string {
  // Both surfaces share the written conversation history. Offer supported
  // refinements once, instead of alternating prompts or advertising an unused priority.
  return /lowest cost, best location, or easiest cancellation|refine these by changing the dates, budget, or destination/i.test(priorAssistant)
    ? ''
    : 'You can refine these by changing the dates, budget, or destination.';
}

function isWebSource(result: InventoryResult): boolean {
  return result.detail?.discoveryOnly === true || result.priceEvidence?.kind === 'web_observed';
}

function buildReply(options: ScoredOption[], intent: TripIntent, degraded: string[], priorAssistant = ''): string {
  const lines: string[] = [];
  if (intent.missing.length > 0) {
    const clarifier = generateClarifyingQuestions(intent)[0];
    return clarifier
      ? `I need one or two details before I can search. ${clarifier}`
      : 'I need one or two details before I can search.';
  }
  if (options.length === 0) {
    const clarifier = generateClarifyingQuestions(intent)[0];
    return clarifier
      ? `I could not find a strong match yet. ${clarifier}`
      : 'I could not find a strong match yet. I can widen dates, budget, or nearby areas if you want.';
  }

  const top = options[0];
  const basis = top.result.priceBasis.replace(/_/g, ' ');
  const discoveries = options.some(option => isWebSource(option.result));
  const noun = discoveries ? 'result' : 'option';
  lines.push(`I found ${options.length} ${noun}${options.length === 1 ? '' : 's'} for ${intent.categories.join(', ')}.`);
  lines.push(isWebSource(top.result)
    ? `Web page to explore: ${top.explanation}`
    : `Best overall fit: ${top.explanation}`);
  lines.push(hasDisplayPrice(top.result)
    ? `${hasQuotedPrice(top.result) ? 'Top quote' : 'Published online price'}: ${formatQuotedPrice(top.result)} ${basis}. ${priceEvidenceSummary(top.result) ?? ''}`
    : 'Price on request. Check the source page for rates and availability.');

  const alternative = options.find(option => option.result.category === top.result.category && option !== top);
  if (alternative) {
    lines.push(
      hasDisplayPrice(alternative.result)
        ? `Alternative: ${alternative.result.title}, ${formatQuotedPrice(alternative.result)} ${alternative.result.priceBasis.replace(/_/g, ' ')}. ${priceEvidenceSummary(alternative.result) ?? ''}`
        : `Alternative: ${alternative.result.title}, price on request.`,
    );
  }

  if (degraded.length > 0) lines.push(`Some supplier checks were unavailable: ${degraded.join('; ')}.`);
  const hint = refinementHint(priorAssistant);
  if (hint) lines.push(hint);
  return lines.join('\n');
}

function buildSpokenReply(options: ScoredOption[], intent: TripIntent, degraded: string[], priorAssistant = ''): string {
  if (intent.missing.length > 0) return generateClarifyingQuestions(intent).join(' ');
  if (options.length === 0) {
    const clarifier = generateClarifyingQuestions(intent)[0];
    return clarifier ? `I could not find a strong match yet. ${clarifier}` : 'I could not find a matching option yet.';
  }
  const top = options[0];
  const alt = options.find(option => option.result.category === top.result.category && option !== top);
  const status = degraded.length > 0 ? ' Some supplier checks were unavailable.' : '';
  const alternative = alt
    ? isWebSource(alt.result)
      ? ` Another web page to explore is ${alt.result.title}.`
      : ` A strong alternative is ${alt.result.title}.`
    : '';
  const hint = refinementHint(priorAssistant);
  const close = hint ? ` ${hint}` : '';
  const pricing = hasDisplayPrice(top.result)
    ? ` ${formatQuotedPrice(top.result)} ${top.result.priceBasis}. ${priceEvidenceSummary(top.result) ?? ''}`
    : ' Rates and availability need confirmation on the source page.';
  const lead = isWebSource(top.result)
    ? `I found ${options.length} results. A web page to explore is ${top.result.title}.`
    : `I found ${options.length} options. My top pick is ${top.result.title}.`;
  return `${lead}${alternative}${pricing}${status}${close}`;
}

function groupRankedByCategory(options: ScoredOption[]): Partial<Record<Category, ScoredOption[]>> {
  const grouped: Partial<Record<Category, ScoredOption[]>> = {};
  for (const option of options) (grouped[option.result.category] ??= []).push(option);
  return grouped;
}

/** Parse, run, enrich, score and rank a trip request. */
export async function orchestrate(
  messages: readonly { role: string; content: string }[],
  profile: TravelerProfile,
  adminConfig: AdminConfigInput = {},
  options: OrchestratorOptions = {},
): Promise<OrchestratorResponse> {
  const started = Date.now();
  const requestId = `request-${started}`;
  const signal = options.signal ?? defaultSignal();
  const phases: Record<string, number> = {};

  const parseStarted = Date.now();
  const lastUser = [...messages].reverse().find(message => message.role === 'user');
  const purpose = classifyTurnPurpose(lastUser?.content ?? '');
  // Meta turns are conversation, not trip fields. Otherwise a bare "Hello"
  // can be parsed as a destination and contaminate subsequent refinements.
  // No client-authored assistant content is used to decide admission or intent.
  const tripMessages = messages.filter(message => message.role === 'user' && classifyTurnPurpose(message.content) === 'search');
  const parsedIntent = parseIntentFromMessages(tripMessages, { profile });
  const intent = options.realData ? publicSearchIntent(parsedIntent, tripMessages.map(message => message.content)) : parsedIntent;
  phases.parseIntent = Date.now() - parseStarted;
  const focusedQuestions = getTravelClarifications(intent, { purpose: 'discovery', maxQuestions: 1 }).map(item => item.question);
  const clarifyingQuestions = focusedQuestions.length ? focusedQuestions : generateClarifyingQuestions(intent).slice(0, 1);

  if (purpose !== 'search' || intent.missing.length > 0) {
    const isConversation = purpose !== 'search';
    const priorAssistant = messages.filter(message => message.role === 'assistant').map(message => message.content).join('\n');
    const reply = isConversation ? conversationFallback(purpose) : buildReply([], intent, [], priorAssistant);
    const spokenReply = isConversation ? reply : buildSpokenReply([], intent, [], priorAssistant);
    return {
      requestId, intent,
      turnPurpose: isConversation ? purpose : 'clarification',
      searchStatus: isConversation ? 'not_run' : 'needs_details',
      activeAgents: [], options: [], byCategory: {}, reply, spokenReply,
      clarifyingQuestions: isConversation ? [] : clarifyingQuestions,
      trip: null, memoryUsed: [], dataModeSummary: { live: 0, mock: 0 },
      timing: { totalMs: Date.now() - started, phases },
      sandbox: true, transactions: 'disabled',
    };
  }

  const selected = selectAgents(intent, adminConfig);
  const selectedSet = new Set(selected);
  for (const category of intent.categories) {
    if (!selectedSet.has(category)) selected.push(category);
  }
  const activeAgents: OrchestratorResponse['activeAgents'] = [];
  const degraded: string[] = [];
  const timeoutMs = options.timeout ?? 8000;

  const runStarted = Date.now();
  const webBudget = options.realData ? { searches: 3, pages: 6, browserReads: 1 } : undefined;
  const pending = selected.map(async (category) => {
    const legacyAgent = agentFor(category);
    const agent: SpecialistAgent = options.realData
      ? { ...legacyAgent, search: (query, runOptions) => searchRealTravel(category, query, runOptions) }
      : legacyAgent;
    const mode = options.realData ? 'live' : modeFor(category, agent, adminConfig);
    if (!isAdminEnabled(adminConfig, category)) {
      activeAgents.push({ category, label: agent.label, mode, elapsedMs: 0, resultCount: 0, error: 'Skipped by admin configuration' });
      return null;
    }
    if (aborted(signal)) {
      activeAgents.push({ category, label: agent.label, mode, elapsedMs: 0, resultCount: 0, error: 'Cancelled' });
      return null;
    }
    try {
      const result = await runWithTimeout(agent, intent, { requestId, signal, mode, profile, webBudget }, timeoutMs);
      activeAgents.push({ category, label: agent.label, mode: result.mode, elapsedMs: result.elapsedMs, resultCount: result.results.length, error: result.error?.message });
      if (result.error) degraded.push(`${agent.label}: ${result.error.message}`);
      return result;
    } catch (error) {
      const message = errorMessage(error);
      activeAgents.push({ category, label: agent.label, mode, elapsedMs: Date.now() - runStarted, resultCount: 0, error: message });
      degraded.push(`${agent.label}: ${message}`);
      return null;
    }
  });
  const settled = await Promise.allSettled(pending);
  phases.agentExecution = Date.now() - runStarted;

  const scoringStarted = Date.now();
  const scored: ScoredOption[] = [];
  const byCategory: Partial<Record<Category, ScoredOption[]>> = {};
  let live = 0;
  let mock = 0;
  for (const entry of settled) {
    if (entry.status !== 'fulfilled' || !entry.value) continue;
    const result = entry.value;
    for (const inventory of result.results) {
      if (inventory.isLiveData) live += 1;
      else mock += 1;
      const place = placeForResult(inventory, adminConfig.placeIntelligenceEnabled !== undefined, intent.destination || intent.origin, intent.rawText);
      const option = scoreOption(inventory, place, profile, intent, adminConfig.weights);
      scored.push(option);
    }
  }
  phases.scoring = Date.now() - scoringStarted;

  const rankingStarted = Date.now();
  const rankedBase = rankOptions(scored, profile, intent, adminConfig.weights);
  const ranked: ScoredOption[] = rankedBase.map((option, index) => ({
    ...option,
    labels: isWebSource(option.result) ? [] : index === 0 ? ['recommended' as OptionLabel] : option.labels,
    explanation: explainOption(option, intent),
  }));
  // Category recommendations must use the same ranked objects as the main
  // recommendation, so package totals and category views cannot drift.
  const groupedRanked = groupRankedByCategory(ranked);
  for (const [category, values] of Object.entries(groupedRanked) as [Category, ScoredOption[]][]) {
    byCategory[category] = values;
  }
  phases.ranking = Date.now() - rankingStarted;
  const optionsWithErrors = [...ranked];
  const searchStatus: SearchStatus = optionsWithErrors.length > 0
    ? 'results'
    : degraded.length > 0 || activeAgents.some(agent => agent.error) ? 'unavailable' : 'no_results';
  const priorAssistant = messages.filter(message => message.role === 'assistant').map(message => message.content).join('\n');
  // An unavailable check is not evidence that there are no matching options.
  // Keep this truthful even when the conversational model is unavailable too.
  const unavailableReply = 'The supplier checks were unavailable, so I cannot confirm whether there are matching options. Please try this search again later.';
  const reply = searchStatus === 'unavailable' ? unavailableReply : buildReply(optionsWithErrors, intent, degraded, priorAssistant);
  const spokenReply = searchStatus === 'unavailable' ? unavailableReply : buildSpokenReply(optionsWithErrors, intent, degraded, priorAssistant);
  const memoryUsed = profile.memoryEnabled ? ['Traveler profile applied to deterministic ranking'] : [];

  return {
    requestId,
    intent,
    turnPurpose: 'search',
    searchStatus,
    activeAgents: activeAgents.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)),
    options: optionsWithErrors,
    byCategory,
    reply,
    spokenReply,
    clarifyingQuestions,
    trip: null,
    memoryUsed,
    dataModeSummary: { live, mock },
    timing: { totalMs: Date.now() - started, phases },
    sandbox: true,
    transactions: 'disabled',
  };
}
