'use client';

import { formatQuotedPrice, priceEvidenceSummary } from '@/lib/price-display';

import { useMemo, useState } from 'react';
import type { Category, PlaceIntelligence, ScoredOption, TripIntent, TripWorkspace } from '@/lib/contract';
import OptionCard, {
  CATEGORY_TEXT,
  DataModeBadge,
  PlaceholderImage,
  ThumbStrip,
  formatDate,
  optionId,
} from './OptionCard';

export interface DiscoveryViewProps {
  options: ScoredOption[];
  byCategory: Partial<Record<Category, ScoredOption[]>>;
  intent: TripIntent | null;
  trip: TripWorkspace | null;
  compareIds: string[];
  onToggleCompare: (option: ScoredOption) => void;
  onAddToTrip?: (option: ScoredOption) => void;
  onHandoff?: (option: ScoredOption) => void;
  tripComponentKeys?: string[];
  busyId?: string | null;
  loading: boolean;
  partialFailure?: boolean;
}

type DaySuggestion = {
  date: string;
  entries: { slot: string; title: string; detail: string; live: boolean }[];
};

function locality(address: string): string {
  const parts = address
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return 'Locality not returned';
  return parts.length > 1 ? parts[parts.length - 2] : parts[0];
}

function collectPlaces(options: ScoredOption[]): PlaceIntelligence[] {
  const seen = new Map<string, PlaceIntelligence>();
  for (const option of options) {
    const place = option.place;
    if (!place) continue;
    const key = place.canonicalPlaceId || `${place.placeName}:${place.address}`;
    if (!seen.has(key)) seen.set(key, place);
  }
  const places: PlaceIntelligence[] = [];
  seen.forEach((place) => places.push(place));
  return places.sort((a, b) => b.nearbyRelevanceScore - a.nearbyRelevanceScore);
}

function dayList(startDate: string, endDate: string, max = 14): string[] {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime())) return [];
  const days: string[] = [];
  const last = Number.isNaN(end.getTime()) || end < start ? start : end;
  for (let cursor = new Date(start); cursor <= last && days.length < max; ) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + 86400000);
  }
  return days;
}

/**
 * Suggestions only. Nothing here is a reservation, and the heading says so.
 * Activities are paced one per slot so a day never reads as fully committed.
 */
function buildSuggestions(
  days: string[],
  activities: ScoredOption[],
  places: PlaceIntelligence[],
): DaySuggestion[] {
  const slots = ['Morning', 'Afternoon', 'Evening'];
  let activityIndex = 0;
  let placeIndex = 0;
  return days.map((date) => {
    const entries: DaySuggestion['entries'] = [];
    for (const slot of slots) {
      if (slot !== 'Evening' && activityIndex < activities.length) {
        const option = activities[activityIndex];
        activityIndex += 1;
        entries.push({
          slot,
          title: option.result.title,
          detail: `${CATEGORY_TEXT[option.result.category]} from ${option.result.supplierName}, ${formatQuotedPrice(option.result)}${priceEvidenceSummary(option.result) ? `. ${priceEvidenceSummary(option.result)}` : ''}`,
          live: option.result.isLiveData,
        });
        continue;
      }
      if (placeIndex < places.length) {
        const place = places[placeIndex];
        placeIndex += 1;
        entries.push({
          slot,
          title: place.placeName,
          detail: `${place.category} in ${locality(place.address)}${
            place.distanceFromTripLocationKm === null
              ? ''
              : `, ${place.distanceFromTripLocationKm.toFixed(1)} km from trip centre`
          }`,
          live: place.isLiveData,
        });
      }
    }
    return { date, entries };
  });
}

/**
 * Spec 12 item 4. The richer visual mode: photo placeholders, nearby places,
 * neighbourhood context, both rating sources shown apart, and a day by day
 * suggestion grid.
 */
