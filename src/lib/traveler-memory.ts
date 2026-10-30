/**
 * Busola Demo Sandbox - Traveler Memory Agent (spec 5.2, 14.2, 15.1).
 *
 * Every function here is pure. The profile is passed in and a new profile is
 * returned, so the only mutable holder of memory in this sandbox is the store
 * in `@/lib/store`, which is per process and volatile.
 *
 * CONSENT IS MANDATORY
 * --------------------
 * A sensitive or financial value never enters the stored profile on the same
 * call that proposes it. It lands in `TravelerProfile.pendingConsent` and stays
 * there until `confirmConsent` is called for that exact field and value.
 * `rejectConsent` drops it. The value classes that are always gated:
 *
 *   loyalty_number     a loyalty or frequent flyer membership number
 *   payment_shaped     card numbers, IBANs, national identifiers, CVV shapes
 *   passport_shaped    passport and travel document numbers
 *   date_of_birth      any date of birth, in any common format
 *   child_companion    a companion recorded as a child, plus that child's notes
 *
 * Budget preferences (`budgetByCategory`) are deliberately NOT gated. They are
 * spending preferences, not payment instruments or identifiers, and the
 * recommendation path needs them. This is a decision, recorded here on purpose.
 *
 * Nothing in this file logs a value. `redact` and `redactProfileForLog` are the
 * only shapes that may be handed to a logger.
 */

import { emptyProfile, type Category, type TravelerProfile, type TripIntent } from '@/lib/contract';

/** Field names the traveler may propose. Meta fields are managed by this file. */
export type EditableProfileField = Exclude<keyof TravelerProfile, 'version' | 'updatedAt' | 'pendingConsent'>;

export type ProfilePatch = Partial<Pick<TravelerProfile, EditableProfileField>>;

/** One element of `TravelerProfile.pendingConsent`. */
export interface ConsentRequest {
  field: string;
  value: string;
  reason: string;
}

export const SENSITIVE_VALUE_CLASSES = [
  'loyalty_number',
  'payment_shaped',
  'passport_shaped',
  'date_of_birth',
  'child_companion',
] as const;
export type SensitiveValueClass = (typeof SENSITIVE_VALUE_CLASSES)[number];

/**
 * Prefix used in `pendingConsent.field` when the proposed value has no home in
 * the contract's `TravelerProfile`. Passport numbers, payment details and dates
 * of birth fall here. Confirming one of these does NOT store it, because this
 * sandbox has no field and no database for it. `confirmConsent` says so plainly.
 */
export const UNSTORED_FIELD_PREFIX = 'unstored.';

export interface SensitivityVerdict {
  sensitive: boolean;
  valueClass: SensitiveValueClass | null;
  reason: string;
}

const NOT_SENSITIVE: SensitivityVerdict = { sensitive: false, valueClass: null, reason: '' };

const PAYMENT_SHAPES: RegExp[] = [
  /\b(?:\d[ -]?){13,19}\b/, // card number, with or without separators
  /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/, // IBAN
  /\b\d{3}-\d{2}-\d{4}\b/, // national identifier
  /\bcvv\b|\bcvc\b|\bsecurity code\b/i,
  /\bsort code\b|\brouting number\b|\baccount number\b/i,
];

const PASSPORT_SHAPES: RegExp[] = [
  /\bpassport\b/i,
  /\b[A-Z]{1,2}\d{6,9}\b/,
  /\btravel document\b/i,
];

const DATE_OF_BIRTH_SHAPES: RegExp[] = [
  /\b(?:dob|date of birth|born on|birthday)\b/i,
  /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/,
  /\b(?:0?[1-9]|[12]\d|3[01])[/.](?:0?[1-9]|1[0-2])[/.](?:19|20)\d{2}\b/,
];

