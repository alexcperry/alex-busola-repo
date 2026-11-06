import type { TripWorkspace } from './contract';

/** Explicit share projection, never a serialized private TripWorkspace. */
function visibleText(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, 240)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[contact removed]')
    .replace(/\+?\d[\d ().-]{8,}\d/g, '[contact removed]') : '';
}
function publicSource(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || !url.hostname.includes('.') || /^(?:\d+\.){3}\d+$/.test(url.hostname) || /(?:^|\.)(?:localhost|local|internal|invalid|test)$/.test(url.hostname)) return null;
    // Source only: strip query/fragment carrying referral, session or booking identifiers.
    url.search = ''; url.hash = ''; return url.toString();
  } catch { return null; }
}
export function sharedTripSnapshot(trip: TripWorkspace) {
  return {
    readOnly: true, title: 'Shared travel plan', destination: visibleText(trip.destination),
    startDate: trip.startDate, endDate: trip.endDate, travelers: trip.travelers,
    components: trip.components.filter(c => c.status !== 'suggested').map((component, index) => {
      const result = component.resultRef, evidence = result.priceEvidence;
      const published = evidence?.kind === 'web_observed';
      return {
        componentId: `shared-${index + 1}`, category: component.category,
        title: visibleText(result.title), startDatetime: component.startDatetime, endDatetime: component.endDatetime,
        // Never disclose private supplier quote paths, account fields or confirmation references.
        sourceUrl: published ? publicSource(evidence.sourceUrl) : null,
        priceEvidence: published ? { kind: 'web_observed', amount: evidence.amount, currency: evidence.currency,
          basis: visibleText(evidence.basis), isFromPrice: evidence.isFromPrice, taxes: evidence.taxes,
          observedAt: evidence.observedAt, matchesRequest: false } : null,
        bookingStatus: 'Not verified by this shared view',
      };
    }),
  };
}
