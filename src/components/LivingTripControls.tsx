'use client';

import { useEffect, useState } from 'react';
import type { TripWorkspace } from '@/lib/contract';
import TripWorkspacePanel from './TripWorkspacePanel';

type RequestJSON = <T>(endpoint: string, init?: RequestInit) => Promise<T>;
type Version = { version: number; createdAt: string; trip: TripWorkspace };

export default function LivingTripControls({ trip, request, onChange, disabled }: {
  trip: TripWorkspace | null; request: RequestJSON;
  onChange: (trip: TripWorkspace | null) => void; disabled: boolean;
}) {
  const [trips, setTrips] = useState<TripWorkspace[]>([]);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [versions, setVersions] = useState<Version[]>([]);
  const [historical, setHistorical] = useState<TripWorkspace | null>(null);
  const [share, setShare] = useState<{ token: string; url: string; expiresAt: string } | null>(null);
  useEffect(() => {
    if (disabled) return;
    let current = true;
    request<{ trips: TripWorkspace[] }>('/api/trip?list=1')
      .then(data => { if (current) setTrips(data.trips); })
      .catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [request, trip?.tripId, trip?.version, disabled]);
  useEffect(() => { setVersions([]); setHistorical(null); setShare(null); }, [trip?.tripId]);

  async function perform(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'The trip could not be updated.'); }
    finally { setBusy(false); }
  }
  const locked = busy || disabled;
  const current = creating ? null : trip;
  return <section className="bu-card" aria-label="Living Trip controls">
    <div className="bu-card-head">
      <div><p className="bu-eyebrow">Living Trip</p><h2 className="bu-h">Your plans, ready to pick up again</h2></div>
      <div className="bu-row">
        {trip?.version ? <span className="bu-badge">Version {trip.version}</span> : null}
        <button className="bu-btn bu-btn-sm" disabled={locked} onClick={() => { setCreating(true); setEditing(true); }}>New trip</button>
        {trip ? <button className="bu-btn bu-btn-sm" disabled={locked} onClick={() => { setCreating(false); setEditing(true); }}>Edit trip</button> : null}
      </div>
    </div>
    <p className="bu-sm bu-muted">Saved for this browser. Reopen your trip here, or share a view-only copy.</p>
    {error ? <p role="alert" className="bu-note bu-note-danger">{error}</p> : null}
    {trips.length ? <label className="bu-field">Open a saved trip
      <select className="bu-input" value={trip?.tripId ?? ''} disabled={locked} onChange={e => void perform(async () => {
        const next = await request<TripWorkspace>(`/api/trip?tripId=${encodeURIComponent(e.target.value)}`);
        onChange(next); setEditing(false);
      })}><option value="" disabled>Select a trip</option>{trips.map(t => <option key={t.tripId} value={t.tripId}>{t.title || t.destination || 'Untitled trip'}</option>)}</select>
    </label> : null}
    {editing ? <form key={`${creating ? 'new' : trip?.tripId}:${trip?.version}`} className="bu-stack bu-mt-md" onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const amount = String(data.get('budget') ?? '').trim();
      const draft = {
        title: String(data.get('title') ?? '').trim() || String(data.get('destination') ?? '').trim() || 'New trip', destination: String(data.get('destination') ?? '').trim(),
        startDate: String(data.get('startDate') ?? ''), endDate: String(data.get('endDate') ?? ''),
        travelers: Number(data.get('travelers') || 0),
        budget: amount ? { amount: Number(amount), currency: String(data.get('currency') || 'EUR') } : null,
      };
      void perform(async () => {
        if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) throw new Error('The return date must be on or after the start date.');
        const next = await request<TripWorkspace>('/api/trip', { method: 'POST', body: JSON.stringify(creating || !trip
          ? { create: draft } : { tripId: trip.tripId, expectedVersion: trip.version, patch: draft }) });
        onChange(next); setEditing(false); setCreating(false); setHistorical(null); setVersions([]);
      });
    }}>
      <div className="bu-cols-2">
        <label className="bu-field">Trip name<input className="bu-input" name="title" maxLength={160} defaultValue={current?.title ?? ''} placeholder="My Rome trip" /></label>
        <label className="bu-field">Destination<input className="bu-input" name="destination" maxLength={160} defaultValue={current?.destination ?? ''} placeholder="Still deciding is fine" /></label>
        <label className="bu-field">Start date<input className="bu-input" name="startDate" type="date" defaultValue={current?.startDate ?? ''} /></label>
        <label className="bu-field">End date<input className="bu-input" name="endDate" type="date" defaultValue={current?.endDate ?? ''} /></label>
        <label className="bu-field">Travelers<input className="bu-input" name="travelers" type="number" min="0" max="100" defaultValue={current?.travelers || ''} placeholder="Not decided" /></label>
        <label className="bu-field">Trip budget<input className="bu-input" name="budget" type="number" min="0" step="0.01" defaultValue={current?.budget?.amount ?? ''} placeholder="Optional" /></label>
        <label className="bu-field">Budget currency<select className="bu-input" name="currency" defaultValue={current?.budget?.currency ?? 'EUR'}>{['EUR','RON','PLN','CZK','GBP','USD'].map(c => <option key={c}>{c}</option>)}</select></label>
      </div>
      <p className="bu-xs bu-muted">Leave undecided details blank. Saving a plan does not make a reservation.</p>
      <div className="bu-row"><button className="bu-btn" type="submit" disabled={locked}>{busy ? 'Saving…' : 'Save trip'}</button><button className="bu-btn bu-btn-quiet" type="button" onClick={() => setEditing(false)} disabled={locked}>Cancel edit</button></div>
    </form> : null}
    {trip ? <div className="bu-mt-md bu-stack">
      <div className="bu-row">
        <button className="bu-btn bu-btn-sm" disabled={locked} onClick={() => void perform(async () => {
          const data = await request<{ versions: Version[] }>(`/api/trip?tripId=${encodeURIComponent(trip.tripId)}&versions=1`);
          setVersions(data.versions);
        })}>View previous versions</button>
        <button className="bu-btn bu-btn-sm bu-btn-danger" disabled={locked} onClick={() => void perform(async () => {
          await request('/api/trip', { method: 'POST', body: JSON.stringify({ tripId: trip.tripId, expectedVersion: trip.version, deleteTrip: true }) });
          setEditing(false); setShare(null); setVersions([]); setHistorical(null); onChange(null);
        })}>Delete saved trip</button>
      </div>
      <p className="bu-xs bu-muted">Deleting a saved plan does not cancel reservations with suppliers.</p>
      {versions.length ? <label className="bu-field">Read an earlier version
        <select className="bu-input" value={historical?.version ?? ''} onChange={e => setHistorical(versions.find(v => v.version === Number(e.target.value))?.trip ?? null)}>
          <option value="">Current trip</option>{versions.map(v => <option key={v.version} value={v.version}>Version {v.version} · {new Date(v.createdAt).toLocaleString()}</option>)}
        </select>
      </label> : null}
      {historical ? <div><p className="bu-note bu-note-info">Previous version · read only. Your current trip has not changed.</p><TripWorkspacePanel trip={historical} loading={false} error={null} readOnly busy={false} onRefresh={() => setHistorical(null)} onSetStatus={() => undefined} onRemove={() => undefined} /></div> : null}
      <details><summary>Share this itinerary</summary>
        <p className="bu-sm">Anyone with the link can see the destination, dates, party size and selected options, including published prices and source links. Private preferences, conversation and booking references stay private. The copy expires after seven days.</p>
        <button className="bu-btn bu-btn-sm" disabled={locked} onClick={() => void perform(async () => {
          const data = await request<{ shareToken: string; expiresAt: string }>('/api/trip', { method: 'POST', body: JSON.stringify({ tripId: trip.tripId, expectedVersion: trip.version, share: { expiresInSeconds: 604800 } }) });
          setShare({ token: data.shareToken, url: new URL(`/shared-trip/${encodeURIComponent(data.shareToken)}`, window.location.origin).href, expiresAt: data.expiresAt });
        })}>Create view-only link</button>
        {share ? <div className="bu-stack bu-mt-md"><label className="bu-field">Share link<input className="bu-input" readOnly value={share.url} onFocus={e => e.target.select()} /></label>
          <a className="bu-btn bu-btn-sm" href={share.url} target="_blank" rel="noreferrer">Open shared copy</a>
          <button className="bu-btn bu-btn-sm" disabled={locked} onClick={() => void perform(async () => {
            await request('/api/trip', { method: 'POST', body: JSON.stringify({ tripId: trip.tripId, expectedVersion: trip.version, revokeShare: share.token }) }); setShare(null);
          })}>Revoke this link</button>
        </div> : null}
      </details>
    </div> : null}
  </section>;
}
