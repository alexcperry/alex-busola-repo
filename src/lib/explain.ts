/**
 * Recommendation rationale helpers.
 *
 * - One-sentence explanations for each scored option.
 * - Tradeoff phrasing for AC Pressure Test and similar risk analyses.
 * - Clarifying-question generator that asks at most two questions and only for intent.missing entries.
 */

import { TripIntent, Category, ScoredOption } from '@/lib/contract';
import { validatedPriceEvidence, formatQuotedPrice } from './price-display';

/**
 * Generate a one-sentence explanation for a scored option.
 * Must be traveler-facing, no em-dashes, no exclamation points, no contractions.
 */
export function explainOption(option: ScoredOption, intent: TripIntent): string {
  const { result, memorySignals } = option;
  const evidence = validatedPriceEvidence(result);
  if (evidence?.kind === 'web_observed') {
    return `${result.title} publishes ${formatQuotedPrice(result)} ${evidence.basis}. This is an observed web price, not a quote for your dates or party; check the source conditions and availability.`;
  }
  if (result.detail?.discoveryOnly === true) {
    return `${result.title} is a web-search result for ${intent.destination}. Check the source page for suitability, rates and availability.`;
  }
  const keyParts = memorySignals.map((signal) => `${signal} preference`).join(' and ');
  const prefix = memorySignals.length > 0 ? `[${keyParts}] ` : '';
  return `${prefix}${result.title} is a strong match for your ${intent.categories.join(' and ')} trip with ${intent.travelerCount} travelers.`;
}

/**
 * Generate tradeoff phrasing for risk analysis.
 * Format: "The risk in X is Y because Z."
 */
export function tradeoffPhrase(category: Category, risk: string, mitigation: string): string {
  return `The risk in ${category} is ${risk} because ${mitigation}.`;
}

/**
 * Generate clarifying questions for missing fields.
 * Returns an array of at most two questions.
 */
export function generateClarifyingQuestions(intent: TripIntent): string[] {
  const questions: string[] = [];
  if (intent.missing.length === 0) return questions;

  if (intent.missing.includes('categories')) {
    questions.push('What would you like to find: a hotel, flight, transfer or an activity?');
  }

  // Missing origin when required categories are present
  if (intent.missing.includes('origin') && intent.categories.some(c => ['flight', 'private_jet', 'helicopter', 'transfer', 'ground_transport'].includes(c))) {
    questions.push(`What is your departure city or airport?`);
  }

  // Missing destination
  if (intent.missing.includes('destination')) {
    questions.push(`What city or region are you traveling to?`);
  }

  // Missing dates
  if (intent.missing.includes('startDate') || intent.missing.includes('endDate')) {
    questions.push(`What dates are you considering for your trip?`);
  }

  // Missing traveler count
  if (intent.missing.includes('travelerCount')) {
    questions.push(`How many travelers will be joining?`);
  }

  // Limit to two questions
  return questions.slice(0, 2);
}
