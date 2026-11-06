import { createHash, randomBytes } from 'node:crypto';
import { CATEGORIES, type Category, type ScoredOption, type SearchStatus, type TripIntent, type PriceEvidence } from './contract';
import { hasQuotedPrice, validatedPriceEvidence } from './price-display';

export interface ConversationOption {
  position: number;
  title: string;
  category: Category;
  provenance: 'mock' | 'web_discovery' | 'web_observed' | 'supplier_reported' | 'unknown';
  priceEvidence?: PriceEvidence;
  quotedPrice: { amount: number; currency: string; basis: string } | null;
  supplierProductId?: string;
  supplierName?: string;
  destination?: string;
}

export interface ConversationOptionsQuery {
  origin?: string;
  destination?: string;
  startDate?: string;
  endDate?: string;
  travelerCount?: number;
  categories: Category[];
}

export interface TrustedConversationContext {
  exchanges: { user: string; assistant: string }[];
  options: ConversationOption[];
  savedAt: number;
  searchStatus: SearchStatus;
  optionsObservedAt: number | null;
  optionsQuery: ConversationOptionsQuery | null;
}

export interface SaveConversationContext {
  userTexts: readonly string[];
  reply: string;
  prior?: TrustedConversationContext | null;
  options: readonly ScoredOption[];
  searchStatus: SearchStatus;
  intent?: TripIntent;
}

export const CONVERSATION_CONTEXT_LIMITS = Object.freeze({
  ttlMs: 15 * 60 * 1000,
  maxEntries: 128,
  maxTotalBytes: 2 * 1024 * 1024,
  maxEntryBytes: 16 * 1024,
  maxExchanges: 8,
  maxOptions: 5,
  maxMessageChars: 1800,
});

type Limits = typeof CONVERSATION_CONTEXT_LIMITS;
type StoreConfig = Partial<{ [K in keyof Limits]: number }> & {
  now?: () => number;
  randomToken?: () => string;
};
type Entry = { digest: string; expiresAt: number; bytes: number; context: TrustedConversationContext };
const STATUSES = new Set<SearchStatus>(['not_run', 'needs_details', 'results', 'no_results', 'unavailable']);
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function boundedText(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= limit ? value : undefined;
}

function historyDigest(texts: readonly string[]): string | null {
  if (!Array.isArray(texts) || texts.length > 80 || texts.some(text => typeof text !== 'string' || text.length > 16000)) return null;
  const encoded = JSON.stringify(texts);
  if (Buffer.byteLength(encoded, 'utf8') > 200000) return null;
  // JSON encoding preserves boundaries and exact case/spacing, unlike joining.
  return createHash('sha256').update(encoded).digest('hex');
}

function querySnapshot(intent?: TripIntent): ConversationOptionsQuery | null {
  if (!intent || typeof intent !== 'object') return null;
  const query: ConversationOptionsQuery = {
    categories: Array.isArray(intent.categories) ? CATEGORIES.filter(category => intent.categories.includes(category)) : [],
  };
  for (const key of ['origin', 'destination'] as const) {
    const value = boundedText(intent[key], 160);
    if (value) query[key] = value;
  }
  for (const key of ['startDate', 'endDate'] as const) {
    const value = boundedText(intent[key], 10);
    if (value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value)) query[key] = value;
  }
  if (Number.isSafeInteger(intent.travelerCount) && intent.travelerCount > 0 && intent.travelerCount <= 10000) query.travelerCount = intent.travelerCount;
  return query;
}

function optionSnapshots(options: readonly ScoredOption[], limit: number): ConversationOption[] {
  if (!Array.isArray(options)) return [];
  const snapshots: ConversationOption[] = [];
  // Original display order is authoritative. Invalid records leave a gap; do
  // not renumber a surviving item into a different ordinal or category slice.
  for (const [index, option] of options.slice(0, limit).entries()) {
    const result = option?.result;
    if (!result || typeof result !== 'object' || !CATEGORIES.includes(result.category)) continue;
    const title = boundedText(result.title, 240);
    if (!title) continue;
    const discovery = result.detail?.discoveryOnly === true;
    const evidence = validatedPriceEvidence(result);
    const provenance: ConversationOption['provenance'] = evidence?.kind === 'web_observed' ? 'web_observed' : discovery ? 'web_discovery'
      : result.isLiveData === false ? 'mock' : result.isLiveData === true ? 'supplier_reported' : 'unknown';
    const currency = boundedText(result.currency, 3);
    const basis = boundedText(result.priceBasis, 80);
    const quotedPrice = !discovery && provenance !== 'unknown' && currency && /^[A-Za-z]{3}$/.test(currency) && basis &&
      typeof result.priceAmount === 'number' && hasQuotedPrice(result)
      ? { amount: result.priceAmount, currency: currency.toUpperCase(), basis } : null;
    const snapshot: ConversationOption = { position: index + 1, title, category: result.category, provenance, quotedPrice };
    if (evidence) snapshot.priceEvidence = { ...evidence, sourceTitle: evidence.sourceTitle.slice(0, 240), excerpt: evidence.excerpt.slice(0, 512) };
    for (const [key, max] of [['supplierProductId', 160], ['supplierName', 120], ['destination', 160]] as const) {
      const value = boundedText(result[key], max);
      if (value) snapshot[key] = value;
    }
    // Retain only the bounded validated price evidence; other supplier payload
    // fields never establish current availability or cancellation claims.
    snapshots.push(snapshot);
  }
  return snapshots;
}

