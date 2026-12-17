import { SPEECH_MODELS } from '../src/lib/sandbox-speech-profile.mjs';
import { resolveGateways } from '../src/lib/llm-gateway.mjs';

/**
 * Busola sandbox configuration parser, ported from the proven Pressed harness.
 *
 * Differences, all deliberate:
 *  - Port range 3220-3239. Pressed owns 3113-3199 and the Pressed client owns
 *    3100. Both are prohibited here so the two sandboxes can never collide.
 *  - BUSOLA_SUPPLIER_MODE is allowed because every supplier adapter ships a
 *    mock implementation and the admin surface switches modes (spec 16).
 *  - A model-free Busola central combo delegates task-fit selection and
 *    final-dispatch account/cost admission to OmniRoute.
 */
export const ALLOWED_KEYS = new Set([
  'DEMO_ENV',
  'SANDBOX_PORT',
  'LOCAL_LLM_URL',
  'LOCAL_LLM_MODEL',
  'SANDBOX_VOICE_ENABLED',
  'NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW',
  'NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE',
  'SANDBOX_VOICE_ID',
  'SANDBOX_TTS_MODEL',
  'CAMMY_SECRET_VAULT_PATH',
  'BUSOLA_SUPPLIER_MODE',
  // Runtime configuration (src/lib/runtime-config.mjs). Secret VALUES never go here:
  // name a secrets file instead, kept outside the repository.
  'BUSOLA_SECRETS_FILE',
  'BUSOLA_APP_URL',
  'BUSOLA_BRAIN_URL',
  'BUSOLA_BRAIN_NAMESPACE',
  'BUSOLA_SMS_URL',
  'BUSOLA_PHONE_URL',
  'BUSOLA_STT_URL',
  'BUSOLA_TTS_URL',
  // AI gateway (src/lib/llm-gateway.mjs). API keys go in the secrets file, not here.
  'BUSOLA_LLM_URL',
  'BUSOLA_LLM_MODEL',
  'BUSOLA_LLM_PROFILE',
  'BUSOLA_LLM_JSON_MODE',
  'BUSOLA_LLM_PROVIDER_NAME',
  'BUSOLA_LLM_FALLBACK_URL',
  'BUSOLA_LLM_FALLBACK_MODEL',
  'BUSOLA_LLM_FALLBACK_PROFILE',
  'BUSOLA_LLM_FALLBACK_JSON_MODE',
  'BUSOLA_LLM_FALLBACK_PROVIDER_NAME',
  'BUSOLA_CONCURRENT_ADVISOR',
  'BUSOLA_SPECIALIST_TEAM',
  'BUSOLA_INCREMENTAL_DECISION',
  'BUSOLA_INTERACTIVE_REASONING',
  'BUSOLA_CONSULTATION_FIRST',
  'BUSOLA_INDEPENDENT_CONSULTATION',
  'BUSOLA_COMPACT_INITIAL_DECISION',
  'BUSOLA_SPECULATIVE_ADVISER',
  'NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER',
  'SANDBOX_NOISE_INPUT',
  'SANDBOX_NOISE_AGENT',
  'SANDBOX_NOISE_CONFIG_PATH',
]);

export const SANDBOX_GATEWAY = 'http://127.0.0.1:8791/v1/chat/completions';
export const SANDBOX_ROUTE = 'busola-ai-local-zero-cost';
export const PORT_MIN = 3220;
export const PORT_MAX = 3239;

