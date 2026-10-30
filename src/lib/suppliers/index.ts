/**
 * Supplier adapter registry. Every adapter is mock-only in this sandbox and
 * returns a live_mode_unavailable error when asked for live inventory
 * (spec 15.2, 16).
 */
import type { Category, SpecialistAgent } from '@/lib/contract';
import { CATEGORIES } from '@/lib/contract';

import { activityAgent } from './activity';
import { carRentalAgent } from './car-rental';
import { cruiseAgent } from './cruise';
import { flightAgent } from './flight';
import { groundTransportAgent } from './ground-transport';
import { helicopterAgent } from './helicopter';
import { hotelAgent } from './hotel';
import { privateJetAgent } from './private-jet';
import { transferAgent } from './transfer';
import { yachtAgent } from './yacht';

/** Total map: a missing category would be a compile error, not a runtime hole. */
const BY_CATEGORY: Record<Category, SpecialistAgent> = {
  hotel: hotelAgent,
  flight: flightAgent,
  yacht: yachtAgent,
  cruise: cruiseAgent,
  private_jet: privateJetAgent,
  helicopter: helicopterAgent,
  transfer: transferAgent,
  car_rental: carRentalAgent,
  ground_transport: groundTransportAgent,
  activity: activityAgent,
};

/** In the contract's CATEGORIES order, so the UI strip order is stable. */
export const SUPPLIER_AGENTS: SpecialistAgent[] = CATEGORIES.map((category) => BY_CATEGORY[category]);

export function agentFor(category: Category): SpecialistAgent {
  return BY_CATEGORY[category];
}

export {
  activityAgent,
  carRentalAgent,
  cruiseAgent,
  flightAgent,
  groundTransportAgent,
  helicopterAgent,
  hotelAgent,
  privateJetAgent,
  transferAgent,
  yachtAgent,
};
