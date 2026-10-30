/** Invalidates all asynchronous work belonging to a previous kiosk customer. */
export class SessionScope {
  private controller = new AbortController();
  capture() {
    const controller = this.controller;
    return { signal: controller.signal, isCurrent: () => this.controller === controller && !controller.signal.aborted };
  }
  reset() {
    this.controller.abort();
    this.controller = new AbortController();
  }
}

export function validateOrderInput(body: unknown): string | null {
  if (!body || typeof body !== 'object') return 'Invalid order';
  const { items, dryRun } = body as {items?: unknown; dryRun?: unknown};
  if (dryRun !== undefined && typeof dryRun !== 'boolean') return 'dryRun must be a boolean';
  if (!Array.isArray(items) || !items.length || items.length > 50) return 'Provide between 1 and 50 items';
  for (const item of items) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 200) return 'Invalid item name';
    if (item.modifiers !== undefined && (!Array.isArray(item.modifiers) || item.modifiers.length > 30 ||
        item.modifiers.some((m: unknown) => typeof m !== 'string' || !m.trim() || m.length > 200))) return 'Invalid modifiers';
  }
  return null;
}
