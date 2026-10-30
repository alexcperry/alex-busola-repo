/**
 * Busola Demo Sandbox - Monitoring Agent (spec 5.6, 14.6).
 *
 * Materiality is the whole point of this file. A monitor that alerts on every
 * wobble trains the traveler to ignore it, so an alert fires only when the
 * change clears `MonitorCondition.materialThreshold`. A sub threshold change is
 * still recorded, as a `MonitorCheckRecord`, and no alert is created. Records
 * live in the store, alerts live on the monitor, and the two are never mixed.
 *
 * Every alert states `whatChanged` and `whyItMatters` in plain language, because
 * a number on its own does not tell the traveler whether to act.
 *
 * `simulateProviderValue` is a SIMULATION. It exists so the demo can show an
 * alert firing with no network call. It returns a number for a monitor to check
 * and nothing else. It never produces an `InventoryResult`, it is never written
 * into inventory, and nothing it returns may be presented as live supplier data
 * (spec 15.2). No Math.random: values come from a deterministic hash plus a
 * fixed script, so the same tick always yields the same value.
 */

import type { MonitorAlert, MonitorCondition, MonitorSubscription, TripComponent, TripWorkspace } from '@/lib/contract';

export type MonitorKind = MonitorCondition['kind'];

export const MONITOR_KINDS: readonly MonitorKind[] = [
  'price_drop',
  'price_change',
  'availability',
  'schedule_change',
  'new_match',
  'quote_followup',
];

export class MonitoringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MonitoringError';
  }
}

/**
 * Default materiality per kind, in the unit each kind measures.
 *  price_drop, price_change  currency units
 *  availability             steps along available, limited, on request, unavailable
 *  schedule_change          minutes of shift
 *  new_match                number of new matching options
 *  quote_followup           hours elapsed since the quote was requested
 */
export const DEFAULT_MATERIAL_THRESHOLDS: Record<MonitorKind, number> = {
  price_drop: 75,
  price_change: 75,
  availability: 1,
  schedule_change: 30,
  new_match: 1,
  quote_followup: 24,
};

export const MONITOR_UNITS: Record<MonitorKind, string> = {
  price_drop: 'currency',
  price_change: 'currency',
  availability: 'availability step',
  schedule_change: 'minutes',
  new_match: 'matching options',
  quote_followup: 'hours',
};

/** Availability as a number, so one check signature covers every kind. */
export const AVAILABILITY_STEPS = ['available', 'limited', 'on_request', 'unavailable'] as const;

export function availabilityStep(status: string): number {
  const index = (AVAILABILITY_STEPS as readonly string[]).indexOf(status);
  return index < 0 ? 0 : index;
}

export function availabilityLabel(step: number): string {
  const clamped = Math.min(Math.max(Math.round(step), 0), AVAILABILITY_STEPS.length - 1);
  return AVAILABILITY_STEPS[clamped].replace('_', ' ');
}

/** Deterministic, counter based ids. Reset by the store's `reset()`. */
let monitorSequence = 0;
let alertSequence = 0;

export function resetMonitorIds(): void {
  monitorSequence = 0;
  alertSequence = 0;
}

function nextMonitorId(): string {
  monitorSequence += 1;
  return `mon_${String(monitorSequence).padStart(4, '0')}`;
}

