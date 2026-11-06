'use client';

import { formatQuotedPrice, hasQuotedPrice, hasTotalPrice, isUnverifiedWebResult } from '@/lib/price-display';

import type { Category, ScoredOption } from '@/lib/contract';
import OptionCard, {
  AvailabilityBadge,
  CATEGORY_TEXT,
  ConfidenceBadge,
  DataModeBadge,
  PriceEvidenceDetails,
  LabelBadges,
  SourceTimestamp,
  bookingActionLabel,
  bookingActionNote,
  durationLabel,
  durationText,
  formatMoney,
  optionId,
} from './OptionCard';

export interface ExecutiveDecisionViewProps {
  /** Ranked options for the active request. Index 0 is treated as recommended. */
  options: ScoredOption[];
  byCategory: Partial<Record<Category, ScoredOption[]>>;
  /** Remembered preferences the orchestrator says it used. */
  memoryUsed: string[];
  compareIds: string[];
  onToggleCompare: (option: ScoredOption) => void;
  onAddToTrip?: (option: ScoredOption) => void;
  onHandoff?: (option: ScoredOption) => void;
  onOpenCompare: () => void;
  /** Option ids already present in the open trip workspace. */
  tripComponentKeys?: string[];
  /** Option id with a request in flight. */
  busyId?: string | null;
  loading: boolean;
  /** True when at least one specialist agent failed for this request. */
  partialFailure?: boolean;
}

function reviewConfidenceText(option: ScoredOption): string {
  const parts: string[] = [`Model confidence ${option.confidence}`];
  const supplierReviews = option.result.reviewCount;
  if (supplierReviews !== null) {
    parts.push(`${supplierReviews.toLocaleString('en-US')} supplier reviews`);
  }
  const place = option.place;
  if (place?.tripadvisorReviewCount !== null && place?.tripadvisorReviewCount !== undefined) {
    parts.push(`${place.tripadvisorReviewCount.toLocaleString('en-US')} Tripadvisor reviews`);
  }
  if (place?.tripadvisorReviewRecencyScore !== null && place?.tripadvisorReviewRecencyScore !== undefined) {
    parts.push(`recency ${Math.round(place.tripadvisorReviewRecencyScore * 100)} of 100`);
  }
  if (parts.length === 1) parts.push('no review volume was returned');
  return parts.join(', ');
}

/** Concrete, numeric tradeoffs against the recommended option. */
function tradeoffsAgainstLead(lead: ScoredOption, other: ScoredOption): string[] {
  if (isUnverifiedWebResult(lead.result) || isUnverifiedWebResult(other.result)) return ['These are source pages to inspect. Suitability, dates, occupancy, cancellation and availability have not been verified; no matched-quote tradeoff is calculated.'];
  const rows: string[] = [];
  const delta = other.result.priceAmount - lead.result.priceAmount;
  const comparablePrice = lead.result.currency === other.result.currency
    && lead.result.priceBasis === other.result.priceBasis
    && lead.result.startDatetime === other.result.startDatetime
    && lead.result.endDatetime === other.result.endDatetime
    && lead.result.travelerCount === other.result.travelerCount;
  if (!hasQuotedPrice(lead.result) || !hasQuotedPrice(other.result)) {
    rows.push('Price on request; a price difference cannot be calculated until both quotes are available.');
  } else if (!comparablePrice) {
    rows.push('Prices use different currencies or quote units; compare the individual quotes.');
  } else if (Math.abs(delta) < 1) {
    rows.push('Price is effectively the same.');
  } else {
    rows.push(
      `${delta > 0 ? 'Costs' : 'Saves'} ${formatMoney(Math.abs(delta), other.result.currency)} against the recommendation.`,
    );
  }

  const leadMinutes = minutes(lead);
  const otherMinutes = minutes(other);
  if (leadMinutes !== null && otherMinutes !== null && Math.abs(otherMinutes - leadMinutes) >= 15) {
    const diff = otherMinutes - leadMinutes;
    rows.push(
      `${diff > 0 ? 'Adds' : 'Removes'} ${formatMinutes(Math.abs(diff))} of ${durationLabel(other.result.category).toLowerCase()}.`,
    );
  }

  const leadFlex = lead.components.flexibilityCancellation;
  const otherFlex = other.components.flexibilityCancellation;
  if (Math.abs(otherFlex - leadFlex) >= 0.05) {
    rows.push(
      otherFlex > leadFlex
        ? 'Cancellation terms are more flexible.'
        : 'Cancellation terms are stricter.',
    );
  }

  const leadTrust = lead.components.tripadvisorTrustSignal;
  const otherTrust = other.components.tripadvisorTrustSignal;
  if (Math.abs(otherTrust - leadTrust) >= 0.05) {
    rows.push(
      otherTrust > leadTrust
        ? 'Tripadvisor trust signal is stronger.'
        : 'Tripadvisor trust signal is weaker.',
    );
  }

  if (other.result.availabilityStatus !== lead.result.availabilityStatus) {
    rows.push(`Availability is reported as ${other.result.availabilityStatus.replace('_', ' ')}.`);
  }

  if (other.result.isLiveData !== lead.result.isLiveData) {
    rows.push(other.result.isLiveData ? 'Backed by live data.' : 'Backed by mock data.');
  }

  return rows.length ? rows : ['No material difference was detected on the scored axes.'];
}

