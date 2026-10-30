'use client';

import type {
  AdminConfig,
  BookingHandoffEvent,
  Category,
  ScoreComponents,
} from '@/lib/contract';
import { CATEGORIES, DEFAULT_WEIGHTS } from '@/lib/contract';
import {
  CATEGORY_TEXT,
  DataModeBadge,
  SCORE_TEXT,
  bookingActionLabel,
  formatDateTime,
  formatElapsed,
  formatMoney,
} from './OptionCard';

export interface ApiHealthRow {
  name: string;
  status: 'ok' | 'degraded' | 'failed' | 'unknown';
  detail: string;
  checkedAt: string | null;
  latencyMs: number | null;
}

export interface ErrorLogRow {
  id: string;
  at: string;
  scope: string;
  message: string;
}

export interface HandoffEventRow extends BookingHandoffEvent {
  tripTitle?: string;
}

export interface AdminPanelProps {
  config: AdminConfig | null;
  loading: boolean;
  error: string | null;
  onUpdate: (patch: Partial<AdminConfig>) => void;
  onRefresh: () => void;
  busy: boolean;
  /** Measured by the page from its own fetch outcomes, not self reported. */
  health: ApiHealthRow[];
  errorLog: ErrorLogRow[];
  handoffEvents: HandoffEventRow[];
  onClearErrorLog?: () => void;
}

const HEALTH_TONE: Record<ApiHealthRow['status'], string> = {
  ok: 'bu-badge-live',
  degraded: 'bu-badge-warn',
  failed: 'bu-badge-danger',
  unknown: '',
};

const HEALTH_TEXT: Record<ApiHealthRow['status'], string> = {
  ok: 'Reachable',
  degraded: 'Degraded',
  failed: 'Failed',
  unknown: 'Not checked',
};

function move<T>(list: T[], index: number, delta: number): T[] {
  const next = [...list];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}

/**
 * Spec 12 item 10 and spec 16. Operator controls plus the evidence an operator
 * needs: which agents are on, which supplier mode each adapter runs in, the
 * supplier order, the ranking weights, measured API health, the error log and
 * every handoff event recorded in this sandbox.
 */