function nextAlertId(): string {
  alertSequence += 1;
  return `alr_${String(alertSequence).padStart(4, '0')}`;
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/* ------------------------------------------------------------------------- */
/* Create                                                                   */
/* ------------------------------------------------------------------------- */

export interface MonitorConditionInput {
  kind: MonitorKind;
  /** Omit for a price kind and the component price becomes the baseline. */
  baselineValue?: number | null;
  materialThreshold?: number;
  currency?: string;
}

export interface CreateMonitorOptions {
  /** Supply only to keep a seed deterministic. */
  monitorId?: string;
  targetLabel?: string;
  now?: string;
}

/**
 * Creates a monitor for one component and appends it to the workspace. The
 * workspace is mutated in place, matching the signature, and the store owns the
 * object it passes in.
 */
export function createMonitor(
  trip: TripWorkspace,
  component: TripComponent,
  condition: MonitorConditionInput,
  options: CreateMonitorOptions = {},
): MonitorSubscription {
  if (!MONITOR_KINDS.includes(condition.kind)) {
    throw new MonitoringError(`Unknown monitor kind: ${String(condition.kind)}.`);
  }
  const threshold = condition.materialThreshold ?? DEFAULT_MATERIAL_THRESHOLDS[condition.kind];
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new MonitoringError('A material threshold must be a finite number greater than zero.');
  }

  const isPriceKind = condition.kind === 'price_drop' || condition.kind === 'price_change';
  const baseline =
    condition.baselineValue !== undefined && condition.baselineValue !== null
      ? condition.baselineValue
      : isPriceKind
        ? component.priceAmount
        : condition.kind === 'availability'
          ? availabilityStep(component.resultRef.availabilityStatus)
          : condition.kind === 'quote_followup'
            ? 0
            : 0;

  const monitor: MonitorSubscription = {
    monitorId: options.monitorId ?? nextMonitorId(),
    tripId: trip.tripId,
    category: component.category,
    targetLabel: options.targetLabel ?? component.title,
    condition: {
      kind: condition.kind,
      baselineValue: baseline,
      materialThreshold: threshold,
      currency: condition.currency ?? component.currency,
    },
    createdAt: nowIso(options.now),
    lastCheckedAt: null,
    active: true,
    alerts: [],
  };

  if (trip.monitors.some((existing) => existing.monitorId === monitor.monitorId)) {
    throw new MonitoringError(`Monitor ${monitor.monitorId} already exists on this trip.`);
  }
  trip.monitors.push(monitor);
  trip.updatedAt = monitor.createdAt;
  return monitor;
}

export function deactivateMonitor(monitor: MonitorSubscription, now?: string): MonitorSubscription {
  monitor.active = false;
  monitor.lastCheckedAt = monitor.lastCheckedAt ?? nowIso(now);
  return monitor;
}

export function activeMonitors(trip: TripWorkspace): MonitorSubscription[] {
  return trip.monitors.filter((monitor) => monitor.active);
}

/* ------------------------------------------------------------------------- */
/* Check                                                                    */
/* ------------------------------------------------------------------------- */

/** Every check is recorded, whether or not it alerts. */
export interface MonitorCheckRecord {
  monitorId: string;
  tripId: string;
  kind: MonitorKind;
  checkedAt: string;
  previousValue: number | null;
  currentValue: number;
  delta: number | null;
  threshold: number;
  material: boolean;
  /** Plain language note, safe to show and safe to log. */
  note: string;
}

export interface MonitorCheckOutcome {
  record: MonitorCheckRecord;
  /** Null for a sub threshold change. The check is still recorded. */
  alert: MonitorAlert | null;
}

interface Verdict {
  material: boolean;
  delta: number | null;
  whatChanged: string;
  whyItMatters: string;
  note: string;
}

function money(value: number, currency: string): string {
  return `${round2(value)} ${currency}`;
}

