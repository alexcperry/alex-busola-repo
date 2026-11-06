'use client';

import { formatQuotedPrice, hasDisplayPrice, hasTotalPrice, isUnverifiedWebResult } from '@/lib/price-display';

import type { BookingHandoffEvent, TripComponent, TripWorkspace } from '@/lib/contract';
import {
  CATEGORY_TEXT,
  DataModeBadge,
  PriceEvidenceDetails,
  bookingActionLabel,
  formatClock,
  formatDate,
  formatDateTime,
  formatMoney,
} from './OptionCard';

export interface TripWorkspacePanelProps {
  trip: TripWorkspace | null;
  loading: boolean;
  error: string | null;
  onSetStatus: (componentId: string, status: TripComponent['status']) => void;
  onRemove: (componentId: string) => void;
  onRefresh: () => void;
  busy: boolean;
  readOnly?: boolean;
  onVerifyBooking?: (componentId: string, reference: string) => void;
}

/** Statuses a traveler may set. "confirmed" is never one of them. */
const SETTABLE: TripComponent['status'][] = ['suggested', 'shortlisted', 'selected'];

const COMPONENT_STATUS_TEXT: Record<TripComponent['status'], string> = {
  suggested: 'Suggested',
  shortlisted: 'Shortlisted',
  selected: 'Selected',
  handed_off: 'Handed off, not confirmed',
  confirmed: 'Confirmed by supplier',
};

const EVENT_STATUS_TEXT: Record<BookingHandoffEvent['status'], string> = {
  handed_off: 'Handed off to supplier',
  quote_requested: 'Quote requested',
  awaiting_supplier: 'Awaiting supplier',
  confirmed_by_supplier: 'Confirmed by supplier',
  traveler_reported: 'Booking reference saved',
};

const VERIFICATION_TEXT = {
  confirmed: 'Booking confirmed by the supplier.',
  pending: 'The supplier is still processing this booking.',
  not_found: 'The supplier could not find this reference. Check the reference and supplier.',
  cancelled: 'The supplier reports this booking as cancelled.',
  not_configured: 'Reference saved. This supplier is not connected for automatic confirmation yet.',
  unavailable: 'Reference saved. The supplier could not be reached; try checking again.',
  mismatched: 'The supplier response did not match this trip option. Check the reference.',
} as const;

function supplierLink(value: string): string | undefined {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined; }
  catch { return undefined; }
}

function statusTone(status: TripComponent['status']): string {
  if (status === 'confirmed') return 'bu-badge-live';
  if (status === 'handed_off') return 'bu-badge-info';
  if (status === 'selected') return 'bu-badge-accent';
  return '';
}

function componentPrice(component: TripComponent) {
  return {
    priceAmount: component.priceAmount,
    currency: component.currency,
    priceBasis: hasDisplayPrice(component.resultRef) ? component.resultRef.priceBasis : 'on request',
    priceEvidence: component.resultRef.priceEvidence,
  };
}

function componentWindow(component: TripComponent): string {
  const scope = component.status === 'confirmed' && component.bookingProof === 'supplier_confirmed'
    ? component.bookingReceipt?.bookedScope : undefined;
  if (scope?.startDate && scope.endDate) return `${formatDate(scope.startDate)} to ${formatDate(scope.endDate)} · supplier-confirmed dates`;
  if (scope?.startDate) return `${formatDate(scope.startDate)} · supplier-confirmed start date`;
  return isUnverifiedWebResult(component.resultRef) ? 'Dates not verified'
    : `${formatDateTime(component.startDatetime)} to ${formatDateTime(component.endDatetime)}`;
}