const LOYALTY_SHAPES: RegExp[] = [
  /\b(?:loyalty|membership|frequent flyer|executive club|mileage)\s*(?:number|no\.?|#)\b/i,
  /\b[A-Z]{2,3}\s?\d{6,12}\b/,
];

const CHILD_RELATIONSHIPS = [
  'child',
  'children',
  'kid',
  'son',
  'daughter',
  'stepson',
  'stepdaughter',
  'grandson',
  'granddaughter',
  'infant',
  'toddler',
  'baby',
  'minor',
  'nephew',
  'niece',
];

function matchesAny(value: string, shapes: RegExp[]): boolean {
  return shapes.some((shape) => shape.test(value));
}

/** Classifies a free text value. Field aware, so a loyalty field is strict. */
export function classifyValue(field: string, value: string): SensitivityVerdict {
  const text = value.trim();
  if (!text) return NOT_SENSITIVE;
  if (matchesAny(text, PAYMENT_SHAPES)) {
    return {
      sensitive: true,
      valueClass: 'payment_shaped',
      reason: 'The value looks like a payment or financial identifier, so it needs explicit consent before storage.',
    };
  }
  if (matchesAny(text, PASSPORT_SHAPES)) {
    return {
      sensitive: true,
      valueClass: 'passport_shaped',
      reason: 'The value looks like a passport or travel document number, so it needs explicit consent before storage.',
    };
  }
  if (matchesAny(text, DATE_OF_BIRTH_SHAPES)) {
    return {
      sensitive: true,
      valueClass: 'date_of_birth',
      reason: 'The value looks like a date of birth, so it needs explicit consent before storage.',
    };
  }
  if (field === 'loyaltyPrograms' || matchesAny(text, LOYALTY_SHAPES)) {
    return {
      sensitive: true,
      valueClass: 'loyalty_number',
      reason: 'The value looks like a loyalty membership number, so it needs explicit consent before storage.',
    };
  }
  return NOT_SENSITIVE;
}

export function isChildRelationship(relationship: string): boolean {
  const text = relationship.trim().toLowerCase();
  if (!text) return false;
  return CHILD_RELATIONSHIPS.some((term) => text === term || text.includes(term));
}

/** Where a gated value is addressed once consent is granted. */
function consentFieldName(field: EditableProfileField, valueClass: SensitiveValueClass): string {
  if (valueClass === 'loyalty_number' && field === 'loyaltyPrograms') return 'loyaltyPrograms';
  if (valueClass === 'child_companion') return 'companions';
  if (valueClass === 'loyalty_number') return `${UNSTORED_FIELD_PREFIX}loyalty_number`;
  return `${UNSTORED_FIELD_PREFIX}${valueClass}`;
}

export function isStorableConsentField(field: string): boolean {
  return !field.startsWith(UNSTORED_FIELD_PREFIX);
}

/* ------------------------------------------------------------------------- */
/* Redaction                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * The only safe way to put a sensitive value near a log line. It never returns
 * any part of the original value, only its class and length.
 */
export function redact(value: string, valueClass: SensitiveValueClass | null = null): string {
  const length = value.trim().length;
  const label = valueClass ? `redacted ${valueClass}` : 'redacted';
  return `[${label}, ${length} characters]`;
}

/** A profile shape that is safe to log. Counts and flags only, never values. */
export function redactProfileForLog(profile: TravelerProfile): Record<string, string | number | boolean> {
  return {
    version: profile.version,
    updatedAt: profile.updatedAt,
    memoryEnabled: profile.memoryEnabled,
    preferredAirlines: profile.preferredAirlines.length,
    preferredAlliances: profile.preferredAlliances.length,
    cabinClassSet: profile.cabinClass !== '',
    seatPreferenceSet: profile.seatPreference !== '',
    preferredHotelBrands: profile.preferredHotelBrands.length,
    loyaltyPrograms: profile.loyaltyPrograms.length,
    loyaltyNumbersStored: profile.loyaltyPrograms.filter((entry) => entry.number !== null).length,
    cuisinePreferences: profile.cuisinePreferences.length,
    dietaryRestrictions: profile.dietaryRestrictions.length,
    preferredNeighborhoods: profile.preferredNeighborhoods.length,
    tripPace: profile.tripPace,
    budgetCategories: Object.keys(profile.budgetByCategory).length,
    luxuryPreference: profile.luxuryPreference,
    companions: profile.companions.length,
    accessibilityNeeds: profile.accessibilityNeeds.length,
    interests: profile.interests.length,
    dislikes: profile.dislikes.length,
    pastTripFeedback: profile.pastTripFeedback.length,
    pendingConsent: profile.pendingConsent.length,
  };
}

/* ------------------------------------------------------------------------- */
/* Read, write, patch, delete                                                */
/* ------------------------------------------------------------------------- */

function cloneBudget(source: TravelerProfile['budgetByCategory']): TravelerProfile['budgetByCategory'] {
  const out: TravelerProfile['budgetByCategory'] = {};
  for (const key of Object.keys(source) as Category[]) {
    const range = source[key];
    if (range) out[key] = { ...range };
  }
  return out;
}

function cloneProfile(profile: TravelerProfile): TravelerProfile {
  return {
    version: profile.version,
    updatedAt: profile.updatedAt,
    memoryEnabled: profile.memoryEnabled,
    preferredAirlines: [...profile.preferredAirlines],
    preferredAlliances: [...profile.preferredAlliances],
    cabinClass: profile.cabinClass,
    seatPreference: profile.seatPreference,
    preferredHotelBrands: [...profile.preferredHotelBrands],
    loyaltyPrograms: profile.loyaltyPrograms.map((entry) => ({ ...entry })),
    cuisinePreferences: [...profile.cuisinePreferences],
    dietaryRestrictions: [...profile.dietaryRestrictions],
    preferredNeighborhoods: [...profile.preferredNeighborhoods],
    tripPace: profile.tripPace,
    budgetByCategory: cloneBudget(profile.budgetByCategory),
    luxuryPreference: profile.luxuryPreference,
    companions: profile.companions.map((entry) => ({ ...entry })),
    accessibilityNeeds: [...profile.accessibilityNeeds],
    interests: [...profile.interests],
    dislikes: [...profile.dislikes],
    pastTripFeedback: profile.pastTripFeedback.map((entry) => ({ ...entry })),
    pendingConsent: profile.pendingConsent.map((entry) => ({ ...entry })),
  };
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

function touch(profile: TravelerProfile, now?: string): TravelerProfile {
  profile.version += 1;
  profile.updatedAt = nowIso(now);
  return profile;
}

/** Defensive copy of the stored profile. Callers cannot mutate memory by hand. */
export function readProfile(profile: TravelerProfile): TravelerProfile {
  return cloneProfile(profile);
}

export interface PatchOutcome {
  profile: TravelerProfile;
  /** Field names actually written to the stored profile. */
  stored: EditableProfileField[];
  /** Values routed to pendingConsent instead of being stored. */
  gated: ConsentRequest[];
  /** Plain language notes for the traveler facing memory panel. */
  notes: string[];
}

function uniqueStrings(current: readonly string[], incoming: readonly string[]): string[] {
  const out = [...current];
  for (const value of incoming) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (!out.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) out.push(trimmed);
  }
  return out;
}

const STRING_ARRAY_FIELDS = [
  'preferredAirlines',
  'preferredAlliances',
  'preferredHotelBrands',
  'cuisinePreferences',
  'dietaryRestrictions',
  'preferredNeighborhoods',
  'accessibilityNeeds',
  'interests',
  'dislikes',
] as const;
type StringArrayField = (typeof STRING_ARRAY_FIELDS)[number];

function isStringArrayField(field: string): field is StringArrayField {
  return (STRING_ARRAY_FIELDS as readonly string[]).includes(field);
}

/**
 * Merges a patch into the profile. Sensitive values are split out and parked in
 * pendingConsent, never written. Array fields are merged, scalars are replaced.
 */
export function patchProfile(current: TravelerProfile, patch: ProfilePatch, now?: string): PatchOutcome {
  const next = cloneProfile(current);
  const stored: EditableProfileField[] = [];
  const gated: ConsentRequest[] = [];
  const notes: string[] = [];

  const gate = (field: EditableProfileField, value: string, verdict: SensitivityVerdict): void => {
    if (!verdict.valueClass) return;
    const request: ConsentRequest = {
      field: consentFieldName(field, verdict.valueClass),
      value,
      reason: verdict.reason,
    };
    gated.push(request);
    notes.push(
      `Held for your confirmation: ${redact(value, verdict.valueClass)} proposed for ${field}. ${verdict.reason}`,
    );
  };

  for (const rawField of Object.keys(patch)) {
    const field = rawField as EditableProfileField;

    if (field === 'memoryEnabled') {
      const value = patch.memoryEnabled;
      if (typeof value === 'boolean') {
        next.memoryEnabled = value;
        stored.push(field);
      }
      continue;
    }

    if (isStringArrayField(field)) {
      const incoming = patch[field];
      if (!Array.isArray(incoming)) continue;
      const clean: string[] = [];
      for (const value of incoming) {
        const verdict = classifyValue(field, value);
        if (verdict.sensitive) gate(field, value, verdict);
        else clean.push(value);
      }
      if (clean.length > 0) {
        next[field] = uniqueStrings(next[field], clean);
        stored.push(field);
      }
      continue;
    }

    if (field === 'cabinClass' || field === 'seatPreference') {
      const value = patch[field];
      if (typeof value !== 'string') continue;
      const verdict = classifyValue(field, value);
      if (verdict.sensitive) {
        gate(field, value, verdict);
        continue;
      }
      next[field] = value.trim();
      stored.push(field);
      continue;
    }

    if (field === 'tripPace') {
      const value = patch.tripPace;
      if (value === undefined) continue;
      next.tripPace = value;
      stored.push(field);
      continue;
    }

    if (field === 'luxuryPreference') {
      const value = patch.luxuryPreference;
      if (value === undefined) continue;
      next.luxuryPreference = value;
      stored.push(field);
      continue;
    }

    if (field === 'budgetByCategory') {
      const value = patch.budgetByCategory;
      if (!value) continue;
      for (const [category, range] of Object.entries(value)) {
        if (!range) continue;
        if (!Number.isFinite(range.min) || !Number.isFinite(range.max) || range.min < 0 || range.max < range.min) {
          notes.push(`Ignored an invalid budget range for ${category}. The minimum must not exceed the maximum.`);
          continue;
        }
        next.budgetByCategory[category as Category] = { ...range };
      }
      stored.push(field);
      continue;
    }

    if (field === 'loyaltyPrograms') {
      const value = patch.loyaltyPrograms;
      if (!Array.isArray(value)) continue;
      let wroteOne = false;
      for (const entry of value) {
        if (entry.number !== null && entry.number.trim() !== '') {
          // A membership number is always gated, program and tier included, so
          // the traveler confirms the whole record rather than a bare number.
          gate('loyaltyPrograms', JSON.stringify(entry), {
            sensitive: true,
            valueClass: 'loyalty_number',
            reason:
              'A loyalty membership number is sensitive, so the program record is held until you confirm storage.',
          });
          continue;
        }
        const existing = next.loyaltyPrograms.findIndex(
          (candidate) => candidate.program.toLowerCase() === entry.program.trim().toLowerCase(),
        );
        const record = { program: entry.program.trim(), tier: entry.tier.trim(), number: null };
        if (existing >= 0) next.loyaltyPrograms[existing] = record;
        else next.loyaltyPrograms.push(record);
        wroteOne = true;
      }
      if (wroteOne) stored.push(field);
      continue;
    }

    if (field === 'companions') {
      const value = patch.companions;
      if (!Array.isArray(value)) continue;
      let wroteOne = false;
      for (const entry of value) {
        if (isChildRelationship(entry.relationship)) {
          gate('companions', JSON.stringify(entry), {
            sensitive: true,
            valueClass: 'child_companion',
            reason:
              'Details about a travelling child are sensitive, so the companion record is held until you confirm storage.',
          });
          continue;
        }
        const noteVerdict = classifyValue('companions', entry.notes);
        if (noteVerdict.sensitive) {
          gate('companions', JSON.stringify(entry), noteVerdict);
          continue;
        }
        const existing = next.companions.findIndex(
          (candidate) => candidate.name.toLowerCase() === entry.name.trim().toLowerCase(),
        );
        const record = { name: entry.name.trim(), relationship: entry.relationship.trim(), notes: entry.notes.trim() };
        if (existing >= 0) next.companions[existing] = record;
        else next.companions.push(record);
        wroteOne = true;
      }
      if (wroteOne) stored.push(field);
      continue;
    }

    if (field === 'pastTripFeedback') {
      const value = patch.pastTripFeedback;
      if (!Array.isArray(value)) continue;
      let wroteOne = false;
      for (const entry of value) {
        const verdict = classifyValue('pastTripFeedback', `${entry.subject} ${entry.note}`);
        if (verdict.sensitive) {
          gate('pastTripFeedback', JSON.stringify(entry), verdict);
          continue;
        }
        next.pastTripFeedback.push({ subject: entry.subject.trim(), verdict: entry.verdict, note: entry.note.trim() });
        wroteOne = true;
      }
      if (wroteOne) stored.push(field);
      continue;
    }
  }

  for (const request of gated) next.pendingConsent.push(request);
  if (stored.length > 0 || gated.length > 0) touch(next, now);
  return { profile: next, stored, gated, notes };
}

/**
 * Full replacement write. The incoming profile is screened exactly like a patch,
 * so a sensitive value cannot be smuggled in by writing the whole object.
 */
export function writeProfile(current: TravelerProfile, incoming: TravelerProfile, now?: string): PatchOutcome {
  const base = emptyProfile();
  base.version = current.version;
  base.memoryEnabled = incoming.memoryEnabled;
  const patch: ProfilePatch = {
    preferredAirlines: incoming.preferredAirlines,
    preferredAlliances: incoming.preferredAlliances,
    cabinClass: incoming.cabinClass,
    seatPreference: incoming.seatPreference,
    preferredHotelBrands: incoming.preferredHotelBrands,
    loyaltyPrograms: incoming.loyaltyPrograms,
    cuisinePreferences: incoming.cuisinePreferences,
    dietaryRestrictions: incoming.dietaryRestrictions,
    preferredNeighborhoods: incoming.preferredNeighborhoods,
    tripPace: incoming.tripPace,
    budgetByCategory: incoming.budgetByCategory,
    luxuryPreference: incoming.luxuryPreference,
    companions: incoming.companions,
    accessibilityNeeds: incoming.accessibilityNeeds,
    interests: incoming.interests,
    dislikes: incoming.dislikes,
    pastTripFeedback: incoming.pastTripFeedback,
  };
  const outcome = patchProfile(base, patch, now);
  // Carry forward any consent request the caller was already holding.
  for (const request of incoming.pendingConsent) {
    if (!outcome.profile.pendingConsent.some((existing) => existing.field === request.field && existing.value === request.value)) {
      outcome.profile.pendingConsent.push({ ...request });
    }
  }
  return outcome;
}

/** Clears one field back to its empty value. Does not touch pendingConsent. */
export function deleteProfileField(current: TravelerProfile, field: EditableProfileField, now?: string): TravelerProfile {
  const next = cloneProfile(current);
  const blank = emptyProfile();
  switch (field) {
    case 'memoryEnabled':
      next.memoryEnabled = blank.memoryEnabled;
      break;
    case 'cabinClass':
    case 'seatPreference':
      next[field] = '';
      break;
    case 'tripPace':
      next.tripPace = '';
      break;
    case 'luxuryPreference':
      next.luxuryPreference = '';
      break;
    case 'budgetByCategory':
      next.budgetByCategory = {};
      break;
    case 'loyaltyPrograms':
      next.loyaltyPrograms = [];
      break;
    case 'companions':
      next.companions = [];
      break;
    case 'pastTripFeedback':
      next.pastTripFeedback = [];
      break;
    default:
      next[field] = [];
      break;
  }
  return touch(next, now);
}

/** Right to erasure (spec 15.1). Returns a fresh empty profile. */
export function deleteProfile(now?: string): TravelerProfile {
  const next = emptyProfile();
  next.updatedAt = nowIso(now);
  return next;
}

/**
 * Turns memory off. The stored values are kept so the traveler can turn memory
 * back on, but every recommendation read returns nothing while memory is off.
 */
export function disableMemory(current: TravelerProfile, now?: string): TravelerProfile {
  const next = cloneProfile(current);
  next.memoryEnabled = false;
  return touch(next, now);
}

export function enableMemory(current: TravelerProfile, now?: string): TravelerProfile {
  const next = cloneProfile(current);
  next.memoryEnabled = true;
  return touch(next, now);
}

/** Full stored profile as JSON, for the user data control centre (spec 15.1). */
export function exportProfile(profile: TravelerProfile): string {
  return JSON.stringify(cloneProfile(profile), null, 2);
}

/* ------------------------------------------------------------------------- */
/* Consent                                                                   */
/* ------------------------------------------------------------------------- */

/** Parks one or more values in pendingConsent. Nothing is stored by this call. */
export function requestConsent(
  current: TravelerProfile,
  requests: readonly ConsentRequest[],
  now?: string,
): TravelerProfile {
  const next = cloneProfile(current);
  for (const request of requests) {
    const duplicate = next.pendingConsent.some(
      (existing) => existing.field === request.field && existing.value === request.value,
    );
    if (!duplicate) next.pendingConsent.push({ ...request });
  }
  return touch(next, now);
}

export interface ConsentOutcome {
  profile: TravelerProfile;
  /** True only when the value was written into the stored profile. */
  stored: boolean;
  /** Plain language result, safe to show and safe to log. */
  message: string;
}

function findPending(profile: TravelerProfile, field: string, value: string): number {
  return profile.pendingConsent.findIndex((entry) => entry.field === field && entry.value === value);
}

/**
 * Confirms one pending value. Only `loyaltyPrograms` and `companions` have a
 * home in the contract's profile, so only those are written. Anything under the
 * `unstored.` prefix is removed from pendingConsent and reported as not stored,
 * because this sandbox has no field and no database for it.
 */
export function confirmConsent(current: TravelerProfile, field: string, value: string, now?: string): ConsentOutcome {
  const next = cloneProfile(current);
  const index = findPending(next, field, value);
  if (index < 0) {
    return {
      profile: next,
      stored: false,
      message: 'No matching consent request is pending, so nothing was stored.',
    };
  }
  next.pendingConsent.splice(index, 1);

  if (!isStorableConsentField(field)) {
    touch(next, now);
    return {
      profile: next,
      stored: false,
      message:
        'Consent recorded, and the value was discarded. The demo sandbox has no storage for this class of value, so it was never written.',
    };
  }

  if (field === 'loyaltyPrograms') {
    const parsed = parseLoyaltyEntry(value);
    if (!parsed) {
      touch(next, now);
      return { profile: next, stored: false, message: 'The pending loyalty record could not be read, so nothing was stored.' };
    }
    const existing = next.loyaltyPrograms.findIndex(
      (candidate) => candidate.program.toLowerCase() === parsed.program.toLowerCase(),
    );
    if (existing >= 0) next.loyaltyPrograms[existing] = parsed;
    else next.loyaltyPrograms.push(parsed);
    touch(next, now);
    return {
      profile: next,
      stored: true,
      message: `Stored the ${parsed.program} record with the membership number you confirmed.`,
    };
  }

  if (field === 'companions') {
    const parsed = parseCompanionEntry(value);
    if (!parsed) {
      touch(next, now);
      return { profile: next, stored: false, message: 'The pending companion record could not be read, so nothing was stored.' };
    }
    const existing = next.companions.findIndex((candidate) => candidate.name.toLowerCase() === parsed.name.toLowerCase());
    if (existing >= 0) next.companions[existing] = parsed;
    else next.companions.push(parsed);
    touch(next, now);
    return { profile: next, stored: true, message: `Stored the companion record for ${parsed.name}.` };
  }

  if (isStringArrayField(field)) {
    next[field] = uniqueStrings(next[field], [value]);
    touch(next, now);
    return { profile: next, stored: true, message: `Stored the value you confirmed under ${field}.` };
  }

  touch(next, now);
  return {
    profile: next,
    stored: false,
    message: `Consent recorded, and the value was discarded because ${field} is not a storable profile field.`,
  };
}

/** Drops a pending value without storing it. */
export function rejectConsent(current: TravelerProfile, field: string, value: string, now?: string): ConsentOutcome {
  const next = cloneProfile(current);
  const index = findPending(next, field, value);
  if (index < 0) {
    return { profile: next, stored: false, message: 'No matching consent request is pending.' };
  }
  next.pendingConsent.splice(index, 1);
  touch(next, now);
  return { profile: next, stored: false, message: 'The value was discarded and was never stored.' };
}

export function clearAllConsentRequests(current: TravelerProfile, now?: string): TravelerProfile {
  const next = cloneProfile(current);
  next.pendingConsent = [];
  return touch(next, now);
}

/** Safe view of the consent queue. The value itself never leaves this module. */
export function listConsentRequests(
  profile: TravelerProfile,
): { field: string; displayValue: string; reason: string; storable: boolean }[] {
  return profile.pendingConsent.map((entry) => ({
    field: entry.field,
    displayValue: redact(entry.value),
    reason: entry.reason,
    storable: isStorableConsentField(entry.field),
  }));
}

function parseLoyaltyEntry(value: string): { program: string; tier: string; number: string | null } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    const program = typeof record.program === 'string' ? record.program.trim() : '';
    if (!program) return null;
    const tier = typeof record.tier === 'string' ? record.tier.trim() : '';
    const number = typeof record.number === 'string' && record.number.trim() !== '' ? record.number.trim() : null;
    return { program, tier, number };
  } catch {
    return null;
  }
}