export function parseConfig(text) {
  const config = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = line.match(/^([A-Z_]+)=(.+)$/);
    if (!match || !ALLOWED_KEYS.has(match[1])) {
      throw Error('Unexpected sandbox configuration. Do not put supplier or provider credentials here.');
    }
    config[match[1]] = match[2].trim();
  }
  for(const key of ['BUSOLA_SPECULATIVE_ADVISER','NEXT_PUBLIC_BUSOLA_SPECULATIVE_ADVISER'])if(config[key]!==undefined&&!['0','1'].includes(config[key]))throw Error('Invalid speculation flag');
  if (config.DEMO_ENV !== 'sandbox') throw Error('DEMO_ENV must be sandbox');
  const port = Number(config.SANDBOX_PORT);
  if (!/^\d+$/.test(config.SANDBOX_PORT || '') || port < PORT_MIN || port > PORT_MAX) {
    throw Error(`Sandbox port must be ${PORT_MIN}-${PORT_MAX}; Pressed ports 3100 and 3113-3199 are prohibited.`);
  }
  // Any valid AI gateway is accepted; the original Headroom/OmniRoute address
  // and route remain the 'omniroute' profile. See src/lib/llm-gateway.mjs.
  let gateways;
  try { gateways = resolveGateways(config); } catch (error) { throw Error(`AI gateway: ${error.message}`); }
  if (!gateways.length) throw Error('AI gateway: set BUSOLA_LLM_URL and BUSOLA_LLM_MODEL (or the legacy LOCAL_LLM_URL and LOCAL_LLM_MODEL).');
  if (config.SANDBOX_VOICE_ENABLED && !['0', '1'].includes(config.SANDBOX_VOICE_ENABLED)) throw Error('Invalid voice flag');
  if (config.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW && !['0', '1'].includes(config.NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW)) throw Error('Invalid public preview flag');
  if (config.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE !== undefined && !['0', '1'].includes(config.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE)) throw Error('Invalid public voice flag');
  if (config.SANDBOX_VOICE_ID && config.SANDBOX_VOICE_ID !== 'EST9Ui6982FZPSi7gCHi') throw Error('Unapproved sandbox voice ID');
  if (config.SANDBOX_TTS_MODEL && !SPEECH_MODELS.includes(config.SANDBOX_TTS_MODEL)) throw Error('Unsupported sandbox speech model');
  if(config.SANDBOX_NOISE_AGENT!==undefined&&!['busola-noise-input-v1','busola-noise-input-v025-staging'].includes(config.SANDBOX_NOISE_AGENT))throw Error('Invalid noise input agent');
  if (config.SANDBOX_NOISE_INPUT!==undefined&&!['0','1'].includes(config.SANDBOX_NOISE_INPUT)) throw Error('Invalid noise input flag');
  if (config.BUSOLA_CONCURRENT_ADVISOR !== undefined && !['0','1'].includes(config.BUSOLA_CONCURRENT_ADVISOR)) throw Error('Invalid concurrent advisor flag');
  if (config.BUSOLA_INCREMENTAL_DECISION !== undefined && !['0','1'].includes(config.BUSOLA_INCREMENTAL_DECISION)) throw Error('Invalid incremental decision flag');
  if (config.BUSOLA_INTERACTIVE_REASONING !== undefined && !['0','1'].includes(config.BUSOLA_INTERACTIVE_REASONING)) throw Error('Invalid interactive reasoning flag');
  if(config.BUSOLA_COMPACT_INITIAL_DECISION!==undefined&&!['0','1'].includes(config.BUSOLA_COMPACT_INITIAL_DECISION))throw Error('Invalid compact initial decision flag');
  if(config.BUSOLA_INDEPENDENT_CONSULTATION!==undefined&&!['0','1'].includes(config.BUSOLA_INDEPENDENT_CONSULTATION))throw Error('Invalid independent consultation flag');
  if (config.BUSOLA_CONSULTATION_FIRST !== undefined && !['0','1'].includes(config.BUSOLA_CONSULTATION_FIRST)) throw Error('Invalid consultation first flag');
  if (config.BUSOLA_SPECIALIST_TEAM !== undefined && !['0','1'].includes(config.BUSOLA_SPECIALIST_TEAM)) throw Error('Invalid specialist team flag');
  if (config.BUSOLA_SUPPLIER_MODE && !['mock', 'live'].includes(config.BUSOLA_SUPPLIER_MODE)) throw Error('BUSOLA_SUPPLIER_MODE must be mock or live');
  return config;
}
