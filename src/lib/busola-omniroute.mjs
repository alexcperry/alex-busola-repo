import {createHash} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readSecret } from './runtime-config.mjs';
import { resolveGateways, LEGACY_GATEWAY_URL, LEGACY_GATEWAY_ROUTE } from './llm-gateway.mjs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandboxRequestId, recordSandboxPhase } from './sandbox-request-context.mjs';

/** Central routing client: OmniRoute owns automatic task-fit selection and cost admission.
 * The application supplies its task and output contract, and checks actual response identity.
 * It never selects a fixed provider, model or connection. */

// Diagnostics only (scripts/qualify-gateway.mjs); the request path never reads these.
const database = process.env.OMNIROUTE_DB_PATH || `${process.env.HOME || ''}/.omniroute/storage.sqlite`;
const buildFile = process.env.OMNIROUTE_BUILD_FILE || '/opt/homebrew/lib/node_modules/omniroute/dist/BUILD_SHA';
// The allowlist must come from the active sandbox checkout, never an arbitrary
// path. BUSOLA_OMNIROUTE_ALLOWLIST is allowed only when it stays inside
// BUSOLA_SANDBOX_ROOT (or the cwd-derived root); anything outside fails closed.
const sourceRoot = resolve(process.env.BUSOLA_SANDBOX_ROOT || process.cwd());
function resolveAllowlistFile() {
  const explicit = process.env.BUSOLA_OMNIROUTE_ALLOWLIST;
  if (explicit) {
    const abs = resolve(explicit);
    if (!abs.startsWith(sourceRoot + '/')) {
      throw new Error(`BUSOLA_OMNIROUTE_ALLOWLIST ${abs} is outside sandbox root ${sourceRoot}`);
    }
    return abs;
  }
  return `${sourceRoot}/config/omniroute-build-allowlist.json`;
}
const allowlistFile = (() => { try { return resolveAllowlistFile(); } catch { return `${sourceRoot}/config/omniroute-build-allowlist.json`; } })();

export const SANDBOX_GATEWAY = LEGACY_GATEWAY_URL;
export const SANDBOX_ROUTE = LEGACY_GATEWAY_ROUTE;
export const COMBO_ID = '036cbaa6-7746-4fc8-853c-8fcbf392aa53';
const runtimeProfile = route => `Internal routing profile: ${route}; central automatic task-fit model selection. Do not include this profile in your reply.`;
export const SANDBOX_RUNTIME_PROFILE = runtimeProfile(SANDBOX_ROUTE);

const failureCodes = new Set([
  'gateway_config',
  'gateway_policy',
  'gateway_build',
  'gateway_unavailable',
  'gateway_provider',
  'gateway_model',
  'gateway_shape',
  'gateway_json',
  'reply_json',
  'reply_schema',
]);

function cleanDiagnostic(value) {
  if (!value || !['http', 'timeout', 'cancelled', 'network'].includes(value.kind)) return undefined;
  return Object.freeze({
    kind: value.kind,
    ...(value.kind === 'http' && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599
      ? { status: value.status }
      : {}),
  });
}

export class SandboxReplyError extends Error {
  constructor(code, diagnostic = undefined) {
    super(code);
    this.code = code;
    this.diagnostic = cleanDiagnostic(diagnostic);
  }
}

