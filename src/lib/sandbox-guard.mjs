import { LEGACY_GATEWAY_URL, LEGACY_GATEWAY_ROUTE, gatewayConfigured } from './llm-gateway.mjs';

/** The original Headroom/OmniRoute address and route, kept for compatibility. */
export const SANDBOX_GATEWAY = LEGACY_GATEWAY_URL;
export const SANDBOX_ROUTE = LEGACY_GATEWAY_ROUTE;

/** The app serves requests only in sandbox mode with a valid AI gateway configured.
 * Any valid gateway qualifies (see llm-gateway.mjs); it is no longer pinned to one host. */
export function sandboxEnabled(env) {
  return env.DEMO_ENV === 'sandbox' && gatewayConfigured(env);
}

export function validConversation(body) {
  return (
    body &&
    Array.isArray(body.messages) &&
    body.messages.length > 0 &&
    body.messages.length <= 80 &&
    body.messages.at(-1)?.role === 'user' &&
    body.messages.every(
      m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.length <= 16000,
    ) &&
    JSON.stringify(body).length <= 200000
  );
}

export function allowedOrigin(origin, env) {
  return !origin || origin === `http://127.0.0.1:${env.SANDBOX_PORT}`;
}

/** Supplier mode is mock unless the admin surface explicitly set live. */
export function supplierMode(env) {
  return env.BUSOLA_SUPPLIER_MODE === 'live' ? 'live' : 'mock';
}