// Handoff events do not retain a price basis. Use the matching source result;
// an orphaned zero cannot establish that a supplier quoted a free option.
function handoffPrice(event: BookingHandoffEvent, components: TripComponent[]) {
  const result = components.find(component => component.componentId === event.componentId)?.resultRef;
  return {
    priceEvidence: event.priceEvidence ?? result?.priceEvidence,
    priceAmount: event.priceAtHandoff,
    currency: event.currency,
    priceBasis: event.priceBasis ?? (result
      ? hasDisplayPrice(result) ? result.priceBasis : 'on request'
      : event.priceAtHandoff === 0 ? 'on request' : ''),
  };
}

/**
 * Spec 12 item 7 and spec 14.5. A handoff is shown as a handoff. The only row
 * that reads as confirmed is one the supplier confirmed with a reference, and
 * the panel says so explicitly when a reference is missing.
 */
export default function TripWorkspacePanel({
  trip,
  loading,
  error,
  onSetStatus,
  onRemove,
  onRefresh,
  busy,
  readOnly = false,
  onVerifyBooking,
}: TripWorkspacePanelProps) {
  if (error) {
    return (
      <section className="bu-card" aria-label="Trip workspace">
        <div className="bu-card-head">
          <h2 className="bu-h">Trip workspace</h2>
          <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
            Reload
          </button>
        </div>
        <p className="bu-note bu-note-danger">{error}</p>
      </section>
    );
  }

  if (loading && !trip) {
    return (
      <section className="bu-card" aria-label="Trip workspace">
        <h2 className="bu-h">Trip workspace</h2>
        <p className="bu-note bu-note-info" style={{ marginBlockStart: 10 }}>
          <span className="bu-pulse" aria-hidden="true" /> Loading the saved trip from the sandbox
          store.
        </p>
      </section>
    );
  }

  if (!trip) {
    return (
      <section className="bu-card" aria-label="Trip workspace">
        <div className="bu-card-head">
          <h2 className="bu-h">Trip workspace</h2>
          <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
            Reload
          </button>
        </div>
        <p className="bu-empty">
          No trip is open. Add an option from the results to create one.
        </p>
      </section>
    );
  }

  const selectedComponents = trip.components.filter(component => ['selected', 'handed_off', 'confirmed'].includes(component.status));
  const allPricesQuoted = selectedComponents.length > 0 && selectedComponents.every(component => hasTotalPrice(componentPrice(component)));
  const byCurrency = new Map<string, number>();
  for (const component of selectedComponents) {
    if (!hasTotalPrice(componentPrice(component))) continue;
    byCurrency.set(
      component.currency,
      (byCurrency.get(component.currency) ?? 0) + component.priceAmount,
    );
  }
  const currencyRows: [string, number][] = [];
  byCurrency.forEach((amount, currency) => currencyRows.push([currency, amount]));
  const budget = trip.budget;
  const budgetCurrenciesMatch = !budget || currencyRows.every(([currency]) => currency === budget.currency);
  const budgetSpend = budget ? byCurrency.get(budget.currency) ?? 0 : 0;
  const budgetPercent = budget && budget.amount > 0 ? Math.round((budgetSpend / budget.amount) * 100) : 0;
  const anyMock = selectedComponents.some((component) => !component.resultRef.isLiveData);
  const conflictDays = trip.itinerary.filter((day) => day.conflicts.length);
  const confirmedWithoutReference = trip.components.filter(
    (component) => component.status === 'confirmed' && !component.confirmationReference,
  );

  return (
    <div className="bu-stack">
      <section className="bu-card" aria-label="Trip summary">
        <div className="bu-card-head">
          <div>
            <p className="bu-eyebrow">Trip workspace</p>
            <h2 className="bu-h-lg">{trip.title || 'Untitled trip'}</h2>
            <p className="bu-option-sub">
              {trip.destination || 'Destination not set'} {'·'} {formatDate(trip.startDate)} to{' '}
              {formatDate(trip.endDate)} {'·'} {trip.travelers > 0 ? `${trip.travelers} ${trip.travelers === 1 ? 'traveler' : 'travelers'}` : 'Traveler count not specified'}
            </p>
          </div>
          <div className="bu-row">
            <span className="bu-badge bu-num">{trip.components.length} components</span>
            <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
              Reload
            </button>
          </div>
        </div>

        <p className="bu-note bu-note-warn">
          Selected options become confirmed bookings when the supplier confirms them. Complete payment directly with the supplier.
        </p>

        <div className="bu-cols-2" style={{ marginBlockStart: 12 }}>
          <div>
            <p className="bu-label">Budget summary</p>
            {!allPricesQuoted || !budgetCurrenciesMatch ? (
              <>
                {budget ? <p className="bu-sm bu-num">Your budget: {formatMoney(budget.amount, budget.currency)}</p> : null}
                <p className="bu-sm">{!allPricesQuoted
                  ? 'Price on request. Totals and budget use require a quote for every component.'
                  : 'Prices use different currencies. A common-currency total is needed to calculate budget use.'}</p>
              </>
            ) : budget ? (
              <>
                <p className="bu-price-amount bu-num">
                  {formatMoney(budgetSpend, budget.currency)}
                </p>
                <p className="bu-xs bu-muted bu-num">
                  of {formatMoney(budget.amount, budget.currency)} budget, {budgetPercent} percent
                  planned
                </p>
                <span className="bu-bar" style={{ display: 'block', marginBlockStart: 8 }}>
                  <span
                    className="bu-bar-fill"
                    style={{ width: `${Math.max(0, Math.min(100, budgetPercent))}%` }}
                  />
                </span>
                {budgetPercent > 100 ? (
                  <p className="bu-note bu-note-danger" style={{ marginBlockStart: 8 }}>
                    Selected components exceed the stated budget by{' '}
                    {formatMoney(budgetSpend - budget.amount, budget.currency)}.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="bu-sm bu-muted">No budget was stated for this trip.</p>
            )}
            {anyMock && allPricesQuoted ? (
              <p className="bu-xs bu-muted" style={{ marginBlockStart: 8 }}>
                This total includes mock prices and is not a quote.
              </p>
            ) : null}
          </div>

          <div>
            <p className="bu-label">Selected subtotal by currency</p>
            {!allPricesQuoted ? (
              <p className="bu-sm">Price on request. The trip total is not yet known.</p>
            ) : currencyRows.length ? (
              <dl className="bu-kv">
                {currencyRows.map(([currency, amount]) => (
                  <div key={currency} style={{ display: 'contents' }}>
                    <dt>{currency}</dt>
                    <dd className="bu-num">{formatMoney(amount, currency)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="bu-sm bu-muted">No components have been added yet.</p>
            )}
            <p className="bu-xs bu-muted" style={{ marginBlockStart: 8 }}>
              Trip id <span className="bu-mono">{trip.tripId}</span>
            </p>
          </div>
        </div>
      </section>

      {confirmedWithoutReference.length ? (
        <p className="bu-note bu-note-danger">
          {confirmedWithoutReference.length}{' '}
          {confirmedWithoutReference.length === 1 ? 'component is' : 'components are'} marked
          confirmed without a supplier reference. Treat them as not confirmed.
        </p>
      ) : null}

      <section className="bu-card" aria-label="Trip components">
        <h3 className="bu-h">Components</h3>
        {!trip.components.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No components yet. Add an option from the results view.
          </p>
        ) : (
          <div className="bu-stack-sm" style={{ marginBlockStart: 10 }}>
            {trip.components.map((component) => (
              <article className="bu-source" key={component.componentId}>
                <div className="bu-source-head">
                  <h4 className="bu-source-name">{CATEGORY_TEXT[component.category]}</h4>
                  <div className="bu-badge-row">
                    <DataModeBadge live={component.resultRef.isLiveData} />
                    <span className={`bu-badge ${statusTone(component.status)}`}>
                      {COMPONENT_STATUS_TEXT[component.status]}
                    </span>
                  </div>
                </div>
                <p className="bu-sm">{component.title}</p>
                <dl className="bu-kv" style={{ marginBlockStart: 8 }}>
                  <dt>Supplier</dt>
                  <dd>{component.supplierName}</dd>
                  <dt>Window</dt>
                  <dd className="bu-num">
                    {componentWindow(component)}
                  </dd>
                  <dt>Price</dt>
                  <dd className="bu-num">
                    {formatQuotedPrice(componentPrice(component))}{' '}
                    <span className="bu-xs bu-muted">
                      {component.resultRef.priceBasis || 'basis not stated'}
                    </span>
                    <PriceEvidenceDetails result={componentPrice(component)} />
                  </dd>
                  <dt>Confirmation</dt>
                  <dd>
                    {component.confirmationReference ? (
                      <span className="bu-mono">{component.confirmationReference}</span>
                    ) : (
                      'No supplier confirmation reference exists.'
                    )}
                  </dd>
                </dl>

                {!readOnly && supplierLink(component.resultRef.bookingUrl) ? <a className="bu-btn bu-btn-sm bu-mt-md" href={supplierLink(component.resultRef.bookingUrl)} target="_blank" rel="noopener noreferrer">Open supplier checkout</a> : null}
                {!readOnly && onVerifyBooking ? <form className="bu-mt-md" onSubmit={event => {
                  event.preventDefault();
                  const reference = String(new FormData(event.currentTarget).get('reference') ?? '').trim();
                  if (reference) onVerifyBooking(component.componentId, reference);
                }}>
                  <label className="bu-label" htmlFor={`${component.componentId}-reference`}>Booked with the supplier? Add your booking reference.</label>
                  <div className="bu-row"><input id={`${component.componentId}-reference`} className="bu-input" style={{ maxWidth: 300 }} name="reference" required maxLength={128} defaultValue={component.travelerReportedReference ?? component.confirmationReference ?? ''} autoComplete="off" />
                  <button className="bu-btn bu-btn-sm" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Verify booking'}</button></div>
                  {component.bookingVerification ? <p className="bu-note bu-note-info" role="status">{VERIFICATION_TEXT[component.bookingVerification.status]}</p> : component.bookingProof === 'traveler_reported' ? <p className="bu-sm">Booking reference saved.</p> : null}
                </form> : null}

                {!readOnly ? <><div className="bu-row" style={{ marginBlockStart: 10 }}>
                  <label className="bu-label" htmlFor={`${component.componentId}-status`}>
                    Set status
                  </label>
                </div>
                <div className="bu-row">
                  <select
                    id={`${component.componentId}-status`}
                    className="bu-select"
                    style={{ maxWidth: 220 }}
                    value={SETTABLE.includes(component.status) ? component.status : 'selected'}
                    onChange={(event) =>
                      onSetStatus(
                        component.componentId,
                        event.target.value as TripComponent['status'],
                      )
                    }
                    disabled={busy || component.status === 'confirmed'}
                  >
                    {SETTABLE.map((status) => (
                      <option key={status} value={status}>
                        {COMPONENT_STATUS_TEXT[status]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="bu-btn bu-btn-sm bu-btn-danger"
                    onClick={() => onRemove(component.componentId)}
                    disabled={busy}
                  >
                    Remove component
                  </button>
                </div>
                <p className="bu-xs bu-muted" style={{ marginBlockStart: 8 }}>
                  Confirmed bookings show the reference returned by the supplier.
                </p></> : null}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="bu-card" aria-label="Itinerary by day">
        <div className="bu-card-head">
          <h3 className="bu-h">Itinerary by day</h3>
          {conflictDays.length ? (
            <span className="bu-badge bu-badge-danger">
              {conflictDays.length} {conflictDays.length === 1 ? 'day' : 'days'} with conflicts
            </span>
          ) : (
            <span className="bu-badge">{selectedComponents.length ? 'No time overlaps found' : 'Ready to plan'}</span>
          )}
        </div>

        {!trip.itinerary.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No itinerary days exist yet. Days appear once components carry dates.
          </p>
        ) : (
          <div className="bu-stack-sm" style={{ marginBlockStart: 10 }}>
            {trip.itinerary.map((day) => (
              <article className="bu-source" key={day.date}>
                <div className="bu-source-head">
                  <h4 className="bu-source-name">{formatDate(day.date)}</h4>
                  {day.conflicts.length ? (
                    <span className="bu-badge bu-badge-danger">
                      {day.conflicts.length} {day.conflicts.length === 1 ? 'conflict' : 'conflicts'}
                    </span>
                  ) : null}
                </div>

                {day.conflicts.length ? (
                  <div className="bu-note bu-note-danger" style={{ marginBlockEnd: 10 }}>
                    <p className="bu-eyebrow">Conflicts on this day</p>
                    <ul className="bu-bullets">
                      {day.conflicts.map((conflict) => (
                        <li key={conflict}>{conflict}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {day.entries.length ? (
                  <div className="bu-table-wrap">
                    <table className="bu-table">
                      <thead>
                        <tr>
                          <th scope="col">Time</th>
                          <th scope="col">Entry</th>
                          <th scope="col">Type</th>
                          <th scope="col">Detail</th>
                        </tr>
                      </thead>
                      <tbody>
                        {day.entries.map((entry, index) => (
                          <tr key={`${day.date}-${index}-${entry.title}`}>
                            <td className="bu-num">
                              {entry.time.includes('T') ? formatClock(entry.time) : entry.time}
                            </td>
                            <td>{entry.title}</td>
                            <td>
                              {entry.category === 'note' ? 'Note' : CATEGORY_TEXT[entry.category]}
                            </td>
                            <td>{entry.detail}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="bu-xs bu-muted">This day has no entries.</p>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="bu-card" aria-label="Booking and request status">
        <h3 className="bu-h">Booking and request status</h3>
        <p className="bu-note bu-note-info" style={{ marginBlockStart: 10 }}>
          Your supplier checkout and booking confirmations are kept here with the trip.
        </p>
        {!trip.bookingEvents.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No handoff or request has been recorded for this trip.
          </p>
        ) : (
          <div className="bu-table-wrap" style={{ marginBlockStart: 10 }}>
            <table className="bu-table">
              <caption>Handoff events, newest last</caption>
              <thead>
                <tr>
                  <th scope="col">Recorded</th>
                  <th scope="col">Category</th>
                  <th scope="col">Supplier</th>
                  <th scope="col">Action</th>
                  <th scope="col">Status</th>
                  <th scope="col">Price at handoff</th>
                </tr>
              </thead>
              <tbody>
                {trip.bookingEvents.map((event) => (
                  <tr key={event.eventId}>
                    <td className="bu-num">{formatDateTime(event.createdAt)}</td>
                    <td>{CATEGORY_TEXT[event.category]}</td>
                    <td>{event.supplierName}</td>
                    <td>{bookingActionLabel(event.actionType)}</td>
                    <td>
                      <span
                        className={`bu-badge ${
                          event.status === 'confirmed_by_supplier' ? 'bu-badge-live' : 'bu-badge-info'
                        }`}
                      >
                        {EVENT_STATUS_TEXT[event.status]}
                      </span>
                    </td>
                    <td className="bu-num">{formatQuotedPrice(handoffPrice(event, trip.components))}<PriceEvidenceDetails result={handoffPrice(event, trip.components)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {trip.shortlist.length ? (
        <section className="bu-card" aria-label="Shortlist">
          <h3 className="bu-h">Shortlist references</h3>
          <ul className="bu-bullets" style={{ marginBlockStart: 10 }}>
            {trip.shortlist.map((item) => (
              <li key={item} className="bu-mono">
                {item}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