export function sandboxFailureCode(error) {
  return error instanceof SandboxReplyError && failureCodes.has(error.code) ? error.code : 'reply_validation';
}
export function sandboxFailureDiagnostic(error) {
  return error instanceof SandboxReplyError ? cleanDiagnostic(error.diagnostic) : undefined;
}
function transportDiagnostic(signal) {
  return { kind: signal?.aborted ? (signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled') : 'network' };
}

/** Builds qualified by an actual probe. An unknown build fails closed. */
export function readBuildAllowlist(read = () => readFileSync(allowlistFile, 'utf8')) {
  try {
    const parsed = JSON.parse(read());
    if (!parsed || !Array.isArray(parsed.qualified)) return [];
    return parsed.qualified
      .filter(entry => entry && typeof entry.build === 'string' && /^[0-9a-f]{6,40}(?:\+union-[0-9a-f]{12,64})?$/i.test(entry.build))
      .map(entry => entry.build);
  } catch {
    return [];
  }
}

export function assertBuildQualified(build, allowlist) {
  if (typeof build !== 'string' || !/^[0-9a-f]{6,40}(?:\+union-[0-9a-f]{12,64})?$/i.test(build) || !allowlist.includes(build)) {
    throw new SandboxReplyError('gateway_build');
  }
}

/** The central router owns candidate eligibility, cost admission and task-fit selection. */
// Historical diagnostic validator, not invoked by runtime authorization.
export function assertRoutePolicy(snapshot) {
  const c = snapshot?.combo;
  const validProviders = values => Array.isArray(values) && values.length > 0 &&
    values.every(value => typeof value === 'string' && /^[a-z0-9_-]{1,100}$/i.test(value)) &&
    new Set(values).size === values.length;
  if (
    c?.id !== COMBO_ID || c?.name !== SANDBOX_ROUTE || c?.strategy !== 'auto' ||
    c.autoConfig !== undefined || c.config?.auto !== undefined ||
    !Array.isArray(c.models) || c.models.length !== 0 ||
    (c.allowedProviders != null && !validProviders(c.allowedProviders)) ||
    (c.context_length != null && (!Number.isInteger(c.context_length) || c.context_length <= 0)) ||
    c.config?.selectionPolicy !== 'fit-first-free' || c.config?.localFallbackPolicy !== 'last' ||
    !validProviders(c.config?.zeroAdditionalCostProviders) ||
    ![undefined, 'prototype-development'].includes(c.config?.hostedTrialUsage) ||
    c.config?.finalLocalFallbackModel !== undefined ||
    c.config?.compatFilterFailOpen !== false || c.config?.explorationRate !== 0 ||
    c.config?.budgetFallback !== 'strict' ||
    snapshot.globalFallback || snapshot.routingOverrides !== 0
  ) throw new SandboxReplyError('gateway_policy');
}

export function parseGatewayToken(text) {
  const lines = text.split(/\r?\n/).filter(line => /^\s*(?:export\s+)?OMNIROUTE_ENDPOINT_TOKEN\s*=/.test(line));
  if (lines.length !== 1) throw Error('Sandbox gateway credential unavailable');
  let token = lines[0].slice(lines[0].indexOf('=') + 1).trim();
  if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
    token = token.slice(1, -1);
  } else token = token.replace(/\s+#.*$/, '');
  if (!token || /\s|PASTE_|YOUR_KEY/.test(token)) throw Error('Sandbox gateway credential unavailable');
  return token;
}

const POLICY_SQL = `SELECT json_object(
 'combo',json((SELECT data FROM combos WHERE name='${SANDBOX_ROUTE}')),
 'globalFallback',coalesce((SELECT value FROM key_value WHERE namespace='settings' AND key='globalFallbackModel'),''),
 'routingOverrides',(SELECT count(*) FROM reasoning_routing_rules)+(SELECT count(*) FROM middleware_hooks)+
  (SELECT count(*) FROM key_value WHERE namespace='settings' AND key='taskRouting' AND json_extract(value,'$.enabled')=1)
);`;

export function readPolicySnapshot() {
  const raw = execFileSync('/usr/bin/sqlite3', [`file:${database}?mode=ro`, POLICY_SQL], {
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 64000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const snapshot = JSON.parse(raw);
  // Preserve the full build identity: a base-commit entry cannot admit a different union.
  snapshot.build = readFileSync(buildFile, 'utf8').trim();
  return snapshot;
}

/** Credentials authenticate Busola to the central stack. Model eligibility,
 * cost admission, task policy and router upgrades belong to Headroom/OmniRoute,
 * not to a client-side build stamp or a duplicate selection-policy allowlist.
 * The actual response identity and structured output are still validated below.
 */
export function authorizeGateway({readVault, keyNames = ['BUSOLA_LLM_API_KEY', 'OMNIROUTE_ENDPOINT_TOKEN']} = {}) {
  try {
    if (readVault) return parseGatewayToken(readVault());
    for (const name of keyNames) {
      const token = readSecret(name);
      if (token) return token;
    }
    throw Error('Gateway credential unavailable');
  }
  catch { throw new SandboxReplyError('gateway_policy'); }
}

/** Supported Headroom workflow tags protect factual structured-call user data.
 * This is not passthrough: normal context processing, caching and central model
 * selection remain active. A content-derived collision-free tag is cache stable.
 */
export function protectStructuredUserContent(content){
 if(typeof content!=='string')return content;
 const base='busola-facts-'+createHash('sha256').update(content,'utf8').digest('hex').slice(0,20);
 let tag=base,index=0;const lower=content.toLowerCase();
 while(lower.includes('<'+tag)||lower.includes('</'+tag))tag=base+'-'+(++index);
 return `<${tag}>\n${content}\n</${tag}>`;
}

/** Failures after which the next configured gateway is tried: the gateway could not
 * be reached, answered with an HTTP error, or its credential is missing. Integrity
 * failures (wrong shape, untrusted identity) are never retried elsewhere. */
const FALLBACK_CODES = new Set(['gateway_unavailable', 'gateway_policy']);

export async function requestSandboxLLM(
  messages,
  signal,
  { env = process.env, fetcher = fetch, authorize = authorizeGateway, authorizeFallback = undefined, maxTokens = 900, jsonSchema = /** @type {Record<string, unknown> | undefined} */ (undefined), reasoningEffort = /** @type {'low' | 'none' | undefined} */ (undefined) } = {},
) {
  if (env.DEMO_ENV !== 'sandbox') throw new SandboxReplyError('gateway_config');
  let gateways;
  try { gateways = resolveGateways(env); } catch { throw new SandboxReplyError('gateway_config'); }
  if (!gateways.length) throw new SandboxReplyError('gateway_config');
  if (signal?.aborted) throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
  if (jsonSchema !== undefined && (!jsonSchema || typeof jsonSchema !== 'object' || Array.isArray(jsonSchema))) throw new SandboxReplyError('gateway_config');
  if (reasoningEffort !== undefined && reasoningEffort !== 'low' && reasoningEffort !== 'none') throw new SandboxReplyError('gateway_config');

  for (let index = 0; index < gateways.length; index++) {
    const gateway = gateways[index];
    const auth = index === 0 ? authorize : (authorizeFallback ?? (() => authorizeGateway({ keyNames: gateway.keyNames })));
    try {
      return await requestGateway(gateway, messages, signal, { fetcher, authorize: auth, maxTokens, jsonSchema, reasoningEffort });
    } catch (error) {
      const retry = error instanceof SandboxReplyError && FALLBACK_CODES.has(error.code) && !signal?.aborted && index < gateways.length - 1;
      if (!retry) throw error;
      console.warn(JSON.stringify({ event: 'busola_gateway_fallback', from: gateway.providerName, code: error.code, appRequestId: sandboxRequestId() }));
    }
  }
  throw new SandboxReplyError('gateway_config');
}

function responseFormat(jsonMode, jsonSchema) {
  if (jsonSchema === undefined || jsonMode === 'none') return {};
  if (jsonMode === 'json_object') return { response_format: { type: 'json_object' } };
  return { response_format: { type: 'json_schema', json_schema: { name: 'busola_reply', schema: jsonSchema } } };
}

async function requestGateway(gateway, messages, signal, { fetcher, authorize, maxTokens, jsonSchema, reasoningEffort }) {
  const omniroute = gateway.profile === 'omniroute';
  const policyStart = performance.now();
  let token;
  try {
    token = authorize();
  } catch (error) {
    throw error instanceof SandboxReplyError ? error : new SandboxReplyError('gateway_policy');
  } finally {
    recordSandboxPhase('policyMs', policyStart);
  }

  const systemContent = messages.filter(m => m.role === 'system').map(m => m.content);
  const conversation = messages.filter(m => m.role !== 'system');
  const body = omniroute
    ? {
      model: gateway.model,
      stream: false,
      max_tokens: maxTokens,
      temperature: 0.3,
      ...responseFormat(gateway.jsonMode, jsonSchema),
      // Task effort is optional; central routing owns provider/model compatibility.
      ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
      // System content also records the exact central model/connection profile.
      // Headroom workflow tags protect factual bytes in structured calls.
      messages: [
        { role: 'system', content: [...systemContent, runtimeProfile(gateway.model)].join('\n\n') },
        ...conversation.map(m => jsonSchema !== undefined && m.role === 'user' ? { ...m, content: protectStructuredUserContent(m.content) } : m),
      ],
    }
    : {
      // Standard OpenAI-compatible request: no router-specific fields or tags.
      model: gateway.model,
      stream: false,
      max_tokens: maxTokens,
      temperature: 0.3,
      ...responseFormat(gateway.jsonMode, jsonSchema),
      messages: [...(systemContent.length ? [{ role: 'system', content: systemContent.join('\n\n') }] : []), ...conversation],
    };

  const headersStart = performance.now();
  const response = await fetcher(gateway.url, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })
    .catch(() => {
      throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
    })
    .finally(() => recordSandboxPhase('headersMs', headersStart));

  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new SandboxReplyError('gateway_unavailable', { kind: 'http', status: response.status });
  }
  // Defense in depth only: a response check cannot prevent an upstream charge.
  const provider = omniroute ? response.headers.get('x-omniroute-provider') || '' : gateway.providerName;
  // OmniRoute: identity is supplied by the authenticated central router.
  // Other gateways: identity is the configured provider label.
  if (!/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(provider)) {
    throw new SandboxReplyError('gateway_provider');
  }

  const bodyStart = performance.now();
  const result = await response
    .json()
    .catch(() => {
      if (signal?.aborted) throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
      throw new SandboxReplyError('gateway_json');
    })
    .finally(() => recordSandboxPhase('bodyMs', bodyStart));

  const validationStart = performance.now();
  const message = result?.choices?.[0]?.message;
  if (
    !Array.isArray(result?.choices) || result.choices.length !== 1 ||
    result.choices[0]?.finish_reason !== 'stop' ||
    message?.role !== 'assistant' || typeof message.content !== 'string' ||
    (message.tool_calls !== undefined && message.tool_calls !== null && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0)) ||
    (message.function_call !== undefined && message.function_call !== null)
  ) {
    throw new SandboxReplyError('gateway_shape');
  }
  // Reasoning metadata is never spoken, logged, persisted or fed back.
  const content = message.content.trim();
  if (!content) throw new SandboxReplyError('gateway_shape');

  const validModelIdentity = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._:/@-]{0,199}$/i.test(value) ? value : undefined;
  let model, upstreamId, canonicalProvider;
  if (omniroute) {
    upstreamId = response.headers.get('x-omniroute-request-id');
    const headerModel = response.headers.get('x-omniroute-model');
    const providerAlias = { 'ollama-local': 'ollama', gh: 'github', cc: 'claude', cx: 'codex' };
    canonicalProvider = providerAlias[provider] || provider;
    const providerPrefixes = new Set([provider, canonicalProvider, ...Object.keys(providerAlias).filter(alias => providerAlias[alias] === canonicalProvider)]);
    const headerIdentity = headerModel == null ? undefined : validModelIdentity(headerModel);
    const bodyIdentity = result.model === undefined ? undefined : validModelIdentity(result.model);
    if ((headerModel !== null && !headerIdentity) || (result.model !== undefined && !bodyIdentity) ||
        (!headerIdentity && !bodyIdentity)) throw new SandboxReplyError('gateway_model');
    model = headerIdentity || bodyIdentity;
    if (headerIdentity && bodyIdentity && headerIdentity !== bodyIdentity) {
      const withoutTransportPrefix = value => {
        const slash = value.indexOf('/');
        return slash > 0 && providerPrefixes.has(value.slice(0, slash)) ? value.slice(slash + 1) || undefined : undefined;
      };
      const headerSuffix = withoutTransportPrefix(headerIdentity);
      const bodySuffix = withoutTransportPrefix(bodyIdentity);
      // Preserve native namespaces (for example nvidia/nemotron). Only reconcile
      // an extra known transport prefix when the two supplied identities differ.
      if (headerSuffix === bodyIdentity) model = bodyIdentity;
      else if (bodySuffix === headerIdentity) model = headerIdentity;
      else if (headerSuffix && bodySuffix && headerSuffix === bodySuffix) model = headerSuffix;
      else throw new SandboxReplyError('gateway_model');
    }
  } else {
    canonicalProvider = provider;
    // A provider that names the answering model must name it validly; otherwise the configured model stands.
    if (result.model !== undefined && result.model !== null && !validModelIdentity(result.model)) throw new SandboxReplyError('gateway_model');
    model = validModelIdentity(result.model) || gateway.model;
    upstreamId = typeof result.id === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(result.id) ? result.id : null;
  }
  recordSandboxPhase('gatewayValidationMs', validationStart);
  console.info(
    JSON.stringify({
      event: 'busola_gateway_reply',
      gateway: gateway.which,
      route: gateway.model,
      provider: canonicalProvider,
      model: typeof model === 'string' && /^[a-z0-9._:/@-]{1,100}$/i.test(model) ? model : undefined,
      requestId: upstreamId && (omniroute ? /^[0-9a-f-]{36}$/i.test(upstreamId) : true) ? upstreamId : undefined,
      appRequestId: sandboxRequestId(),
    }),
  );
  return { content, provider: canonicalProvider, model, route: gateway.model, requestId: upstreamId || undefined, gateway: gateway.which };
}

/** Accept the two observed serialization styles, never extract JSON from prose. */
export function parseSandboxReply(content) {
  try {
    const text = content.trim();
    const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(text);
    const reply = JSON.parse(fence ? fence[1] : text);
    if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw Error();
    return reply;
  } catch {
    throw new SandboxReplyError('reply_json');
  }
}