function judge(monitor: MonitorSubscription, currentValue: number): Verdict {
  const { kind, baselineValue, materialThreshold, currency } = monitor.condition;
  const label = monitor.targetLabel;
  const previous = baselineValue;

  switch (kind) {
    case 'price_drop': {
      if (previous === null) {
        return {
          material: false,
          delta: null,
          whatChanged: `A first price of ${money(currentValue, currency)} was recorded for ${label}.`,
          whyItMatters: 'There is no earlier price to compare against yet, so there is nothing to act on.',
          note: 'Baseline recorded. No comparison was possible.',
        };
      }
      const drop = round2(previous - currentValue);
      if (drop >= materialThreshold) {
        return {
          material: true,
          delta: round2(currentValue - previous),
          whatChanged: `The price for ${label} fell from ${money(previous, currency)} to ${money(currentValue, currency)}, a drop of ${money(drop, currency)}.`,
          whyItMatters: `The drop clears your materiality setting of ${money(materialThreshold, currency)}, so rebooking at the lower price is worth considering while it lasts.`,
          note: `Material price drop of ${money(drop, currency)}.`,
        };
      }
      return {
        material: false,
        delta: round2(currentValue - previous),
        whatChanged: `The price for ${label} moved from ${money(previous, currency)} to ${money(currentValue, currency)}.`,
        whyItMatters: 'The move is smaller than your materiality setting, so no action is suggested.',
        note: `Checked and held. The drop of ${money(drop, currency)} is below the ${money(materialThreshold, currency)} threshold.`,
      };
    }

    case 'price_change': {
      if (previous === null) {
        return {
          material: false,
          delta: null,
          whatChanged: `A first price of ${money(currentValue, currency)} was recorded for ${label}.`,
          whyItMatters: 'There is no earlier price to compare against yet, so there is nothing to act on.',
          note: 'Baseline recorded. No comparison was possible.',
        };
      }
      const delta = round2(currentValue - previous);
      const size = Math.abs(delta);
      if (size >= materialThreshold) {
        const direction = delta < 0 ? 'fell' : 'rose';
        return {
          material: true,
          delta,
          whatChanged: `The price for ${label} ${direction} from ${money(previous, currency)} to ${money(currentValue, currency)}.`,
          whyItMatters:
            delta < 0
              ? `The decrease clears your materiality setting of ${money(materialThreshold, currency)}, so the option is now better value than when you saw it.`
              : `The increase clears your materiality setting of ${money(materialThreshold, currency)}, so holding out may cost more than it saves.`,
          note: `Material price change of ${money(delta, currency)}.`,
        };
      }
      return {
        material: false,
        delta,
        whatChanged: `The price for ${label} moved from ${money(previous, currency)} to ${money(currentValue, currency)}.`,
        whyItMatters: 'The move is smaller than your materiality setting, so no action is suggested.',
        note: `Checked and held. The change of ${money(delta, currency)} is below the ${money(materialThreshold, currency)} threshold.`,
      };
    }

    case 'availability': {
      const from = previous === null ? 0 : previous;
      const delta = round2(currentValue - from);
      const steps = Math.abs(delta);
      const fromLabel = availabilityLabel(from);
      const toLabel = availabilityLabel(currentValue);
      if (steps >= materialThreshold) {
        return {
          material: true,
          delta,
          whatChanged: `Availability for ${label} moved from ${fromLabel} to ${toLabel}.`,
          whyItMatters:
            delta > 0
              ? 'Availability is tightening, so waiting risks losing the option entirely.'
              : 'Availability has opened up, so the option is easier to secure than it was.',
          note: `Material availability change of ${steps} step or steps.`,
        };
      }
      return {
        material: false,
        delta,
        whatChanged: `Availability for ${label} is ${toLabel}.`,
        whyItMatters: 'Availability has not moved far enough to change the decision.',
        note: `Checked and held. The change of ${steps} step or steps is below the ${materialThreshold} step threshold.`,
      };
    }

    case 'schedule_change': {
      const shift = round2(currentValue);
      const size = Math.abs(shift);
      if (size >= materialThreshold) {
        const direction = shift < 0 ? 'earlier' : 'later';
        return {
          material: true,
          delta: shift,
          whatChanged: `The schedule for ${label} moved ${Math.round(size)} minutes ${direction}.`,
          whyItMatters: `A shift of ${Math.round(size)} minutes clears your materiality setting of ${materialThreshold} minutes, so connections, transfers and reservations around it need checking.`,
          note: `Material schedule shift of ${Math.round(size)} minutes.`,
        };
      }
      return {
        material: false,
        delta: shift,
        whatChanged: `The schedule for ${label} moved ${Math.round(size)} minutes.`,
        whyItMatters: 'The shift is small enough that the rest of the day still works.',
        note: `Checked and held. The shift of ${Math.round(size)} minutes is below the ${materialThreshold} minute threshold.`,
      };
    }

    case 'new_match': {
      const from = previous === null ? 0 : previous;
      const delta = round2(currentValue - from);
      if (delta >= materialThreshold) {
        return {
          material: true,
          delta,
          whatChanged: `${Math.round(delta)} new option or options now match ${label}.`,
          whyItMatters: 'New matches can beat what you shortlisted, so the comparison is worth reopening.',
          note: `Material new match count of ${Math.round(delta)}.`,
        };
      }
      return {
        material: false,
        delta,
        whatChanged: `No meaningful change in matches for ${label}.`,
        whyItMatters: 'Nothing new clears your materiality setting, so your shortlist still stands.',
        note: `Checked and held. ${Math.round(delta)} new match or matches is below the ${materialThreshold} threshold.`,
      };
    }

    case 'quote_followup': {
      const hours = round2(currentValue);
      if (hours >= materialThreshold) {
        return {
          material: true,
          delta: hours,
          whatChanged: `The quote request for ${label} has been open for ${Math.round(hours)} hours.`,
          whyItMatters: `That is past your ${materialThreshold} hour follow up point, so the supplier should be chased or an alternative opened.`,
          note: `Material quote age of ${Math.round(hours)} hours.`,
        };
      }
      return {
        material: false,
        delta: hours,
        whatChanged: `The quote request for ${label} has been open for ${Math.round(hours)} hours.`,
        whyItMatters: 'The supplier is still inside the expected response window.',
        note: `Checked and held. ${Math.round(hours)} hours is below the ${materialThreshold} hour follow up point.`,
      };
    }

    default:
      return {
        material: false,
        delta: null,
        whatChanged: 'The monitor kind was not recognised, so no comparison was made.',
        whyItMatters: 'An unrecognised monitor cannot be trusted to alert, so it is reported rather than ignored.',
        note: 'Unrecognised monitor kind.',
      };
  }
}

