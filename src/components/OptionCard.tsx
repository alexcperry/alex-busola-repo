'use client';

import { formatQuotedPrice, hasQuotedPrice, validatedPriceEvidence, priceEvidenceSummary, isUnverifiedWebResult } from '@/lib/price-display';

import type {
  AvailabilityStatus,
  BookingActionType,
  Category,
  InventoryResult,
  OptionLabel,
  PlaceIntelligence,
  ScoreComponents,
  ScoredOption,
} from '@/lib/contract';

/* ===========================================================================
   Shared presentation helpers.

   These live beside OptionCard because every result surface needs the same
   data-mode badge, the same separated place attribution and the same money
   formatting. Importing one module keeps those rules in one place, so a mock
   price can never be rendered without its badge.
   =========================================================================== */

/** Stable identity for a scored option. The contract carries no option id. */
export function optionId(option: ScoredOption): string {
  return `${option.result.category}:${option.result.supplierName}:${option.result.supplierProductId}`;
}

export { formatMoney } from '@/lib/price-display';

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || 'Date not set';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', ...(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? { timeZone: 'UTC' } : {}) });
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || 'Not set';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || 'Not set';
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'Not measured';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
}

const TRANSIT_CATEGORIES: ReadonlySet<Category> = new Set<Category>([
  'flight',
  'private_jet',
  'helicopter',
  'transfer',
  'ground_transport',
  'car_rental',
]);

/** "Travel time" for anything that moves the traveler, otherwise stay length. */
export function durationLabel(category: Category): string {
  if (TRANSIT_CATEGORIES.has(category)) return 'Travel time';
  if (category === 'hotel') return 'Stay length';
  if (category === 'cruise' || category === 'yacht') return 'Voyage length';
  return 'Duration';
}

