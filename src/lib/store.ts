/**
 * Request-bound traveler store. HTTP callers must use withTravelerSession.
 * SQLite provides single-host durability and immutable trip revisions; the old
 * deterministic memory container remains available only under NODE_ENV=test.
 */
import { travelerContext, type TravelerContext } from './traveler-session';
import { RepositoryError } from './traveler-repository.mjs';
import { sharedTripSnapshot } from './trip-sharing';
import {
  SANDBOX_NOTICE,
  emptyProfile,
  type AdminConfig,
  type BookingHandoffEvent,
  type Category,
  type InventoryResult,
  type MonitorSubscription,
  type TravelerProfile,
  type TripWorkspace,
} from '@/lib/contract';
import { defaultAdminConfig } from '@/lib/admin-config';
import { resetHandoffIds } from '@/lib/booking-handoff';
import { createMonitor, resetMonitorIds, type MonitorCheckRecord } from '@/lib/monitoring';
import { demoTravelerProfile } from '@/lib/traveler-memory';
import { addComponent, createTrip, resetWorkspaceIds } from '@/lib/trip-workspace';

/** Fixed seed clock. Every seeded timestamp derives from this, never from now. */
export const SEED_CLOCK = '2026-10-23T08:00:00.000Z';

export interface SandboxState {
  profile: TravelerProfile;
  trips: TripWorkspace[];
  config: AdminConfig;
  /** Every monitor check, material or not. Alerts live on the monitors. */
  monitorChecks: MonitorCheckRecord[];
  seededAt: string;
}

export interface SandboxSnapshot {
  readonly sandbox: true;
  readonly transactions: 'disabled';
  notice: string;
  seededAt: string;
  profile: TravelerProfile;
  trips: TripWorkspace[];
  /** Derived from the trips. Not a second copy of the monitor state. */
  monitors: MonitorSubscription[];
  /** Derived from the trips. Not a second copy of the booking events. */
  handoffEvents: BookingHandoffEvent[];
  monitorChecks: MonitorCheckRecord[];
  config: AdminConfig;
  volatility: {
    scope: 'per_process' | 'traveler_session';
    persisted: boolean;
    note: string;
  };
}

