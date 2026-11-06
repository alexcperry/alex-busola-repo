import type { AgentRunOptions, AgentRunResult, Category, TripIntent } from './contract';
import type { MarketCode } from './market-config';
import { qualifySupplierOperation, type SourceRight, type SupplierQualification, type SupplyOperation } from './supply-qualification';

/** Server-side integration seam for a firm's own inventory/repository system.
 * Register only configured adapters during server startup. Credentials belong
 * inside the adapter's existing server secret resolver, never in public config.
 */
export interface SupplierApiAdapter {
  id: string;
  categories: readonly Category[];
  /** Explicit supplier display names emitted by this adapter. No fuzzy matching. */
  supplierNames?: readonly string[];
  /** Reviewed server-side grants, never credentials or client-provided flags. */
  qualifications?: readonly SupplierQualification[];
  search(intent: TripIntent, options: AgentRunOptions): Promise<AgentRunResult>;
  /** Server-side lookup using the firm's existing supplier connection. A traveler
   * reference alone is not confirmation; this hook must query/validate the supplier.
   * Credentials remain inside the adapter, never supplied by this request.
   */
  verifyBooking?(request: SupplierBookingVerificationRequest, options: { signal: AbortSignal }): Promise<SupplierBookingResponse>;
}

export interface SupplierBookingScope {
  startDate?: string;
  endDate?: string;
  travelers?: number;
}
export interface SupplierBookingVerificationRequest {
  /** Canonical adapter ID or an explicitly configured supplier display name. */
  supplierId: string;
  reference: string;
  tripId: string;
  componentId: string;
  supplierProductId: string;
  /** Known dates/party from the server-owned component/trip; unknown fields omitted. */
  expectedScope?: SupplierBookingScope;
}
export interface SupplierBookingResponse {
  status: 'confirmed' | 'pending' | 'not_found' | 'cancelled';
  reference: string;
  supplierProductId: string;
  /** Timestamp of this supplier lookup, not an old cached booking receipt. */
  checkedAt: string;
  confirmationId?: string;
  /** Actual booked scope returned by the supplier lookup, never copied from request. */
  bookedScope?: SupplierBookingScope;
}
export interface SupplierBookingVerification extends SupplierBookingVerificationRequest {
  status: SupplierBookingResponse['status'] | 'not_configured' | 'unavailable' | 'mismatched';
  /** Time of this server lookup, not a browser-supplied confirmation date. */
  checkedAt: string;
  /** Preserves the supplier lookup timestamp separately from server completion. */
  supplierCheckedAt?: string;
  confirmationId?: string;
  bookedScope?: SupplierBookingScope;
  reason?: string;
}

const adapters = new Map<string, SupplierApiAdapter>();

export function registerSupplierApi(adapter: SupplierApiAdapter): () => void {
  if (!adapter.id.trim() || adapters.has(adapter.id)) throw new Error('Supplier API ID must be unique and nonempty.');
  adapters.set(adapter.id, adapter);
  return () => { if (adapters.get(adapter.id) === adapter) adapters.delete(adapter.id); };
}

export function supplierApisFor(category: Category): readonly SupplierApiAdapter[] {
  return [...adapters.values()].filter(adapter => adapter.categories.includes(category));
}

/** Explicit qualified selector for v3.2 integration. Legacy enumeration is retained
 * for existing callers; registration alone never establishes commercial access.
 * The caller must still validate returned offers and each handoff independently.
 */
export function qualifiedSupplierApisFor(category: Category, market: MarketCode, operation: SupplyOperation = 'discover',
  requiredRights: readonly SourceRight[] = ['display'], now = Date.now()): readonly SupplierApiAdapter[] {
  return supplierApisFor(category).filter(adapter => adapter.qualifications?.some(qualification =>
    qualifySupplierOperation(qualification, { supplierId: adapter.id, category, market }, operation, requiredRights, now).allowed));
}

function bookingAdapter(idOrName: string): SupplierApiAdapter | undefined {
  const exact = adapters.get(idOrName);
  if (exact) return exact;
  const key = idOrName.trim().toLocaleLowerCase('en');
  const matches = [...adapters.values()].filter(adapter => adapter.supplierNames?.some(name => name.trim().toLocaleLowerCase('en') === key));
  return matches.length === 1 ? matches[0] : undefined;
}

const scopeKeys = ['startDate', 'endDate', 'travelers'] as const;
function validBookingScope(scope: unknown): scope is SupplierBookingScope {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return false;
  const value = scope as Record<string, unknown>;
  if (Object.keys(value).some(key => !scopeKeys.includes(key as typeof scopeKeys[number]))) return false;
  for (const key of ['startDate', 'endDate'] as const) {
    const date = value[key];
    if (date !== undefined && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) return false;
  }
  if (value.travelers !== undefined && (!Number.isSafeInteger(value.travelers) || Number(value.travelers) < 1 || Number(value.travelers) > 10000)) return false;
  return !(typeof value.startDate === 'string' && typeof value.endDate === 'string' && value.endDate < value.startDate);
}

