/** Container entry point (see Dockerfile). Checks the configuration, prints what is
 * set (never secret values), then starts the production server for the Caddy proxy.
 * Exits with a clear message instead of starting a half-configured app. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configReport } from '../src/lib/runtime-config.mjs';
import { resolveGateways } from '../src/lib/llm-gateway.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const fail = message => { console.error(`[busola] configuration error: ${message}`); process.exit(78); };

if (env.DEMO_ENV !== 'sandbox') fail('DEMO_ENV must be sandbox (set by the image).');
if (env.SANDBOX_PORT !== '3221') fail('SANDBOX_PORT must stay 3221; the proxy addresses the app there.');
let gateways;
try { gateways = resolveGateways(env); } catch (error) { fail(error.message); }
if (!gateways.length) fail('No AI gateway. Set BUSOLA_LLM_URL and BUSOLA_LLM_MODEL in deploy/busola.env.');

const report = configReport(env);
for (const gateway of gateways) {
  const key = gateway.keyNames.find(name => report.secrets[name]?.source !== 'missing');
  console.log(`[busola] AI gateway (${gateway.which}): ${gateway.url} model=${gateway.model} profile=${gateway.profile} key=${key ?? 'MISSING'}`);
  if (!key) console.warn(`[busola] warning: no API key for the ${gateway.which} AI gateway (${gateway.keyNames.join(' or ')}); chat cannot answer until a key is added (trips are kept).`);
}
const aiKeys = new Set(['BUSOLA_LLM_API_KEY', 'BUSOLA_LLM_FALLBACK_API_KEY', 'OMNIROUTE_KEY_BUSOLA', 'OMNIROUTE_ENDPOINT_TOKEN']);
const missing = Object.entries(report.secrets).filter(([name, s]) => s.source === 'missing' && !aiKeys.has(name)).map(([name]) => name);
console.log(`[busola] optional services without keys (features off): ${missing.join(', ') || 'none'}`);
console.log(`[busola] state database: ${env.BUSOLA_STATE_DB_PATH || '(default)'}`);

const child = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-H', '0.0.0.0', '-p', env.SANDBOX_PORT], { cwd: root, stdio: 'inherit', env });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
