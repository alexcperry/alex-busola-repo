import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  RECEIPT_FILE, assertSandboxBuild, beginSandboxBuild, finishSandboxBuild, invalidateSandboxBuild,
} from './sandbox-build-contract.mjs';
import { acquireSandboxLifecycle, assertMutableBuildOutput, superviseSandboxChild } from './sandbox-lifecycle.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'busola-build-contract-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, text) => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), text);
  };
  for (const [relative, text] of Object.entries({
    'src/app/page.tsx': 'export default function Page() { return "Busola"; }',
    'public/avatar.svg': '<svg/>',
    'config/omniroute-build-allowlist.json': '{"builds":[]}',
    'package.json': '{"name":"offline-fixture"}',
    'package-lock.json': '{"lockfileVersion":3}',
    'next.config.mjs': 'export default {};',
    'tsconfig.json': '{}',
    'scripts/sandbox.mjs': '// launcher fixture',
    'scripts/sandbox-config.mjs': '// parser fixture',
    'scripts/sandbox-build-contract.mjs': '// contract fixture',
    'scripts/sandbox-lifecycle.mjs': '// lifecycle fixture',
  })) write(relative, text);
  const config = { NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW: '1', NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE: '1', SANDBOX_PORT: '3222' };
  const complete = () => {
    const before = beginSandboxBuild(root, config);
    write('.next/BUILD_ID', 'fixture_build-1');
    return finishSandboxBuild(root, config, before);
  };
  return { root, config, write, complete };
}

test('successful build records an atomic receipt and admits its matching production build', t => {
  const f = fixture(t), receipt = f.complete();
  assert.deepEqual(assertSandboxBuild(f.root, f.config), receipt);
  assert.equal(receipt.buildId, 'fixture_build-1');
  assert.deepEqual(fs.readdirSync(path.join(f.root, '.next')).sort(), ['BUILD_ID', 'busola-build-receipt.json']);
});

test('missing or unreadable receipt refuses start with an explicit rebuild action', t => {
  const f = fixture(t);
  f.write('.next/BUILD_ID', 'existing_build');
  assert.throws(() => assertSandboxBuild(f.root, f.config), /receipt is missing.*npm run sandbox:build/);
  f.write(RECEIPT_FILE, '{broken');
  assert.throws(() => assertSandboxBuild(f.root, f.config), /receipt is missing or unreadable/);
});

test('unsupported receipt format refuses start', t => {
  const f = fixture(t), receipt = f.complete();
  f.write(RECEIPT_FILE, JSON.stringify({ ...receipt, version: 2 }));
  assert.throws(() => assertSandboxBuild(f.root, f.config), /receipt format is unsupported/);
});

for (const changed of [
  'src/app/page.tsx', 'public/avatar.svg', 'config/omniroute-build-allowlist.json',
  'package.json', 'package-lock.json', 'next.config.mjs', 'tsconfig.json',
  'scripts/sandbox.mjs', 'scripts/sandbox-config.mjs', 'scripts/sandbox-build-contract.mjs',
]) test(`changed ${changed} refuses a stale production build`, t => {
  const f = fixture(t); f.complete(); f.write(changed, 'changed after build');
  assert.throws(() => assertSandboxBuild(f.root, f.config), /source files differ.*npm run sandbox:build/);
});

test('source additions and deletions also invalidate the build', t => {
  const f = fixture(t); f.complete();
  f.write('src/lib/new-feature.ts', 'export const feature = true;');
  assert.throws(() => assertSandboxBuild(f.root, f.config), /source files differ/);
  fs.unlinkSync(path.join(f.root, 'src/lib/new-feature.ts'));
  fs.unlinkSync(path.join(f.root, 'public/avatar.svg'));
  assert.throws(() => assertSandboxBuild(f.root, f.config), /source files differ/);
});

for (const key of ['NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW', 'NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE']) {
  test(`changing ${key} requires recompilation`, t => {
    const f = fixture(t); f.complete();
    assert.throws(() => assertSandboxBuild(f.root, { ...f.config, [key]: '0' }), /public flags differ/);
  });
}

test('a different or missing BUILD_ID refuses start', t => {
  const f = fixture(t); f.complete(); f.write('.next/BUILD_ID', 'some_other_build');
  assert.throws(() => assertSandboxBuild(f.root, f.config), /build ID does not match/);
  fs.unlinkSync(path.join(f.root, '.next/BUILD_ID'));
  assert.throws(() => assertSandboxBuild(f.root, f.config), /BUILD_ID is missing/);
});

