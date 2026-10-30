/** Specialist registry and deterministic intent-to-agent selection. */

import type { AdminConfig, Category, SpecialistAgent, TripIntent } from '@/lib/contract';
import { CATEGORIES } from '@/lib/contract';
import { agentFor } from '@/lib/suppliers';

/** Stable display labels used by the active-agent strip. */
export const AGENT_LABELS: Readonly<Record<Category, string>> = {
  hotel: 'Hotel agent',
  flight: 'Flight agent',
  yacht: 'Yacht agent',
  cruise: 'Cruise agent',
  private_jet: 'Private jet agent',
  helicopter: 'Helicopter agent',
  transfer: 'Transfer agent',
  car_rental: 'Car rental agent',
  ground_transport: 'Ground transport agent',
  activity: 'Activity agent',
};

/** Contract category order is also the stable orchestration order. */
export const AGENT_ORDER: readonly Category[] = [...CATEGORIES];

/** Registry entries in the same order as `AGENT_ORDER`. */
export const AGENT_REGISTRY: readonly SpecialistAgent[] = AGENT_ORDER.map((category) => agentFor(category));

/** Compatibility alias for callers that need a category map. */
export const AGENT_MAP: Readonly<Record<Category, SpecialistAgent>> = Object.fromEntries(
  AGENT_REGISTRY.map((agent) => [agent.category, agent]),
) as Record<Category, SpecialistAgent>;

export function getAgentLabel(category: Category): string {
  return AGENT_LABELS[category];
}

/**
 * Select only categories requested by the intent. Disabled agents remain in the
 * selection so the orchestrator can report them as skipped rather than hiding
 * an administrative decision.
 */
export function selectAgents(intent: TripIntent, _adminConfig: Pick<AdminConfig, 'agentsEnabled'> | { agentsEnabled?: Partial<Record<Category, boolean>> } = {}): Category[] {
  const requested = new Set(intent.categories);
  return AGENT_ORDER.filter((category) => requested.has(category));
}
