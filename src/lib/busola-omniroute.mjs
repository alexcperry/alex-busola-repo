import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandboxRequestId, recordSandboxPhase } from './sandbox-request-context.mjs';

/**
 * Busola sandbox gateway client. Ported from the Pressed sandbox with two
 * deliberate corrections, both recorded in SANDBOX.md:
 *
 *  1. The OmniRoute build SHA is no longer a hardcoded equality. Pressed pins
 *     'a6b7ee888' while the installed gateway is now a different build, so that
 *     pin fails closed on every OmniRoute update and takes the model path with
 *     it. The cost boundary is the combo policy and the subscription-backed
 *     credential pool, not the build string. The build is therefore checked
 *     against an explicit allowlist of builds that were qualified by an actual
 *     probe, and an unknown build still fails closed.
 *
 *  2. The database is opened through a file: URI with immutable=1. Opening the
 *     plain path with -readonly fails with 'unable to open database file' on
 *     this machine while the gateway is running and holding the WAL.
 *
 * Everything else is unchanged on purpose: strict combo policy, oauth-only
 * subscription providers, provider-header verification, no retries, no
 * fallback, and reasoning metadata discarded rather than surfaced.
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
export const SANDBOX_ROUTE = 'ac-pressed-zero-token-cost';
export const COMBO_ID = '11899b05-1179-4cc5-b214-920fff38a5ae';

const providers = ['claude', 'codex', 'github'];
const sameProviders = value =>
  Array.isArray(value) && value.length === 3 && [...value].sort().join(',') === providers.join(',');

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
      .filter(entry => entry && typeof entry.build === 'string' && /^[0-9a-f]{6,40}$/i.test(entry.build))
      .map(entry => entry.build);
  } catch {
    return [];
  }
}

export function assertBuildQualified(build, allowlist) {
  if (typeof build !== 'string' || !/^[0-9a-f]{6,40}$/i.test(build) || !allowlist.includes(build)) {
    throw new SandboxReplyError('gateway_build');
  }
}

/**
 * Read-only drift guard, not a billing estimator. The approved subscription
 * credential pool and the router-owned fail-closed policy are the cost
 * boundary, so every field below is a cost-relevant invariant.
 */
export function assertRoutePolicy(snapshot) {
  const c = snapshot?.combo;
  if (
    c?.id !== COMBO_ID ||
    c?.name !== SANDBOX_ROUTE ||
    c?.strategy !== 'auto' ||
    !Array.isArray(c.models) ||
    c.models.length ||
    !sameProviders(c.allowedProviders) ||
    c.config?.selectionPolicy !== 'fit-first-free' ||
    !sameProviders(c.config?.zeroAdditionalCostProviders) ||
    c.config?.explorationRate !== 0 ||
    c.config?.budgetFallback !== 'strict' ||
    snapshot.globalFallback ||
    snapshot.routingOverrides !== 0 ||
    !Array.isArray(snapshot.connections) ||
    !snapshot.connections.length ||
    snapshot.connections.some(x => !providers.includes(x.provider) || x.auth_type !== 'oauth')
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
 'globalFallback',coalesce((SELECT value FROM key_value WHERE namespace='settings' AND key='globalFallbackModel'),''),
 'routingOverrides',(SELECT count(*) FROM reasoning_routing_rules)+(SELECT count(*) FROM middleware_hooks)+
  (SELECT count(*) FROM key_value WHERE namespace='settings' AND key='taskRouting' AND json_extract(value,'$.enabled')=1),
 'connections',json((SELECT json_group_array(json_object('provider',provider,'auth_type',auth_type)) FROM provider_connections WHERE is_active=1 AND provider IN ('claude','codex','github')))
);`;

export function readPolicySnapshot() {
  const raw = execFileSync('/usr/bin/sqlite3', [`file:${database}?immutable=1`, POLICY_SQL], {
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 64000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const snapshot = JSON.parse(raw);
  // BUILD_SHA may contain a '+union-…' suffix from a custom build; only the
  // hex prefix is the build identity the allowlist stores.
  snapshot.build = readFileSync(buildFile, 'utf8').trim().split('+')[0];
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
  if (!['claude', 'cc', 'codex', 'cx', 'github', 'gh'].includes(provider || '')) {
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
  const canonicalProvider =
    provider === 'cc' ? 'claude' :
    provider === 'cx' ? 'codex' :
    provider === 'gh' ? 'github' :
    provider || 'unknown';
  recordSandboxPhase('gatewayValidationMs', validationStart);
  console.info(
    JSON.stringify({
      event: 'busola_gateway_reply',
      route: SANDBOX_ROUTE,
      provider: canonicalProvider,
      model: typeof model === 'string' && /^[a-z0-9._/-]{1,100}$/i.test(model) ? model : undefined,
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