/**
 * Checks one monitor against a current value. Mutates the monitor it is given:
 * `lastCheckedAt` always, `alerts` only when the change is material, and the
 * baseline only after a material alert, so the next comparison starts from the
 * value the traveler was told about.
 */
export function checkMonitor(monitor: MonitorSubscription, currentValue: number, now?: string): MonitorCheckOutcome {
  if (!Number.isFinite(currentValue)) {
    throw new MonitoringError(`Monitor ${monitor.monitorId} was checked with a value that is not a finite number.`);
  }
  const checkedAt = nowIso(now);
  const previousValue = monitor.condition.baselineValue;
  const verdict = judge(monitor, currentValue);

  monitor.lastCheckedAt = checkedAt;

  const record: MonitorCheckRecord = {
    monitorId: monitor.monitorId,
    tripId: monitor.tripId,
    kind: monitor.condition.kind,
    checkedAt,
    previousValue,
    currentValue: round2(currentValue),
    delta: verdict.delta,
    threshold: monitor.condition.materialThreshold,
    material: verdict.material,
    note: verdict.note,
  };

  if (!verdict.material) return { record, alert: null };

  const alert: MonitorAlert = {
    alertId: nextAlertId(),
    createdAt: checkedAt,
    whatChanged: verdict.whatChanged,
    whyItMatters: verdict.whyItMatters,
    previousValue,
    currentValue: round2(currentValue),
    material: true,
  };
  monitor.alerts.push(alert);

  // Re baseline so a single move is not re alerted on every later check.
  if (monitor.condition.kind !== 'quote_followup') {
    monitor.condition.baselineValue = round2(currentValue);
  }

  return { record, alert };
}

/**
 * Checks several monitors in one pass. Values are keyed by monitor id. An
 * inactive monitor, or one with no supplied value, is skipped rather than
 * guessed at.
 */
export function checkAll(
  monitors: readonly MonitorSubscription[],
  values: Readonly<Record<string, number>>,
  now?: string,
): MonitorCheckOutcome[] {
  const outcomes: MonitorCheckOutcome[] = [];
  for (const monitor of monitors) {
    if (!monitor.active) continue;
    const value = values[monitor.monitorId];
    if (value === undefined) continue;
    outcomes.push(checkMonitor(monitor, value, now));
  }
  return outcomes;
}

