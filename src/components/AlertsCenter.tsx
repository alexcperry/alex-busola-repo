'use client';

import { useMemo, useState } from 'react';
import { formatQuotedPrice } from '@/lib/price-display';
import type {
  Category,
  MonitorCondition,
  MonitorSubscription,
  ScoredOption,
  TripWorkspace,
} from '@/lib/contract';
import { CATEGORY_TEXT, formatDateTime, formatMoney, PriceEvidenceDetails, optionId } from './OptionCard';

export interface MonitorDraft {
  tripId: string;
  category: Category;
  targetLabel: string;
  condition: MonitorCondition;
}

export interface AlertsCenterProps {
  monitors: MonitorSubscription[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  /** Runs the monitor check pass on the server. */
  onCheck: () => void;
  onCreate: (draft: MonitorDraft) => void;
  busy: boolean;
  trip: TripWorkspace | null;
  /** Options from the last search, used to seed a monitor target. */
  options: ScoredOption[];
}

const CONDITION_TEXT: Record<MonitorCondition['kind'], string> = {
  price_drop: 'Price drops',
  price_change: 'Price changes either way',
  availability: 'Availability changes',
  schedule_change: 'Schedule changes',
  new_match: 'A better match appears',
  quote_followup: 'Supplier quote follow up',
};

function conditionSentence(condition: MonitorCondition): string {
  const base = CONDITION_TEXT[condition.kind];
  const threshold =
    condition.kind === 'price_drop' || condition.kind === 'price_change'
      ? `by at least ${formatMoney(condition.materialThreshold, condition.currency)}`
      : `beyond a material threshold of ${condition.materialThreshold}`;
  const baseline =
    condition.baselineValue === null
      ? 'no baseline was recorded'
      : `baseline ${formatMoney(condition.baselineValue, condition.currency)}`;
  return `${base} ${threshold}, ${baseline}.`;
}

/**
 * Spec 12 item 9 and spec 14.6. Each monitor states the condition it watches
 * in plain words, and each alert states what changed and why it may matter.
 * Changes below the material threshold are shown as not material rather than
 * hidden, so the traveler can see the monitor is alive.
 */
export default function AlertsCenter({
  monitors,
  loading,
  error,
  onRefresh,
  onCheck,
  onCreate,
  busy,
  trip,
  options,
}: AlertsCenterProps) {
  const [targetId, setTargetId] = useState('');
  const [kind, setKind] = useState<MonitorCondition['kind']>('price_drop');
  const [threshold, setThreshold] = useState('50');

  const selectable = useMemo(
    () => options.map((option) => ({ id: optionId(option), option })),
    [options],
  );
  const selected = selectable.find((row) => row.id === targetId)?.option ?? null;

  const allAlerts = useMemo(
    () =>
      monitors
        .flatMap((monitor) =>
          monitor.alerts.map((alert) => ({ alert, monitor })),
        )
        .sort((a, b) => (a.alert.createdAt < b.alert.createdAt ? 1 : -1)),
    [monitors],
  );
  const materialCount = allAlerts.filter((row) => row.alert.material).length;

  const canCreate = Boolean(selected && trip?.tripId) && !busy;

  return (
    <div className="bu-stack">
      <section className="bu-card" aria-label="Alerts summary">
        <div className="bu-card-head">
          <div>
            <p className="bu-eyebrow">Alerts centre</p>
            <h2 className="bu-h-lg">Monitors and alerts</h2>
          </div>
          <div className="bu-row">
            <span className="bu-badge bu-num">{monitors.length} monitors</span>
            <span className="bu-badge bu-num">{materialCount} material alerts</span>
            <button type="button" className="bu-btn bu-btn-sm" onClick={onRefresh} disabled={busy}>
              Reload
            </button>
            <button
              type="button"
              className="bu-btn bu-btn-sm bu-btn-primary"
              onClick={onCheck}
              disabled={busy || !monitors.length}
            >
              Run check now
            </button>
          </div>
        </div>

        {error ? <p className="bu-note bu-note-danger">{error}</p> : null}
        {loading && !monitors.length ? (
          <p className="bu-note bu-note-info">
            <span className="bu-pulse" aria-hidden="true" /> Loading monitors from the sandbox store.
          </p>
        ) : null}
      </section>

      <section className="bu-card" aria-label="Create a monitor">
        <h3 className="bu-h">Create a monitor</h3>
        {!selectable.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No option is available to watch. Run a search first.
          </p>
        ) : (
          <>
            <div className="bu-cols-3" style={{ marginBlockStart: 12 }}>
              <div className="bu-field">
                <label className="bu-label" htmlFor="monitor-target">
                  Target option
                </label>
                <select
                  id="monitor-target"
                  className="bu-select"
                  value={targetId}
                  onChange={(event) => setTargetId(event.target.value)}
                  disabled={busy}
                >
                  <option value="">Select an option</option>
                  {selectable.map((row) => (
                    <option key={row.id} value={row.id}>
                      {`${CATEGORY_TEXT[row.option.result.category]}: ${row.option.result.title}`}
                    </option>
                  ))}
                </select>
              </div>
              <div className="bu-field">
                <label className="bu-label" htmlFor="monitor-kind">
                  Condition
                </label>
                <select
                  id="monitor-kind"
                  className="bu-select"
                  value={kind}
                  onChange={(event) => setKind(event.target.value as MonitorCondition['kind'])}
                  disabled={busy}
                >
                  {(Object.keys(CONDITION_TEXT) as MonitorCondition['kind'][]).map((option) => (
                    <option key={option} value={option}>
                      {CONDITION_TEXT[option]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="bu-field">
                <label className="bu-label" htmlFor="monitor-threshold">
                  Material threshold
                </label>
                <input
                  id="monitor-threshold"
                  className="bu-input"
                  type="number"
                  min={0}
                  step={1}
                  value={threshold}
                  onChange={(event) => setThreshold(event.target.value)}
                  disabled={busy}
                />
              </div>
            </div>

            {selected ? (
              <p className="bu-note">
                {selected.result.priceEvidence?.kind === 'web_observed' ? 'Published web observation: ' : 'Baseline will be '}
                {formatQuotedPrice(selected.result)} from{' '}
                {selected.result.supplierName}. A change smaller than the threshold is recorded but
                not raised as material.
                <PriceEvidenceDetails result={selected.result} />
              </p>
            ) : null}

            {!trip?.tripId ? (
              <p className="bu-note bu-note-warn" style={{ marginBlockStart: 10 }}>
                A monitor needs an open trip. Add a component to the trip workspace first.
              </p>
            ) : null}

            <div className="bu-btn-row" style={{ marginBlockStart: 12 }}>
              <button
                type="button"
                className="bu-btn bu-btn-primary"
                disabled={!canCreate}
                onClick={() => {
                  if (!selected || !trip?.tripId) return;
                  const parsed = Number(threshold);
                  onCreate({
                    tripId: trip.tripId,
                    category: selected.result.category,
                    targetLabel: selected.result.title,
                    condition: {
                      kind,
                      baselineValue: selected.result.priceAmount,
                      materialThreshold: Number.isFinite(parsed) && parsed >= 0 ? parsed : 0,
                      currency: selected.result.currency,
                    },
                  });
                  setTargetId('');
                }}
              >
                Create monitor
              </button>
            </div>
          </>
        )}
      </section>

      <section className="bu-card" aria-label="Active monitors">
        <h3 className="bu-h">Monitors</h3>
        {!monitors.length ? (
          <p className="bu-empty" style={{ marginBlockStart: 10 }}>
            No monitor exists yet. Nothing is being watched.
          </p>
        ) : (
          <div className="bu-stack-sm" style={{ marginBlockStart: 10 }}>
            {monitors.map((monitor) => (
              <article className="bu-source" key={monitor.monitorId}>
                <div className="bu-source-head">
                  <h4 className="bu-source-name">{monitor.targetLabel}</h4>
                  <div className="bu-badge-row">
                    <span className="bu-badge">{CATEGORY_TEXT[monitor.category]}</span>
                    <span
                      className={`bu-badge ${monitor.active ? 'bu-badge-live' : 'bu-badge-danger'}`}
                    >
                      {monitor.active ? 'Active' : 'Paused'}
                    </span>
                  </div>
                </div>
                <dl className="bu-kv">
                  <dt>Watching for</dt>
                  <dd>{conditionSentence(monitor.condition)}</dd>
                  <dt>Created</dt>
                  <dd className="bu-num">{formatDateTime(monitor.createdAt)}</dd>
                  <dt>Last checked</dt>
                  <dd className="bu-num">
                    {monitor.lastCheckedAt
                      ? formatDateTime(monitor.lastCheckedAt)
                      : 'Never checked since creation'}
                  </dd>
                  <dt>Alerts raised</dt>
                  <dd className="bu-num">{monitor.alerts.length}</dd>
                </dl>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="bu-card" aria-label="Alerts">
        <div className="bu-card-head">
          <h3 className="bu-h">Alerts</h3>
          <span className="bu-badge bu-num">{allAlerts.length} total</span>
        </div>

        <div aria-live="polite" aria-atomic="false">
          <p className="bu-sr">
            {allAlerts.length
              ? `${allAlerts.length} alerts recorded, ${materialCount} of them material.`
              : 'No alerts have been raised.'}
          </p>

          {!allAlerts.length ? (
            <p className="bu-empty" style={{ marginBlockStart: 10 }}>
              No alert has been raised. A monitor only raises an alert when a change passes its
              material threshold.
            </p>
          ) : (
            <div className="bu-stack-sm" style={{ marginBlockStart: 10 }}>
              {allAlerts.map(({ alert, monitor }) => (
                <article
                  className={`bu-note ${alert.material ? 'bu-note-warn' : ''}`}
                  key={alert.alertId}
                >
                  <div className="bu-row bu-row-between">
                    <p className="bu-eyebrow">{monitor.targetLabel}</p>
                    <div className="bu-badge-row">
                      <span className="bu-badge">{CATEGORY_TEXT[monitor.category]}</span>
                      <span
                        className={`bu-badge ${alert.material ? 'bu-badge-warn' : 'bu-badge-info'}`}
                      >
                        {alert.material ? 'Material' : 'Below threshold'}
                      </span>
                    </div>
                  </div>
                  <dl className="bu-kv" style={{ marginBlockStart: 8 }}>
                    <dt>What changed</dt>
                    <dd>{alert.whatChanged}</dd>
                    <dt>Why it matters</dt>
                    <dd>{alert.whyItMatters}</dd>
                    <dt>Values</dt>
                    <dd className="bu-num">
                      {alert.previousValue === null
                        ? 'No previous value'
                        : formatMoney(alert.previousValue, monitor.condition.currency)}
                      {' to '}
                      {alert.currentValue === null
                        ? 'no current value'
                        : formatMoney(alert.currentValue, monitor.condition.currency)}
                    </dd>
                    <dt>Raised</dt>
                    <dd className="bu-num">{formatDateTime(alert.createdAt)}</dd>
                  </dl>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