export default function DiscoveryView({
  options,
  byCategory,
  intent,
  trip,
  compareIds,
  onToggleCompare,
  onAddToTrip,
  onHandoff,
  tripComponentKeys = [],
  busyId = null,
  loading,
  partialFailure = false,
}: DiscoveryViewProps) {
  const categories = useMemo(
    () => (Object.keys(byCategory) as Category[]).filter((key) => (byCategory[key] ?? []).length),
    [byCategory],
  );
  const [filter, setFilter] = useState<Category | 'all'>('all');
  const activeCategory = filter !== 'all' && categories.includes(filter) ? filter : 'all';
  const shown = activeCategory === 'all' ? options : byCategory[activeCategory] ?? [];

  const places = useMemo(() => collectPlaces(options), [options]);
  const inTrip = new Set(tripComponentKeys);

  const startDate = intent?.startDate || trip?.startDate || '';
  const endDate = intent?.endDate || trip?.endDate || '';
  const days = useMemo(() => dayList(startDate, endDate), [startDate, endDate]);
  const activities = useMemo(
    () => options.filter((option) => option.result.category === 'activity'),
    [options],
  );
  const suggestions = useMemo(
    () => buildSuggestions(days, activities, places),
    [days, activities, places],
  );

  const neighbourhoods = useMemo(() => {
    const groups = new Map<
      string,
      { count: number; closest: number | null; tripadvisor: number[]; foursquare: number[] }
    >();
    for (const place of places) {
      const key = locality(place.address);
      const row = groups.get(key) ?? { count: 0, closest: null, tripadvisor: [], foursquare: [] };
      row.count += 1;
      if (place.distanceFromTripLocationKm !== null) {
        row.closest =
          row.closest === null
            ? place.distanceFromTripLocationKm
            : Math.min(row.closest, place.distanceFromTripLocationKm);
      }
      if (place.tripadvisorRating !== null) row.tripadvisor.push(place.tripadvisorRating);
      if (place.foursquareRating !== null) row.foursquare.push(place.foursquareRating);
      groups.set(key, row);
    }
    const entries: [string, { count: number; closest: number | null; tripadvisor: number[]; foursquare: number[] }][] = [];
    groups.forEach((value, key) => entries.push([key, value]));
    return entries.sort((a, b) => b[1].count - a[1].count);
  }, [places]);

  if (loading && !options.length) {
    return (
      <section className="bu-card" aria-label="Discovery">
        <h2 className="bu-h">Discovery</h2>
        <p className="bu-note bu-note-info" style={{ marginBlockStart: 10 }}>
          <span className="bu-pulse" aria-hidden="true" /> Specialist agents are still returning
          inventory and place intelligence. Cards appear per category as each agent finishes.
        </p>
      </section>
    );
  }

  if (!options.length) {
    return (
      <section className="bu-card" aria-label="Discovery">
        <h2 className="bu-h">Discovery</h2>
        <p className="bu-empty" style={{ marginBlockStart: 10 }}>
          {partialFailure
            ? 'Nothing to explore yet. Every agent that ran failed or returned nothing, and the exact errors are in the agent activity panel.'
            : 'Nothing to explore yet. Send a trip request first.'}
        </p>
      </section>
    );
  }

  return (
    <div className="bu-stack">
      {partialFailure ? (
        <p className="bu-note bu-note-warn">
          At least one specialist agent failed. Some categories are missing from this view.
        </p>
      ) : null}

      <section className="bu-card" aria-label="Category filter">
        <div className="bu-card-head">
          <h2 className="bu-h">Explore results</h2>
          <span className="bu-badge bu-num">{options.length} options</span>
        </div>
        <div className="bu-tabs" role="tablist" aria-label="Result categories">
          <button
            type="button"
            role="tab"
            className="bu-tab"
            aria-selected={activeCategory === 'all'}
            onClick={() => setFilter('all')}
          >
            All
            <span className="bu-tab-count">{options.length}</span>
          </button>
          {categories.map((category) => (
            <button
              key={category}
              type="button"
              role="tab"
              className="bu-tab"
              aria-selected={activeCategory === category}
              onClick={() => setFilter(category)}
            >
              {CATEGORY_TEXT[category]}
              <span className="bu-tab-count">{(byCategory[category] ?? []).length}</span>
            </button>
          ))}
        </div>
      </section>

      <div className="bu-stack">
        {shown.map((option, index) => (
          <OptionCard
            key={optionId(option)}
            option={option}
            mode="discovery"
            rank={index + 1}
            lead={index === 0 && activeCategory === 'all'}
            compareChecked={compareIds.includes(optionId(option))}
            onToggleCompare={onToggleCompare}
            onAddToTrip={onAddToTrip}
            onHandoff={onHandoff}
            busy={busyId === optionId(option)}
            inTrip={inTrip.has(optionId(option))}
          />
        ))}
      </div>

      <section className="bu-card" aria-label="Nearby places">
        <div className="bu-card-head">
          <h3 className="bu-h">Nearby places</h3>
          <span className="bu-badge bu-num">{places.length} matched</span>
        </div>
        {!places.length ? (
          <p className="bu-empty">
            No place intelligence was matched. Tripadvisor and Foursquare lookups may be disabled in
            the admin panel.
          </p>
        ) : (
          <div className="bu-cols-2">
            {places.slice(0, 8).map((place) => (
              <article
                className="bu-source"
                key={place.canonicalPlaceId || place.placeName}
                aria-label={place.placeName}
              >
                <div className="bu-thumbs" style={{ marginBlockEnd: 10 }}>
                  {(place.photoUrls.length ? place.photoUrls.slice(0, 2) : ['none']).map(
                    (url, index) => (
                      <PlaceholderImage
                        key={`${url}-${index}`}
                        seed={`${place.canonicalPlaceId}-${url}`}
                        caption={place.photoUrls.length ? `Photo ${index + 1}` : 'No photo'}
                      />
                    ),
                  )}
                </div>
                <div className="bu-source-head">
                  <h4 className="bu-source-name">{place.placeName}</h4>
                  <DataModeBadge live={place.isLiveData} />
                </div>
                <dl className="bu-kv">
                  <dt>Type</dt>
                  <dd>{place.category}</dd>
                  <dt>Address</dt>
                  <dd>{place.address || 'Not returned'}</dd>
                  <dt>Distance</dt>
                  <dd className="bu-num">
                    {place.distanceFromTripLocationKm === null
                      ? 'Not computed'
                      : `${place.distanceFromTripLocationKm.toFixed(1)} km from trip centre`}
                  </dd>
                  <dt>Relevance</dt>
                  <dd className="bu-num">{Math.round(place.nearbyRelevanceScore * 100)} of 100</dd>
                </dl>

                <div className="bu-cols-2" style={{ marginBlockStart: 10 }}>
                  <div>
                    <p className="bu-eyebrow">Tripadvisor</p>
                    <p className="bu-sm bu-num">
                      {place.tripadvisorRating === null
                        ? 'No rating returned'
                        : `${place.tripadvisorRating.toFixed(1)} out of 5`}
                      {place.tripadvisorReviewCount === null
                        ? ''
                        : ` from ${place.tripadvisorReviewCount.toLocaleString('en-US')} reviews`}
                    </p>
                    {place.tripadvisorSentimentSummary ? (
                      <p className="bu-xs bu-muted">{place.tripadvisorSentimentSummary}</p>
                    ) : null}
                    {place.travelerHighlights.length ? (
                      <ul className="bu-bullets" style={{ marginBlockStart: 6 }}>
                        {place.travelerHighlights.slice(0, 3).map((highlight) => (
                          <li key={highlight}>{highlight}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  <div>
                    <p className="bu-eyebrow">Foursquare</p>
                    <p className="bu-sm bu-num">
                      {place.foursquareRating === null
                        ? 'No rating returned'
                        : `${place.foursquareRating.toFixed(1)} out of 10`}
                    </p>
                    <p className="bu-xs bu-muted bu-num">
                      {place.foursquarePopularitySignal === null
                        ? 'Popularity not scored'
                        : `Popularity ${Math.round(place.foursquarePopularitySignal * 100)} of 100`}
                    </p>
                    {place.foursquareAttributes.length ? (
                      <ul className="bu-bullets" style={{ marginBlockStart: 6 }}>
                        {place.foursquareAttributes.slice(0, 4).map((attribute) => (
                          <li key={attribute}>{attribute}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </div>

                <ul className="bu-attribution">
                  {place.sourceAttribution.length ? (
                    place.sourceAttribution.map((line, index) => (
                      <li key={`${index}-${line}`}>{line}</li>
                    ))
                  ) : (
                    <li>Attribution string was not supplied by the adapter.</li>
                  )}
                </ul>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="bu-card" aria-label="Neighbourhood context">
        <h3 className="bu-h">Neighbourhood context</h3>
        {!neighbourhoods.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No addresses were returned, so no neighbourhood grouping is available.
          </p>
        ) : (
          <div className="bu-table-wrap" style={{ marginBlockStart: 10 }}>
            <table className="bu-table">
              <caption>Grouped from returned addresses. Sources stay separate.</caption>
              <thead>
                <tr>
                  <th scope="col">Locality</th>
                  <th scope="col">Places</th>
                  <th scope="col">Closest</th>
                  <th scope="col">Tripadvisor range</th>
                  <th scope="col">Foursquare range</th>
                </tr>
              </thead>
              <tbody>
                {neighbourhoods.map(([name, row]) => (
                  <tr key={name}>
                    <th scope="row">{name}</th>
                    <td className="bu-num">{row.count}</td>
                    <td className="bu-num">
                      {row.closest === null ? 'Not computed' : `${row.closest.toFixed(1)} km`}
                    </td>
                    <td className="bu-num">
                      {row.tripadvisor.length
                        ? `${Math.min(...row.tripadvisor).toFixed(1)} to ${Math.max(...row.tripadvisor).toFixed(1)} of 5`
                        : 'No rating'}
                    </td>
                    <td className="bu-num">
                      {row.foursquare.length
                        ? `${Math.min(...row.foursquare).toFixed(1)} to ${Math.max(...row.foursquare).toFixed(1)} of 10`
                        : 'No rating'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {intent?.interests.length ? (
          <p className="bu-xs bu-muted" style={{ marginBlockStart: 8 }}>
            Interests parsed from the request: {intent.interests.join(', ')}.
          </p>
        ) : null}
      </section>

      <section className="bu-card" aria-label="Day by day suggestions">
        <div className="bu-card-head">
          <h3 className="bu-h">Day by day suggestions</h3>
          <span className="bu-badge bu-badge-warn">Suggestions only</span>
        </div>
        {!days.length ? (
          <p className="bu-empty">
            No dates were parsed from the request, so no day grid can be built. Add dates to the
            request.
          </p>
        ) : (
          <div className="bu-stack-sm">
            <p className="bu-xs bu-muted">
              Nothing below is reserved. Add a component to the trip workspace to track it.
            </p>
            <div className="bu-cols-3">
              {suggestions.map((day, index) => (
                <article className="bu-source" key={day.date}>
                  <div className="bu-source-head">
                    <h4 className="bu-source-name">{`Day ${index + 1}`}</h4>
                    <span className="bu-badge bu-num">{formatDate(day.date)}</span>
                  </div>
                  {day.entries.length ? (
                    <ul className="bu-stack-sm">
                      {day.entries.map((entry) => (
                        <li key={`${day.date}-${entry.slot}-${entry.title}`}>
                          <p className="bu-eyebrow">{entry.slot}</p>
                          <p className="bu-sm">{entry.title}</p>
                          <p className="bu-xs bu-muted">{entry.detail}</p>
                          <div className="bu-badge-row" style={{ marginBlockStart: 4 }}>
                            <DataModeBadge live={entry.live} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="bu-xs bu-muted">
                      No activity or place was returned for this day. The day is open.
                    </p>
                  )}
                </article>
              ))}
            </div>
          </div>
        )}
      </section>

      {options[0] ? (
        <section className="bu-card" aria-label="Lead option gallery">
          <h3 className="bu-h">Gallery for the lead option</h3>
          <div style={{ marginBlockStart: 10 }}>
            <ThumbStrip
              urls={options[0].result.imageUrls}
              seedPrefix={optionId(options[0])}
              max={8}
            />
          </div>
        </section>
      ) : null}
    </div>
  );
}
