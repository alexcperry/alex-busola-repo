import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const LIFECYCLE_LOCK = '.busola-lifecycle.lock';
const refuse = reason => new Error(`Busola sandbox lifecycle refused: ${reason}`);

/** One owner for a checkout's output, including the entire serving lifetime.
 * A dead launcher can leave a living child, so stale locks are never stolen.
 */
export function acquireSandboxLifecycle(root, mode) {
  const canonicalRoot = fs.realpathSync(root);
  const directory = path.join(canonicalRoot, LIFECYCLE_LOCK);
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw refuse(`${directory} already exists. Another build/start/dev owns this output, or its exit is unconfirmed. Inspect the owner and child before explicit recovery; do not delete the lock merely because a tool timed out.`);
  }
  const identity = fs.lstatSync(directory);
  const ownerPath = path.join(directory, 'owner.json');
  const owner = { version: 1, token: randomUUID(), root: canonicalRoot, mode, launcherPid: process.pid, childPid: null, acquiredAt: new Date().toISOString() };
  const sameDirectory = () => {
    const current = fs.lstatSync(directory);
    return current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino;
  };
  function assertOwner() {
    if (!sameDirectory() || JSON.parse(fs.readFileSync(ownerPath, 'utf8')).token !== owner.token) {
      throw refuse('lifecycle lock ownership changed; refusing to remove another owner\'s lock');
    }
  }
  try { fs.writeFileSync(ownerPath, `${JSON.stringify(owner, null, 2)}\n`, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    // Leave an incomplete lock for explicit inspection rather than risk theft.
    throw refuse(`could not record lifecycle ownership (${error.code ?? error.message}); ${directory} was retained`);
  }
  return {
    assertOwner,
    recordChild(pid) {
      if (!Number.isSafeInteger(pid) || pid < 1) throw refuse('child process identity is missing');
      assertOwner();
      const temporary = path.join(directory, `${owner.token}.tmp`);
      try {
        fs.writeFileSync(temporary, `${JSON.stringify({ ...owner, childPid: pid }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
        assertOwner();
        fs.renameSync(temporary, ownerPath);
      } finally { fs.rmSync(temporary, { force: true }); }
    },
    release() {
      assertOwner();
      fs.unlinkSync(ownerPath);
      fs.rmdirSync(directory);
    },
  };
}

function darwinFlags(paths) {
  const output = execFileSync('/usr/bin/stat', ['-f', '%f', ...paths], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  const values = output.trim().split('\n');
  if (values.length !== paths.length || values.some(value => !/^\d+$/.test(value))) throw refuse('could not inspect macOS output flags');
  return values.map(Number);
}

/** Next 14's cleanup can retry EPERM indefinitely. Detect locked output first.
 * This inspects metadata only: it never unlocks, deletes or writes build output.
 */
export function assertMutableBuildOutput(root, { platform = process.platform, readFlags = darwinFlags } = {}) {
  const output = path.join(root, '.next');
  const entries = [];
  function visit(absolute) {
    let stat;
    try { stat = fs.lstatSync(absolute); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink()) throw refuse(`build output contains a symlink: ${absolute}`);
    if (!stat.isDirectory() && !stat.isFile()) throw refuse(`unsupported build output entry: ${absolute}`);
    entries.push(absolute);
    if (stat.isDirectory()) {
      fs.accessSync(absolute, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
      for (const name of fs.readdirSync(absolute)) visit(path.join(absolute, name));
    }
  }
  fs.accessSync(root, fs.constants.W_OK | fs.constants.X_OK);
  visit(output);
  if (platform === 'darwin') {
    for (let i = 0; i < entries.length; i += 128) {
      const batch = entries.slice(i, i + 128);
      const flags = readFlags(batch);
      if (flags.length !== batch.length || flags.some(value => !Number.isSafeInteger(value) || value < 0)) throw refuse('invalid output flag inspection');
      const index = flags.findIndex(value => (value & (0x2 | 0x4 | 0x20000 | 0x40000)) !== 0);
      if (index !== -1) throw refuse(`immutable or append-only build output: ${batch[index]}. Use a separate unlocked release checkout, or obtain explicit authorization for scoped output recovery. No flags were changed.`);
    }
  }
}

/** Release ownership only when the child has actually exited (or never spawned).
 * A signal is forwarded, not mistaken for confirmed termination.
 */
export function superviseSandboxChild(child, lifecycle, { onSuccess = () => {}, processTarget = process, report = message => console.error(message) } = {}) {
  let done = false, interrupted = null, failure = null;
  const signals = ['SIGINT', 'SIGTERM'];
  const handlers = new Map();
  function finish(code, signal) {
    if (done) return;
    done = true;
    for (const [name, handler] of handlers) processTarget.removeListener(name, handler);
    let result = code ?? 1;
    if (signal || interrupted || failure) result = interrupted === 'SIGINT' ? 130 : interrupted === 'SIGTERM' ? 143 : 1;
    try {
      lifecycle.assertOwner();
      if (result === 0) onSuccess();
    } catch (error) { report(error.message); result = 1; }
    try { lifecycle.release(); }
    catch (error) { report(error.message); result = 1; }
    processTarget.exit(result);
  }
  function fail(error) {
    failure = error;
    report(error.message);
    if (!child.pid) finish(1);
    else {
      // Retain the lock until exit even if signal delivery fails.
      try { child.kill('SIGTERM'); } catch (killError) { report(killError.message); }
    }
  }
  for (const signal of signals) {
    const handler = () => {
      interrupted = signal;
      try { child.kill(signal); } catch (error) { report(error.message); }
    };
    handlers.set(signal, handler);
    processTarget.on(signal, handler);
  }
  child.on('exit', finish);
  child.on('error', fail);
  if (child.pid) {
    try { lifecycle.recordChild(child.pid); } catch (error) { fail(error); }
  }
  return { fail };
}
