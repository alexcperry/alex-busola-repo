'use client';

import { useEffect, useState } from 'react';
import type { sharedTripSnapshot } from '@/lib/trip-sharing';
import { CATEGORY_TEXT, formatDate, formatMoney } from './OptionCard';
type SharedTrip = ReturnType<typeof sharedTripSnapshot>;

export default function SharedTripView({ token }: { token: string }) {
  const [trip, setTrip] = useState<SharedTrip | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/trip?share=${encodeURIComponent(token)}`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'This shared trip is no longer available.');
        if (!controller.signal.aborted) setTrip(data);
      }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [token]);
  return <main className="bu-shell"><header className="bu-masthead"><div><p className="bu-wordmark">Busola</p><p className="bu-tagline">A trip worth looking forward to.</p></div><span className="bu-badge">Shared itinerary · view only</span></header>
    {error ? <p className="bu-note bu-note-danger" role="alert">{error}</p> : !trip ? <p role="status">Opening the itinerary…</p> : <div className="bu-stack">
      <section className="bu-card"><p className="bu-eyebrow">Shared travel plan</p><h1 className="bu-h-lg">{trip.destination || 'Destination still to be decided'}</h1>
        <p>{trip.startDate ? formatDate(trip.startDate) : 'Dates open'}{trip.endDate ? ` to ${formatDate(trip.endDate)}` : ''}{trip.travelers ? ` · ${trip.travelers} travelers` : ''}</p>
        <p className="bu-sm bu-muted">A view-only copy of the plan at the time it was shared. Published prices may change; check the supplier for current availability.</p>
      </section>
      {trip.components.length ? trip.components.map(component => <article className="bu-card" key={component.componentId}>
        <p className="bu-eyebrow">{CATEGORY_TEXT[component.category]}</p><h2 className="bu-h">{component.title}</h2>
        {component.priceEvidence ? <p>{component.priceEvidence.isFromPrice ? 'From ' : ''}{formatMoney(component.priceEvidence.amount, component.priceEvidence.currency)} {component.priceEvidence.basis} · published price</p> : <p className="bu-sm">Check the supplier for the current price.</p>}
        {component.sourceUrl ? <a className="bu-btn bu-btn-sm" href={component.sourceUrl} target="_blank" rel="noopener noreferrer">View source</a> : null}
      </article>) : <section className="bu-card"><p>The traveler is still choosing the details.</p></section>}
      <a className="bu-btn" href="/">Plan your own trip with Busola</a>
    </div>}
  </main>;
}