function parseCompanionEntry(value: string): { name: string; relationship: string; notes: string } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name) return null;
    return {
      name,
      relationship: typeof record.relationship === 'string' ? record.relationship.trim() : '',
      notes: typeof record.notes === 'string' ? record.notes.trim() : '',
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Recommendation reads                                                      */
/* ------------------------------------------------------------------------- */

export interface PreferenceSet {
  preferredAirlines: string[];
  preferredAlliances: string[];
  cabinClass: string;
  seatPreference: string;
  preferredHotelBrands: string[];
  cuisinePreferences: string[];
  dietaryRestrictions: string[];
  preferredNeighborhoods: string[];
  accessibilityNeeds: string[];
  interests: string[];
  dislikes: string[];
  tripPace: TravelerProfile['tripPace'];
  luxuryPreference: TravelerProfile['luxuryPreference'];
  budgetByCategory: TravelerProfile['budgetByCategory'];
  companionCount: number;
  lovedSubjects: string[];
  avoidedSubjects: string[];
}

export function emptyPreferenceSet(): PreferenceSet {
  return {
    preferredAirlines: [],
    preferredAlliances: [],
    cabinClass: '',
    seatPreference: '',
    preferredHotelBrands: [],
    cuisinePreferences: [],
    dietaryRestrictions: [],
    preferredNeighborhoods: [],
    accessibilityNeeds: [],
    interests: [],
    dislikes: [],
    tripPace: '',
    luxuryPreference: '',
    budgetByCategory: {},
    companionCount: 0,
    lovedSubjects: [],
    avoidedSubjects: [],
  };
}

/**
 * The single read every recommendation path must use. When memory is off this
 * returns an empty set, not the retained values (spec 15.1).
 */
export function readPreferences(profile: TravelerProfile): PreferenceSet {
  if (!profile.memoryEnabled) return emptyPreferenceSet();
  return {
    preferredAirlines: [...profile.preferredAirlines],
    preferredAlliances: [...profile.preferredAlliances],
    cabinClass: profile.cabinClass,
    seatPreference: profile.seatPreference,
    preferredHotelBrands: [...profile.preferredHotelBrands],
    cuisinePreferences: [...profile.cuisinePreferences],
    dietaryRestrictions: [...profile.dietaryRestrictions],
    preferredNeighborhoods: [...profile.preferredNeighborhoods],
    accessibilityNeeds: [...profile.accessibilityNeeds],
    interests: [...profile.interests],
    dislikes: [...profile.dislikes],
    tripPace: profile.tripPace,
    luxuryPreference: profile.luxuryPreference,
    budgetByCategory: cloneBudget(profile.budgetByCategory),
    companionCount: profile.companions.length,
    lovedSubjects: profile.pastTripFeedback.filter((entry) => entry.verdict === 'loved').map((entry) => entry.subject),
    avoidedSubjects: profile.pastTripFeedback.filter((entry) => entry.verdict === 'avoid').map((entry) => entry.subject),
  };
}

export const PREFERENCE_LABELS: Record<string, string> = {
  cabinClass: 'Preferred cabin class',
  seatPreference: 'Seat preference',
  preferredAirlines: 'Preferred airlines',
  preferredAlliances: 'Preferred alliances',
  preferredHotelBrands: 'Preferred hotel brands',
  cuisinePreferences: 'Cuisine preferences',
  dietaryRestrictions: 'Dietary restrictions',
  preferredNeighborhoods: 'Preferred neighbourhoods',
  accessibilityNeeds: 'Accessibility needs',
  interests: 'Interests',
  dislikes: 'Things to avoid',
  tripPace: 'Preferred trip pace',
  luxuryPreference: 'Luxury preference',
  budgetByCategory: 'Budget by category',
  companions: 'Travel companions',
  pastTripFeedback: 'Past trip feedback',
};

export function preferenceLabel(name: string): string {
  return PREFERENCE_LABELS[name] ?? name;
}

const CONNECTION_DISLIKE = /connection|layover|stopover|multi[ -]?stop/i;

export interface ApplyToIntentResult {
  intent: TripIntent;
  /** Preference names actually used, so the UI can explain the influence. */
  memoryUsed: string[];
}

/**
 * Fills gaps in a trip intent from remembered preferences. It never overrides a
 * value the traveler stated in this request, and it reports exactly which
 * preferences moved the intent (spec 14.2).
 */
export function applyToIntent(profile: TravelerProfile, intent: TripIntent): ApplyToIntentResult {
  const preferences = readPreferences(profile);
  const next: TripIntent = {
    ...intent,
    categories: [...intent.categories],
    interests: [...intent.interests],
    missing: [...intent.missing],
    budget: intent.budget ? { ...intent.budget } : null,
  };
  const memoryUsed: string[] = [];

  if (!profile.memoryEnabled) return { intent: next, memoryUsed };

  if (next.cabinClass.trim() === '' && preferences.cabinClass !== '') {
    next.cabinClass = preferences.cabinClass;
    memoryUsed.push('cabinClass');
  }

  if (!next.luxury && (preferences.luxuryPreference === 'premium' || preferences.luxuryPreference === 'ultra_luxury')) {
    next.luxury = true;
    memoryUsed.push('luxuryPreference');
  }

  if (!next.directOnly && preferences.dislikes.some((value) => CONNECTION_DISLIKE.test(value))) {
    next.directOnly = true;
    memoryUsed.push('dislikes');
  }

  if (next.travelerCount <= 0 && preferences.companionCount > 0) {
    next.travelerCount = preferences.companionCount + 1;
    memoryUsed.push('companions');
  }

  const addedInterests = preferences.interests.filter(
    (value) => !next.interests.some((existing) => existing.toLowerCase() === value.toLowerCase()),
  );
  if (addedInterests.length > 0) {
    next.interests = [...next.interests, ...addedInterests];
    memoryUsed.push('interests');
  }

  if (next.budget === null) {
    const categories = next.categories.length > 0 ? next.categories : (Object.keys(preferences.budgetByCategory) as Category[]);
    let total = 0;
    let currency = '';
    let matched = 0;
    for (const category of categories) {
      const range = preferences.budgetByCategory[category];
      if (!range) continue;
      if (currency === '') currency = range.currency;
      if (range.currency !== currency) continue; // Never add two currencies together.
      total += range.max;
      matched += 1;
    }
    if (matched > 0 && total > 0 && currency !== '') {
      next.budget = { amount: total, currency };
      memoryUsed.push('budgetByCategory');
    }
  }

  if (preferences.preferredAirlines.length > 0 && next.categories.includes('flight')) {
    memoryUsed.push('preferredAirlines');
  }
  if (preferences.preferredAlliances.length > 0 && next.categories.includes('flight')) {
    memoryUsed.push('preferredAlliances');
  }
  if (preferences.preferredHotelBrands.length > 0 && next.categories.includes('hotel')) {
    memoryUsed.push('preferredHotelBrands');
  }
  if (preferences.cuisinePreferences.length > 0 && next.categories.includes('activity')) {
    memoryUsed.push('cuisinePreferences');
  }
  if (preferences.dietaryRestrictions.length > 0) memoryUsed.push('dietaryRestrictions');
  if (preferences.accessibilityNeeds.length > 0) memoryUsed.push('accessibilityNeeds');
  if (preferences.tripPace !== '') memoryUsed.push('tripPace');
  if (preferences.preferredNeighborhoods.length > 0 && next.categories.includes('hotel')) {
    memoryUsed.push('preferredNeighborhoods');
  }
  if (preferences.avoidedSubjects.length > 0) memoryUsed.push('pastTripFeedback');

  // Anything memory just supplied is no longer missing.
  const filled = new Set<string>();
  if (memoryUsed.includes('cabinClass')) filled.add('cabinClass');
  if (memoryUsed.includes('budgetByCategory')) filled.add('budget');
  if (memoryUsed.includes('companions')) filled.add('travelerCount');
  next.missing = next.missing.filter((entry) => !filled.has(entry));

  return { intent: next, memoryUsed: [...new Set(memoryUsed)] };
}

/** One sentence per used preference, for the why panel (spec 14.2). */
export function explainMemoryUse(profile: TravelerProfile, memoryUsed: readonly string[]): string[] {
  if (!profile.memoryEnabled) return [];
  return memoryUsed.map((name) => {
    switch (name) {
      case 'cabinClass':
        return `${preferenceLabel(name)}: you usually fly ${profile.cabinClass}.`;
      case 'luxuryPreference':
        return `${preferenceLabel(name)}: you prefer ${profile.luxuryPreference.replace('_', ' ')} properties.`;
      case 'dislikes':
        return `${preferenceLabel(name)}: you avoid connections, so direct options are ranked first.`;
      case 'preferredAirlines':
        return `${preferenceLabel(name)}: ${profile.preferredAirlines.join(', ')}.`;
      case 'preferredAlliances':
        return `${preferenceLabel(name)}: ${profile.preferredAlliances.join(', ')}.`;
      case 'preferredHotelBrands':
        return `${preferenceLabel(name)}: ${profile.preferredHotelBrands.join(', ')}.`;
      case 'cuisinePreferences':
        return `${preferenceLabel(name)}: ${profile.cuisinePreferences.join(', ')}.`;
      case 'budgetByCategory':
        return `${preferenceLabel(name)}: your remembered budget ranges set the spending envelope.`;
      case 'interests':
        return `${preferenceLabel(name)}: ${profile.interests.join(', ')}.`;
      case 'companions':
        return `${preferenceLabel(name)}: your remembered companions set the traveler count.`;
      case 'tripPace':
        return `${preferenceLabel(name)}: you prefer a ${profile.tripPace} pace.`;
      default:
        return `${preferenceLabel(name)} influenced this result.`;
    }
  });
}

/* ------------------------------------------------------------------------- */
/* Demo seed                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * DEMO DATA ONLY. A fictional premium traveler used to seed the sandbox. None of
 * this describes a real person and none of it came from a real account.
 *
 * Note what is NOT here: every loyalty number is null. One membership number
 * sits in `pendingConsent` instead, so the demo can show the consent gate being
 * confirmed or rejected rather than describing it.
 */
export function demoTravelerProfile(seededAt = '2026-10-23T08:00:00.000Z'): TravelerProfile {
  return {
    version: 1,
    updatedAt: seededAt,
    memoryEnabled: true,
    preferredAirlines: ['British Airways', 'Iberia', 'Qatar Airways'],
    preferredAlliances: ['oneworld'],
    cabinClass: 'business',
    seatPreference: 'window, forward cabin',
    preferredHotelBrands: ['Design Hotels', 'Firmdale Hotels', 'Rosewood', 'The Standard'],
    loyaltyPrograms: [
      { program: 'British Airways Executive Club', tier: 'Gold', number: null },
      { program: 'oneworld', tier: 'Emerald', number: null },
    ],
    cuisinePreferences: ['seafood', 'coastal Mediterranean', 'sushi', 'modern European'],
    dietaryRestrictions: [],
    preferredNeighborhoods: ['Marylebone', 'Notting Hill', 'Chelsea', 'Le Marais'],
    tripPace: 'balanced',
    budgetByCategory: {
      flight: { min: 2200, max: 6500, currency: 'GBP' },
      hotel: { min: 420, max: 820, currency: 'GBP' },
      activity: { min: 0, max: 400, currency: 'GBP' },
      transfer: { min: 0, max: 240, currency: 'GBP' },
    },
    luxuryPreference: 'premium',
    companions: [
      { name: 'Partner', relationship: 'spouse', notes: 'Joins most leisure trips and shares the seafood preference.' },
    ],
    accessibilityNeeds: [],
    interests: ['design and architecture', 'seafood dining', 'coastal walks', 'contemporary art'],
    dislikes: ['connections', 'tourist traps', 'crowded buffet breakfast', 'resort style megahotels'],
    pastTripFeedback: [
      {
        subject: 'Boutique design hotel, Marylebone',
        verdict: 'loved',
        note: 'Quiet rooms, strong architecture, walkable to dinner. Worth paying for again.',
      },
      {
        subject: 'Leicester Square dining',
        verdict: 'avoid',
        note: 'Tourist trap pricing and no kitchen worth the table.',
      },
      {
        subject: 'Two stop routing through a secondary hub',
        verdict: 'avoid',
        note: 'Lost half a day to a connection. Direct flights only from now on.',
      },
    ],
    // Demo of the consent gate. This fictional number is held, not stored, and
    // the demo value is deliberately not a real membership number format.
    pendingConsent: [
      {
        field: 'loyaltyPrograms',
        value: JSON.stringify({
          program: 'British Airways Executive Club',
          tier: 'Gold',
          number: 'DEMO000000',
        }),
        reason:
          'A loyalty membership number is sensitive, so the program record is held until you confirm storage.',
      },
    ],
  };
}