/** Verify after the traveler completes supplier checkout. This does not book,
 * pay, require another approval, or gate ordinary supplier links. Only a configured
 * server adapter's matched response can produce `confirmed`. No lookup available
 * means the caller retains traveler-reported status. Bind the request to the
 * authorized stored component before calling; do not trust client product IDs.
 */
export async function verifySupplierBooking(request: SupplierBookingVerificationRequest,
  options: { signal: AbortSignal; timeoutMs?: number }): Promise<SupplierBookingVerification> {
  // Snapshot nested scope too: callers must not change the target while a lookup runs.
  request = { ...request, ...(validBookingScope(request.expectedScope) ? { expectedScope: { ...request.expectedScope } } : {}) };
  options.signal.throwIfAborted();
  const finish = (status: SupplierBookingVerification['status'], reason?: string, supplierId = request.supplierId): SupplierBookingVerification =>
    ({ ...request, supplierId, status, checkedAt: new Date().toISOString(), ...(reason ? { reason } : {}) });
  if (![request.supplierId, request.reference, request.tripId, request.componentId, request.supplierProductId]
    .every(value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512)) return finish('unavailable', 'invalid_lookup_request');
  if (request.expectedScope !== undefined && !validBookingScope(request.expectedScope)) return finish('unavailable', 'invalid_lookup_request');
  const adapter = bookingAdapter(request.supplierId);
  if (!adapter?.verifyBooking) return finish('not_configured', 'supplier_lookup_not_configured', adapter?.id);
  const boundRequest = Object.freeze({ ...request, supplierId: adapter.id,
    ...(request.expectedScope ? { expectedScope: Object.freeze({ ...request.expectedScope }) } : {}) });
  const controller = new AbortController();
  const signal = AbortSignal.any([options.signal, controller.signal]);
  const timeoutMs = options.timeoutMs ?? 4500;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30000) return finish('unavailable', 'invalid_lookup_timeout', adapter.id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const lookupStartedAt = Date.now();
  try {
    const response = await Promise.race([
      adapter.verifyBooking(boundRequest, { signal }),
      new Promise<null>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs); }),
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(options.signal.reason ?? new Error('Booking lookup aborted'));
        options.signal.addEventListener('abort', abort, { once: true });
        if (options.signal.aborted) abort();
      }),
    ]);
    options.signal.throwIfAborted();
    if (!response) return finish('unavailable', 'supplier_lookup_timeout', adapter.id);
    if (!['confirmed', 'pending', 'not_found', 'cancelled'].includes(response.status) ||
      typeof response.checkedAt !== 'string' || !Number.isFinite(Date.parse(response.checkedAt)) ||
      (response.bookedScope !== undefined && !validBookingScope(response.bookedScope)) ||
      (response.confirmationId !== undefined && (typeof response.confirmationId !== 'string' || !response.confirmationId.trim() || response.confirmationId.length > 512))) {
      return finish('unavailable', 'invalid_supplier_response', adapter.id);
    }
    if (response.reference !== boundRequest.reference || response.supplierProductId !== boundRequest.supplierProductId) return finish('mismatched', 'supplier_response_does_not_match_component', adapter.id);
    // A current lookup may tolerate modest clock skew, never revive an old cached
    // confirmation or cancellation. The adapter must refresh before returning it.
    const supplierCheckedAt = Date.parse(response.checkedAt), clockSkewMs = 30000;
    if (supplierCheckedAt < lookupStartedAt - clockSkewMs || supplierCheckedAt > Date.now() + clockSkewMs) {
      return finish('unavailable', 'stale_supplier_lookup', adapter.id);
    }
    const bookedScope = response.bookedScope ? { ...response.bookedScope } : undefined;
    // A not-found lookup has no booking scope to return. Every existing booking
    // outcome must match all known requested fields before being applied here.
    if (response.status !== 'not_found') {
      for (const key of scopeKeys) {
        const expected = boundRequest.expectedScope?.[key];
        if (expected === undefined) continue;
        if (bookedScope?.[key] === undefined) return { ...finish('unavailable', 'supplier_booking_scope_incomplete', adapter.id),
          supplierCheckedAt: response.checkedAt, ...(bookedScope ? { bookedScope } : {}) };
        if (bookedScope[key] !== expected) return { ...finish('mismatched', 'supplier_booking_scope_does_not_match_component', adapter.id),
          supplierCheckedAt: response.checkedAt, bookedScope };
      }
    }
    return { ...finish(response.status, undefined, adapter.id), supplierCheckedAt: response.checkedAt,
      ...(bookedScope ? { bookedScope } : {}),
      ...(response.confirmationId ? { confirmationId: response.confirmationId } : {}) };
  } catch {
    options.signal.throwIfAborted();
    return finish('unavailable', 'supplier_lookup_failed', adapter.id);
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) options.signal.removeEventListener('abort', abort);
  }
}
