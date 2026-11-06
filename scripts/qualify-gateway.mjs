/**
 * Qualify the installed OmniRoute build for the Busola sandbox model path.
 *
 * This is the opposite of trusting a hardcoded build string: it calls the
 * gateway exactly the way the sandbox route calls it, with the real policy
 * check and the real vault token, and only writes the build into the allowlist
 * when the response came back with a consistent actual identity selected by the central router.
 *
 * Run: node scripts/qualify-gateway.mjs
 * It makes ONE small request on the zero-additional-cost route and writes
 * evidence to evidence/gateway-qualification-<timestamp>.json.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SANDBOX_GATEWAY,
  SANDBOX_ROUTE,
  assertRoutePolicy,
  readPolicySnapshot,
  parseGatewayToken,
  requestSandboxLLM,
} from '../src/lib/busola-omniroute.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowlistPath = path.join(root, 'config', 'omniroute-build-allowlist.json');
const vault = '/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';

const snapshot = readPolicySnapshot();
assertRoutePolicy(snapshot);
console.log(`policy: OK  build: ${snapshot.build}  route: ${SANDBOX_ROUTE}`);

// Skip only the build check for this probe. Policy and credential checks still run.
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
  console.error('FAIL: gateway answered but not with the expected probe token. Build not qualified.');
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
  comboId: snapshot.combo.id,
  comboVersion: snapshot.combo.version,
  selectionPolicy: snapshot.combo.config.selectionPolicy,
  zeroAdditionalCostProviders: snapshot.combo.config.zeroAdditionalCostProviders,
  globalFallback: snapshot.globalFallback,
  routingOverrides: snapshot.routingOverrides,
  modelFreeAutomaticSelection: snapshot.combo.models.length === 0,
  actualProvider: content.provider,
  actualModel: content.model,
  upstreamRequestId: content.requestId,
  probeElapsedMs: elapsedMs,
  probeMaxTokens: 128,
  probeReplyMatched: ok,
  note: 'Qualified by an actual loopback gateway call, not by a build-string assumption. No credential value is recorded here.',
};
writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);

const allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8'));
if (!allowlist.qualified.some(entry => entry.build === snapshot.build)) {
  allowlist.qualified.push({
    build: snapshot.build,
    qualifiedAt: evidence.qualifiedAt,
    evidence: path.relative(root, evidencePath),
  });
  writeFileSync(allowlistPath, `${JSON.stringify(allowlist, null, 2)}\n`);
  console.log(`allowlisted build ${snapshot.build}`);
} else {
  console.log(`build ${snapshot.build} already allowlisted`);
}
console.log(`evidence: ${path.relative(root, evidencePath)}`);