function deepClone<T>(value: T): T {
  const structured = (globalThis as { structuredClone?: <V>(input: V) => V }).structuredClone;
  if (typeof structured === 'function') return structured(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

/* ------------------------------------------------------------------------- */
/* Demo seed data                                                           */
/* ------------------------------------------------------------------------- */

interface DemoResultInput {
  supplierProductId: string;
  category: Category;
  supplierName: string;
  title: string;
  description: string;
  origin: string;
  destination: string;
  startDatetime: string;
  endDatetime: string;
  priceAmount: number;
  priceBasis: string;
  cancellationTerms: string;
  rating: number | null;
  reviewCount: number | null;
  detail?: Record<string, string | number | boolean | null>;
}

/**
 * DEMO DATA ONLY. Mock inventory for the seeded trip. Every record carries
 * `isLiveData: false` because no supplier was called (spec 15.2), and every
 * booking URL points at a sandbox placeholder rather than a live supplier.
 */
function demoResult(input: DemoResultInput): InventoryResult {
  return {
    requestId: 'seed_request_0001',
    category: input.category,
    supplierName: input.supplierName,
    supplierProductId: input.supplierProductId,
    title: input.title,
    description: input.description,
    origin: input.origin,
    destination: input.destination,
    startDatetime: input.startDatetime,
    endDatetime: input.endDatetime,
    travelerCount: 2,
    priceAmount: input.priceAmount,
    currency: 'GBP',
    priceBasis: input.priceBasis,
    availabilityStatus: 'available',
    cancellationTerms: input.cancellationTerms,
    rating: input.rating,
    reviewCount: input.reviewCount,
    imageUrls: [],
    bookingUrl: `https://sandbox.invalid/demo/${input.supplierProductId}`,
    bookingActionType: 'deep_link',
    isLiveData: false,
    sourceTimestamp: SEED_CLOCK,
    detail: input.detail,
  };
}

/**
 * DEMO DATA ONLY. A London trip for the seeded premium traveler. The itinerary
 * is deliberately clean, so the demo does not open on a warning. The seventh
 * component is a suggested alternative hotel that overlaps the shortlisted one,
 * which shows that a suggestion the traveler has not taken is not a conflict.
 */
function seedTrip(): TripWorkspace {
  let trip = createTrip(
    {
      tripId: 'trip_demo_london',
      title: 'London, design and seafood',
      destination: 'London, United Kingdom',
      startDate: '2026-11-12',
      endDate: '2026-11-15',
      travelers: 2,
      budget: { amount: 12000, currency: 'GBP' },
    },
    SEED_CLOCK,
  );

  const components: { id: string; status: 'suggested' | 'shortlisted' | 'selected'; result: InventoryResult }[] = [
    {
      id: 'cmp_demo_flight_out',
      status: 'selected',
      result: demoResult({
        supplierProductId: 'ba_bos_lhr_business',
        category: 'flight',
        supplierName: 'Busola Flight Mock',
        title: 'British Airways, Boston to London, business, direct',
        description: 'Overnight direct service in business, window seats in the forward cabin.',
        origin: 'BOS',
        destination: 'LHR',
        startDatetime: '2026-11-12T19:30:00.000Z',
        endDatetime: '2026-11-13T07:15:00.000Z',
        priceAmount: 3980,
        priceBasis: 'total',
        cancellationTerms: 'Changeable for a fee up to 24 hours before departure.',
        rating: 4.4,
        reviewCount: 1820,
        detail: { marketingCarrier: 'British Airways', alliance: 'oneworld', stops: 0, cabin: 'business' },
      }),
    },
    {
      id: 'cmp_demo_transfer_in',
      status: 'selected',
      result: demoResult({
        supplierProductId: 'transfer_lhr_marylebone',
        category: 'transfer',
        supplierName: 'Busola Transfer Mock',
        title: 'Private transfer, Heathrow to Marylebone',
        description: 'Meet and greet in arrivals, executive saloon, two cases.',
        origin: 'LHR',
        destination: 'Marylebone, London',
        startDatetime: '2026-11-13T07:50:00.000Z',
        endDatetime: '2026-11-13T08:45:00.000Z',
        priceAmount: 145,
        priceBasis: 'total',
        cancellationTerms: 'Free cancellation up to 12 hours before pickup.',
        rating: 4.8,
        reviewCount: 412,
        detail: { vehicleClass: 'executive saloon', meetAndGreet: true },
      }),
    },
    {
      id: 'cmp_demo_hotel',
      status: 'shortlisted',
      result: demoResult({
        supplierProductId: 'hotel_marylebone_design',
        category: 'hotel',
        supplierName: 'Busola Hotel Mock',
        title: 'Boutique design hotel, Marylebone',
        description: 'Thirty eight rooms, architect led interiors, quiet courtyard side rooms.',
        origin: 'London',
        destination: 'Marylebone, London',
        startDatetime: '2026-11-13T15:00:00.000Z',
        endDatetime: '2026-11-15T11:00:00.000Z',
        priceAmount: 1440,
        priceBasis: 'total for two nights',
        cancellationTerms: 'Free cancellation up to 48 hours before arrival.',
        rating: 4.7,
        reviewCount: 968,
        detail: { nights: 2, nightlyRate: 720, brandFamily: 'Design Hotels', roomType: 'courtyard king' },
      }),
    },
    {
      id: 'cmp_demo_dinner',
      status: 'shortlisted',
      result: demoResult({
        supplierProductId: 'activity_seafood_dinner',
        category: 'activity',
        supplierName: 'Busola Activity Mock',
        title: 'Seafood counter dinner, chef table for two',
        description: 'Day boat seafood, eight courses, counter seating facing the kitchen.',
        origin: 'London',
        destination: 'Marylebone, London',
        startDatetime: '2026-11-13T20:00:00.000Z',
        endDatetime: '2026-11-13T22:30:00.000Z',
        priceAmount: 180,
        priceBasis: 'per person',
        cancellationTerms: 'Free cancellation up to 48 hours before the sitting.',
        rating: 4.9,
        reviewCount: 311,
        detail: { cuisine: 'seafood', seating: 'chef counter', covers: 2 },
      }),
    },
    {
      id: 'cmp_demo_transfer_out',
      status: 'selected',
      result: demoResult({
        supplierProductId: 'transfer_marylebone_lhr',
        category: 'transfer',
        supplierName: 'Busola Transfer Mock',
        title: 'Private transfer, Marylebone to Heathrow',
        description: 'Executive saloon, timed against the afternoon departure.',
        origin: 'Marylebone, London',
        destination: 'LHR',
        startDatetime: '2026-11-15T10:30:00.000Z',
        endDatetime: '2026-11-15T11:30:00.000Z',
        priceAmount: 160,
        priceBasis: 'total',
        cancellationTerms: 'Free cancellation up to 12 hours before pickup.',
        rating: 4.8,
        reviewCount: 412,
        detail: { vehicleClass: 'executive saloon' },
      }),
    },
    {
      id: 'cmp_demo_flight_home',
      status: 'selected',
      result: demoResult({
        supplierProductId: 'ba_lhr_bos_business',
        category: 'flight',
        supplierName: 'Busola Flight Mock',
        title: 'British Airways, London to Boston, business, direct',
        description: 'Afternoon direct service in business, window seats in the forward cabin.',
        origin: 'LHR',
        destination: 'BOS',
        startDatetime: '2026-11-15T13:40:00.000Z',
        endDatetime: '2026-11-15T16:25:00.000Z',
        priceAmount: 2990,
        priceBasis: 'total',
        cancellationTerms: 'Changeable for a fee up to 24 hours before departure.',
        rating: 4.4,
        reviewCount: 1820,
        detail: { marketingCarrier: 'British Airways', alliance: 'oneworld', stops: 0, cabin: 'business' },
      }),
    },
    {
      id: 'cmp_demo_hotel_alt',
      status: 'suggested',
      result: demoResult({
        supplierProductId: 'hotel_notting_hill_townhouse',
        category: 'hotel',
        supplierName: 'Design Collection Mock',
        title: 'Design townhouse, Notting Hill',
        description: 'Twenty two rooms, garden suites, a short walk from the market.',
        origin: 'London',
        destination: 'Notting Hill, London',
        startDatetime: '2026-11-13T15:00:00.000Z',
        endDatetime: '2026-11-15T11:00:00.000Z',
        priceAmount: 1320,
        priceBasis: 'total for two nights',
        cancellationTerms: 'Free cancellation up to 72 hours before arrival.',
        rating: 4.6,
        reviewCount: 540,
        detail: { nights: 2, nightlyRate: 660, brandFamily: 'Design Hotels', roomType: 'garden suite' },
      }),
    },
  ];

  for (const entry of components) {
    const added = addComponent(
      trip,
      { result: entry.result, status: entry.status, componentId: entry.id },
      SEED_CLOCK,
    );
    trip = added.trip;
  }

  const flightOut = trip.components.find((component) => component.componentId === 'cmp_demo_flight_out');
  const hotel = trip.components.find((component) => component.componentId === 'cmp_demo_hotel');

  if (flightOut) {
    createMonitor(
      trip,
      flightOut,
      { kind: 'price_drop', baselineValue: flightOut.priceAmount, materialThreshold: 150, currency: 'GBP' },
      { monitorId: 'mon_demo_flight_price', now: SEED_CLOCK },
    );
  }
  if (hotel) {
    createMonitor(
      trip,
      hotel,
      { kind: 'availability', materialThreshold: 1, currency: 'GBP' },
      { monitorId: 'mon_demo_hotel_availability', now: SEED_CLOCK },
    );
  }

  trip.updatedAt = SEED_CLOCK;
  return trip;
}

/**
 * The deterministic seed. Called by the constructor and by `reset()`.
 *
 * The id sequences in the agent modules are reset here, so a reset reproduces
 * the same ids. The supplier registry is deliberately NOT reset: it is a
 * catalogue of adapter names announced at startup, not session state, and
 * clearing it would make an adapter's own supplier fail admin validation.
 */
export function seedState(): SandboxState {
  resetWorkspaceIds();
  resetMonitorIds();
  resetHandoffIds();
  return {
    profile: process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW === '1' || process.env.BUSOLA_SUPPLIER_MODE === 'live'
      ? { ...emptyProfile(), memoryEnabled: false } : demoTravelerProfile(SEED_CLOCK),
    trips: process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW === '1' || process.env.BUSOLA_SUPPLIER_MODE === 'live'
      ? [] : [seedTrip()],
    config: defaultAdminConfig(),
    monitorChecks: [],
    seededAt: SEED_CLOCK,
  };
}

/* ------------------------------------------------------------------------- */
/* The container                                                            */
/* ------------------------------------------------------------------------- */

const VOLATILITY_NOTE =
  'This state lives in one Next server process and is never written to disk. A restart or a reload clears it back to the deterministic demo seed.';

class SandboxStore {
  private state: SandboxState = seedState();

  /**
   * Returns everything to the deterministic seed, including the counter based
   * id sequences in the agent modules. This is the only supported way to
   * isolate tests from each other.
   */
  reset(): void {
    this.state = seedState();
  }

  /** Live reference, for the server's own mutators. Callers must not keep it. */
  getState(): SandboxState {
    return this.state;
  }

  /* Profile ---------------------------------------------------------------- */

  getProfile(): TravelerProfile {
    return deepClone(this.state.profile);
  }

  /** Replaces the stored profile. Consent screening belongs to traveler-memory. */
  setProfile(profile: TravelerProfile): TravelerProfile {
    this.state.profile = deepClone(profile);
    return deepClone(this.state.profile);
  }

  /* Trips ------------------------------------------------------------------ */

  listTrips(): TripWorkspace[] {
    return this.state.trips.map((trip) => deepClone(trip));
  }

  getTrip(tripId: string): TripWorkspace | null {
    const trip = this.state.trips.find((candidate) => candidate.tripId === tripId);
    return trip ? deepClone(trip) : null;
  }

  /**
   * Live reference to a stored trip, for the mutators that are documented as
   * mutating in place (`recordHandoff`, `createMonitor`, `checkMonitor`).
   */
  getTripRef(tripId: string): TripWorkspace | null {
    return this.state.trips.find((candidate) => candidate.tripId === tripId) ?? null;
  }

  /** Inserts or replaces a trip by id. */
  putTrip(trip: TripWorkspace): TripWorkspace {
    const stored = deepClone(trip);
    const index = this.state.trips.findIndex((candidate) => candidate.tripId === stored.tripId);
    if (index >= 0) this.state.trips[index] = stored;
    else this.state.trips.push(stored);
    return deepClone(stored);
  }

  removeTrip(tripId: string): boolean {
    const index = this.state.trips.findIndex((candidate) => candidate.tripId === tripId);
    if (index < 0) return false;
    this.state.trips.splice(index, 1);
    return true;
  }

  /* Monitors and checks ---------------------------------------------------- */

  /** Derived from the trips, so it cannot drift from them. */
  listMonitors(tripId?: string): MonitorSubscription[] {
    return this.state.trips
      .filter((trip) => tripId === undefined || trip.tripId === tripId)
      .flatMap((trip) => trip.monitors)
      .map((monitor) => deepClone(monitor));
  }

  /**
   * Records one monitor check. Sub threshold checks land here and nowhere else,
   * which is how a non alerting check is kept out of the alert list.
   */
  recordMonitorCheck(record: MonitorCheckRecord): MonitorCheckRecord {
    const stored = deepClone(record);
    this.state.monitorChecks.push(stored);
    return deepClone(stored);
  }

  listMonitorChecks(monitorId?: string): MonitorCheckRecord[] {
    return this.state.monitorChecks
      .filter((record) => monitorId === undefined || record.monitorId === monitorId)
      .map((record) => deepClone(record));
  }

  /* Booking handoff events ------------------------------------------------- */

  /** Derived from the trips, newest last. Never a second copy. */
  listHandoffEvents(tripId?: string): BookingHandoffEvent[] {
    return this.state.trips
      .filter((trip) => tripId === undefined || trip.tripId === tripId)
      .flatMap((trip) => trip.bookingEvents)
      .map((event) => deepClone(event));
  }

  /* Admin config ----------------------------------------------------------- */

  getConfig(): AdminConfig {
    return deepClone(this.state.config);
  }

  setConfig(config: AdminConfig): AdminConfig {
    this.state.config = deepClone(config);
    return deepClone(this.state.config);
  }

  /* Snapshot --------------------------------------------------------------- */

  /**
   * One deep cloned, self describing view for the UI. Mutating the result does
   * nothing to the stored state.
   */
  snapshot(): SandboxSnapshot {
    return {
      sandbox: true,
      transactions: 'disabled',
      notice: SANDBOX_NOTICE,
      seededAt: this.state.seededAt,
      profile: deepClone(this.state.profile),
      trips: this.listTrips(),
      monitors: this.listMonitors(),
      handoffEvents: this.listHandoffEvents(),
      monitorChecks: this.listMonitorChecks(),
      config: this.getConfig(),
      volatility: {
        scope: 'per_process',
        persisted: false,
        note: VOLATILITY_NOTE,
      },
    };
  }
}

export type { SandboxStore };

// Proposed sensitive values remain transient until the traveler confirms them.
// This queue is private, bounded and expires; it is not written to SQLite.
const pendingConsent = new Map<string, { expiresAt: number; items: TravelerProfile['pendingConsent'] }>();
function consentKey(context: TravelerContext): string { return JSON.stringify([context.scope.tenantId, context.scope.travelerId]); }
function pendingFor(context: TravelerContext): TravelerProfile['pendingConsent'] {
  const key = consentKey(context), row = pendingConsent.get(key);
  if (!row || row.expiresAt <= Date.now()) { pendingConsent.delete(key); return []; }
  return deepClone(row.items);
}
function rememberPending(context: TravelerContext, items: TravelerProfile['pendingConsent']): void {
  const key = consentKey(context);
  for (const [id, row] of pendingConsent) if (row.expiresAt <= Date.now()) pendingConsent.delete(id);
  if (!items.length) { pendingConsent.delete(key); return; }
  pendingConsent.delete(key);
  pendingConsent.set(key, { expiresAt: Date.now() + 15 * 60 * 1000, items: deepClone(items) });
  while (pendingConsent.size > 256) pendingConsent.delete(pendingConsent.keys().next().value!);
}

/** Private persisted facade; every database predicate includes server-owned scope. */
class TravelerStore {
  constructor(private context: TravelerContext) {}
  private read(kind: string, id: string) { return this.context.repository.read(this.context.scope, kind, id); }
  private list(kind: string): { id: string; version: number; value: any; createdAt: string; updatedAt: string }[] { return this.context.repository.list(this.context.scope, kind); }
  getProfile(): TravelerProfile & { storageVersion: number } {
    const row = this.read('profile', 'profile');
    return { ...(row?.value ?? { ...emptyProfile(), memoryEnabled: false }), pendingConsent: pendingFor(this.context), storageVersion: row?.version ?? 0 };
  }
  setProfile(profile: TravelerProfile & { storageVersion?: number }, expectedVersion?: number): TravelerProfile & { storageVersion: number } {
    const { storageVersion, pendingConsent: pending, ...value } = profile;
    if (pending.length > 64 || JSON.stringify(pending).length > 16000) throw new RepositoryError('Too many pending preference choices. Confirm or discard them first.', 413);
    const row = this.context.repository.write(this.context.scope, 'profile', 'profile', { ...value, pendingConsent: [] }, expectedVersion ?? storageVersion ?? 0);
    rememberPending(this.context, pending);
    return { ...row.value, pendingConsent: pendingFor(this.context), storageVersion: row.version };
  }
  eraseProfile(expectedVersion: number): TravelerProfile & { storageVersion: number } {
    const row = this.context.repository.eraseMemory(this.context.scope, expectedVersion, { ...emptyProfile(), memoryEnabled: false });
    rememberPending(this.context, []);
    return { ...row.value, storageVersion: row.version };
  }
  listTrips(): TripWorkspace[] { return this.list('trip').map(row => ({ ...row.value, version: row.version })); }
  getTrip(id: string): TripWorkspace | null { const row = this.read('trip', id); return row ? { ...row.value, version: row.version } : null; }
  getTripRef(id: string): TripWorkspace | null { return this.getTrip(id); }
  putTrip(trip: TripWorkspace & { version?: number }, expectedVersion?: number): TripWorkspace {
    const { version, ...value } = trip;
    const row = this.context.repository.write(this.context.scope, 'trip', trip.tripId, value, expectedVersion ?? version ?? 0);
    return { ...row.value, version: row.version };
  }
  removeTrip(id: string, expectedVersion?: number): boolean {
    return this.context.repository.erase(this.context.scope, 'trip', id, expectedVersion);
  }
  getTripVersions(id: string): { version: number; createdAt: string; trip: TripWorkspace }[] {
    return this.context.repository.versions(this.context.scope, 'trip', id).map((row: { version: number; createdAt: string; value: TripWorkspace }) => ({ version: row.version, createdAt: row.createdAt, trip: { ...row.value, version: row.version } }));
  }
  shareTrip(id: string, expectedVersion: number, expiresInSeconds?: number) {
    return this.context.repository.share(this.context.scope, id, expectedVersion, sharedTripSnapshot, expiresInSeconds);
  }
  revokeShare(id: string, token: string, expectedVersion: number): boolean {
    return this.context.repository.revokeShare(this.context.scope, id, token, expectedVersion);
  }
  getConversation<T = unknown>(id: string): T | null { return this.read('conversation', id)?.value ?? null; }
  saveConversation(id: string, value: unknown): void {
    const prior = this.read('conversation', id);
    this.context.repository.write(this.context.scope, 'conversation', id, value, prior?.version ?? 0);
  }
  removeConversation(id: string): void {
    const prior = this.read('conversation', id);
    if (prior) this.context.repository.erase(this.context.scope, 'conversation', id, prior.version);
  }
  listConversations<T = unknown>(): { id: string; value: T }[] { return this.list('conversation').map(row => ({ id: String(row.id), value: row.value })); }
  getConfig(): AdminConfig { return this.read('config', 'config')?.value ?? defaultAdminConfig(); }
  setConfig(config: AdminConfig): AdminConfig {
    const prior = this.read('config', 'config');
    return this.context.repository.write(this.context.scope, 'config', 'config', config, prior?.version ?? 0).value;
  }
  listMonitors(tripId?: string): MonitorSubscription[] { return this.listTrips().filter(t => !tripId || t.tripId === tripId).flatMap(t => t.monitors); }
  listHandoffEvents(tripId?: string): BookingHandoffEvent[] { return this.listTrips().filter(t => !tripId || t.tripId === tripId).flatMap(t => t.bookingEvents); }
  listMonitorChecks(monitorId?: string): MonitorCheckRecord[] { return this.list('monitor_check').map(row => row.value as MonitorCheckRecord).filter(r => !monitorId || r.monitorId === monitorId); }
  recordMonitorCheck(record: MonitorCheckRecord): MonitorCheckRecord {
    // Live monitoring remains gated separately. This persistence is private to the traveler.
    const id = `check_${Date.now()}_${globalThis.crypto.randomUUID()}`;
    this.context.repository.write(this.context.scope, 'monitor_check', id, record, 0); return deepClone(record);
  }
  getState(): SandboxState { return { profile: this.getProfile(), trips: this.listTrips(), config: this.getConfig(), monitorChecks: this.listMonitorChecks(), seededAt: '' }; }
  snapshot(): SandboxSnapshot {
    return { ...this.getState(), sandbox: true, transactions: 'disabled', notice: SANDBOX_NOTICE,
      monitors: this.listMonitors(), handoffEvents: this.listHandoffEvents(),
      volatility: { scope: 'traveler_session', persisted: true, note: 'Private cookie-bound traveler state persists in single-host SQLite. Losing the cookie loses access; cross-device sign-in is not implemented.' } };
  }
  reset(): void { throw new RepositoryError('Use explicit scoped deletion controls; global reset is unavailable.', 403); }
}
const testStore = new SandboxStore();
const testConversations = new Map<string, unknown>();
/** Existing tests may inject/reset the deterministic store; HTTP code cannot. */
export const store = new Proxy({} as TravelerStore & SandboxStore, {
  get(_target, property) {
    const context = travelerContext();
    if (context) {
      const scoped = new TravelerStore(context);
      const value = Reflect.get(scoped, property);
      return typeof value === 'function' ? value.bind(scoped) : value;
    }
    if (process.env.NODE_ENV !== 'test') throw new RepositoryError('HTTP store access requires withTravelerSession.', 403, 'scope_required');
    if (property === 'getConversation') return (id: string) => deepClone(testConversations.get(id) ?? null);
    if (property === 'saveConversation') return (id: string, value: unknown) => { testConversations.set(id, deepClone(value)); };
    if (property === 'removeConversation') return (id: string) => { testConversations.delete(id); };
    if (property === 'listConversations') return () => [...testConversations].map(([id, value]) => ({ id, value: deepClone(value) }));
    const value = Reflect.get(testStore, property);
    return typeof value === 'function' ? value.bind(testStore) : value;
  },
});
export function resetStore(): void { store.reset(); testConversations.clear(); pendingConsent.clear(); }