export function createConversationContextStore(config: StoreConfig = {}) {
  const limits = { ...CONVERSATION_CONTEXT_LIMITS } as { -readonly [K in keyof Limits]: number };
  for (const key of Object.keys(limits) as (keyof Limits)[]) {
    const value = config[key] ?? limits[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > CONVERSATION_CONTEXT_LIMITS[key]) throw new Error(`Invalid conversation context limit: ${key}`);
    limits[key] = value;
  }
  const now = config.now ?? Date.now;
  const randomToken = config.randomToken ?? (() => randomBytes(32).toString('base64url'));
  const entries = new Map<string, Entry>();
  // Only objects issued by load can authorize carrying earlier server output.
  // The exposed clone is never read back as authority, even if its caller edits it.
  const issued = new WeakMap<TrustedConversationContext, { token: string; entry: Entry }>();
  let totalBytes = 0;
  const remove = (token: string) => {
    const entry = entries.get(token);
    if (entry) { totalBytes -= entry.bytes; entries.delete(token); }
  };
  const excerpt = (text: string) => text.length <= limits.maxMessageChars
    ? text : `${text.slice(0, limits.maxMessageChars)} [truncated]`;

  function load(token: unknown, userTexts: readonly string[]): TrustedConversationContext | null {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token) || !Array.isArray(userTexts) || userTexts.length < 2 || !historyDigest(userTexts)) return null;
    const entry = entries.get(token);
    const time = now();
    if (!Number.isFinite(time) || !entry || entry.expiresAt <= time || entry.digest !== historyDigest(userTexts.slice(0, -1))) return null;
    const context = structuredClone(entry.context);
    if (context.optionsObservedAt !== null && context.optionsObservedAt + limits.ttlMs <= time) {
      context.options = []; context.optionsObservedAt = null; context.optionsQuery = null;
    }
    issued.set(context, { token, entry });
    // Reads neither extend TTL nor move a shared conversation head/eviction order.
    // TTL is logical expiry. Bounded expired entries are reclaimed on the next
    // successful save or process exit, not erased by a background timer.
    return context;
  }

  function save(input: SaveConversationContext, signal?: AbortSignal): string | null {
    if (signal?.aborted || !input || !Array.isArray(input.userTexts) || input.userTexts.length < 1 ||
        typeof input.reply !== 'string' || !input.reply.trim() || input.reply.length > 16000 || !STATUSES.has(input.searchStatus)) return null;
    const digest = historyDigest(input.userTexts);
    const time = now();
    if (!digest || !Number.isFinite(time)) return null;
    const issuedPrior = input.prior && issued.get(input.prior);
    const previous = issuedPrior && entries.get(issuedPrior.token) === issuedPrior.entry && issuedPrior.entry.expiresAt > time &&
      issuedPrior.entry.digest === historyDigest(input.userTexts.slice(0, -1)) ? issuedPrior.entry.context : null;
    const exchanges = [...(previous?.exchanges ?? []), {
      user: excerpt(input.userTexts[input.userTexts.length - 1]), assistant: excerpt(input.reply),
    }].slice(-limits.maxExchanges).map(exchange => ({ ...exchange }));
    const carry = input.searchStatus === 'not_run' || input.searchStatus === 'needs_details';
    const carryFresh = carry && previous?.optionsObservedAt !== null && previous?.optionsObservedAt !== undefined && previous.optionsObservedAt + limits.ttlMs > time;
    const context: TrustedConversationContext = {
      exchanges, savedAt: time, searchStatus: input.searchStatus,
      options: carry ? (carryFresh ? structuredClone(previous.options) : [])
        : input.searchStatus === 'results' ? optionSnapshots(input.options, limits.maxOptions) : [],
      optionsObservedAt: carry ? (carryFresh ? previous.optionsObservedAt : null) : time,
      optionsQuery: carry ? (carryFresh ? structuredClone(previous.optionsQuery) : null) : querySnapshot(input.intent),
    };
    const token = randomToken();
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token) || entries.has(token)) return null;
    const entry: Entry = { digest, expiresAt: time + limits.ttlMs, bytes: 0, context };
    const size = () => Buffer.byteLength(JSON.stringify({ token, digest, expiresAt: entry.expiresAt, context }), 'utf8');
    entry.bytes = size();
    while (entry.bytes > limits.maxEntryBytes && context.exchanges.length > 1) {
      context.exchanges.shift(); entry.bytes = size();
    }
    if (entry.bytes > limits.maxEntryBytes || entry.bytes > limits.maxTotalBytes || signal?.aborted) return null;
    // Commit only after the final cancellation check. Each save adds a new
    // immutable branch; old tokens can never be advanced by a late completion.
    for (const [key, value] of entries) if (value.expiresAt <= time) remove(key);
    while (entries.size >= limits.maxEntries || totalBytes + entry.bytes > limits.maxTotalBytes) remove(entries.keys().next().value!);
    entries.set(token, entry); totalBytes += entry.bytes;
    return token;
  }

  return Object.freeze({ load, save });
}

// In-process only: restart discards context; it is not traveler memory or a log.
export const conversationContextStore = createConversationContextStore();

// Shared validation/snapshot helpers for the separately scoped durable wrapper.
// The original in-memory store above retains its fixed 15-minute semantics.
export { historyDigest as conversationHistoryDigest, querySnapshot as snapshotConversationQuery, optionSnapshots as snapshotConversationOptions };
