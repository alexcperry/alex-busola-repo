'use client';

import { formatQuotedPrice, hasQuotedPrice, isUnverifiedWebResult } from '@/lib/price-display';

import { useEffect, useRef } from 'react';
import type { ScoreComponents, ScoredOption } from '@/lib/contract';
import {
  AVAILABILITY_TEXT,
  CATEGORY_TEXT,
  DataModeBadge,
  PriceEvidenceDetails,
  SCORE_TEXT,
  bookingActionLabel,
  durationText,
  formatDateTime,
  formatMoney,
  optionId,
} from './OptionCard';

export interface CompareDrawerProps {
  open: boolean;
  /** Options the traveler ticked. Two or more make a comparison. */
  options: ScoredOption[];
  onClose: () => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onAddToTrip?: (option: ScoredOption) => void;
  onHandoff?: (option: ScoredOption) => void;
  busyId?: string | null;
}

function minutesOf(option: ScoredOption): number | null {
  const start = new Date(option.result.startDatetime).getTime();
  const end = new Date(option.result.endDatetime).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
  return Math.round((end - start) / 60000);
}

/** Numeric, source-separated differences against the cheapest option. */
function tradeoffRows(options: ScoredOption[]): { option: ScoredOption; rows: string[] }[] {
  if (options.some(option => !hasQuotedPrice(option.result))) {
    return options.map(option => ({
      option,
      rows: ['A matched quote is unavailable for one or more options. Published web prices are shown separately. No cheapest option or price difference is calculated until all quotes are available.'],
    }));
  }
  const first = options[0]?.result;
  const samePriceBasis = options.every(({ result }) =>
    result.currency === first?.currency &&
    result.category === first?.category &&
    result.priceBasis === first?.priceBasis &&
    result.startDatetime === first?.startDatetime &&
    result.endDatetime === first?.endDatetime &&
    result.travelerCount === first?.travelerCount,
  );
  if (!samePriceBasis) {
    return options.map((option) => ({
      option,
      rows: ['These prices use different currencies, travel categories or price units. Compare each quoted price and its basis separately; no cheapest option is calculated.'],
    }));
  }
  const baseline = options.reduce((cheapest, option) =>
    option.result.priceAmount < cheapest.result.priceAmount ? option : cheapest,
  );
  const baseMinutes = minutesOf(baseline);
  return options.map((option) => {
    if (optionId(option) === optionId(baseline)) {
      return { option, rows: ['Cheapest of the compared options. Used as the baseline.'] };
    }
    const rows: string[] = [];
    const delta = option.result.priceAmount - baseline.result.priceAmount;
    const percent = baseline.result.priceAmount
      ? Math.round((delta / baseline.result.priceAmount) * 100)
      : 0;
    rows.push(
      `Costs ${formatMoney(Math.abs(delta), option.result.currency)} more than the baseline, about ${Math.abs(percent)} percent.`,
    );

    const mine = minutesOf(option);
    if (baseMinutes !== null && mine !== null && Math.abs(mine - baseMinutes) >= 15) {
      const diff = mine - baseMinutes;
      rows.push(
        `${diff > 0 ? 'Takes' : 'Saves'} ${Math.abs(diff) >= 60 ? `${Math.round(Math.abs(diff) / 60)} h` : `${Math.abs(diff)} min`} against the baseline.`,
      );
    }

    const flexDelta = option.components.flexibilityCancellation - baseline.components.flexibilityCancellation;
    if (Math.abs(flexDelta) >= 0.05) {
      rows.push(
        `Flexibility score is ${Math.abs(Math.round(flexDelta * 100))} points ${flexDelta > 0 ? 'higher' : 'lower'}.`,
      );
    }

    const trustDelta = option.components.tripadvisorTrustSignal - baseline.components.tripadvisorTrustSignal;
    if (Math.abs(trustDelta) >= 0.05) {
      rows.push(
        `Tripadvisor trust signal is ${Math.abs(Math.round(trustDelta * 100))} points ${trustDelta > 0 ? 'higher' : 'lower'}.`,
      );
    }

    const geoDelta =
      option.components.foursquareGeographicRelevance - baseline.components.foursquareGeographicRelevance;
    if (Math.abs(geoDelta) >= 0.05) {
      rows.push(
        `Foursquare locality score is ${Math.abs(Math.round(geoDelta * 100))} points ${geoDelta > 0 ? 'higher' : 'lower'}.`,
      );
    }

    if (option.result.isLiveData !== baseline.result.isLiveData) {
      rows.push(
        option.result.isLiveData
          ? 'Backed by live supplier data while the baseline is mock.'
          : 'Backed by mock supplier data while the baseline is live.',
      );
    }

    if (!rows.length) rows.push('No material difference was found on the scored axes.');
    return { option, rows };
  });
}