function minutes(option: ScoredOption): number | null {
  const start = new Date(option.result.startDatetime).getTime();
  const end = new Date(option.result.endDatetime).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
  return Math.round((end - start) / 60000);
}

function formatMinutes(total: number): string {
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/**
 * Spec 12 item 3. The default view for a time-constrained traveler: one
 * recommendation, two alternatives, the money, the tradeoffs, the review
 * confidence, the cancellation terms, the travel time and one booking action.
 */
export default function ExecutiveDecisionView({
  options,
  byCategory,
  memoryUsed,
  compareIds,
  onToggleCompare,
  onAddToTrip,
  onHandoff,
  onOpenCompare,
  tripComponentKeys = [],
  busyId = null,
  loading,
  partialFailure = false,
}: ExecutiveDecisionViewProps) {
  if (loading && !options.length) {
    return (
      <section className="bu-card" aria-label="Executive decision">
        <h2 className="bu-h">Executive decision</h2>
        <p className="bu-note bu-note-info bu-mt-md">
          <span className="bu-pulse" aria-hidden="true" /> Specialist agents are still returning
          inventory. The recommendation appears once at least one agent reports results.
        </p>
      </section>
    );
  }

  if (!options.length) {
    return (
      <section className="bu-card" aria-label="Executive decision">
        <h2 className="bu-h">Executive decision</h2>
        <p className="bu-empty bu-mt-md">
          {partialFailure
            ? 'Every specialist agent that ran either failed or returned nothing. Check the agent activity panel for the exact error.'
            : 'No options yet. Send a trip request to see a recommendation.'}
        </p>
      </section>
    );
  }

  const lead = options[0];
  const unverifiedLead = isUnverifiedWebResult(lead.result);
  const anyWebSources = options.some(option => isUnverifiedWebResult(option.result));
  const alternatives = options.slice(1).filter(option => option.result.category === lead.result.category).slice(0, 2);
  const featuredIds = new Set([lead, ...alternatives].map(optionId));
  const remainingOptions = options.filter(option => !featuredIds.has(optionId(option)));
  const inTrip = new Set(tripComponentKeys);

  // One best option per category, summed. This is the money a traveler would
  // commit if every recommendation were taken, and it is clearly a mock total.
  const packageRows = (Object.keys(byCategory) as Category[])
    .map((category) => ({ category, option: (byCategory[category] ?? [])[0] }))
    .filter((row): row is { category: Category; option: ScoredOption } => Boolean(row.option));
  const currency = lead.result.currency;
  const allPricesQuoted = options.every(option => hasQuotedPrice(option.result));
  const packagePricesQuoted = packageRows.length
    ? packageRows.every(row => hasTotalPrice(row.option.result))
    : hasTotalPrice(lead.result);
  const sameCurrency = packageRows.every((row) => row.option.result.currency === currency);
  const packageTotal = packageRows.reduce((sum, row) => sum + row.option.result.priceAmount, 0);
  const anyMock = packageRows.some((row) => !row.option.result.isLiveData) || !lead.result.isLiveData;

  return (
    <div className="bu-stack">
      {partialFailure ? (
        <p className="bu-note bu-note-warn">
          At least one specialist agent failed. This recommendation is drawn from the agents that
          succeeded and may miss a better option.
        </p>
      ) : null}

      <section className="bu-card bu-card-accent" aria-label={unverifiedLead ? "Web source to explore" : "Recommended option"}>
        <div className="bu-card-head">
          <div>
            <p className="bu-eyebrow">{unverifiedLead ? 'Web source to explore' : 'Recommended'}</p>
            <hr className="bu-gold-rule" aria-hidden="true" />
            <h2 className="bu-h-lg">{lead.result.title}</h2>
            <p className="bu-option-sub">
              {CATEGORY_TEXT[lead.result.category]} {'·'} {lead.result.supplierName}
            </p>
          </div>
          <div className="bu-badge-row">
            <DataModeBadge live={lead.result.isLiveData} />
            <AvailabilityBadge status={lead.result.availabilityStatus} />
            <ConfidenceBadge confidence={lead.confidence} />
          </div>
        </div>

        <LabelBadges labels={lead.labels} priceKnown={allPricesQuoted} unverified={unverifiedLead} />

        <p className="bu-explain bu-mt-md">
          {lead.explanation || 'No rationale sentence was returned by the orchestrator.'}
        </p>

        <div className="bu-cols-2 bu-mt-md">
          <div className="bu-stack-sm">
            <div>
              <p className="bu-label">This option</p>
              <div className="bu-price">
                <span className="bu-price-hero bu-num">
                  {formatQuotedPrice(lead.result)}
                </span>
                <span className="bu-price-basis">{lead.result.priceBasis || 'basis not stated'}</span>
              </div>
              <div className="bu-badge-row bu-mt-xs">
                {hasQuotedPrice(lead.result) ? <DataModeBadge live={lead.result.isLiveData} scope="Price" /> : null}
              </div>
              <div className="bu-mt-xs">
                <SourceTimestamp iso={lead.result.sourceTimestamp} />
                <PriceEvidenceDetails result={lead.result} />
              </div>
            </div>

            <div>
              <p className="bu-label">{anyWebSources ? 'Package total' : 'Combined itinerary estimate'}</p>
              {!packagePricesQuoted ? (
                <p className="bu-sm">Price on request. A package total requires a complete total quote for every included option. Published web prices and unit rates are not added.</p>
              ) : sameCurrency ? (
                <p className="bu-price-amount bu-num">{formatMoney(packageTotal, currency)}</p>
              ) : (
                <p className="bu-sm">
                  Mixed currencies were returned, so no single total is shown. See the table below.
                </p>
              )}
              <p className="bu-xs bu-muted">
                {anyWebSources ? 'First source' : 'Top option'} in each of {packageRows.length}{' '}
                {packageRows.length === 1 ? 'category' : 'categories'}.
                {anyMock ? ' Includes mock prices.' : ''}
              </p>
            </div>
          </div>

          <dl className="bu-kv">
            <dt>{durationLabel(lead.result.category)}</dt>
            <dd className="bu-num">
              {isUnverifiedWebResult(lead.result) ? 'Dates not verified' : durationText(lead.result.startDatetime, lead.result.endDatetime)}
            </dd>
            <dt>Supplier rating</dt>
            <dd className="bu-num">
              {lead.result.rating === null
                ? 'Not published'
                : `${lead.result.rating.toFixed(1)} out of 5 from ${lead.result.supplierName}`}
            </dd>
            <dt>Tripadvisor</dt>
            <dd className="bu-num">
              {lead.place?.tripadvisorRating == null
                ? 'Not matched'
                : `${lead.place.tripadvisorRating.toFixed(1)} out of 5`}
            </dd>
            <dt>Foursquare</dt>
            <dd className="bu-num">
              {lead.place?.foursquareRating == null
                ? 'Not matched'
                : `${lead.place.foursquareRating.toFixed(1)} out of 10`}
            </dd>
            <dt>Review confidence</dt>
            <dd>{reviewConfidenceText(lead)}</dd>
            <dt>Cancellation</dt>
            <dd>{lead.result.cancellationTerms || 'Terms were not published by the supplier.'}</dd>
          </dl>
        </div>

        <p className="bu-xs bu-muted bu-mt-md">
          Tripadvisor and Foursquare values are listed separately and are never combined. Busola does
          not publish a rating of its own.
        </p>

        <hr className="bu-rule" />

        <div className="bu-btn-row">
          {onHandoff ? (
            <button
              type="button"
              className="bu-btn bu-btn-primary"
              onClick={() => onHandoff(lead)}
              disabled={busyId === optionId(lead) || lead.result.availabilityStatus === 'unavailable'}
            >
              {bookingActionLabel(lead.result.bookingActionType)}
            </button>
          ) : null}
          {onAddToTrip ? (
            <button
              type="button"
              className="bu-btn"
              onClick={() => onAddToTrip(lead)}
              disabled={busyId === optionId(lead) || inTrip.has(optionId(lead))}
            >
              {inTrip.has(optionId(lead)) ? 'Already in trip' : 'Add to trip'}
            </button>
          ) : null}
          {alternatives.length ? (
            <button type="button" className="bu-btn" onClick={onOpenCompare}>
              Compare options
            </button>
          ) : null}
        </div>
        {onHandoff || onAddToTrip ? (
          <p className="bu-xs bu-muted bu-mt-sm">
            {bookingActionNote(lead.result.bookingActionType)} Handoff status is shown in the trip
            workspace and is never shown as a confirmation.
          </p>
        ) : null}
      </section>

      {memoryUsed.length ? (
        <section className="bu-card" aria-label="Remembered preferences in use">
          <h3 className="bu-h">Memory influencing results</h3>
          <ul className="bu-bullets bu-mt-sm">
            {memoryUsed.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="bu-note">
          No remembered preference was applied to this request. Open the memory centre to add one.
        </p>
      )}

      <section className="bu-card" aria-label="Alternatives">
        <div className="bu-card-head">
          <h3 className="bu-h">{alternatives.length === 2 ? 'Two alternatives' : alternatives.length === 1 ? 'One alternative' : 'Alternatives'}</h3>
          {alternatives.length ? (
            <button type="button" className="bu-btn bu-btn-sm" onClick={onOpenCompare}>
              Open comparison
            </button>
          ) : null}
        </div>

        {!alternatives.length ? (
          <p className="bu-empty">
            No other {CATEGORY_TEXT[lead.result.category].toLowerCase()} options were returned. Try widening the dates or budget.
          </p>
        ) : (
          <div className="bu-cols-2">
            {alternatives.map((option, index) => {
              const id = optionId(option);
              return (
                <article className="bu-option bu-option-alt" key={id} aria-label={`Alternative ${index + 1}`}>
                  <header className="bu-stack-sm">
                    <div className="bu-badge-row">
                      <span className="bu-badge">{`Alternative ${index + 1}`}</span>
                      <span className="bu-badge">{CATEGORY_TEXT[option.result.category]}</span>
                      <DataModeBadge live={option.result.isLiveData} />
                      <AvailabilityBadge status={option.result.availabilityStatus} />
                    </div>
                    <LabelBadges labels={option.labels} priceKnown={allPricesQuoted} unverified={isUnverifiedWebResult(option.result)} />
                    <h4 className="bu-option-title">{option.result.title}</h4>
                    <p className="bu-option-sub">{option.result.supplierName}</p>
                  </header>

                  <div className="bu-price">
                    <span className="bu-price-amount">
                      {formatQuotedPrice(option.result)}
                    </span>
                    <span className="bu-price-basis">
                      {option.result.priceBasis || 'basis not stated'}
                    </span>
                    {hasQuotedPrice(option.result) ? <DataModeBadge live={option.result.isLiveData} scope="Price" /> : null}
                    <PriceEvidenceDetails result={option.result} />
                  </div>

                  <p className="bu-explain">{option.explanation || 'No rationale was returned.'}</p>

                  <div>
                    <p className="bu-eyebrow">{anyWebSources ? 'Source comparison' : 'Tradeoffs against the recommendation'}</p>
                    <ul className="bu-bullets bu-mt-sm">
                      {tradeoffsAgainstLead(lead, option).map((row) => (
                        <li key={row}>{row}</li>
                      ))}
                    </ul>
                  </div>

                  <dl className="bu-kv">
                    <dt>{durationLabel(option.result.category)}</dt>
                    <dd className="bu-num">
                      {isUnverifiedWebResult(option.result) ? 'Dates not verified' : durationText(option.result.startDatetime, option.result.endDatetime)}
                    </dd>
                    <dt>Review confidence</dt>
                    <dd>{reviewConfidenceText(option)}</dd>
                    <dt>Cancellation</dt>
                    <dd>{option.result.cancellationTerms || 'Terms were not published.'}</dd>
                  </dl>

                  <footer className="bu-stack-sm">
                    <div className="bu-btn-row">
                      {onAddToTrip ? (
                        <button
                          type="button"
                          className="bu-btn"
                          onClick={() => onAddToTrip(option)}
                          disabled={busyId === id || inTrip.has(id)}
                        >
                          {inTrip.has(id) ? 'Already in trip' : 'Add to trip'}
                        </button>
                      ) : null}
                      {onHandoff ? (
                        <button
                          type="button"
                          className="bu-btn"
                          onClick={() => onHandoff(option)}
                          disabled={busyId === id || option.result.availabilityStatus === 'unavailable'}
                        >
                          {bookingActionLabel(option.result.bookingActionType)}
                        </button>
                      ) : null}
                    </div>
                    <label className="bu-check" htmlFor={`${id}-exec-compare`}>
                      <input
                        id={`${id}-exec-compare`}
                        type="checkbox"
                        checked={compareIds.includes(id)}
                        onChange={() => onToggleCompare(option)}
                      />
                      <span>Add to comparison</span>
                    </label>
                  </footer>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {packageRows.length > 1 ? (
        <section className="bu-card" aria-label={anyWebSources ? "Sources by category" : "Recommended package"}>
          <h3 className="bu-h">{anyWebSources ? 'Sources by category' : 'Recommended package'}</h3>
          <div className="bu-table-wrap bu-mt-md">
            <table className="bu-table">
              <caption>{anyWebSources ? 'First source per category' : 'Top option per category'}</caption>
              <thead>
                <tr>
                  <th scope="col">Category</th>
                  <th scope="col">Option</th>
                  <th scope="col">Price</th>
                  <th scope="col">Data mode</th>
                </tr>
              </thead>
              <tbody>
                {packageRows.map(({ category, option }) => (
                  <tr key={category}>
                    <th scope="row">{CATEGORY_TEXT[category]}</th>
                    <td>{option.result.title}</td>
                    <td className="bu-num">
                      {formatQuotedPrice(option.result)}
                      <PriceEvidenceDetails result={option.result} />
                    </td>
                    <td>
                      <DataModeBadge live={option.result.isLiveData} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {remainingOptions.length ? (
        <section className="bu-card" aria-label="Remaining options">
          <h3 className="bu-h">Remaining ranked options</h3>
          <div className="bu-stack bu-mt-md">
            {remainingOptions.map((option) => (
              <OptionCard
                key={optionId(option)}
                option={option}
                mode="executive"
                rank={options.indexOf(option) + 1}
                compareChecked={compareIds.includes(optionId(option))}
                onToggleCompare={onToggleCompare}
                onAddToTrip={onAddToTrip}
                onHandoff={onHandoff}
                busy={busyId === optionId(option)}
                inTrip={inTrip.has(optionId(option))}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
