import type { AgentRunOptions, AgentRunResult, Category, TripIntent } from './contract';

/** Server-side integration seam for a firm's own inventory/repository system.
 * Register only configured adapters during server startup. Credentials belong
 * inside the adapter's existing server secret resolver, never in public config.
 */
export interface SupplierApiAdapter {
  id: string;
  categories: readonly Category[];
  search(intent: TripIntent, options: AgentRunOptions): Promise<AgentRunResult>;
}

const adapters = new Map<string, SupplierApiAdapter>();

export function registerSupplierApi(adapter: SupplierApiAdapter): () => void {
  if (!adapter.id.trim() || adapters.has(adapter.id)) throw new Error('Supplier API ID must be unique and nonempty.');
  adapters.set(adapter.id, adapter);
  return () => { if (adapters.get(adapter.id) === adapter) adapters.delete(adapter.id); };
}

export function supplierApisFor(category: Category): readonly SupplierApiAdapter[] {
  return [...adapters.values()].filter(adapter => adapter.categories.includes(category));
}
