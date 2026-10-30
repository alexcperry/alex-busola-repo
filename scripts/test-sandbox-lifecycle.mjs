import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { LIFECYCLE_LOCK, acquireSandboxLifecycle, assertMutableBuildOutput, superviseSandboxChild } from './sandbox-lifecycle.mjs';

const helperUrl = new URL('./sandbox-lifecycle.mjs', import.meta.url).href;
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'busola-lifecycle-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, text = 'fixture') => {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, text);
    return absolute;
  };
  const locked = () => fs.existsSync(path.join(root, LIFECYCLE_LOCK));
  return { root, write, locked };
}
function supervised(f, { pid = 424242, onSuccess = () => {} } = {}) {
  const lock = acquireSandboxLifecycle(f.root, 'build');
  const child = new EventEmitter(), proc = new EventEmitter();
  child.pid = pid;
  const killed = [], exits = [], reports = [];
  child.kill = signal => { killed.push(signal); return true; };
  proc.exit = code => exits.push(code);
  const control = superviseSandboxChild(child, lock, { processTarget: proc, onSuccess, report: message => reports.push(message) });
  return { child, proc, killed, exits, reports, control };
}

test('one checkout lock excludes build, start and dev until its owner releases', t => {
  const f = fixture(t), lock = acquireSandboxLifecycle(f.root, 'start');
  for (const mode of ['build', 'start', 'dev']) assert.throws(() => acquireSandboxLifecycle(f.root, mode), /already exists/);
  lock.release();
  acquireSandboxLifecycle(f.root, 'build').release();
  assert.equal(f.locked(), false);
});

test('different release roots can operate independently', t => {
  const first = fixture(t), second = fixture(t);
  const a = acquireSandboxLifecycle(first.root, 'start'), b = acquireSandboxLifecycle(second.root, 'build');
  a.release(); b.release();
});

test('a path alias contends on the canonical checkout lock', t => {
  const f = fixture(t), alias = `${f.root}-alias`;
  fs.symlinkSync(f.root, alias); t.after(() => fs.unlinkSync(alias));
  const lock = acquireSandboxLifecycle(f.root, 'build');
  assert.throws(() => acquireSandboxLifecycle(alias, 'build'), /already exists/);
  lock.release();
});

test('a distinct OS process cannot take an existing lock or alter its owner', t => {
  const f = fixture(t), lock = acquireSandboxLifecycle(f.root, 'build');
  const ownerPath = path.join(f.root, LIFECYCLE_LOCK, 'owner.json'), before = fs.readFileSync(ownerPath, 'utf8');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `import { acquireSandboxLifecycle } from ${JSON.stringify(helperUrl)}; acquireSandboxLifecycle(process.argv[1], 'build');`, f.root], { encoding: 'utf8', timeout: 5000 });
  assert.equal(child.status, 1); assert.match(child.stderr, /already exists/);
  assert.equal(fs.readFileSync(ownerPath, 'utf8'), before);
  lock.release();
});

test('incomplete or apparently dead ownership is not automatically stolen', t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.root, LIFECYCLE_LOCK));
  assert.throws(() => acquireSandboxLifecycle(f.root, 'build'), /exit is unconfirmed/);
  f.write(`${LIFECYCLE_LOCK}/owner.json`, JSON.stringify({ launcherPid: 99999999, childPid: 99999998, token: 'old' }));
  assert.throws(() => acquireSandboxLifecycle(f.root, 'build'), /exit is unconfirmed/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, LIFECYCLE_LOCK, 'owner.json'))).token, 'old');
});

test('the owner records child identity but cannot remove a replaced owner', t => {
  const f = fixture(t), lock = acquireSandboxLifecycle(f.root, 'start');
  lock.recordChild(123456);
  const ownerPath = path.join(f.root, LIFECYCLE_LOCK, 'owner.json');
  const owner = JSON.parse(fs.readFileSync(ownerPath));
  assert.equal(owner.childPid, 123456); assert.equal(owner.launcherPid, process.pid);
  fs.writeFileSync(ownerPath, JSON.stringify({ ...owner, token: 'replacement' }));
  assert.throws(() => lock.release(), /ownership changed/);
  assert.equal(f.locked(), true);
});

test('a successful child finishes its receipt while owning the lock, then releases it', t => {
  const f = fixture(t); let successes = 0;
  const s = supervised(f, { onSuccess: () => { assert.equal(f.locked(), true); successes++; } });
  s.child.emit('exit', 0, null);
  assert.equal(successes, 1); assert.equal(f.locked(), false); assert.deepEqual(s.exits, [0]);
  assert.equal(s.proc.listenerCount('SIGTERM'), 0);
  s.child.emit('exit', 0, null); assert.deepEqual(s.exits, [0]);
});

test('failed or externally killed children never create a successful receipt', t => {
  for (const [code, signal] of [[7, null], [null, 'SIGKILL']]) {
    const f = fixture(t); let successes = 0;
    const s = supervised(f, { onSuccess: () => successes++ });
    s.child.emit('exit', code, signal);
    assert.equal(successes, 0); assert.equal(f.locked(), false); assert.ok(s.exits[0] > 0);
  }
});

