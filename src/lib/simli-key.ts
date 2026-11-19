import { readSecret } from './runtime-config.mjs';

// Server-only: read the Simli key live from the runtime configuration; never persist a duplicate.
export function getSimliKey(): string | undefined {
  return readSecret('SIMLI_API_KEY');
}
