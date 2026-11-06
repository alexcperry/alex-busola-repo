'use client';

import type { ConciergeGuidance } from '@/lib/concierge-guidance';

export default function ConciergeSuggestions({ guidance, onExplore, busy }: {
  guidance?: ConciergeGuidance; onExplore: (text: string) => void; busy: boolean;
}) {
  if (!guidance || (!guidance.priorities.length && !guidance.optionalSuggestion && guidance.packageGuidance.kind === 'none')) return null;
  const suggestion = guidance.optionalSuggestion;
  const packageIdea = guidance.packageGuidance;
  return <section className="bu-card" aria-label="Thoughtful trip suggestions">
    <p className="bu-eyebrow">Made around you</p><h2 className="bu-h">A smoother trip</h2>
    {guidance.priorities.length ? <ul className="bu-bullets bu-mt-md">{guidance.priorities.slice(0, 3).map(point => <li key={point.id}>{point.text}</li>)}</ul> : null}
    {suggestion ? <div className="bu-mt-md"><p className="bu-sm">{suggestion.text}</p><p className="bu-xs bu-muted">{suggestion.benefit}</p>
      <button className="bu-btn bu-btn-sm" disabled={busy} onClick={() => onExplore(`Please explore this for my trip: ${suggestion.text}`)}>Explore this option</button>
    </div> : null}
    {packageIdea.kind !== 'none' ? <div className="bu-mt-md"><h3 className="bu-h">{packageIdea.kind === 'supplier_package' ? 'Package options' : 'Bring the trip together'}</h3>
      <p className="bu-sm">{packageIdea.text}</p>
      {packageIdea.offerRefs.map(ref => <a className="bu-btn bu-btn-sm" key={ref.offerId} href={ref.sourceUrl} target="_blank" rel="noopener noreferrer">View package with {ref.supplierName}</a>)}
      {packageIdea.nextSearch ? <button className="bu-btn bu-btn-sm" disabled={busy} onClick={() => onExplore(packageIdea.nextSearch!)}>Compare package options</button> : null}
    </div> : null}
  </section>;
}
