import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { parseConfig } from './sandbox-config.mjs';
import { assertSandboxBuild, beginSandboxBuild, finishSandboxBuild, invalidateSandboxBuild } from './sandbox-build-contract.mjs';
import { acquireSandboxLifecycle, assertMutableBuildOutput, superviseSandboxChild } from './sandbox-lifecycle.mjs';

/**
 * Busola sandbox launcher. Same isolation contract as the Pressed harness:
 * an ates/* branch, no production-style env files, a bound loopback port and
 * a minimal child environment with no inherited vault, provider, supplier or
 * database keys.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2];
if (!['build', 'start', 'dev'].includes(mode)) throw Error('Use: node scripts/sandbox.mjs build|start|dev');

const branch = execFileSync('git', ['-C', root, 'branch', '--show-current'], { encoding: 'utf8' }).trim();
if (!branch.startsWith('ates/')) throw Error('Refusing sandbox operation outside an ates/* branch.');

for (const file of ['.env', '.env.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local']) {
  if (fs.existsSync(path.join(root, file))) {
    throw Error(`Remove production-style ${file} from this sandbox before running. Do not use a live env file.`);
  }
}

const readConfig = () => parseConfig(fs.readFileSync(path.join(root, '.env.sandbox'), 'utf8'));
const config = readConfig();
const lifecycle = acquireSandboxLifecycle(root, mode);
let buildSnapshot;
try {
  if (mode === 'start') assertSandboxBuild(root, config);
  else assertMutableBuildOutput(root);
  buildSnapshot = mode === 'build' ? beginSandboxBuild(root, config) : null;
  if (mode === 'dev') invalidateSandboxBuild(root);
} catch (error) {
  lifecycle.release();
  throw error;
}
// No inherited vault, provider, supplier, database or public keys are forwarded.
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  BUSOLA_SANDBOX_ROOT: root,
  NEXT_TELEMETRY_DISABLED: '1',
  NODE_ENV: mode === 'dev' ? 'development' : 'production',
  ...config,
};

const args = [path.join(root, 'node_modules/next/dist/bin/next'), mode];
if (mode !== 'build') args.push('-H', '127.0.0.1', '-p', config.SANDBOX_PORT);

let child;
try { child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' }); }
catch (error) { lifecycle.release(); throw error; }
superviseSandboxChild(child, lifecycle, {
  processTarget: process,
  report: message => console.error(message),
  onSuccess() {
    if (mode === 'build') finishSandboxBuild(root, readConfig(), buildSnapshot);
  },
});
