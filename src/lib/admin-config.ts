/**
 * Busola Demo Sandbox - admin configuration (spec 16).
 *
 * Owns the default `AdminConfig` and every validated mutation of it.
 *
 * Sandbox posture:
 *  - Every specialist agent ships enabled so the demo shows the full fan out.
 *  - Public preview defaults to API-first real-data routing with web fallback.
 *    Local fixture mode remains available through explicit demo configuration.
 *    This module stores modes only; it never reads credentials or makes calls.
 *  - Weights start at the contract's `DEFAULT_WEIGHTS` (spec 10.2).
 *
 * Validation rules enforced by every setter in this file:
 *  - An unknown category is rejected.
 *  - An unknown supplier name is rejected. Adapters announce their supplier
 *    names through `registerSuppliers` at startup, which is the only way a new
 *    name becomes known.
 *  - A weight must be a finite number and must not be negative.
 *  - Weights are renormalized so the set always sums to 1.
 */

import {
  CATEGORIES,
  DEFAULT_WEIGHTS,
  isCategory,
  type AdminConfig,
  type Category,
  type ScoreComponents,
} from '@/lib/contract';

export type WeightKey = keyof ScoreComponents;

export const WEIGHT_KEYS = Object.keys(DEFAULT_WEIGHTS) as WeightKey[];

/** Thrown for every rejected admin mutation so a caller cannot ignore it. */
export class AdminConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminConfigError';
  }
}

/**
 * Supplier names the sandbox knows about, grouped by the category whose agent
 * calls them. These are the mock adapters of this demo, not live accounts.
 */
export const BUILT_IN_SUPPLIERS: Record<Category, readonly string[]> = {
  hotel: ['Busola Hotel Mock', 'Amadeus Hospitality Mock', 'Design Collection Mock'],
  flight: ['Busola Flight Mock', 'Duffel Mock', 'Amadeus Air Mock'],
  yacht: ['Busola Yacht Mock', 'Charter Desk Mock'],
  cruise: ['Busola Cruise Mock', 'Voyage Desk Mock'],
  private_jet: ['Busola Jet Mock', 'Charter Jet Desk Mock'],
  helicopter: ['Busola Helicopter Mock', 'Rotor Desk Mock'],
  transfer: ['Busola Transfer Mock', 'Chauffeur Desk Mock'],
  car_rental: ['Busola Car Mock', 'Rental Desk Mock'],
  ground_transport: ['Busola Ground Mock', 'Rail Desk Mock'],
  activity: ['Busola Activity Mock', 'Experience Desk Mock'],
};

/**
 * Supplier names registered at runtime by adapters, on top of the built in set.
 * Per process and volatile, cleared by `resetSupplierRegistry`.
 */
const runtimeSuppliers = new Map<string, Category>();

function builtInSupplierEntries(): [string, Category][] {
  const entries: [string, Category][] = [];
  for (const category of CATEGORIES) {
    for (const name of BUILT_IN_SUPPLIERS[category]) entries.push([name, category]);
  }
  return entries;
}

/** Adapters call this at startup so their supplier names pass validation. */
export function registerSuppliers(category: Category, supplierNames: readonly string[]): void {
  assertCategory(category);
  for (const name of supplierNames) {
    const trimmed = name.trim();
    if (!trimmed) throw new AdminConfigError('A supplier name cannot be empty.');
    runtimeSuppliers.set(trimmed, category);
  }
}

/** Test and store hook. Drops runtime registrations, keeps the built in set. */
export function resetSupplierRegistry(): void {
  runtimeSuppliers.clear();
}

export function knownSuppliers(): string[] {
  const names = new Set<string>();
  for (const [name] of builtInSupplierEntries()) names.add(name);
  for (const name of runtimeSuppliers.keys()) names.add(name);
  return [...names].sort((a, b) => a.localeCompare(b));
}

export function isKnownSupplier(supplierName: string): boolean {
  if (runtimeSuppliers.has(supplierName)) return true;
  return builtInSupplierEntries().some(([name]) => name === supplierName);
}

export function supplierCategory(supplierName: string): Category | null {
  const runtime = runtimeSuppliers.get(supplierName);
  if (runtime) return runtime;
  const builtIn = builtInSupplierEntries().find(([name]) => name === supplierName);
  return builtIn ? builtIn[1] : null;
}

