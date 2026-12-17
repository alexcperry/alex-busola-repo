/** Busola runtime configuration: the single place secrets and service addresses are read.
 *
 * Secrets: an environment variable of the same name wins; otherwise the secrets
 * file named by BUSOLA_SECRETS_FILE (or the legacy CAMMY_SECRET_VAULT_PATH) is read
 * live on each call. There is deliberately no default secrets path: an
 * unconfigured deployment reports a missing secret instead of reading another
 * machine's vault.
 *
 * Services: each address comes from its environment variable, falling back to the
 * loopback default used by the original single-host sandbox.
 *
 * Server-only. Never import this from client components.
 */
import { readFileSync } from 'node:fs';

/** Every secret the application and its adapters may read, by feature. */
export const SECRET_NAMES = Object.freeze({
  BUSOLA_LLM_API_KEY: 'AI gateway API key (primary)',
  BUSOLA_LLM_FALLBACK_API_KEY: 'AI gateway API key (fallback, optional)',
  OMNIROUTE_KEY_BUSOLA: 'Legacy: Busola-specific Headroom/OmniRoute key',
  OMNIROUTE_ENDPOINT_TOKEN: 'Legacy name for the primary AI gateway key (Headroom/OmniRoute)',
  FIRECRAWL_API_KEY: 'Public web search and page reading',
  BROWSERBASE_API_KEY: 'Hosted browser page reading',
  BROWSERBASE_PROJECT_ID: 'Hosted browser page reading',
  BRAIN_API_TOKEN: 'Shared traveller memory service',
  ADMIN_TOKEN: 'Internal service authentication (SMS, phone adapter, persona signing)',
  DEEPGRAM_API_KEY: 'Browser voice: speech-to-text',
  ELEVENLABS_API_KEY: 'Browser voice: text-to-speech',
  SIMLI_API_KEY: 'Browser video avatar',
  TWILIO_ACCOUNT_SID: 'Phone and SMS carrier (phone adapter)',
  TWILIO_AUTH_TOKEN: 'Phone and SMS carrier (phone adapter)',
  TWILIO_NUMBER_LOCAL: 'Phone and SMS sender number (phone adapter)',
  LIVEKIT_URL: 'Optional noise-isolated voice input (LiveKit, wss:// URL)',
  LIVEKIT_API_KEY: 'Optional noise-isolated voice input (LiveKit)',
  LIVEKIT_API_SECRET: 'Optional noise-isolated voice input (LiveKit)',
});

/** Service addresses: environment variable and single-host default. */
export const SERVICES = Object.freeze({
  app: { env: 'BUSOLA_APP_URL', fallback: 'http://127.0.0.1:3221', purpose: 'This app, as seen by supplier handoff links and the phone adapter' },
  brain: { env: 'BUSOLA_BRAIN_URL', fallback: 'http://127.0.0.1:7100', purpose: 'Shared traveller memory (One Brain API)' },
  sms: { env: 'BUSOLA_SMS_URL', fallback: 'http://127.0.0.1:8787', purpose: 'Outbound SMS orchestrator' },
  phone: { env: 'BUSOLA_PHONE_URL', fallback: 'http://127.0.0.1:7465', purpose: 'Telephone adapter' },
  stt: { env: 'BUSOLA_STT_URL', fallback: 'http://127.0.0.1:7460', purpose: 'Telephone speech-to-text (Whisper)' },
  tts: { env: 'BUSOLA_TTS_URL', fallback: 'http://127.0.0.1:7450', purpose: 'Telephone text-to-speech (Kokoro)' },
});

export const BRAIN_NAMESPACE_DEFAULT = 'cammy';

const PLACEHOLDER = /PASTE_|YOUR_KEY|\s/;

function clean(value) {
  if (typeof value !== 'string') return undefined;
  let v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) v = v.slice(1, -1);
  else v = v.replace(/\s+#.*$/, '').trim();
  return v && !PLACEHOLDER.test(v) ? v : undefined;
}

/** Parse one secret from env-file text. Exactly one assignment is required;
 * duplicates, placeholders and values containing whitespace are rejected. */
export function parseSecretValue(text, name) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw Error('Invalid secret name');
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const rows = String(text ?? '').split(/\r?\n/).filter(line => pattern.test(line));
  if (rows.length !== 1) return undefined;
  return clean(rows[0].slice(rows[0].indexOf('=') + 1));
}

/** Path of the secrets file, or undefined when none is configured. */
export function secretsFilePath(env = process.env) {
  return env.BUSOLA_SECRETS_FILE || env.CAMMY_SECRET_VAULT_PATH || undefined;
}

/** Contents of the configured secrets file; empty when unset or unreadable. */
export function readSecretsText(env = process.env) {
  const file = secretsFilePath(env);
  if (!file) return '';
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

/** Read one secret: environment first, then the secrets file. Returns undefined when missing.
 * `readText` replaces the secrets source entirely (used by tests). */
export function readSecret(name, { env = process.env, readText } = {}) {
  if (readText) return parseSecretValue(readText(), name);
  const fromEnv = clean(env[name]);
  if (fromEnv) return fromEnv;
  return parseSecretValue(readSecretsText(env), name);
}

/** Base URL of a dependent service, without a trailing slash. */
export function serviceUrl(name, env = process.env) {
  const service = SERVICES[name];
  if (!service) throw Error(`Unknown service: ${name}`);
  const value = (env[service.env] || service.fallback).trim();
  let url;
  try { url = new URL(value); } catch { throw Error(`${service.env} is not a valid URL`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw Error(`${service.env} must be http or https`);
  return value.replace(/\/+$/, '');
}

/** Memory namespace for traveller records in the shared memory service. */
export function brainNamespace(env = process.env) {
  const value = (env.BUSOLA_BRAIN_NAMESPACE || BRAIN_NAMESPACE_DEFAULT).trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) throw Error('BUSOLA_BRAIN_NAMESPACE must be 1-64 lowercase letters, digits, - or _');
  return value;
}

/** A report of what is configured. Never includes secret values. */
export function configReport(env = process.env) {
  const text = readSecretsText(env);
  const secrets = {};
  for (const [name, purpose] of Object.entries(SECRET_NAMES)) {
    const source = clean(env[name]) ? 'environment' : parseSecretValue(text, name) ? 'secrets file' : 'missing';
    secrets[name] = { purpose, source };
  }
  const services = {};
  for (const [name, service] of Object.entries(SERVICES)) {
    services[name] = { env: service.env, url: serviceUrl(name, env), source: env[service.env] ? 'environment' : 'default', purpose: service.purpose };
  }
  return { secretsFile: secretsFilePath(env) ?? null, secrets, services, brainNamespace: brainNamespace(env) };
}
