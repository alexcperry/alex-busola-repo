/** Optional diagnostic smoke test through Headroom and OmniRoute.
 * This probe neither selects a provider/model nor qualifies a build for runtime
 * admission. It records the central selector's actual response identity and
 * never edits a config file or invalidates an existing Busola build.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SANDBOX_GATEWAY,
  SANDBOX_ROUTE,
  readPolicySnapshot,
  parseGatewayToken,
  requestSandboxLLM,
} from '../src/lib/busola-omniroute.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vault = '/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';

let snapshot;
try { snapshot = readPolicySnapshot(); }
catch { snapshot = { build: 'unavailable', combo: {} }; }
// Diagnostics only: do not duplicate the central selection policy or gate builds.
console.log(`diagnostic build: ${snapshot.build}  route: ${SANDBOX_ROUTE}`);

// The same credential and authenticated response contract as the app.
const authorize = () => parseGatewayToken(readFileSync(vault, 'utf8'));

const env = {
  DEMO_ENV: 'sandbox',
  LOCAL_LLM_URL: SANDBOX_GATEWAY,
  LOCAL_LLM_MODEL: SANDBOX_ROUTE,
};

const started = Date.now();
let content;
try {
  content = await requestSandboxLLM(
    [
      { role: 'system', content: 'Reply with exactly the word READY and nothing else.' },
      { role: 'user', content: `Gateway qualification probe for the Busola sandbox. Unique invocation ${randomUUID()}.` },
    ],
    AbortSignal.timeout(60000),
    { env, authorize, maxTokens: 128, reasoningEffort: 'none' },
  );
} catch (error) {
  console.error(`FAIL: ${error.code || error.message}`);
  process.exit(1);
}
const elapsedMs = Date.now() - started;
const text = typeof content === 'object' ? content.content : content;
const ok = text.trim() === 'READY';
console.log(`reply: ${JSON.stringify(text.trim()).slice(0, 80)}  provider: ${content.provider ?? '-'}  elapsedMs: ${elapsedMs}  match: ${ok}`);

if (!ok) {
  console.error('FAIL: gateway answered but not with the expected probe token. Probe did not pass.');
  process.exit(1);
}

const evidenceDir = path.join(root, 'evidence');
mkdirSync(evidenceDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const evidencePath = path.join(evidenceDir, `gateway-qualification-${stamp}.json`);
const evidence = {
  qualifiedAt: new Date().toISOString(),
  build: snapshot.build,
  route: SANDBOX_ROUTE,
  comboId: snapshot.combo?.id,
  comboVersion: snapshot.combo?.version,
  selectionPolicy: snapshot.combo?.config?.selectionPolicy,
  zeroAdditionalCostProviders: snapshot.combo?.config?.zeroAdditionalCostProviders,
  globalFallback: snapshot.globalFallback,
  routingOverrides: snapshot.routingOverrides,
  modelFreeAutomaticSelection: Array.isArray(snapshot.combo?.models) && snapshot.combo.models.length === 0,
  actualProvider: content.provider,
  actualModel: content.model,
  upstreamRequestId: content.requestId,
  probeElapsedMs: elapsedMs,
  probeMaxTokens: 128,
  probeReplyMatched: ok,
  note: 'Observed through Headroom and automatic central routing; diagnostic evidence, not a runtime build allowlist. No credential value is recorded here.',
};
writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);

console.log('Probe passed. Runtime compatibility follows the authenticated protocol, not a build allowlist.');
console.log(`evidence: ${path.relative(root, evidencePath)}`);
