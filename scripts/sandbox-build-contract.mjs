import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const RECEIPT_FILE = '.next/busola-build-receipt.json';
const PUBLIC_FLAGS = ['NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW', 'NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE'];
const SOURCE_DIRS = ['src', 'public', 'config'];
const LAUNCHER_FILES = ['scripts/sandbox.mjs', 'scripts/sandbox-config.mjs', 'scripts/sandbox-build-contract.mjs', 'scripts/sandbox-lifecycle.mjs', 'scripts/public-price-browser.mjs'];
const ROOT_FILES = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'tsconfig.json', 'jsconfig.json', '.babelrc', '.babelrc.json', '.browserslistrc']);
const EXCLUDED_DIRS = new Set(['.git', '.next', 'node_modules', 'evidence', 'tests', '__tests__', 'test']);
const rebuild = reason => new Error(`Busola sandbox build refused: ${reason}. Rebuild with npm run sandbox:build, then retry npm run sandbox:start.`);

function publicFlags(config) {
  return Object.fromEntries(PUBLIC_FLAGS.map(key => [key, config[key] === '1' ? '1' : '0']));
}

function sourceFingerprint(root) {
  const files = [];
  function visit(relative) {
    const absolute = path.join(root, relative);
    let stat;
    try { stat = fs.lstatSync(absolute); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink()) throw rebuild(`source symlink is unsupported (${relative})`);
    if (stat.isDirectory()) {
      if (EXCLUDED_DIRS.has(path.basename(relative))) return;
      for (const name of fs.readdirSync(absolute).sort()) visit(path.join(relative, name));
    } else if (stat.isFile()) {
      const name = path.basename(relative);
      if (name === '.DS_Store') return;
      // A public asset named test-image.svg is still production input.
      if (!relative.startsWith(`public${path.sep}`) && /(?:\.test\.|\.spec\.|^test-|\.(?:rej|orig)$)/.test(name)) return;
      files.push(relative);
    }
  }
  for (const directory of SOURCE_DIRS) visit(directory);
  for (const file of LAUNCHER_FILES) visit(file);
  for (const name of fs.readdirSync(root)) {
    if (ROOT_FILES.has(name) || /^(?:next|postcss|tailwind|babel)\.config\.[cm]?[jt]s$/.test(name) || /^\.babelrc\.[cm]?js$/.test(name)) visit(name);
  }
  const digest = createHash('sha256');
  for (const file of files.sort()) {
    digest.update(file).update('\0').update(createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')).update('\0');
  }
  return digest.digest('hex');
}

function buildId(root) {
  let id;
  try { id = fs.readFileSync(path.join(root, '.next/BUILD_ID'), 'utf8').trim(); }
  catch { throw rebuild('the production BUILD_ID is missing'); }
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw rebuild('the production BUILD_ID is invalid');
  return id;
}

function capture(root, config) {
  return { publicFlags: publicFlags(config), sourceFingerprint: sourceFingerprint(root) };
}

export function invalidateSandboxBuild(root) {
  fs.rmSync(path.join(root, RECEIPT_FILE), { force: true });
}

export function beginSandboxBuild(root, config) {
  const snapshot = capture(root, config);
  // A failed build (or dev output in .next) must never reuse an earlier receipt.
  invalidateSandboxBuild(root);
  return snapshot;
}

export function finishSandboxBuild(root, config, before) {
  const after = capture(root, config);
  if (after.sourceFingerprint !== before.sourceFingerprint) throw rebuild('source files changed during the build');
  if (JSON.stringify(after.publicFlags) !== JSON.stringify(before.publicFlags)) throw rebuild('public flags changed during the build');
  const receipt = { version: 1, buildId: buildId(root), ...after };
  const destination = path.join(root, RECEIPT_FILE);
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return receipt;
}

export function assertSandboxBuild(root, config) {
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(path.join(root, RECEIPT_FILE), 'utf8')); }
  catch { throw rebuild('the build receipt is missing or unreadable'); }
  if (!receipt || receipt.version !== 1) throw rebuild('the build receipt format is unsupported');
  if (receipt.buildId !== buildId(root)) throw rebuild('the build ID does not match its receipt');
  const current = capture(root, config);
  if (JSON.stringify(receipt.publicFlags) !== JSON.stringify(current.publicFlags)) throw rebuild('public flags differ from the compiled build');
  if (receipt.sourceFingerprint !== current.sourceFingerprint) throw rebuild('source files differ from the compiled build');
  return receipt;
}
