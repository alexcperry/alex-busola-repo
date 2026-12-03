'use client';

import { useState } from 'react';
import type { Category, TravelerProfile } from '@/lib/contract';
import { CATEGORY_TEXT, formatDateTime, formatMoney } from './OptionCard';

export interface MemoryCenterProps {
  profile: TravelerProfile | null;
  loading: boolean;
  error: string | null;
  /** Remembered preferences the orchestrator says it used on the last search. */
  memoryUsed: string[];
  onPatch: (patch: Partial<TravelerProfile>) => void;
  onConsent: (field: string, decision: 'confirm' | 'reject', value: string) => void;
  onDisable: () => void;
  onErase?: () => void;
  onExport: () => void;
  onRefresh: () => void;
  busy: boolean;
}

type ListKey =
  | 'preferredAirlines'
  | 'preferredAlliances'
  | 'preferredHotelBrands'
  | 'cuisinePreferences'
  | 'dietaryRestrictions'
  | 'preferredNeighborhoods'
  | 'accessibilityNeeds'
  | 'interests'
  | 'dislikes';

const LIST_FIELDS: { key: ListKey; label: string }[] = [
  { key: 'preferredAirlines', label: 'Preferred airlines' },
  { key: 'preferredAlliances', label: 'Preferred alliances' },
  { key: 'preferredHotelBrands', label: 'Preferred hotel brands' },
  { key: 'preferredNeighborhoods', label: 'Preferred neighbourhoods' },
  { key: 'cuisinePreferences', label: 'Cuisine preferences' },
  { key: 'dietaryRestrictions', label: 'Dietary restrictions' },
  { key: 'accessibilityNeeds', label: 'Accessibility needs' },
  { key: 'interests', label: 'Interests' },
  { key: 'dislikes', label: 'Dislikes' },
];

