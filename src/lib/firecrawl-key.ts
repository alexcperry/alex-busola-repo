import { readSecret } from './runtime-config.mjs';

// Server-only: read the Firecrawl API key live from the runtime configuration
// (environment first, then the configured secrets file); never persist a duplicate.
export function getFirecrawlKey(): string | undefined {
  return readSecret('FIRECRAWL_API_KEY');
}