test('port-only staging to production changes keep the build valid', t => {
  const f = fixture(t); f.complete();
  assert.doesNotThrow(() => assertSandboxBuild(f.root, { ...f.config, SANDBOX_PORT: '3221' }));
});

test('omitted public voice retains the compiled off default', t => {
  const f = fixture(t); delete f.config.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE;
  const receipt = f.complete();
  assert.equal(receipt.publicFlags.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE, '0');
  assert.doesNotThrow(() => assertSandboxBuild(f.root, { ...f.config, NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE: '0' }));
  assert.throws(() => assertSandboxBuild(f.root, { ...f.config, NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE: '1' }), /public flags differ/);
});

test('excluded tests, evidence, installed dependencies and generated output do not change source identity', t => {
  const f = fixture(t); f.complete();
  for (const relative of ['scripts/test-sandbox-build-contract.mjs', 'src/__tests__/page.test.tsx', 'src/lib/utils.test.ts',
    'evidence/check.json', 'node_modules/fixture/index.js', '.next/cache/generated.json']) f.write(relative, 'ignored fixture');
  assert.doesNotThrow(() => assertSandboxBuild(f.root, f.config));
});

test('source changes during a build prevent receipt creation', t => {
  const f = fixture(t), before = beginSandboxBuild(f.root, f.config);
  f.write('.next/BUILD_ID', 'new_build'); f.write('src/app/page.tsx', 'changed mid-build');
  assert.throws(() => finishSandboxBuild(f.root, f.config, before), /source files changed during the build/);
  assert.equal(fs.existsSync(path.join(f.root, RECEIPT_FILE)), false);
});

test('public flags changed during a build prevent receipt creation', t => {
  const f = fixture(t), before = beginSandboxBuild(f.root, f.config);
  f.write('.next/BUILD_ID', 'new_build');
  assert.throws(() => finishSandboxBuild(f.root, { ...f.config, NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE: '0' }, before), /public flags changed during the build/);
  assert.equal(fs.existsSync(path.join(f.root, RECEIPT_FILE)), false);
});

test('a failed build and dev output cannot reuse an earlier valid receipt', t => {
  const f = fixture(t); f.complete(); beginSandboxBuild(f.root, f.config);
  assert.throws(() => assertSandboxBuild(f.root, f.config), /receipt is missing/);
  f.complete(); invalidateSandboxBuild(f.root);
  assert.throws(() => assertSandboxBuild(f.root, f.config), /receipt is missing/);
});

test('receipt contains only nonsecret public flags and build fingerprints', t => {
  const f = fixture(t);
  f.config.LOCAL_LLM_URL = 'http://fixture.invalid'; f.config.CAMMY_SECRET_VAULT_PATH = '/not-read/fixture';
  const receipt = f.complete();
  assert.deepEqual(Object.keys(receipt).sort(), ['buildId', 'publicFlags', 'sourceFingerprint', 'version']);
  assert.doesNotMatch(fs.readFileSync(path.join(f.root, RECEIPT_FILE), 'utf8'), /not-read|LOCAL_LLM|CAMMY_SECRET/);
});

test('source symlinks, including dangling links, are rejected without following them', t => {
  const f = fixture(t);
  fs.symlinkSync('/nonexistent/busola-fixture', path.join(f.root, 'src/link.ts'));
  assert.throws(() => beginSandboxBuild(f.root, f.config), /source symlink is unsupported/);
});

test('test-named public assets remain part of production input', t => {
  const f = fixture(t); f.complete(); f.write('public/test-image.svg', '<svg/>');
  assert.throws(() => assertSandboxBuild(f.root, f.config), /source files differ/);
});

// Execute the real launcher control flow in a VM with spawn/git stubbed. This
// never launches Next, a child process, media, a network call or a real build.
function launcher(f, mode, overrides = {}) {
  f.write('.env.sandbox', JSON.stringify(f.config));
  const source = fs.readFileSync(new URL('./sandbox.mjs', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path.join(f.root, 'scripts/sandbox.mjs')).href));
  const events = {}, signals = {}, observed = { spawned: [], exits: [], errors: [], killed: [] };
  const child = { pid: 424242, on(name, fn) { events[name] = fn; }, kill(signal) { observed.killed.push(signal); } };
  const context = {
    fs, path, fileURLToPath, Error, parseConfig: JSON.parse,
    assertSandboxBuild, beginSandboxBuild, finishSandboxBuild, invalidateSandboxBuild,
    acquireSandboxLifecycle, assertMutableBuildOutput, superviseSandboxChild,
    execFileSync: () => 'ates/offline-fixture',
    spawn: (...args) => { observed.spawned.push(args); return child; },
    console: { error: text => observed.errors.push(String(text)) },
    process: { argv: ['fixture-node', 'sandbox.mjs', mode], execPath: '/fixture/node',
      env: { PATH: '/fixture/bin', HOME: '/fixture/home', TMPDIR: '/fixture/tmp', UNRELATED_PRIVATE_VALUE: 'do-not-forward' },
      on: (name, fn) => { signals[name] = fn; }, removeListener: name => { delete signals[name]; }, exit: code => { observed.exits.push(code); } },
    ...overrides,
  };
  return { run: () => vm.runInNewContext(source, context), events, signals, observed };
}

