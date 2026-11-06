import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandboxRequestId, recordSandboxPhase } from './sandbox-request-context.mjs';

/**
 * Experimental centralized-routing client. Endpoint, gateway authentication,
 * build qualification, strict cost posture and response shape remain guarded.
 * The Busola-only central combo confines requests to the existing native-local
 * model/account. Router-side cost admission is checked again at final dispatch.
 */

const vault = '/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
const database = '/Users/atescivitci/.omniroute/storage.sqlite';
const buildFile = '/opt/homebrew/lib/node_modules/omniroute/dist/BUILD_SHA';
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

export const SANDBOX_GATEWAY = 'http://127.0.0.1:8791/v1/messages';
export const SANDBOX_ROUTE = 'busola-ai-local-zero-cost';
export const COMBO_ID = '036cbaa6-7746-4fc8-853c-8fcbf392aa53';
export const SANDBOX_LOCAL_MODEL = 'ollama-local/qwen3.6:35b-a3b';
export const SANDBOX_LOCAL_CONNECTION = '301afa30-5581-409e-b297-09601d8868c2';

const failureCodes = new Set([
  'gateway_config',
  'gateway_policy',
  'gateway_build',
  'gateway_unavailable',
  'gateway_provider',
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

/**
 * Read-only drift guard, not a billing estimator. The confined native-local
 * centrally admitted account and router-owned fail-closed policy are the cost
 * boundary, so every field below is a cost-relevant invariant.
 */
export function assertRoutePolicy(snapshot) {
  const c = snapshot?.combo;
  const target = c?.models?.[0];
  const local = snapshot?.localConnection;
  if (
    c?.id !== COMBO_ID ||
    c.autoConfig !== undefined ||
    c.config?.auto !== undefined ||
    c?.name !== SANDBOX_ROUTE ||
    c?.strategy !== 'auto' ||
    !Array.isArray(c.models) ||
    c.models.length !== 1 ||
    target?.kind !== 'model' ||
    target?.model !== SANDBOX_LOCAL_MODEL ||
    target?.providerId !== 'ollama-local' ||
    target?.connectionId !== SANDBOX_LOCAL_CONNECTION ||
    !Array.isArray(c.allowedProviders) ||
    c.allowedProviders.length !== 1 ||
    c.allowedProviders[0] !== 'ollama-local' ||
    c.context_length !== 131072 ||
    c.config?.selectionPolicy !== 'fit-first-free' ||
    c.config?.localFallbackPolicy !== 'last' ||
    !Array.isArray(c.config?.zeroAdditionalCostProviders) ||
    c.config.zeroAdditionalCostProviders.length !== 1 ||
    c.config.zeroAdditionalCostProviders[0] !== 'ollama-local' ||
    c.config?.hostedTrialUsage !== undefined ||
    c.config?.finalLocalFallbackModel !== undefined ||
    c.config?.compatFilterFailOpen !== false ||
    c.config?.explorationRate !== 0 ||
    c.config?.budgetFallback !== 'strict' ||
    c.config?.maxRetries !== 0 ||
    c.config?.maxSetRetries !== 0 ||
    c.config?.hedging !== false ||
    local?.id !== SANDBOX_LOCAL_CONNECTION ||
    local?.provider !== 'ollama-local' ||
    local?.is_active !== 1 ||
    local?.base_url !== 'http://127.0.0.1:11434/v1' ||
    ![null, 'openai'].includes(local?.target_format) ||
    snapshot.globalFallback ||
    snapshot.routingOverrides !== 0
  ) {
    throw new SandboxReplyError('gateway_policy');
  }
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
 'localConnection',json((SELECT json_object('id',id,'provider',provider,'is_active',is_active,
  'base_url',json_extract(provider_specific_data,'$.baseUrl'),
  'target_format',json_extract(provider_specific_data,'$.targetFormat'))
  FROM provider_connections WHERE id='${SANDBOX_LOCAL_CONNECTION}')),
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

export function authorizeGateway() {
  let snapshot;
  try {
    snapshot = readPolicySnapshot();
  } catch {
    throw new SandboxReplyError('gateway_policy');
  }
  assertRoutePolicy(snapshot);
  assertBuildQualified(snapshot.build, readBuildAllowlist());
  try {
    return parseGatewayToken(readFileSync(vault, 'utf8'));
  } catch {
    throw new SandboxReplyError('gateway_policy');
  }
}

export async function requestSandboxLLM(
  messages,
  signal,
  { env = process.env, fetcher = fetch, authorize = authorizeGateway, maxTokens = 900 } = {},
) {
  if (env.DEMO_ENV !== 'sandbox' || env.LOCAL_LLM_URL !== SANDBOX_GATEWAY || env.LOCAL_LLM_MODEL !== SANDBOX_ROUTE) {
    throw new SandboxReplyError('gateway_config');
  }
  if (signal?.aborted) throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));

  const policyStart = performance.now();
  let token;
  try {
    token = authorize();
  } catch (error) {
    throw error instanceof SandboxReplyError ? error : new SandboxReplyError('gateway_policy');
  } finally {
    recordSandboxPhase('policyMs', policyStart);
  }

  const headersStart = performance.now();
  const response = await fetcher(SANDBOX_GATEWAY, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': token,
      'anthropic-version': '2023-06-01',
      'x-headroom-base-url': 'http://127.0.0.1:20128',
    },
    body: JSON.stringify({
      model: SANDBOX_ROUTE,
      stream: false,
      max_tokens: maxTokens,
      temperature: 0.3,
      // Existing Claude→OpenAI translation maps this to Ollama's supported
      // reasoning_effort:none, reserving the bounded output for the reply.
      output_config: { effort: 'none' },
      system: messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
      messages: messages.filter(m => m.role !== 'system'),
    }),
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
  const provider = response.headers.get('x-omniroute-provider');
  if (provider !== 'ollama-local') {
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
  if (
    result?.stop_reason !== 'end_turn' ||
    !Array.isArray(result.content) ||
    !result.content.length ||
    result.content.some(
      block =>
        !block ||
        !['text', 'thinking', 'redacted_thinking'].includes(block.type) ||
        (block.type === 'text' && typeof block.text !== 'string'),
    )
  ) {
    throw new SandboxReplyError('gateway_shape');
  }
  // Reasoning metadata is ignored completely: never spoken, logged, persisted
  // or fed back. Tool and unknown blocks remain rejected.
  const content = result.content.filter(block => block.type === 'text').map(block => block.text).join(' ').trim();
  if (!content) throw new SandboxReplyError('gateway_shape');

  const upstreamId = response.headers.get('x-omniroute-request-id');
  const model = response.headers.get('x-omniroute-model') || result.model;
  // Canonical short names for log/observability; provider is returned to caller.
  const canonicalProvider = provider;
  recordSandboxPhase('gatewayValidationMs', validationStart);
  console.info(
    JSON.stringify({
      event: 'busola_gateway_reply',
      route: SANDBOX_ROUTE,
      provider: canonicalProvider,
      model: typeof model === 'string' && /^[a-z0-9._:/-]{1,100}$/i.test(model) ? model : undefined,
      requestId: upstreamId && /^[0-9a-f-]{36}$/i.test(upstreamId) ? upstreamId : undefined,
      appRequestId: sandboxRequestId(),
    }),
  );
  return { content, provider: canonicalProvider };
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