export function durationText(startIso: string, endIso: string): string {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 'Not published';
  const minutes = Math.round((end - start) / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  const days = Math.round(hours / 24);
  return `${days} nights`;
}

export const CATEGORY_TEXT: Record<Category, string> = {
  hotel: 'Hotel',
  flight: 'Flight',
  yacht: 'Yacht',
  cruise: 'Cruise',
  private_jet: 'Private jet',
  helicopter: 'Helicopter',
  transfer: 'Transfer',
  car_rental: 'Car rental',
  ground_transport: 'Ground transport',
  activity: 'Activity',
};

export const LABEL_TEXT: Record<OptionLabel, string> = {
  recommended: 'Recommended',
  best_value: 'Best value',
  lowest_price: 'Lowest price',
  most_flexible: 'Most flexible',
  most_premium: 'Most premium',
  fastest: 'Fastest',
  best_rated: 'Best rated',
};

export const AVAILABILITY_TEXT: Record<AvailabilityStatus, string> = {
  available: 'Available',
  limited: 'Limited availability',
  on_request: 'On request',
  unavailable: 'Not available',
};

export const SCORE_TEXT: Record<keyof ScoreComponents, string> = {
  travelerPreferenceFit: 'Preference fit',
  priceValueFit: 'Price value',
  tripadvisorTrustSignal: 'Tripadvisor trust',
  foursquareGeographicRelevance: 'Foursquare locality',
  convenienceLogistics: 'Convenience',
  flexibilityCancellation: 'Flexibility',
  supplierReliability: 'Supplier reliability',
};

/** Handoff wording. None of these words claim a reservation was made. */
export function bookingActionLabel(type: BookingActionType): string {
  switch (type) {
    case 'request_to_book':
      return 'Request to book';
    case 'quote_request':
      return 'Request a quote';
    case 'redirect':
    case 'deep_link':
    default:
      return 'Continue to supplier';
  }
}

export function bookingActionNote(type: BookingActionType): string {
  switch (type) {
    case 'request_to_book':
      return 'Open the supplier’s booking page to choose and pay there.';
    case 'quote_request':
      return 'Open the supplier’s page to request a current quote.';
    default:
      return 'Complete your booking with the supplier, then keep the confirmation in your Living Trip.';
  }
}

/* ---------------------------- Badges ---------------------------- */

/** Spec 14.3: every result states live or mock. Never defaulted to live. */
export function DataModeBadge({
  live,
  scope,
}: {
  live: boolean;
  scope?: string;
}) {
  const text = live ? 'Live data' : 'Mock data';
  return (
    <span className={`bu-badge ${live ? 'bu-badge-live' : 'bu-badge-mock'}`}>
      <span className="bu-dot" aria-hidden="true" />
      {scope ? `${scope}: ${text}` : text}
    </span>
  );
}

export function PriceEvidenceDetails({ result }: { result: Pick<InventoryResult, 'priceAmount' | 'currency' | 'priceBasis' | 'priceEvidence'> }) {
  const evidence = validatedPriceEvidence(result);
  if (!evidence) return null;
  return (
    <span className="bu-stack-sm bu-xs" aria-label="Price evidence">
      <span>{priceEvidenceSummary(result)}</span>
      <a href={evidence.sourceUrl} target="_blank" rel="noopener noreferrer">{evidence.sourceTitle}</a>
      <span>Observed <time dateTime={evidence.observedAt}>{formatDateTime(evidence.observedAt)}</time></span>
      <span>{evidence.excerpt}</span>
    </span>
  );
}

export function SourceTimestamp({ iso }: { iso: string }) {
  return (
    <span className="bu-xs bu-muted bu-num">Source read {formatDateTime(iso)}</span>
  );
}

export function LabelBadges({ labels, priceKnown = true, unverified = false }: { labels: readonly OptionLabel[]; priceKnown?: boolean; unverified?: boolean }) {
  const visible = unverified ? [] : priceKnown ? labels : labels.filter(label => label !== 'lowest_price' && label !== 'best_value');
  if (!visible.length) return null;
  return (
    <div className="bu-badge-row">
      {visible.map((label) => (
        <span
          key={label}
          className={`bu-badge ${label === 'recommended' ? 'bu-badge-accent' : ''}`}
        >
          {LABEL_TEXT[label]}
        </span>
      ))}
    </div>
  );
}

export function AvailabilityBadge({ status }: { status: AvailabilityStatus }) {
  const tone =
    status === 'available'
      ? 'bu-badge-live'
      : status === 'unavailable'
        ? 'bu-badge-danger'
        : 'bu-badge-warn';
  return <span className={`bu-badge ${tone}`}>{AVAILABILITY_TEXT[status]}</span>;
}

export function ConfidenceBadge({ confidence }: { confidence: 'high' | 'medium' | 'low' }) {
  const tone =
    confidence === 'high' ? 'bu-badge-live' : confidence === 'low' ? 'bu-badge-danger' : 'bu-badge-warn';
  return <span className={`bu-badge ${tone}`}>{`${confidence} confidence`}</span>;
}

/* ---------------------- Offline image placeholders ---------------------- */

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/**
 * The sandbox never loads a remote image. Supplier photo references are shown
 * as a counted, labelled placeholder so the visual mode still reads as a
 * gallery without a single network request leaving the loopback address.
 */
export function PlaceholderImage({ seed, caption }: { seed: string; caption: string }) {
  const hue = hashSeed(seed) % 360;
  const second = (hue + 38) % 360;
  return (
    <div
      className="bu-thumb"
      style={{
        backgroundImage: `linear-gradient(140deg, hsl(${hue} 26% 34%) 0%, hsl(${second} 22% 20%) 100%)`,
      }}
    >
      <span className="bu-thumb-label">{caption}</span>
    </div>
  );
}

export function ThumbStrip({
  urls,
  seedPrefix,
  max = 4,
}: {
  urls: readonly string[];
  seedPrefix: string;
  max?: number;
}) {
  if (!urls.length) {
    return <p className="bu-empty">No supplier photo references were returned.</p>;
  }
  const shown = urls.slice(0, max);
  return (
    <div className="bu-stack-sm">
      <div className="bu-thumbs">
        {shown.map((url, index) => (
          <PlaceholderImage key={`${url}-${index}`} seed={`${seedPrefix}-${url}`} caption={`Photo ${index + 1}`} />
        ))}
      </div>
      <p className="bu-xs bu-muted">
        {urls.length} photo {urls.length === 1 ? 'reference' : 'references'} returned. Images are not
        downloaded in the sandbox, so placeholders are shown instead.
      </p>
    </div>
  );
}

/* --------------------- Separated place intelligence --------------------- */

function ratingText(rating: number | null, reviews: number | null): string {
  if (rating === null) return 'No rating returned';
  const base = `${rating.toFixed(1)} out of 5`;
  if (reviews === null) return base;
  return `${base} from ${reviews.toLocaleString('en-US')} reviews`;
}

/**
 * Spec 10.1 and 8.5. Tripadvisor and Foursquare are rendered as two separate
 * panels, never averaged, and never labelled as a Busola rating. Each
 * attribution string from the adapter is printed verbatim.
 */
export function PlaceSignals({
  place,
  detailed = false,
}: {
  place: PlaceIntelligence | null;
  detailed?: boolean;
}) {
  if (!place) {
    return (
      <p className="bu-note">
        No place intelligence was matched to this result. No rating is shown, because Busola does not
        publish a rating of its own.
      </p>
    );
  }

  return (
    <div className="bu-cols-2">
      <section className="bu-source bu-source-tripadvisor" aria-label="Tripadvisor signals">
        <div className="bu-source-head">
          <h4 className="bu-source-name">Tripadvisor signals</h4>
          <DataModeBadge live={place.isLiveData} />
        </div>
        <dl className="bu-kv">
          <dt>Rating</dt>
          <dd className="bu-num">{ratingText(place.tripadvisorRating, place.tripadvisorReviewCount)}</dd>
          <dt>Review recency</dt>
          <dd className="bu-num">
            {place.tripadvisorReviewRecencyScore === null
              ? 'Not scored'
              : `${Math.round(place.tripadvisorReviewRecencyScore * 100)} of 100`}
          </dd>
          <dt>Location id</dt>
          <dd className="bu-mono">{place.tripadvisorLocationId || 'Not returned'}</dd>
        </dl>
        {place.tripadvisorSentimentSummary ? (
          <p className="bu-sm bu-soft bu-mt-sm">
            {place.tripadvisorSentimentSummary}
          </p>
        ) : null}
        {detailed && place.travelerHighlights.length ? (
          <ul className="bu-bullets bu-mt-sm">
            {place.travelerHighlights.slice(0, 5).map((highlight) => (
              <li key={highlight}>{highlight}</li>
            ))}
          </ul>
        ) : null}
        <Attribution strings={place.sourceAttribution} match="tripadvisor" />
      </section>

      <section className="bu-source bu-source-foursquare" aria-label="Foursquare signals">
        <div className="bu-source-head">
          <h4 className="bu-source-name">Foursquare signals</h4>
          <DataModeBadge live={place.isLiveData} />
        </div>
        <dl className="bu-kv">
          <dt>Rating</dt>
          <dd className="bu-num">
            {place.foursquareRating === null
              ? 'No rating returned'
              : `${place.foursquareRating.toFixed(1)} out of 10`}
          </dd>
          <dt>Popularity</dt>
          <dd className="bu-num">
            {place.foursquarePopularitySignal === null
              ? 'Not scored'
              : `${Math.round(place.foursquarePopularitySignal * 100)} of 100`}
          </dd>
          <dt>Distance</dt>
          <dd className="bu-num">
            {place.distanceFromTripLocationKm === null
              ? 'Not computed'
              : `${place.distanceFromTripLocationKm.toFixed(1)} km from trip centre`}
          </dd>
          <dt>Place id</dt>
          <dd className="bu-mono">{place.foursquarePlaceId || 'Not returned'}</dd>
        </dl>
        {detailed && place.foursquareAttributes.length ? (
          <ul className="bu-bullets bu-mt-sm">
            {place.foursquareAttributes.slice(0, 6).map((attribute) => (
              <li key={attribute}>{attribute}</li>
            ))}
          </ul>
        ) : null}
        <Attribution strings={place.sourceAttribution} match="foursquare" />
      </section>
    </div>
  );
}

/**
 * Attribution strings are printed exactly as the adapter supplied them. When a
 * string cannot be matched to one source by name, it is printed in both panels
 * rather than dropped, because dropping a required attribution is worse than
 * repeating it.
 */
function Attribution({ strings, match }: { strings: readonly string[]; match: string }) {
  const lower = match.toLowerCase();
  const other = lower === 'tripadvisor' ? 'foursquare' : 'tripadvisor';
  const mine = strings.filter((line) => {
    const text = line.toLowerCase();
    if (text.includes(lower)) return true;
    return !text.includes(other);
  });
  if (!mine.length) {
    return (
      <p className="bu-attribution">Attribution string was not supplied by the adapter.</p>
    );
  }
  return (
    <ul className="bu-attribution">
      {mine.map((line, index) => (
        <li key={`${index}-${line}`}>{line}</li>
      ))}
    </ul>
  );
}

/* ------------------------- Supplier rating block ------------------------- */

export function SupplierRating({ result }: { result: InventoryResult }) {
  return (
    <section className="bu-source" aria-label="Supplier rating">
      <div className="bu-source-head">
        <h4 className="bu-source-name">{result.supplierName} own rating</h4>
        <DataModeBadge live={result.isLiveData} />
      </div>
      <p className="bu-sm bu-num">{ratingText(result.rating, result.reviewCount)}</p>
      <p className="bu-attribution">
        Rating published by {result.supplierName}. This is not a Tripadvisor value, a Foursquare value
        or a Busola value.
      </p>
    </section>
  );
}

/* ------------------------------ Score block ------------------------------ */

export function ScoreBreakdown({ option }: { option: ScoredOption }) {
  if (isUnverifiedWebResult(option.result)) return <p className="bu-xs bu-muted">Suitability has not been verified. Published web sources are not scored as matched inventory.</p>;
  const rows = Object.entries(option.components) as [keyof ScoreComponents, number][];
  return (
    <div className="bu-score">
      <p className="bu-eyebrow">Score inputs</p>
      {rows.map(([key, value]) => {
        const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
        return (
          <div className="bu-score-row" key={key}>
            <span>{SCORE_TEXT[key]}</span>
            <span className="bu-bar" aria-hidden="true">
              <span className="bu-bar-fill" style={{ width: `${percent}%` }} />
            </span>
            <span className="bu-num">{percent}</span>
          </div>
        );
      })}
      <p className="bu-xs bu-muted bu-num">
        Weighted total {Math.round(option.total)} of 100
      </p>
    </div>
  );
}

/* ------------------------------ Option card ------------------------------ */

export interface OptionCardProps {
  option: ScoredOption;
  /** Executive keeps the card terse. Discovery adds photos and context. */
  mode: 'executive' | 'discovery';
  /** Shown as a rank chip when the caller orders a list. */
  rank?: number;
  /** Visually promotes the single recommended option. */
  lead?: boolean;
  compareChecked?: boolean;
  onToggleCompare?: (option: ScoredOption) => void;
  onAddToTrip?: (option: ScoredOption) => void;
  onHandoff?: (option: ScoredOption) => void;
  /** Disables both actions while a request for this option is in flight. */
  busy?: boolean;
  /** Set when the option is already a component of the open trip. */
  inTrip?: boolean;
}

export default function OptionCard({
  option,
  mode,
  rank,
  lead = false,
  compareChecked = false,
  onToggleCompare,
  onAddToTrip,
  onHandoff,
  busy = false,
  inTrip = false,
}: OptionCardProps) {
  const { result, place } = option;
  const id = optionId(option);
  const detailEntries = Object.entries(result.detail ?? {}).filter(
    ([, value]) => value !== null && value !== '',
  );

  return (
    <article className={`bu-option ${lead ? 'bu-option-lead' : ''}`} aria-labelledby={`${id}-title`}>
      <header className="bu-stack-sm">
        <div className="bu-badge-row">
          <span className="bu-badge">{CATEGORY_TEXT[result.category]}</span>
          {typeof rank === 'number' ? <span className="bu-badge">{`${isUnverifiedWebResult(result) ? 'Source' : 'Rank'} ${rank}`}</span> : null}
          <DataModeBadge live={result.isLiveData} />
          <AvailabilityBadge status={result.availabilityStatus} />
          <ConfidenceBadge confidence={option.confidence} />
        </div>
        <LabelBadges labels={option.labels} priceKnown={hasQuotedPrice(result)} unverified={isUnverifiedWebResult(result)} />
        <h3 className="bu-option-title" id={`${id}-title`}>
          {result.title}
        </h3>
        <p className="bu-option-sub">
          {result.supplierName}
          {result.origin ? ` ${'·'} ${result.origin} to ${result.destination}` : ` ${'·'} ${result.destination}`}
        </p>
      </header>

      <div className="bu-stack-sm">
        <div className="bu-price">
          <span className="bu-price-amount">{formatQuotedPrice(result)}</span>
          <span className="bu-price-basis">{result.priceBasis || 'price basis not stated'}</span>
          {hasQuotedPrice(result) ? <DataModeBadge live={result.isLiveData} scope="Price" /> : null}
        </div>
        <SourceTimestamp iso={result.sourceTimestamp} />
        <PriceEvidenceDetails result={result} />
      </div>

      <p className="bu-explain">{option.explanation || 'No explanation sentence was returned.'}</p>

      <dl className="bu-kv">
        <dt>{durationLabel(result.category)}</dt>
        <dd className="bu-num">{isUnverifiedWebResult(result) ? 'Dates not verified' : durationText(result.startDatetime, result.endDatetime)}</dd>
        <dt>Starts</dt>
        <dd className="bu-num">{isUnverifiedWebResult(result) ? 'Not matched to request' : formatDateTime(result.startDatetime)}</dd>
        <dt>Ends</dt>
        <dd className="bu-num">{isUnverifiedWebResult(result) ? 'Not matched to request' : formatDateTime(result.endDatetime)}</dd>
        <dt>Travelers</dt>
        <dd className="bu-num">{isUnverifiedWebResult(result) ? 'Occupancy not verified' : result.travelerCount}</dd>
        <dt>Cancellation</dt>
        <dd>{result.cancellationTerms || 'Terms were not published by the supplier.'}</dd>
      </dl>

      {option.memorySignals.length ? (
        <section className="bu-note bu-note-accent" aria-label="Remembered preferences applied">
          <p className="bu-eyebrow">Memory applied</p>
          <ul className="bu-bullets">
            {option.memorySignals.map((signal) => (
              <li key={signal}>{signal}</li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="bu-xs bu-muted">No remembered preference changed this option.</p>
      )}

      {mode === 'discovery' ? (
        <>
          <ThumbStrip urls={result.imageUrls} seedPrefix={id} />
          {result.description ? <p className="bu-sm bu-soft">{result.description}</p> : null}
          <SupplierRating result={result} />
          <PlaceSignals place={place} detailed />
          {detailEntries.length ? (
            <div className="bu-table-wrap">
              <table className="bu-table">
                <caption>Supplier detail fields</caption>
                <tbody>
                  {detailEntries.map(([key, value]) => (
                    <tr key={key}>
                      <th scope="row">{key}</th>
                      <td>{String(value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <ScoreBreakdown option={option} />
        </>
      ) : (
        <>
          <SupplierRating result={result} />
          <PlaceSignals place={place} />
        </>
      )}

      <footer className="bu-stack-sm">
        <div className="bu-btn-row">
          {onAddToTrip ? (
            <button
              type="button"
              className="bu-btn"
              onClick={() => onAddToTrip(option)}
              disabled={busy || inTrip}
            >
              {inTrip ? 'Already in trip' : 'Add to trip'}
            </button>
          ) : null}
          {onHandoff ? (
            <button
              type="button"
              className="bu-btn bu-btn-primary"
              onClick={() => onHandoff(option)}
              disabled={busy || result.availabilityStatus === 'unavailable'}
            >
              {bookingActionLabel(result.bookingActionType)}
            </button>
          ) : null}
        </div>
        {onToggleCompare ? (
          <label className="bu-check" htmlFor={`${id}-compare`}>
            <input
              id={`${id}-compare`}
              type="checkbox"
              checked={compareChecked}
              onChange={() => onToggleCompare(option)}
            />
            <span>Add to comparison</span>
          </label>
        ) : null}
        <p className="bu-xs bu-muted">{bookingActionNote(result.bookingActionType)}</p>
        <p className="bu-xs bu-muted">
          Supplier handoff target
          <br />
          <span className="bu-mono">{result.bookingUrl || 'Not supplied'}</span>
        </p>
      </footer>
    </article>
  );
}
