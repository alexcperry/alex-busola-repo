import { emptyProfile, type TravelerProfile } from './contract';

/** Stable equality distinguishes an existing consented record from a new value. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'undefined';
}
/**
 * UI field replacement starts from the retained existing values. Only additions
 * pass through consent screening; an unchanged consented value is not re-proposed.
 * Default learned-preference patch/merge semantics stay in traveler-memory.
 */
export function prepareProfileReplacement(current: TravelerProfile, incoming: Record<string, unknown>) {
  const base = JSON.parse(JSON.stringify(current)) as TravelerProfile;
  const patch: Record<string, unknown> = {};
  const allowed = new Set(Object.keys(emptyProfile()).filter(key => !['version', 'updatedAt', 'pendingConsent', 'storageVersion'].includes(key)));
  for (const [field, value] of Object.entries(incoming)) {
    if (!allowed.has(field)) continue;
    const previous = (current as unknown as Record<string, unknown>)[field];
    if (Array.isArray(previous) && Array.isArray(value)) {
      const previousKeys = new Set(previous.map(canonical));
      const wanted = new Set(value.map(canonical));
      (base as unknown as Record<string, unknown>)[field] = previous.filter(item => wanted.has(canonical(item)));
      patch[field] = value.filter(item => !previousKeys.has(canonical(item)));
      if (value.length === 0) base.pendingConsent = base.pendingConsent.filter(item => item.field !== field);
    } else {
      if (field === 'budgetByCategory' && value && typeof value === 'object' && !Array.isArray(value)) base.budgetByCategory = {};
      patch[field] = value;
    }
  }
  return { base, patch };
}