function assertCategory(value: unknown): asserts value is Category {
  if (!isCategory(value)) {
    throw new AdminConfigError(`Unknown category: ${String(value)}. Valid categories: ${CATEGORIES.join(', ')}.`);
  }
}

function assertSupplier(supplierName: string): void {
  if (!isKnownSupplier(supplierName)) {
    throw new AdminConfigError(
      `Unknown supplier: ${supplierName}. Register the supplier through registerSuppliers before configuring it.`,
    );
  }
}

/** Public requests default to real sources; local fixture demos remain opt-in. */
export function defaultAdminConfig(): AdminConfig {
  const agentsEnabled = {} as Record<Category, boolean>;
  for (const category of CATEGORIES) agentsEnabled[category] = true;

  const supplierMode: Record<string, 'mock' | 'live'> = {};
  const mode = process.env.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW === '1' || process.env.BUSOLA_SUPPLIER_MODE === 'live' ? 'live' : 'mock';
  for (const name of knownSuppliers()) supplierMode[name] = mode;

  const supplierPriority: Partial<Record<Category, string[]>> = {};
  for (const category of CATEGORIES) supplierPriority[category] = [...BUILT_IN_SUPPLIERS[category]];

  return {
    agentsEnabled,
    supplierMode,
    supplierPriority,
    weights: { ...DEFAULT_WEIGHTS },
    placeIntelligenceEnabled: { tripadvisor: true, foursquare: true },
    conciergeEscalation: {
      enabled: true,
      categories: ['yacht', 'private_jet', 'helicopter', 'cruise'],
    },
  };
}

function cloneConfig(config: AdminConfig): AdminConfig {
  const supplierPriority: Partial<Record<Category, string[]>> = {};
  for (const category of CATEGORIES) {
    const value = config.supplierPriority[category];
    if (value) supplierPriority[category] = [...value];
  }
  return {
    agentsEnabled: { ...config.agentsEnabled },
    supplierMode: { ...config.supplierMode },
    supplierPriority,
    weights: { ...config.weights },
    placeIntelligenceEnabled: { ...config.placeIntelligenceEnabled },
    conciergeEscalation: {
      enabled: config.conciergeEscalation.enabled,
      categories: [...config.conciergeEscalation.categories],
    },
  };
}

export function setAgentEnabled(config: AdminConfig, category: Category, enabled: boolean): AdminConfig {
  assertCategory(category);
  const next = cloneConfig(config);
  next.agentsEnabled[category] = enabled;
  return next;
}

export function setSupplierMode(config: AdminConfig, supplierName: string, mode: 'mock' | 'live'): AdminConfig {
  assertSupplier(supplierName);
  if (mode !== 'mock' && mode !== 'live') {
    throw new AdminConfigError(`Unknown supplier mode: ${String(mode)}. Valid modes: mock, live.`);
  }
  const next = cloneConfig(config);
  next.supplierMode[supplierName] = mode;
  return next;
}

/** Sets the ordered supplier preference for one category. Every name is validated. */
export function setSupplierPriority(config: AdminConfig, category: Category, supplierNames: readonly string[]): AdminConfig {
  assertCategory(category);
  const seen = new Set<string>();
  for (const name of supplierNames) {
    assertSupplier(name);
    if (supplierCategory(name) !== category) {
      throw new AdminConfigError(`Supplier ${name} does not belong to category ${category}.`);
    }
    if (seen.has(name)) throw new AdminConfigError(`Supplier ${name} is listed twice in the priority order.`);
    seen.add(name);
  }
  const next = cloneConfig(config);
  next.supplierPriority[category] = [...supplierNames];
  return next;
}

export function isWeightKey(value: unknown): value is WeightKey {
  return typeof value === 'string' && (WEIGHT_KEYS as string[]).includes(value);
}

/**
 * Validates then renormalizes a complete weight set so the components sum to 1.
 * A negative, non finite or unknown weight is rejected. An all zero set is
 * rejected because there is no honest way to renormalize it.
 */
export function normalizeWeights(weights: Record<WeightKey, number>): Record<WeightKey, number> {
  let sum = 0;
  for (const key of WEIGHT_KEYS) {
    const value = weights[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new AdminConfigError(`Weight ${key} must be a finite number.`);
    }
    if (value < 0) throw new AdminConfigError(`Weight ${key} must not be negative.`);
    sum += value;
  }
  if (sum <= 0) {
    throw new AdminConfigError('At least one weight must be greater than zero so the set can be renormalized.');
  }
  const normalized = {} as Record<WeightKey, number>;
  for (const key of WEIGHT_KEYS) normalized[key] = roundWeight(weights[key] / sum);
  return correctRounding(normalized);
}

