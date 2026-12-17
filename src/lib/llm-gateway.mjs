/** AI gateway settings: where Busola sends model requests, and how to talk to it.
 *
 * Pure (environment only, no file or network access) so it can be used by route
 * guards and diagnostics. Secrets are read separately in busola-omniroute.mjs.
 *
 * Primary gateway:
 *   BUSOLA_LLM_URL      chat-completions endpoint   (legacy alias: LOCAL_LLM_URL)
 *   BUSOLA_LLM_MODEL    model or route name          (legacy alias: LOCAL_LLM_MODEL)
 *   BUSOLA_LLM_PROFILE  'omniroute' | 'openai-compatible'
 *                       default: 'omniroute' for the original Headroom/OmniRoute
 *                       address and route, otherwise 'openai-compatible'
 *   BUSOLA_LLM_JSON_MODE  'json_schema' (default) | 'json_object' | 'none'
 *   BUSOLA_LLM_PROVIDER_NAME  label for logs (default: derived from the URL host)
 *   secret BUSOLA_LLM_API_KEY  (legacy: OMNIROUTE_KEY_BUSOLA, then OMNIROUTE_ENDPOINT_TOKEN)
 * Optional fallback gateway, used when the primary is unreachable or rejects
 * the credential: the same names with BUSOLA_LLM_FALLBACK_ in place of BUSOLA_LLM_,
 * secret BUSOLA_LLM_FALLBACK_API_KEY. A fallback never inherits primary values.
 */

export const LEGACY_GATEWAY_URL = 'http://127.0.0.1:8791/v1/chat/completions';
export const LEGACY_GATEWAY_ROUTE = 'busola-ai-local-zero-cost';
/** Selected automatically for interactive work when the base route is configured; never configured directly. */
export const LEGACY_FOREGROUND_ROUTE = 'busola-ai-foreground-zero-cost';
export const GATEWAY_PROFILES = Object.freeze(['omniroute', 'openai-compatible']);
export const JSON_MODES = Object.freeze(['json_schema', 'json_object', 'none']);

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Plain http is allowed only to this machine, so a key never crosses a network unencrypted. */
export function gatewayUrlProblem(value, name) {
  let url;
  try { url = new URL(value); } catch { return `${name} is not a valid URL`; }
  if (!['http:', 'https:'].includes(url.protocol)) return `${name} must use https (or http to this machine)`;
  if (url.username || url.password) return `${name} must not contain a username or password; use the API key setting`;
  if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) return `${name} must use https unless it points at this machine`;
  return undefined;
}

export const validModelName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/.test(value);
const validLabel = value => /^[a-z0-9][a-z0-9_-]{0,99}$/.test(value);

function hostLabel(url) {
  const label = new URL(url).hostname.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
  return validLabel(label) ? label : 'gateway';
}

/** Resolve one gateway. Returns null when not configured; throws Error with a
 * readable message when configured but invalid. */
export function resolveGateway(env = process.env, which = 'primary') {
  const fallback = which === 'fallback';
  if (!fallback && which !== 'primary') throw Error(`Unknown gateway: ${which}`);
  const prefix = fallback ? 'BUSOLA_LLM_FALLBACK_' : 'BUSOLA_LLM_';
  const url = (env[prefix + 'URL'] || (fallback ? '' : env.LOCAL_LLM_URL) || '').trim();
  const model = (env[prefix + 'MODEL'] || (fallback ? '' : env.LOCAL_LLM_MODEL) || '').trim();
  if (!url && !model) return null;
  if (!url) throw Error(`${prefix}URL is required when ${prefix}MODEL is set`);
  if (!model) throw Error(`${prefix}MODEL is required when ${prefix}URL is set`);
  const urlProblem = gatewayUrlProblem(url, prefix + 'URL');
  if (urlProblem) throw Error(urlProblem);
  if (!validModelName(model)) throw Error(`${prefix}MODEL has unsupported characters`);
  if (model === LEGACY_FOREGROUND_ROUTE) throw Error(`${prefix}MODEL must be ${LEGACY_GATEWAY_ROUTE}; ${LEGACY_FOREGROUND_ROUTE} is selected automatically for interactive work`);

  const legacy = url === LEGACY_GATEWAY_URL && model === LEGACY_GATEWAY_ROUTE;
  const profile = (env[prefix + 'PROFILE'] || (legacy && !fallback ? 'omniroute' : 'openai-compatible')).trim();
  if (!GATEWAY_PROFILES.includes(profile)) throw Error(`${prefix}PROFILE must be one of: ${GATEWAY_PROFILES.join(', ')}`);
  const jsonMode = (env[prefix + 'JSON_MODE'] || 'json_schema').trim();
  if (!JSON_MODES.includes(jsonMode)) throw Error(`${prefix}JSON_MODE must be one of: ${JSON_MODES.join(', ')}`);
  const providerName = (env[prefix + 'PROVIDER_NAME'] || hostLabel(url)).trim().toLowerCase();
  if (!validLabel(providerName)) throw Error(`${prefix}PROVIDER_NAME must be lowercase letters, digits, - or _`);

  return Object.freeze({
    which,
    url,
    model,
    profile,
    jsonMode,
    providerName,
    keyNames: fallback ? ['BUSOLA_LLM_FALLBACK_API_KEY'] : ['BUSOLA_LLM_API_KEY', 'OMNIROUTE_KEY_BUSOLA', 'OMNIROUTE_ENDPOINT_TOKEN'],
  });
}

/** All configured gateways in the order they are tried. Throws on invalid settings. */
export function resolveGateways(env = process.env) {
  const primary = resolveGateway(env, 'primary');
  const fallback = resolveGateway(env, 'fallback');
  if (!primary && fallback) throw Error('BUSOLA_LLM_FALLBACK_URL is set but no primary BUSOLA_LLM_URL is configured');
  return primary ? (fallback ? [primary, fallback] : [primary]) : [];
}

/** True when a valid primary gateway (and a valid fallback, if any) is configured. */
export function gatewayConfigured(env = process.env) {
  try { return resolveGateways(env).length > 0; } catch { return false; }
}