export default function AdminPanel({
  config,
  loading,
  error,
  onUpdate,
  onRefresh,
  busy,
  health,
  errorLog,
  handoffEvents,
  onClearErrorLog,
}: AdminPanelProps) {
  const weightKeys = Object.keys(DEFAULT_WEIGHTS) as (keyof ScoreComponents)[];
  const weightSum = config
    ? weightKeys.reduce((sum, key) => sum + (config.weights[key] ?? 0), 0)
    : 0;
  const supplierKeys = config ? Object.keys(config.supplierMode).sort() : [];
  const liveSuppliers = config
    ? supplierKeys.filter((key) => config.supplierMode[key] === 'live')
    : [];

  return (
    <div className="bu-stack">
      <section className="bu-card" aria-label="Admin status">
        <div className="bu-card-head">
          <div>
            <p className="bu-eyebrow">Admin panel</p>
            <h2 className="bu-h-lg">Sandbox configuration</h2>
          </div>
          <div className="bu-row">
            <span className="bu-badge bu-num">{supplierKeys.length} suppliers</span>
            <span
              className={`bu-badge ${liveSuppliers.length ? 'bu-badge-live' : 'bu-badge-mock'}`}
            >
              {liveSuppliers.length
                ? `${liveSuppliers.length} live`
                : 'All suppliers mock'}
            </span>
            <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
              Reload
            </button>
          </div>
        </div>
        {error ? <p className="bu-note bu-note-danger">{error}</p> : null}
        {loading && !config ? (
          <p className="bu-note bu-note-info">
            <span className="bu-pulse" aria-hidden="true" /> Loading the admin configuration.
          </p>
        ) : null}
        {!loading && !config && !error ? (
          <p className="bu-empty">
            No admin configuration was returned. The controls below are unavailable.
          </p>
        ) : null}
        {liveSuppliers.length ? (
          <p className="bu-note bu-note-warn">
            {liveSuppliers.length}{' '}
            {liveSuppliers.length === 1 ? 'supplier is' : 'suppliers are'} set to live. Live results
            carry a live badge. Payments stay disabled regardless of this setting.
          </p>
        ) : null}
      </section>

      {config ? (
        <>
          <section className="bu-card" aria-label="Specialist agents">
            <h3 className="bu-h">Specialist agents</h3>
            <div className="bu-cols-3" style={{ marginBlockStart: 12 }}>
              {CATEGORIES.map((category) => (
                <label className="bu-check" key={category} htmlFor={`agent-${category}`}>
                  <input
                    id={`agent-${category}`}
                    type="checkbox"
                    checked={Boolean(config.agentsEnabled[category])}
                    disabled={busy}
                    onChange={(event) =>
                      onUpdate({
                        agentsEnabled: {
                          ...config.agentsEnabled,
                          [category]: event.target.checked,
                        },
                      })
                    }
                  />
                  <span>{CATEGORY_TEXT[category]}</span>
                </label>
              ))}
            </div>
            <p className="bu-xs bu-muted" style={{ marginBlockStart: 10 }}>
              A disabled agent is not dispatched, so its category is absent from results rather than
              empty.
            </p>
          </section>

          <section className="bu-card" aria-label="Supplier mode">
            <h3 className="bu-h">Supplier mode</h3>
            {!supplierKeys.length ? (
              <p className="bu-empty" style={{ marginBlockStart: 10 }}>
                No supplier adapter is registered.
              </p>
            ) : (
              <div className="bu-table-wrap" style={{ marginBlockStart: 10 }}>
                <table className="bu-table">
                  <thead>
                    <tr>
                      <th scope="col">Supplier</th>
                      <th scope="col">Mode</th>
                      <th scope="col">Badge shown to traveler</th>
                    </tr>
                  </thead>
                  <tbody>
                    {supplierKeys.map((supplier) => (
                      <tr key={supplier}>
                        <th scope="row">{supplier}</th>
                        <td>
                          <label className="bu-sr" htmlFor={`supplier-${supplier}`}>
                            {`Mode for ${supplier}`}
                          </label>
                          <select
                            id={`supplier-${supplier}`}
                            className="bu-select"
                            style={{ maxWidth: 140 }}
                            value={config.supplierMode[supplier]}
                            disabled={busy}
                            onChange={(event) =>
                              onUpdate({
                                supplierMode: {
                                  ...config.supplierMode,
                                  [supplier]: event.target.value as 'mock' | 'live',
                                },
                              })
                            }
                          >
                            <option value="mock">mock</option>
                            <option value="live">live</option>
                          </select>
                        </td>
                        <td>
                          <DataModeBadge live={config.supplierMode[supplier] === 'live'} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="bu-card" aria-label="Supplier priority">
            <h3 className="bu-h">Supplier priority</h3>
            {!Object.keys(config.supplierPriority).length ? (
              <p className="bu-empty" style={{ marginBlockStart: 10 }}>
                No supplier priority order is configured.
              </p>
            ) : (
              <div className="bu-cols-2" style={{ marginBlockStart: 12 }}>
                {(Object.keys(config.supplierPriority) as Category[]).map((category) => {
                  const order = config.supplierPriority[category] ?? [];
                  return (
                    <div className="bu-source" key={category}>
                      <div className="bu-source-head">
                        <h4 className="bu-source-name">{CATEGORY_TEXT[category]}</h4>
                        <span className="bu-badge bu-num">{order.length}</span>
                      </div>
                      {order.length ? (
                        <ol className="bu-stack-sm">
                          {order.map((supplier, index) => (
                            <li className="bu-row bu-row-between" key={`${category}-${supplier}`}>
                              <span className="bu-sm">
                                <span className="bu-num">{index + 1}. </span>
                                {supplier}
                              </span>
                              <span className="bu-row">
                                <button
                                  type="button"
                                  className="bu-btn bu-btn-sm"
                                  disabled={busy || index === 0}
                                  aria-label={`Move ${supplier} up`}
                                  onClick={() =>
                                    onUpdate({
                                      supplierPriority: {
                                        ...config.supplierPriority,
                                        [category]: move(order, index, -1),
                                      },
                                    })
                                  }
                                >
                                  Up
                                </button>
                                <button
                                  type="button"
                                  className="bu-btn bu-btn-sm"
                                  disabled={busy || index === order.length - 1}
                                  aria-label={`Move ${supplier} down`}
                                  onClick={() =>
                                    onUpdate({
                                      supplierPriority: {
                                        ...config.supplierPriority,
                                        [category]: move(order, index, 1),
                                      },
                                    })
                                  }
                                >
                                  Down
                                </button>
                              </span>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="bu-xs bu-muted">No supplier listed for this category.</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="bu-card" aria-label="Ranking weights">
            <div className="bu-card-head">
              <h3 className="bu-h">Ranking weights</h3>
              <div className="bu-row">
                <span
                  className={`bu-badge bu-num ${Math.abs(weightSum - 1) > 0.001 ? 'bu-badge-warn' : 'bu-badge-live'}`}
                >
                  {`Sum ${weightSum.toFixed(2)}`}
                </span>
                <button
                  type="button"
                  className="bu-btn bu-btn-sm"
                  disabled={busy}
                  onClick={() => onUpdate({ weights: { ...DEFAULT_WEIGHTS } })}
                >
                  Reset to defaults
                </button>
              </div>
            </div>

            {Math.abs(weightSum - 1) > 0.001 ? (
              <p className="bu-note bu-note-warn">
                Weights do not sum to one. Scores stay comparable within a single run but not across
                runs with different weights.
              </p>
            ) : null}

            <div className="bu-stack-sm" style={{ marginBlockStart: 12 }}>
              {weightKeys.map((key) => (
                <div className="bu-field" key={key} style={{ marginBlockEnd: 4 }}>
                  <label className="bu-label" htmlFor={`weight-${key}`}>
                    {SCORE_TEXT[key]}
                    <span className="bu-num"> {` ${(config.weights[key] ?? 0).toFixed(2)}`}</span>
                    <span className="bu-muted bu-num">
                      {` default ${DEFAULT_WEIGHTS[key].toFixed(2)}`}
                    </span>
                  </label>
                  <input
                    id={`weight-${key}`}
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={config.weights[key] ?? 0}
                    disabled={busy}
                    style={{ width: '100%', accentColor: 'var(--bu-accent)' }}
                    onChange={(event) =>
                      onUpdate({
                        weights: { ...config.weights, [key]: Number(event.target.value) },
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </section>

          <section className="bu-card" aria-label="Place intelligence and escalation">
            <h3 className="bu-h">Place intelligence</h3>
            <div className="bu-cols-2" style={{ marginBlockStart: 12 }}>
              <label className="bu-check" htmlFor="place-tripadvisor">
                <input
                  id="place-tripadvisor"
                  type="checkbox"
                  checked={config.placeIntelligenceEnabled.tripadvisor}
                  disabled={busy}
                  onChange={(event) =>
                    onUpdate({
                      placeIntelligenceEnabled: {
                        ...config.placeIntelligenceEnabled,
                        tripadvisor: event.target.checked,
                      },
                    })
                  }
                />
                <span>Tripadvisor signals enabled</span>
              </label>
              <label className="bu-check" htmlFor="place-foursquare">
                <input
                  id="place-foursquare"
                  type="checkbox"
                  checked={config.placeIntelligenceEnabled.foursquare}
                  disabled={busy}
                  onChange={(event) =>
                    onUpdate({
                      placeIntelligenceEnabled: {
                        ...config.placeIntelligenceEnabled,
                        foursquare: event.target.checked,
                      },
                    })
                  }
                />
                <span>Foursquare signals enabled</span>
              </label>
            </div>

            <hr className="bu-rule" />

            <h3 className="bu-h">Concierge escalation</h3>
            <label className="bu-check" htmlFor="concierge-enabled" style={{ marginBlockStart: 10 }}>
              <input
                id="concierge-enabled"
                type="checkbox"
                checked={config.conciergeEscalation.enabled}
                disabled={busy}
                onChange={(event) =>
                  onUpdate({
                    conciergeEscalation: {
                      ...config.conciergeEscalation,
                      enabled: event.target.checked,
                    },
                  })
                }
              />
              <span>Escalation enabled</span>
            </label>
            <div className="bu-cols-3" style={{ marginBlockStart: 10 }}>
              {CATEGORIES.map((category) => (
                <label className="bu-check" key={category} htmlFor={`concierge-${category}`}>
                  <input
                    id={`concierge-${category}`}
                    type="checkbox"
                    checked={config.conciergeEscalation.categories.includes(category)}
                    disabled={busy || !config.conciergeEscalation.enabled}
                    onChange={(event) =>
                      onUpdate({
                        conciergeEscalation: {
                          ...config.conciergeEscalation,
                          categories: event.target.checked
                            ? [...config.conciergeEscalation.categories, category]
                            : config.conciergeEscalation.categories.filter(
                                (item) => item !== category,
                              ),
                        },
                      })
                    }
                  />
                  <span>{CATEGORY_TEXT[category]}</span>
                </label>
              ))}
            </div>
          </section>
        </>
      ) : null}

      <section className="bu-card" aria-label="API health">
        <h3 className="bu-h">API health</h3>
        <p className="bu-xs bu-muted" style={{ marginBlockStart: 6 }}>
          Measured from this browser session. A row reads not checked until a real call has been
          made.
        </p>
        <div className="bu-table-wrap" style={{ marginBlockStart: 10 }}>
          <table className="bu-table">
            <thead>
              <tr>
                <th scope="col">Endpoint</th>
                <th scope="col">Status</th>
                <th scope="col">Latency</th>
                <th scope="col">Last call</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {health.map((row) => (
                <tr key={row.name}>
                  <th scope="row" className="bu-mono">
                    {row.name}
                  </th>
                  <td>
                    <span className={`bu-badge ${HEALTH_TONE[row.status]}`}>
                      {HEALTH_TEXT[row.status]}
                    </span>
                  </td>
                  <td className="bu-num">
                    {row.latencyMs === null ? 'Not measured' : formatElapsed(row.latencyMs)}
                  </td>
                  <td className="bu-num">
                    {row.checkedAt ? formatDateTime(row.checkedAt) : 'Never'}
                  </td>
                  <td>{row.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="bu-card" aria-label="Error log">
        <div className="bu-card-head">
          <h3 className="bu-h">Error log</h3>
          <div className="bu-row">
            <span className="bu-badge bu-num">{errorLog.length} entries</span>
            {onClearErrorLog ? (
              <button
                type="button"
                className="bu-btn bu-btn-sm bu-btn-quiet"
                onClick={onClearErrorLog}
                disabled={!errorLog.length}
              >
                Clear log
              </button>
            ) : null}
          </div>
        </div>
        {!errorLog.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No error has been recorded in this session.
          </p>
        ) : (
          <div className="bu-table-wrap" style={{ marginBlockStart: 10 }}>
            <table className="bu-table">
              <caption>Newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Scope</th>
                  <th scope="col">Message</th>
                </tr>
              </thead>
              <tbody>
                {errorLog.map((row) => (
                  <tr key={row.id}>
                    <td className="bu-num">{formatDateTime(row.at)}</td>
                    <td className="bu-mono">{row.scope}</td>
                    <td>{row.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bu-card" aria-label="Handoff events">
        <div className="bu-card-head">
          <h3 className="bu-h">Handoff events</h3>
          <span className="bu-badge bu-num">{handoffEvents.length} recorded</span>
        </div>
        <p className="bu-note bu-note-info" style={{ marginBlockStart: 10 }}>
          Every row is a handoff or a request. None of them is a confirmed booking, and the sandbox
          creates no payment.
        </p>
        {!handoffEvents.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No handoff event has been recorded.
          </p>
        ) : (
          <div className="bu-table-wrap" style={{ marginBlockStart: 10 }}>
            <table className="bu-table">
              <thead>
                <tr>
                  <th scope="col">Recorded</th>
                  <th scope="col">Trip</th>
                  <th scope="col">Category</th>
                  <th scope="col">Supplier</th>
                  <th scope="col">Action</th>
                  <th scope="col">Status</th>
                  <th scope="col">Price</th>
                </tr>
              </thead>
              <tbody>
                {handoffEvents.map((event) => (
                  <tr key={event.eventId}>
                    <td className="bu-num">{formatDateTime(event.createdAt)}</td>
                    <td className="bu-mono">{event.tripTitle || event.tripId}</td>
                    <td>{CATEGORY_TEXT[event.category]}</td>
                    <td>{event.supplierName}</td>
                    <td>{bookingActionLabel(event.actionType)}</td>
                    <td>{event.status.replace(/_/g, ' ')}</td>
                    <td className="bu-num">{formatMoney(event.priceAtHandoff, event.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