test('termination forwards the signal and retains ownership until confirmed child exit', t => {
  const f = fixture(t); let successes = 0;
  const s = supervised(f, { onSuccess: () => successes++ });
  s.proc.emit('SIGTERM');
  assert.deepEqual(s.killed, ['SIGTERM']); assert.equal(f.locked(), true); assert.deepEqual(s.exits, []);
  assert.throws(() => acquireSandboxLifecycle(f.root, 'build'), /already exists/);
  s.child.emit('exit', 0, null);
  assert.equal(successes, 0); assert.deepEqual(s.exits, [143]); assert.equal(f.locked(), false);
});

test('failed signal delivery cannot release a living child lock', t => {
  const f = fixture(t), s = supervised(f);
  s.child.kill = () => { throw new Error('fixture signal failure'); };
  s.proc.emit('SIGINT');
  assert.equal(f.locked(), true); assert.deepEqual(s.exits, []);
  assert.match(s.reports[0], /signal failure/);
  s.child.emit('exit', null, 'SIGINT'); assert.deepEqual(s.exits, [130]);
});

test('spawn failure releases ownership, while error after spawn waits for exit', t => {
  const a = fixture(t), noSpawn = supervised(a, { pid: null });
  noSpawn.child.emit('error', new Error('fixture ENOENT'));
  assert.equal(a.locked(), false); assert.deepEqual(noSpawn.exits, [1]);
  const b = fixture(t), spawned = supervised(b);
  spawned.child.emit('error', new Error('fixture runtime error'));
  assert.equal(b.locked(), true); assert.deepEqual(spawned.exits, []);
  spawned.child.emit('exit', 0, null);
  assert.equal(b.locked(), false); assert.deepEqual(spawned.exits, [1]);
});

test('receipt failure produces a failing exit and releases finished-child ownership', t => {
  const f = fixture(t), s = supervised(f, { onSuccess: () => { throw new Error('fixture receipt failure'); } });
  s.child.emit('exit', 0, null);
  assert.deepEqual(s.exits, [1]); assert.equal(f.locked(), false); assert.match(s.reports[0], /receipt failure/);
});

test('a real harmless child remains exclusive for its full process lifetime', { timeout: 5000 }, async t => {
  const f = fixture(t), lock = acquireSandboxLifecycle(f.root, 'dev');
  const child = spawn(process.execPath, ['-e', 'process.send("ready"); process.on("message", () => process.exit(0));'], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const proc = new EventEmitter(), exits = [];
  proc.exit = code => exits.push(code);
  superviseSandboxChild(child, lock, { processTarget: proc });
  await once(child, 'message');
  assert.throws(() => acquireSandboxLifecycle(f.root, 'build'), /already exists/);
  const exited = once(child, 'exit'); child.send('finish'); await exited;
  assert.deepEqual(exits, [0]); assert.equal(f.locked(), false);
});

test('immutable nested output is refused with its path without changing flags or files', t => {
  const f = fixture(t), target = f.write('.next/server/page.js');
  f.write('.next/busola-build-receipt.json', 'keep-receipt');
  let inspections = 0;
  assert.throws(() => assertMutableBuildOutput(f.root, { platform: 'darwin', readFlags: paths => { inspections++; return paths.map(p => p === target ? 2 : 0); } }), /immutable or append-only.*page\.js/);
  assert.ok(inspections > 0);
  assert.equal(fs.readFileSync(target, 'utf8'), 'fixture');
  assert.equal(fs.readFileSync(path.join(f.root, '.next/busola-build-receipt.json'), 'utf8'), 'keep-receipt');
});

test('all macOS immutable and append-only flag variants are refused', t => {
  const f = fixture(t); f.write('.next/BUILD_ID');
  for (const flag of [0x2, 0x4, 0x20000, 0x40000]) {
    assert.throws(() => assertMutableBuildOutput(f.root, { platform: 'darwin', readFlags: paths => paths.map(() => flag) }), /immutable or append-only/);
  }
});

test('malformed flag inspection fails closed', t => {
  const f = fixture(t); f.write('.next/BUILD_ID');
  for (const readFlags of [() => [], paths => paths.map(() => NaN), () => { throw new Error('stat unavailable'); }]) {
    assert.throws(() => assertMutableBuildOutput(f.root, { platform: 'darwin', readFlags }));
  }
});

test('output symlinks are refused without inspecting their targets', t => {
  const f = fixture(t), external = fixture(t), externalFile = external.write('other.js', 'untouched');
  fs.mkdirSync(path.join(f.root, '.next'));
  fs.symlinkSync(externalFile, path.join(f.root, '.next/link.js'));
  assert.throws(() => assertMutableBuildOutput(f.root), /contains a symlink/);
  assert.equal(fs.readFileSync(externalFile, 'utf8'), 'untouched');
});

test('missing and unlocked output pass metadata preflight without output mutation', t => {
  const f = fixture(t);
  assertMutableBuildOutput(f.root);
  assert.equal(fs.existsSync(path.join(f.root, '.next')), false);
  const target = f.write('.next/server/page.js');
  assertMutableBuildOutput(f.root);
  assert.equal(fs.readFileSync(target, 'utf8'), 'fixture');
});
