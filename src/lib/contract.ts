/**
 * Busola Demo Sandbox — shared build contract.
 *
 * Every specialist agent, adapter, ranking input and UI surface uses these
 * types. Section numbers refer to the AI Travel Marketplace specification
 * version 1.0 handed over on 2026-10-23.
 *
 * Hard rules encoded here:
 *  - `isLiveData` is never defaulted to true. An adapter in mock mode must
 *    return false (spec 15.2: do not claim live inventory for mock data).
 *  - Tripadvisor and Foursquare signals are stored separately and are never
 *    averaged into one rating (spec 10.1).
 *  - `sourceTimestamp` and `sourceAttribution` travel with the record.
 */

export const CATEGORIES = [
  'hotel',
  'flight',
  'yacht',
  'cruise',
  'private_jet',
  'helicopter',
  'transfer',
  'car_rental',
  'ground_transport',
  'activity',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const BOOKING_ACTIONS = ['deep_link', 'redirect', 'request_to_book', 'quote_request'] as const;
export type BookingActionType = (typeof BOOKING_ACTIONS)[number];

export const AVAILABILITY = ['available', 'limited', 'on_request', 'unavailable'] as const;
export type AvailabilityStatus = (typeof AVAILABILITY)[number];

/** Evidence for a displayed price. A published web price is not a matched quote. */
export interface PriceEvidence {
  kind: 'web_observed' | 'supplier_quote';
  sourceUrl: string;
  sourceTitle: string;
  observedAt: string;
  excerpt: string;
  amount: number;
  currency: string;
  basis: string;
  isFromPrice: boolean;
  matchesRequest: boolean;
  taxes: 'included' | 'excluded' | 'unknown';
}

/** Spec 11.1 — normalized travel inventory result. */
export interface InventoryResult {
  requestId: string;
  category: Category;
  supplierName: string;
  supplierProductId: string;
  title: string;
  description: string;
  origin: string;
  destination: string;
  startDatetime: string;
  endDatetime: string;
  travelerCount: number;
  priceAmount: number;
  currency: string;
  /** e.g. "total", "per night", "per person", "estimate", "on request". */
  priceBasis: string;
  priceEvidence?: PriceEvidence;
  availabilityStatus: AvailabilityStatus;
  cancellationTerms: string;
  /** Supplier's own rating only. Never a Tripadvisor or Foursquare value. */
  rating: number | null;
  reviewCount: number | null;
  imageUrls: string[];
  bookingUrl: string;
  bookingActionType: BookingActionType;
  isLiveData: boolean;
  sourceTimestamp: string;
  /** Category-specific fields the UI may show. Never used for ranking. */
  detail?: Record<string, string | number | boolean | null>;
}

export const PLACE_CATEGORIES = ['restaurant', 'hotel', 'attraction', 'activity', 'nightlife', 'shopping'] as const;
export type PlaceCategory = (typeof PLACE_CATEGORIES)[number];

/** Spec 11.2 — unified place intelligence result. Sources stay separate. */
export interface PlaceIntelligence {
  canonicalPlaceId: string;
  placeName: string;
  tripadvisorLocationId: string;
  foursquarePlaceId: string;
  category: PlaceCategory;
  address: string;
  latitude: number;
  longitude: number;
  tripadvisorRating: number | null;
  tripadvisorReviewCount: number | null;
  tripadvisorSentimentSummary: string;
  tripadvisorReviewRecencyScore: number | null;
  travelerHighlights: string[];
  foursquareRating: number | null;
  foursquarePopularitySignal: number | null;
  foursquareAttributes: string[];
  distanceFromTripLocationKm: number | null;
  nearbyRelevanceScore: number;
  photoUrls: string[];
  /** Required attribution strings, rendered verbatim (spec 8.5, 9.1). */
  sourceAttribution: string[];
  isLiveData: boolean;
  sourceTimestamp: string;
}

/** Spec 3.1 — traveler profile. Consent-gated (spec 5.2, 15.1). */
export interface TravelerProfile {
  /** Verbatim traveler disclosures used by the advisor across trips. */
  advisorNotes?: string[];
  clientProfile?: import('./client-profile-types').ClientProfileSnapshot;
  /** Storage revision for compare-and-swap; distinct from profile schema version. */
  storageVersion?: number;
  version: number;
  updatedAt: string;
  memoryEnabled: boolean;
  preferredAirlines: string[];
  preferredAlliances: string[];
  cabinClass: string;
  seatPreference: string;
  preferredHotelBrands: string[];
  loyaltyPrograms: { program: string; tier: string; number: string | null }[];
  cuisinePreferences: string[];
  dietaryRestrictions: string[];
  preferredNeighborhoods: string[];
  tripPace: 'relaxed' | 'balanced' | 'packed' | '';
  budgetByCategory: Partial<Record<Category, { min: number; max: number; currency: string }>>;
  luxuryPreference: 'standard' | 'premium' | 'ultra_luxury' | '';
  companions: { name: string; relationship: string; notes: string }[];
  accessibilityNeeds: string[];
  interests: string[];
  dislikes: string[];
  pastTripFeedback: { subject: string; verdict: 'loved' | 'avoid'; note: string }[];
  /** Anything the traveler must confirm before storage (spec 5.2). */
  pendingConsent: { field: string; value: string; reason: string }[];
}

/** One scored, explainable option (spec 3.2, 10.2, 14.3). */
export interface ScoredOption {
  /** Opaque server-owned receipt, never proof supplied by a browser. */
  selectionToken?: string;
  result: InventoryResult;
  place: PlaceIntelligence | null;
  total: number;
  components: ScoreComponents;
  /** One sentence, traveler-facing (spec 10.5). */
  explanation: string;
  /** Which remembered preferences moved this option (spec 14.2). */
  memorySignals: string[];
  labels: OptionLabel[];
  confidence: 'high' | 'medium' | 'low';
}

/** Spec 10.2 — fixed default weights, admin-configurable (spec 16). */
export interface ScoreComponents {
  travelerPreferenceFit: number;
  priceValueFit: number;
  tripadvisorTrustSignal: number;
  foursquareGeographicRelevance: number;
  convenienceLogistics: number;
  flexibilityCancellation: number;
  supplierReliability: number;
}

export const DEFAULT_WEIGHTS: Record<keyof ScoreComponents, number> = {
  travelerPreferenceFit: 0.3,
  priceValueFit: 0.2,
  tripadvisorTrustSignal: 0.15,
  foursquareGeographicRelevance: 0.1,
  convenienceLogistics: 0.1,
  flexibilityCancellation: 0.1,
  supplierReliability: 0.05,
};

/** Spec 3.3 — the user stays in control, so every axis gets a label. */
export const OPTION_LABELS = [
  'recommended',
  'best_value',
  'lowest_price',
  'most_flexible',
  'most_premium',
  'fastest',
  'best_rated',
] as const;
export type OptionLabel = (typeof OPTION_LABELS)[number];

/** Client v3.2: explicit, correctable constraints; null means unknown, not a default. */
export type TravelProduct = Category | 'dining' | 'event' | 'package';
export type TravelBoard = 'room_only' | 'breakfast' | 'half_board' | 'full_board' | 'all_inclusive';
export type TravelConstraintField = 'origin' | 'destination' | 'startDate' | 'endDate' | 'nights'
  | 'travelerCount' | 'adults' | 'children' | 'childAges' | 'rooms' | 'board' | 'pace'
  | 'dietaryRequirements' | 'accessibilityNeeds' | 'noEarlyDepartures' | 'departureNotBefore'
  | 'directOnly' | 'budget' | 'cabinClass' | 'luxury' | 'requestedProducts';
export interface TravelConstraintEvidence {
  source: 'user';
  text: string;
  turn: number;
}
export interface TravelConstraintIssue {
  field: TravelConstraintField;
  code: 'invalid' | 'ambiguous' | 'conflict';
  message: string;
}
export interface TravelConstraints {
  version: 1;
  origin: string | null;
  destination: string | null;
  startDate: string | null;
  endDate: string | null;
  /** An explicitly supplied stay length; never a category default. */
  nights: number | null;
  dateWindow: string | null;
  travelerCount: number | null;
  adults: number | null;
  children: number | null;
  childAges: number[] | null;
  rooms: number | null;
  board: TravelBoard | null;
  pace: 'relaxed' | 'balanced' | 'packed' | null;
  dietaryRequirements: string[];
  accessibilityNeeds: string[];
  noEarlyDepartures: boolean | null;
  departureNotBefore: string | null;
  directOnly: boolean | null;
  budget: { amount: number; currency: string | null } | null;
  cabinClass: string | null;
  luxury: boolean | null;
  requestedProducts: TravelProduct[];
  /** Explicit restriction to a component, not authority to overwrite a whole trip. */
  editScope: { component: 'dining' | 'hotel' | 'flight' | 'activity'; reference: string } | null;
  evidence: Partial<Record<TravelConstraintField, TravelConstraintEvidence>>;
  issues: TravelConstraintIssue[];
}

/** Parsed trip request the orchestrator hands to specialist agents (spec 5.1). */
export interface TripIntent {
  /** Explicit traveler facts only; legacy default dates/counts are not evidence. */
  constraints?: TravelConstraints;
  rawText: string;
  categories: Category[];
  origin: string;
  destination: string;
  startDate: string;
  endDate: string;
  travelerCount: number;
  budget: { amount: number; currency: string } | null;
  cabinClass: string;
  luxury: boolean;
  directOnly: boolean;
  interests: string[];
  /** Only asked when a search genuinely cannot run (spec 4.1, 5.1). */
  missing: string[];
  confidence: 'high' | 'medium' | 'low';
}

/** What every specialist agent implements (spec 18.2: independently callable). */
export interface SpecialistAgent {
  category: Category;
  /** Display name shown in the active-agent strip (spec 14.1). */
  label: string;
  supplierNames: string[];
  search(intent: TripIntent, options: AgentRunOptions): Promise<AgentRunResult>;
}

export interface AgentRunOptions {
  /** Shared per-request upper bounds; decremented before public-web dispatch. */
  webBudget?: { searches: number; pages: number; browserReads: number };
  requestId: string;
  signal: AbortSignal;
  /** Admin mode per supplier (spec 16). Mock is the sandbox default. */
  mode: 'mock' | 'live';
  profile: TravelerProfile;
}

export interface AgentRunResult {
  category: Category;
  results: InventoryResult[];
  /** Set when the adapter could not return inventory (spec 15.3). */
  error?: { code: string; message: string };
  elapsedMs: number;
  mode: 'mock' | 'live';
}

/** Spec 4.2 — trip workspace. */
export interface TripWorkspace {
  /** Durable record revision for conditional mutations. */
  version?: number;
  tripId: string;
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  travelers: number;
  budget: { amount: number; currency: string } | null;
  components: TripComponent[];
  shortlist: string[];
  itinerary: ItineraryDay[];
  bookingEvents: BookingHandoffEvent[];
  monitors: MonitorSubscription[];
  createdAt: string;
  updatedAt: string;
}

export interface TripComponent {
  componentId: string;
  category: Category;
  title: string;
  supplierName: string;
  startDatetime: string;
  endDatetime: string;
  priceAmount: number;
  currency: string;
  status: 'suggested' | 'shortlisted' | 'selected' | 'handed_off' | 'confirmed';
  /** Self-report never confers supplier confirmation. */
  bookingProof?: 'unconfirmed' | 'traveler_reported' | 'supplier_confirmed';
  travelerReportedReference?: string;
  bookingVerification?: { status: 'confirmed' | 'pending' | 'not_found' | 'cancelled' | 'not_configured' | 'unavailable' | 'mismatched'; checkedAt: string; message?: string };
  /** Private current receipt from a server-side supplier lookup; never shared. */
  bookingReceipt?: {
    supplierId: string;
    reference: string;
    supplierProductId: string;
    checkedAt: string;
    supplierCheckedAt?: string;
    confirmationId?: string;
    bookedScope?: { startDate?: string; endDate?: string; travelers?: number };
  };
  /** Only set when a real confirmation arrives (spec 14.5). */
  confirmationReference: string | null;
  resultRef: InventoryResult;
}

export interface ItineraryDay {
  date: string;
  entries: { time: string; title: string; category: Category | 'note'; detail: string }[];
  conflicts: string[];
}

/** Spec 14.5 — handoff is recorded, never presented as a confirmed booking. */
export interface BookingHandoffEvent {
  eventId: string;
  tripId: string;
  componentId: string;
  category: Category;
  supplierName: string;
  actionType: BookingActionType;
  bookingUrl: string;
  /** handed_off means the traveler left for the supplier. Not a confirmation. */
  status: 'handed_off' | 'quote_requested' | 'awaiting_supplier' | 'traveler_reported' | 'confirmed_by_supplier';
  travelerReportedReference?: string;
  createdAt: string;
  priceAtHandoff: number;
  currency: string;
  priceBasis?: string;
  priceEvidence?: PriceEvidence;
}

/** Spec 5.6, 14.6 — monitoring. */
export interface MonitorSubscription {
  monitorId: string;
  tripId: string;
  category: Category;
  targetLabel: string;
  condition: MonitorCondition;
  createdAt: string;
  lastCheckedAt: string | null;
  active: boolean;
  alerts: MonitorAlert[];
}

export interface MonitorCondition {
  kind: 'price_drop' | 'price_change' | 'availability' | 'schedule_change' | 'new_match' | 'quote_followup';
  baselineValue: number | null;
  /** A change smaller than this is not material and must not alert (spec 5.6). */
  materialThreshold: number;
  currency: string;
}

export interface MonitorAlert {
  alertId: string;
  createdAt: string;
  /** What changed and why it may matter (spec 14.6). */
  whatChanged: string;
  whyItMatters: string;
  previousValue: number | null;
  currentValue: number | null;
  material: boolean;
}

/** Spec 16 — admin configuration. */
export interface AdminConfig {
  agentsEnabled: Record<Category, boolean>;
  supplierMode: Record<string, 'mock' | 'live'>;
  supplierPriority: Partial<Record<Category, string[]>>;
  weights: Record<keyof ScoreComponents, number>;
  placeIntelligenceEnabled: { tripadvisor: boolean; foursquare: boolean };
  conciergeEscalation: { enabled: boolean; categories: Category[] };
}

export type TurnPurpose = 'search' | 'clarification' | 'greeting' | 'help' | 'feedback' | 'discussion' | 'stop' | 'acknowledgment';
export type SearchStatus = 'not_run' | 'needs_details' | 'results' | 'no_results' | 'unavailable';

/** The single response shape the UI consumes. */
export type ConsultationEvent={requestId:string;turnId:string;revision:number;deliveryId:string;reply:string;kind:'consultation';question:boolean};
export interface OrchestratorResponse {
  consultationDeliveryId?:string;
  consultationFollowup?:'failure'|'clarification';
  pendingClarification?:string;
  planner?: import('./trip-planner-session').PlannerView;
  /** A retained plan updates the workspace without repeating its foreground acknowledgment. */
  researchPresentation?: 'silent_update';
  conciergeGuidance?: import('./concierge-guidance').ConciergeGuidance;
  requestId: string;
  /** Opaque in-memory dialogue receipt; never a booking or persistent-memory identifier. */
  conversationToken?: string;
  intent: TripIntent;
  /** Optional for older clients/fixtures; the orchestrator always supplies these. */
  turnPurpose?: TurnPurpose;
  searchStatus?: SearchStatus;
  /** Shown in the UI as the agents that actually ran (spec 14.1). */
  activeAgents: { category: Category; label: string; mode: 'mock' | 'live'; elapsedMs: number; resultCount: number; error?: string }[];
  options: ScoredOption[];
  /** Grouped per category so the UI can stream and compare (spec 14.3). */
  byCategory: Partial<Record<Category, ScoredOption[]>>;
  reply: string;
  spokenReply: string;
  clarifyingQuestions: string[];
  trip: TripWorkspace | null;
  memoryUsed: string[];
  dataModeSummary: { live: number; mock: number };
  timing: { totalMs: number; phases: Record<string, number> };
  sandbox: true;
  transactions: 'disabled';
}

export const SANDBOX_NOTICE =
  'Book and pay directly with the supplier. Busola keeps your itinerary and distinguishes saved plans from supplier-confirmed bookings.';

export function emptyProfile(): TravelerProfile {
  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    memoryEnabled: true,
    preferredAirlines: [],
    preferredAlliances: [],
    cabinClass: '',
    seatPreference: '',
    preferredHotelBrands: [],
    loyaltyPrograms: [],
    cuisinePreferences: [],
    dietaryRestrictions: [],
    preferredNeighborhoods: [],
    tripPace: '',
    budgetByCategory: {},
    luxuryPreference: '',
    companions: [],
    accessibilityNeeds: [],
    interests: [],
    dislikes: [],
    pastTripFeedback: [],
    pendingConsent: [],
  };
}

export function isCategory(value: unknown): value is Category {
  return typeof value === 'string' && (CATEGORIES as readonly string[]).includes(value);
}