function ListField({
  label,
  values,
  disabled,
  onChange,
}: {
  label: string;
  values: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState('');
  const inputId = `memory-${label.replace(/\s+/g, '-').toLowerCase()}`;

  return (
    <div className="bu-field">
      <label className="bu-label" htmlFor={inputId}>
        {label}
      </label>
      {values.length ? (
        <div className="bu-chips" style={{ marginBlockEnd: 7 }}>
          {values.map((value) => (
            <span className="bu-badge" key={value}>
              {value}
              <button
                type="button"
                className="bu-btn bu-btn-quiet bu-btn-sm"
                style={{ padding: '0 2px' }}
                onClick={() => onChange(values.filter((item) => item !== value))}
                disabled={disabled}
                aria-label={`Delete ${value} from ${label}`}
              >
                Remove
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="bu-xs bu-muted" style={{ marginBlockEnd: 7 }}>
          Nothing stored for this field.
        </p>
      )}
      <div className="bu-row">
        <input
          id={inputId}
          className="bu-input"
          style={{ maxWidth: 240 }}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              const next = draft.trim();
              if (next && !values.includes(next)) onChange([...values, next]);
              setDraft('');
            }
          }}
          placeholder={`Add to ${label.toLowerCase()}`}
          disabled={disabled}
        />
        <button
          type="button"
          className="bu-btn bu-btn-sm"
          disabled={disabled || !draft.trim()}
          onClick={() => {
            const next = draft.trim();
            if (next && !values.includes(next)) onChange([...values, next]);
            setDraft('');
          }}
        >
          Add
        </button>
        <button
          type="button"
          className="bu-btn bu-btn-sm bu-btn-quiet"
          disabled={disabled || !values.length}
          onClick={() => onChange([])}
        >
          Delete all
        </button>
      </div>
    </div>
  );
}

/**
 * Spec 12 item 8 and spec 15.1. The traveler can see everything stored, edit
 * it, delete any part of it, turn memory off and export it. Nothing enters the
 * profile from this screen without the traveler acting, and the pending queue
 * stays visible until each item is confirmed or rejected.
 */
export default function MemoryCenter({
  profile,
  loading,
  error,
  memoryUsed,
  onPatch,
  onConsent,
  onDisable,
  onErase,
  onExport,
  onRefresh,
  busy,
}: MemoryCenterProps) {
  if (error) {
    return (
      <section className="bu-card" aria-label="Memory centre">
        <div className="bu-card-head">
          <h2 className="bu-h">Memory centre</h2>
          <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
            Reload
          </button>
        </div>
        <p className="bu-note bu-note-danger">{error}</p>
      </section>
    );
  }

  if (loading && !profile) {
    return (
      <section className="bu-card" aria-label="Memory centre">
        <h2 className="bu-h">Memory centre</h2>
        <p className="bu-note bu-note-info" style={{ marginBlockStart: 10 }}>
          <span className="bu-pulse" aria-hidden="true" /> Loading the stored traveler profile.
        </p>
      </section>
    );
  }

  if (!profile) {
    return (
      <section className="bu-card" aria-label="Memory centre">
        <div className="bu-card-head">
          <h2 className="bu-h">Memory centre</h2>
          <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
            Reload
          </button>
        </div>
        <p className="bu-empty">
          No profile was returned. Memory may be unavailable, which means results carry no personal
          preference at all.
        </p>
      </section>
    );
  }

  const learnedFacts=profile.clientProfile?.facts.filter(fact=>fact.status==='active')??[];
  const budgetRows = Object.entries(profile.budgetByCategory) as [
    Category,
    { min: number; max: number; currency: string },
  ][];

  return (
    <div className="bu-stack">
      <section className="bu-card" aria-label="Memory status">
        <div className="bu-card-head">
          <div>
            <p className="bu-eyebrow">Memory centre</p>
            <h2 className="bu-h-lg">Stored traveler profile</h2>
            <p className="bu-option-sub bu-num">
              Version {profile.version} {'·'} updated {formatDateTime(profile.updatedAt)}
            </p>
          </div>
          <div className="bu-badge-row">
            <span className={`bu-badge ${profile.memoryEnabled ? 'bu-badge-live' : 'bu-badge-danger'}`}>
              {profile.memoryEnabled ? 'Memory on' : 'Memory off'}
            </span>
            {profile.pendingConsent.length ? (
              <span className="bu-badge bu-badge-warn bu-num">
                {profile.pendingConsent.length} awaiting consent
              </span>
            ) : null}
          </div>
        </div>

        <div className="bu-btn-row">
          <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
            Reload profile
          </button>
          <button type="button" className="bu-btn bu-btn-sm" onClick={onExport} disabled={busy}>
            Export profile
          </button>
          {onErase ? <button type="button" className="bu-btn bu-btn-sm bu-btn-danger" disabled={busy} onClick={onErase}>Erase preferences and conversation history</button> : null}
        </div>
        <p className="bu-xs bu-muted" style={{ marginBlockStart: 8 }}>
          Review and correct what Busola remembers. Export downloads your profile to this machine.
        </p>
      </section>

      <section className="bu-card" aria-label="Learned from our conversation">
        <div className="bu-card-head">
          <h3 className="bu-h">Learned from our conversation</h3>
          <span className="bu-badge bu-num">{learnedFacts.length} remembered</span>
        </div>
        {learnedFacts.length ? (
          <ul className="bu-bullets" style={{ marginBlockStart: 8 }}>
            {learnedFacts.map(fact=>{
              const person=profile.clientProfile?.people.find(person=>person.personId===fact.personId);
              const label=person?.displayName??person?.relationship;
              return <li key={fact.factId}>{label ? `${label}: ` : ''}{fact.value}<span className="bu-xs bu-muted"> {'·'} {fact.category.replace(/_/g,' ')} {'·'} {fact.scope==='trip'?'This trip':'Future trips'}</span></li>;
            })}
          </ul>
        ) : <p className="bu-empty" style={{ marginBlockStart: 8 }}>Preferences you naturally share with Busola will appear here.</p>}
      </section>

      <section className="bu-card" aria-label="Preferences influencing results">
        <div className="bu-card-head">
          <h3 className="bu-h">Influencing current results</h3>
          <span className="bu-badge bu-num">{memoryUsed.length} applied</span>
        </div>
        {memoryUsed.length ? (
          <ul className="bu-bullets" style={{ marginBlockStart: 8 }}>
            {memoryUsed.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p className="bu-empty" style={{ marginBlockStart: 8 }}>
            No stored preference changed the current results. Either nothing matched or memory is
            off.
          </p>
        )}
      </section>

      <section className="bu-card" aria-label="Pending consent queue">
        <div className="bu-card-head">
          <h3 className="bu-h">Pending consent queue</h3>
          <span className="bu-badge bu-num">{profile.pendingConsent.length} items</span>
        </div>
        {!profile.pendingConsent.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 8 }}>
            Nothing is waiting for consent. Values appear here before they are stored.
          </p>
        ) : (
          <div className="bu-stack-sm" style={{ marginBlockStart: 10 }}>
            {profile.pendingConsent.map((item) => (
              <article className="bu-source" key={`${item.field}-${item.value}`}>
                <div className="bu-source-head">
                  <h4 className="bu-source-name">{item.field}</h4>
                  <span className="bu-badge bu-badge-warn">Not stored yet</span>
                </div>
                <dl className="bu-kv">
                  <dt>Proposed value</dt>
                  <dd>{item.value}</dd>
                  <dt>Reason</dt>
                  <dd>{item.reason || 'No reason was recorded.'}</dd>
                </dl>
                <div className="bu-btn-row" style={{ marginBlockStart: 10 }}>
                  <button
                    type="button"
                    className="bu-btn bu-btn-sm bu-btn-primary"
                    onClick={() => onConsent(item.field, 'confirm', item.value)}
                    disabled={busy}
                  >
                    Confirm and store
                  </button>
                  <button
                    type="button"
                    className="bu-btn bu-btn-sm"
                    onClick={() => onConsent(item.field, 'reject', item.value)}
                    disabled={busy}
                  >
                    Reject
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="bu-card" aria-label="Edit stored preferences">
        <h3 className="bu-h">Edit stored preferences</h3>
        <div className="bu-cols-2" style={{ marginBlockStart: 12 }}>
          <div className="bu-field">
            <label className="bu-label" htmlFor="memory-cabin">
              Cabin class
            </label>
            <input
              id="memory-cabin"
              className="bu-input"
              defaultValue={profile.cabinClass}
              onBlur={(event) => {
                if (event.target.value !== profile.cabinClass) {
                  onPatch({ cabinClass: event.target.value });
                }
              }}
              disabled={busy}
            />
          </div>
          <div className="bu-field">
            <label className="bu-label" htmlFor="memory-seat">
              Seat preference
            </label>
            <input
              id="memory-seat"
              className="bu-input"
              defaultValue={profile.seatPreference}
              onBlur={(event) => {
                if (event.target.value !== profile.seatPreference) {
                  onPatch({ seatPreference: event.target.value });
                }
              }}
              disabled={busy}
            />
          </div>
          <div className="bu-field">
            <label className="bu-label" htmlFor="memory-pace">
              Trip pace
            </label>
            <select
              id="memory-pace"
              className="bu-select"
              value={profile.tripPace}
              onChange={(event) =>
                onPatch({ tripPace: event.target.value as TravelerProfile['tripPace'] })
              }
              disabled={busy}
            >
              <option value="">Not set</option>
              <option value="relaxed">Relaxed</option>
              <option value="balanced">Balanced</option>
              <option value="packed">Packed</option>
            </select>
          </div>
          <div className="bu-field">
            <label className="bu-label" htmlFor="memory-luxury">
              Luxury preference
            </label>
            <select
              id="memory-luxury"
              className="bu-select"
              value={profile.luxuryPreference}
              onChange={(event) =>
                onPatch({
                  luxuryPreference: event.target.value as TravelerProfile['luxuryPreference'],
                })
              }
              disabled={busy}
            >
              <option value="">Not set</option>
              <option value="standard">Standard</option>
              <option value="premium">Premium</option>
              <option value="ultra_luxury">Ultra luxury</option>
            </select>
          </div>
        </div>

        <hr className="bu-rule" />

        <div className="bu-cols-2">
          {LIST_FIELDS.map((field) => (
            <ListField
              key={field.key}
              label={field.label}
              values={profile[field.key]}
              disabled={busy}
              onChange={(next) => onPatch({ [field.key]: next } as Partial<TravelerProfile>)}
            />
          ))}
        </div>
        <p className="bu-xs bu-muted">
          Each change is saved as soon as it is made. Delete all clears that field on the server.
        </p>
      </section>

      <section className="bu-card" aria-label="Structured memory records">
        <h3 className="bu-h">Structured records</h3>

        <div className="bu-stack-sm" style={{ marginBlockStart: 12 }}>
          <p className="bu-eyebrow">Loyalty programs</p>
          {profile.loyaltyPrograms.length ? (
            <div className="bu-table-wrap">
              <table className="bu-table">
                <thead>
                  <tr>
                    <th scope="col">Program</th>
                    <th scope="col">Tier</th>
                    <th scope="col">Number</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {profile.loyaltyPrograms.map((row, index) => (
                    <tr key={`${row.program}-${index}`}>
                      <th scope="row">{row.program}</th>
                      <td>{row.tier}</td>
                      <td className="bu-mono">{row.number ? 'Stored, hidden here' : 'Not stored'}</td>
                      <td>
                        <button
                          type="button"
                          className="bu-btn bu-btn-sm bu-btn-quiet"
                          disabled={busy}
                          onClick={() =>
                            onPatch({
                              loyaltyPrograms: profile.loyaltyPrograms.filter(
                                (_, position) => position !== index,
                              ),
                            })
                          }
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="bu-xs bu-muted">No loyalty program is stored.</p>
          )}

          <p className="bu-eyebrow">Companions</p>
          {profile.companions.length ? (
            <div className="bu-table-wrap">
              <table className="bu-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Relationship</th>
                    <th scope="col">Notes</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {profile.companions.map((row, index) => (
                    <tr key={`${row.name}-${index}`}>
                      <th scope="row">{row.name}</th>
                      <td>{row.relationship}</td>
                      <td>{row.notes}</td>
                      <td>
                        <button
                          type="button"
                          className="bu-btn bu-btn-sm bu-btn-quiet"
                          disabled={busy}
                          onClick={() =>
                            onPatch({
                              companions: profile.companions.filter(
                                (_, position) => position !== index,
                              ),
                            })
                          }
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="bu-xs bu-muted">No companion is stored.</p>
          )}

          <p className="bu-eyebrow">Budget by category</p>
          {budgetRows.length ? (
            <div className="bu-table-wrap">
              <table className="bu-table">
                <thead>
                  <tr>
                    <th scope="col">Category</th>
                    <th scope="col">Minimum</th>
                    <th scope="col">Maximum</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {budgetRows.map(([category, range]) => (
                    <tr key={category}>
                      <th scope="row">{CATEGORY_TEXT[category]}</th>
                      <td className="bu-num">{formatMoney(range.min, range.currency)}</td>
                      <td className="bu-num">{formatMoney(range.max, range.currency)}</td>
                      <td>
                        <button
                          type="button"
                          className="bu-btn bu-btn-sm bu-btn-quiet"
                          disabled={busy}
                          onClick={() => {
                            const next = { ...profile.budgetByCategory };
                            delete next[category];
                            onPatch({ budgetByCategory: next });
                          }}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="bu-xs bu-muted">No category budget is stored.</p>
          )}

          <p className="bu-eyebrow">Past trip feedback</p>
          {profile.pastTripFeedback.length ? (
            <div className="bu-table-wrap">
              <table className="bu-table">
                <thead>
                  <tr>
                    <th scope="col">Subject</th>
                    <th scope="col">Verdict</th>
                    <th scope="col">Note</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {profile.pastTripFeedback.map((row, index) => (
                    <tr key={`${row.subject}-${index}`}>
                      <th scope="row">{row.subject}</th>
                      <td>
                        <span
                          className={`bu-badge ${row.verdict === 'loved' ? 'bu-badge-live' : 'bu-badge-danger'}`}
                        >
                          {row.verdict}
                        </span>
                      </td>
                      <td>{row.note}</td>
                      <td>
                        <button
                          type="button"
                          className="bu-btn bu-btn-sm bu-btn-quiet"
                          disabled={busy}
                          onClick={() =>
                            onPatch({
                              pastTripFeedback: profile.pastTripFeedback.filter(
                                (_, position) => position !== index,
                              ),
                            })
                          }
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="bu-xs bu-muted">No past trip feedback is stored.</p>
          )}
        </div>
      </section>
    </div>
  );
}
