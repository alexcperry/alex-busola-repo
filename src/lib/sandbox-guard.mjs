export const SANDBOX_GATEWAY = 'http://127.0.0.1:20128/v1/chat/completions';
export const SANDBOX_ROUTE = 'busola-ai-local-zero-cost';

export function sandboxEnabled(env) {
  return env.DEMO_ENV === 'sandbox' && env.LOCAL_LLM_URL === SANDBOX_GATEWAY && env.LOCAL_LLM_MODEL === SANDBOX_ROUTE;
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