export function materialAlerts(monitor: MonitorSubscription): MonitorAlert[] {
  return monitor.alerts.filter((alert) => alert.material);
}

/* ------------------------------------------------------------------------- */
/* Simulation                                                               */
/* ------------------------------------------------------------------------- */

/** FNV-1a, so a monitor id and tick always produce the same number. */
function hash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Noise band of roughly minus 2 percent to plus 2 percent, derived from the id
 * and tick. Deliberately smaller than the default price threshold so noise
 * alone never alerts.
 */
function noiseFactor(monitorId: string, tick: number): number {
  const hash = hash32(`${monitorId}:${tick}`);
  return ((hash % 401) - 200) / 10_000;
}

/**
 * SIMULATION ONLY. Produces the next value a monitor would see, with no network
 * call and no supplier involved.
 *
 * Do not write this value into an `InventoryResult`, do not surface it as a
 * price the traveler can book, and do not set `isLiveData` true anywhere near
 * it. It is a number for `checkMonitor`, nothing more.
 *
 * The script is fixed so a demo can be rehearsed: ticks 0 to 2 stay inside the
 * noise band and alert nothing, and tick 3 moves materially.
 */
export function simulateProviderValue(monitor: MonitorSubscription, tick: number): number {
  if (!Number.isInteger(tick) || tick < 0) {
    throw new MonitoringError('A simulation tick must be a whole number of zero or more.');
  }
  const kind = monitor.condition.kind;
  const baseline = monitor.condition.baselineValue ?? 0;
  const threshold = monitor.condition.materialThreshold;
  const noise = noiseFactor(monitor.monitorId, tick);

  switch (kind) {
    case 'price_drop':
    case 'price_change': {
      const base = baseline > 0 ? baseline : threshold * 10;
      // Fractions of the baseline. Tick 3 is the scripted material move.
      const script = [0, -0.004, 0.006, -0.14, -0.16, -0.09, 0.02];
      const factor = tick < script.length ? script[tick] : noise;
      return round2(base * (1 + factor));
    }
    case 'availability': {
      const script = [0, 0, 1, 2, 2, 3];
      const step = tick < script.length ? script[tick] : 2;
      return step;
    }
    case 'schedule_change': {
      const script = [0, 5, 10, 45, 50, 15];
      return tick < script.length ? script[tick] : Math.round(noise * 1000);
    }
    case 'new_match': {
      const script = [0, 0, 0, 2, 3, 3];
      return tick < script.length ? script[tick] : 1;
    }
    case 'quote_followup': {
      // Six simulated hours per tick, so the default 24 hour follow up point is
      // reached at tick 4.
      return tick * 6;
    }
    default:
      return baseline;
  }
}

/** Convenience for the demo: run one simulated tick over a trip's monitors. */
export function simulateTick(trip: TripWorkspace, tick: number, now?: string): MonitorCheckOutcome[] {
  const values: Record<string, number> = {};
  for (const monitor of trip.monitors) {
    if (!monitor.active) continue;
    values[monitor.monitorId] = simulateProviderValue(monitor, tick);
  }
  return checkAll(trip.monitors, values, now);
}

/** Traveler facing summary of a monitor. No value is restated without context. */
export function describeMonitor(monitor: MonitorSubscription): string {
  const unit = MONITOR_UNITS[monitor.condition.kind];
  const baseline = monitor.condition.baselineValue;
  const baselineText =
    baseline === null
      ? 'no baseline recorded yet'
      : monitor.condition.kind === 'availability'
        ? `baseline ${availabilityLabel(baseline)}`
        : `baseline ${round2(baseline)}`;
  return `${monitor.targetLabel}: watching ${monitor.condition.kind.replace('_', ' ')}, ${baselineText}, alerting on a change of ${
    monitor.condition.materialThreshold
  } ${unit} or more. ${monitor.active ? 'Active' : 'Paused'}. Alerts so far: ${monitor.alerts.length}.`;
}