/**
 * Spec 12 item 6. Side by side comparison with concrete tradeoffs. Every
 * price column repeats its own data mode badge, so a mock number is never
 * read as a live quote simply because it sits next to one.
 */
export default function CompareDrawer({
  open,
  options,
  onClose,
  onRemove,
  onClear,
  onAddToTrip,
  onHandoff,
  busyId = null,
}: CompareDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const keepFocusInside = (event: FocusEvent) => {
      if (event.target instanceof Node && !drawerRef.current?.contains(event.target)) {
        closeRef.current?.focus();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
      if (event.key !== 'Tab') return;
      const controls = drawerRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
      );
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', keepFocusInside);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', keepFocusInside);
      document.body.style.overflow = priorOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open]);

  if (!open) return null;

  const scoreKeys = Object.keys(SCORE_TEXT) as (keyof ScoreComponents)[];
  const comparable = options.length >= 2;

  return (
    <div
      className="bu-scrim"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={drawerRef}
        className="bu-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Option comparison"
      >
        <div className="bu-drawer-head">
          <h2 className="bu-h">Compare options</h2>
          <div className="bu-row">
            <button
              type="button"
              className="bu-btn bu-btn-quiet bu-btn-sm"
              onClick={onClear}
              disabled={!options.length}
            >
              Clear all
            </button>
            <button type="button" className="bu-btn bu-btn-sm" onClick={onClose} ref={closeRef}>
              Close
            </button>
          </div>
        </div>

        <div className="bu-drawer-body bu-stack">
          {!comparable ? (
            <p className="bu-empty">
              Tick at least two options to compare. {options.length} is selected now.
            </p>
          ) : null}

          {options.length ? (
            <>
              <div className="bu-table-wrap">
                <table className="bu-table bu-table-compare">
                  <caption>Side by side, one column per option</caption>
                  <thead>
                    <tr>
                      <th scope="col">Attribute</th>
                      {options.map((option) => (
                        <th scope="col" key={optionId(option)}>
                          {option.result.title}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row">Category</th>
                      {options.map((option) => (
                        <td key={optionId(option)}>{CATEGORY_TEXT[option.result.category]}</td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Supplier</th>
                      {options.map((option) => (
                        <td key={optionId(option)}>{option.result.supplierName}</td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Data mode</th>
                      {options.map((option) => (
                        <td key={optionId(option)}>
                          <DataModeBadge live={option.result.isLiveData} />
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Price</th>
                      {options.map((option) => (
                        <td key={optionId(option)} className="bu-num">
                          {formatQuotedPrice(option.result)}
                          <br />
                          <span className="bu-xs bu-muted">
                            {option.result.priceBasis || 'basis not stated'}
                          </span>
                          <br />
                          {hasQuotedPrice(option.result) ? <DataModeBadge live={option.result.isLiveData} scope="Price" /> : null}
                          <PriceEvidenceDetails result={option.result} />
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Duration</th>
                      {options.map((option) => (
                        <td key={optionId(option)} className="bu-num">
                          {isUnverifiedWebResult(option.result) ? 'Dates not verified' : durationText(option.result.startDatetime, option.result.endDatetime)}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Starts</th>
                      {options.map((option) => (
                        <td key={optionId(option)} className="bu-num">
                          {isUnverifiedWebResult(option.result) ? 'Not matched to request' : formatDateTime(option.result.startDatetime)}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Availability</th>
                      {options.map((option) => (
                        <td key={optionId(option)}>
                          {AVAILABILITY_TEXT[option.result.availabilityStatus]}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Cancellation</th>
                      {options.map((option) => (
                        <td key={optionId(option)}>
                          {option.result.cancellationTerms || 'Not published'}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Supplier rating</th>
                      {options.map((option) => (
                        <td key={optionId(option)} className="bu-num">
                          {option.result.rating === null
                            ? 'Not published'
                            : `${option.result.rating.toFixed(1)} of 5`}
                          {option.result.reviewCount === null
                            ? ''
                            : ` from ${option.result.reviewCount.toLocaleString('en-US')}`}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Tripadvisor rating</th>
                      {options.map((option) => (
                        <td key={optionId(option)} className="bu-num">
                          {option.place?.tripadvisorRating == null
                            ? 'Not matched'
                            : `${option.place.tripadvisorRating.toFixed(1)} of 5`}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Foursquare rating</th>
                      {options.map((option) => (
                        <td key={optionId(option)} className="bu-num">
                          {option.place?.foursquareRating == null
                            ? 'Not matched'
                            : `${option.place.foursquareRating.toFixed(1)} of 10`}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Model confidence</th>
                      {options.map((option) => (
                        <td key={optionId(option)}>{option.confidence}</td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Weighted total</th>
                      {options.map((option) => (
                        <td key={optionId(option)} className="bu-num">
                          {isUnverifiedWebResult(option.result) ? 'Suitability unverified' : `${Math.round(option.total)} of 100`}
                        </td>
                      ))}
                    </tr>
                    {scoreKeys.map((key) => (
                      <tr key={key}>
                        <th scope="row">{SCORE_TEXT[key]}</th>
                        {options.map((option) => (
                          <td key={optionId(option)} className="bu-num">
                            {isUnverifiedWebResult(option.result) ? 'Not scored' : Math.round(option.components[key] * 100)}
                          </td>
                        ))}
                      </tr>
                    ))}
                    <tr>
                      <th scope="row">Handoff action</th>
                      {options.map((option) => (
                        <td key={optionId(option)}>
                          {bookingActionLabel(option.result.bookingActionType)}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>

              <p className="bu-xs bu-muted">
                Tripadvisor uses a five point scale and Foursquare uses a ten point scale. The two
                rows are never averaged, and neither is a Busola rating.
              </p>

              <section aria-label="Concrete tradeoffs" className="bu-stack-sm">
                <h3 className="bu-h">Concrete tradeoffs</h3>
                {tradeoffRows(options).map(({ option, rows }) => (
                  <div className="bu-tradeoff-block" key={optionId(option)}>
                    <div className="bu-source-head">
                      <h4 className="bu-source-name">{option.result.title}</h4>
                      <DataModeBadge live={option.result.isLiveData} />
                    </div>
                    <ul className="bu-bullets">
                      {rows.map((row) => (
                        <li key={row}>{row}</li>
                      ))}
                    </ul>
                    <div className="bu-btn-row bu-mt-md">
                      {onAddToTrip ? <button
                        type="button"
                        className="bu-btn bu-btn-sm"
                        onClick={() => onAddToTrip(option)}
                        disabled={busyId === optionId(option)}
                      >
                        Add to trip
                      </button> : null}
                      {onHandoff ? <button
                        type="button"
                        className="bu-btn bu-btn-sm"
                        onClick={() => onHandoff(option)}
                        disabled={
                          busyId === optionId(option) ||
                          option.result.availabilityStatus === 'unavailable'
                        }
                      >
                        {bookingActionLabel(option.result.bookingActionType)}
                      </button> : null}
                      <button
                        type="button"
                        className="bu-btn bu-btn-sm bu-btn-quiet"
                        onClick={() => onRemove(optionId(option))}
                      >
                        Remove from comparison
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
