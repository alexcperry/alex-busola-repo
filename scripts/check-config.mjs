/** Print which secrets and services are configured. Never prints secret values.
 * Reads .env.sandbox (if present) the same way the sandbox launcher does, so
 * BUSOLA_SECRETS_FILE and service URLs set there are taken into account.
 * Usage: npm run config:check */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig } from './sandbox-config.mjs';
import { configReport } from '../src/lib/runtime-config.mjs';
import { resolveGateways } from '../src/lib/llm-gateway.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandboxFile = path.join(root, '.env.sandbox');
let sandbox = {};
if (fs.existsSync(sandboxFile)) {
  try { sandbox = parseConfig(fs.readFileSync(sandboxFile, 'utf8')); }
  catch (error) { console.error(`.env.sandbox: ${error.message}`); process.exitCode = 1; }
}
const env = { ...process.env, ...sandbox };
const report = configReport(env);

console.log(`Secrets file: ${report.secretsFile ?? '(none configured: set BUSOLA_SECRETS_FILE)'}`);
console.log('\nSecrets');
for (const [name, { source, purpose }] of Object.entries(report.secrets)) {
  console.log(`  ${source === 'missing' ? 'MISSING ' : 'ok      '} ${name.padEnd(26)} ${source === 'missing' ? '' : `(${source}) `}${purpose}`);
}
console.log('\nAI gateway');
try {
  const gateways = resolveGateways(env);
  if (!gateways.length) { console.log('  MISSING  set BUSOLA_LLM_URL and BUSOLA_LLM_MODEL'); process.exitCode = 1; }
  for (const g of gateways) {
    const key = g.keyNames.find(name => report.secrets[name]?.source !== 'missing');
    console.log(`  ${g.which.padEnd(8)} ${g.url}`);
    console.log(`           model ${g.model} | profile ${g.profile} | JSON ${g.jsonMode} | key ${key ? `${key} (${report.secrets[key].source})` : `MISSING (${g.keyNames.join(' or ')})`}`);
  }
} catch (error) { console.log(`  INVALID  ${error.message}`); process.exitCode = 1; }
console.log('\nServices');
for (const [name, { url, source, env }] of Object.entries(report.services)) {
  console.log(`  ${name.padEnd(6)} ${url.padEnd(28)} ${source === 'default' ? `default; override with ${env}` : `from ${env}`}`);
}
console.log(`\nMemory namespace: ${report.brainNamespace}`);