test('launcher rejects missing receipt before it could spawn Next', t => {
  const f = fixture(t), run = launcher(f, 'start');
  assert.throws(run.run, /receipt is missing/);
  assert.equal(run.observed.spawned.length, 0);
});

test('launcher admits valid start while preserving environment isolation and signal forwarding', t => {
  const f = fixture(t); f.complete(); const run = launcher(f, 'start'); run.run();
  assert.equal(run.observed.spawned.length, 1);
  const [, args, options] = run.observed.spawned[0];
  assert.equal(args.at(-1), '3222'); assert.equal(options.env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE, '1');
  assert.equal(options.env.UNRELATED_PRIVATE_VALUE, undefined);
  run.signals.SIGTERM(); assert.deepEqual(run.observed.killed, ['SIGTERM']);
  run.events.exit(null); assert.deepEqual(run.observed.exits, [143]);
});

test('launcher records receipt only after a successful stubbed build exit', t => {
  const f = fixture(t), run = launcher(f, 'build'); run.run();
  assert.equal(fs.existsSync(path.join(f.root, RECEIPT_FILE)), false);
  f.write('.next/BUILD_ID', 'stubbed_success'); run.events.exit(0);
  assert.deepEqual(run.observed.exits, [0]);
  assert.equal(assertSandboxBuild(f.root, f.config).buildId, 'stubbed_success');
});

test('launcher reloads flags after a stubbed build and refuses mid-build drift', t => {
  const f = fixture(t), run = launcher(f, 'build'); run.run();
  f.write('.next/BUILD_ID', 'stubbed_success');
  f.write('.env.sandbox', JSON.stringify({ ...f.config, NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE: '0' }));
  run.events.exit(0);
  assert.equal(run.observed.exits[0], 1); assert.match(run.observed.errors[0], /public flags changed during the build/);
  assert.equal(fs.existsSync(path.join(f.root, RECEIPT_FILE)), false);
});

test('launcher failed build and dev path invalidate previous production receipt', t => {
  const f = fixture(t); f.complete(); const build = launcher(f, 'build'); build.run(); build.events.exit(1);
  assert.deepEqual(build.observed.exits, [1]); assert.equal(fs.existsSync(path.join(f.root, RECEIPT_FILE)), false);
  f.complete(); const dev = launcher(f, 'dev'); dev.run();
  assert.equal(fs.existsSync(path.join(f.root, RECEIPT_FILE)), false);
});

test('launcher serving lock refuses build before changing the valid receipt', t => {
  const f = fixture(t); f.complete(); const serving = launcher(f, 'start'); serving.run();
  const before = fs.readFileSync(path.join(f.root, RECEIPT_FILE), 'utf8');
  const build = launcher(f, 'build');
  assert.throws(build.run, /already exists/);
  assert.equal(build.observed.spawned.length, 0);
  assert.equal(fs.readFileSync(path.join(f.root, RECEIPT_FILE), 'utf8'), before);
  serving.events.exit(0);
});

test('launcher locked-output preflight refuses before receipt invalidation or spawn', t => {
  const f = fixture(t); f.complete();
  const before = fs.readFileSync(path.join(f.root, RECEIPT_FILE), 'utf8');
  const run = launcher(f, 'build', { assertMutableBuildOutput: root => assertMutableBuildOutput(root, { platform: 'darwin', readFlags: paths => paths.map(() => 2) }) });
  assert.throws(run.run, /immutable or append-only/);
  assert.equal(run.observed.spawned.length, 0);
  assert.equal(fs.readFileSync(path.join(f.root, RECEIPT_FILE), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(f.root, '.busola-lifecycle.lock')), false);
});

test('lifecycle helper changes invalidate an existing production receipt', t => {
  const f = fixture(t); f.complete(); f.write('scripts/sandbox-lifecycle.mjs', '// changed ownership behavior');
  assert.throws(() => assertSandboxBuild(f.root, f.config), /source files differ/);
});