function roundWeight(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Pushes any rounding residue onto the largest weight so the sum is exactly 1. */
function correctRounding(weights: Record<WeightKey, number>): Record<WeightKey, number> {
  let sum = 0;
  let largestKey: WeightKey = WEIGHT_KEYS[0];
  for (const key of WEIGHT_KEYS) {
    sum += weights[key];
    if (weights[key] > weights[largestKey]) largestKey = key;
  }
  const residue = roundWeight(1 - sum);
  if (residue !== 0) weights[largestKey] = roundWeight(weights[largestKey] + residue);
  return weights;
}

/** Merges a partial weight patch over the current weights, then renormalizes. */
export function setWeights(config: AdminConfig, patch: Partial<Record<WeightKey, number>>): AdminConfig {
  for (const key of Object.keys(patch)) {
    if (!isWeightKey(key)) {
      throw new AdminConfigError(`Unknown score component: ${key}. Valid components: ${WEIGHT_KEYS.join(', ')}.`);
    }
  }
  const merged = {} as Record<WeightKey, number>;
  for (const key of WEIGHT_KEYS) {
    const patched = patch[key];
    merged[key] = patched === undefined ? config.weights[key] : patched;
  }
  const next = cloneConfig(config);
  next.weights = normalizeWeights(merged);
  return next;
}

export function resetWeights(config: AdminConfig): AdminConfig {
  const next = cloneConfig(config);
  next.weights = { ...DEFAULT_WEIGHTS };
  return next;
}

export function setPlaceIntelligenceEnabled(
  config: AdminConfig,
  patch: Partial<AdminConfig['placeIntelligenceEnabled']>,
): AdminConfig {
  for (const key of Object.keys(patch)) {
    if (key !== 'tripadvisor' && key !== 'foursquare') {
      throw new AdminConfigError(`Unknown place intelligence source: ${key}. Valid sources: tripadvisor, foursquare.`);
    }
  }
  const next = cloneConfig(config);
  next.placeIntelligenceEnabled = { ...next.placeIntelligenceEnabled, ...patch };
  return next;
}

export function setConciergeEscalation(
  config: AdminConfig,
  patch: { enabled?: boolean; categories?: readonly Category[] },
): AdminConfig {
  const next = cloneConfig(config);
  if (patch.enabled !== undefined) next.conciergeEscalation.enabled = patch.enabled;
  if (patch.categories !== undefined) {
    const unique = new Set<Category>();
    for (const category of patch.categories) {
      assertCategory(category);
      unique.add(category);
    }
    next.conciergeEscalation.categories = [...unique];
  }
  return next;
}

/** True when the agent is enabled and at least one of its suppliers is configured. */
export function isAgentRunnable(config: AdminConfig, category: Category): boolean {
  assertCategory(category);
  if (!config.agentsEnabled[category]) return false;
  const priority = config.supplierPriority[category];
  if (priority && priority.length > 0) return true;
  return BUILT_IN_SUPPLIERS[category].length > 0;
}

/** Mode an adapter should run in. Unknown suppliers fall back to mock, never live. */
export function modeForSupplier(config: AdminConfig, supplierName: string): 'mock' | 'live' {
  return config.supplierMode[supplierName] === 'live' ? 'live' : 'mock';
}

/** Human readable, for the admin surface. No sensitive values pass through here. */
export function describeConfig(config: AdminConfig): string[] {
  const enabled = CATEGORIES.filter((category) => config.agentsEnabled[category]);
  const live = Object.entries(config.supplierMode).filter(([, mode]) => mode === 'live').map(([name]) => name);
  return [
    `Agents enabled: ${enabled.length} of ${CATEGORIES.length}.`,
    `Suppliers in live mode: ${live.length === 0 ? 'none, every supplier is in mock mode' : live.join(', ')}.`,
    `Place intelligence: Tripadvisor ${config.placeIntelligenceEnabled.tripadvisor ? 'on' : 'off'}, Foursquare ${
      config.placeIntelligenceEnabled.foursquare ? 'on' : 'off'
    }.`,
    `Concierge escalation: ${config.conciergeEscalation.enabled ? 'on' : 'off'} for ${
      config.conciergeEscalation.categories.join(', ') || 'no categories'
    }.`,
  ];
}
