import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parseConfig, SANDBOX_GATEWAY, SANDBOX_ROUTE } from './sandbox-config.mjs';

// Actual Page/components SSR in fresh processes. Effects, browser interaction,
// provider calls and live media are deliberately outside this offline check.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = mkdtempSync(path.join(tmpdir(), 'busola-public-voice-ssr-'));
symlinkSync(path.join(root, 'node_modules'), path.join(compiled, 'node_modules'), 'dir');
after(() => rmSync(compiled, { recursive: true, force: true }));
const compile = (source, target) => {
  mkdirSync(path.dirname(target), { recursive: true });
  if (source.endsWith('.mjs')) { copyFileSync(source, target); return; }
  const rewritten = readFileSync(source, 'utf8').replace(/(['"])@\/([^'"]+)\1/g,
    (_, quote, alias) => JSON.stringify(path.join(compiled, alias)));
  const result = ts.transpileModule(rewritten, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: source,
  });
  writeFileSync(target, result.outputText);
};
for (const dir of ['lib', 'components', 'hooks']) {
  for (const name of readdirSync(path.join(root, 'src', dir), { recursive: true })) {
    if (!/\.(ts|tsx|mjs)$/.test(name)) continue;
    compile(path.join(root, 'src', dir, name), path.join(compiled, dir, name.replace(/\.tsx?$/, '.js')));
  }
}
compile(path.join(root, 'src/app/page.tsx'), path.join(compiled, 'page.js'));
const renderProgram = `
  global.fetch = () => { throw new Error('Network is prohibited in this SSR fixture'); };
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const Page = require('./page.js').default;
  process.stdout.write(renderToStaticMarkup(React.createElement(Page)));
`;
function render(publicPreview, publicVoice) {
  const env = { PATH: process.env.PATH, NODE_ENV: 'test', NEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW: publicPreview };
  if (publicVoice !== undefined) env.NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE = publicVoice;
  return execFileSync(process.execPath, ['-e', renderProgram], { cwd: compiled, env, encoding: 'utf8' });
}
function restrictedTabsAbsent(html) {
  for (const tab of ['trip', 'memory']) assert.ok(!html.includes(`id="tab-${tab}"`), `${tab} is inline rather than a competing tab`);
  assert.match(html,/Your saved trip/);
  assert.match(html,/What Busola remembers about you/);
  for (const tab of ['alerts', 'admin']) assert.ok(!html.includes(`id="tab-${tab}"`), `${tab} remains hidden`);
}
const base = `DEMO_ENV=sandbox\nSANDBOX_PORT=3221\nLOCAL_LLM_URL=${SANDBOX_GATEWAY}\nLOCAL_LLM_MODEL=${SANDBOX_ROUTE}\nNEXT_PUBLIC_BUSOLA_PUBLIC_PREVIEW=1\n`;

test('public voice stays unspecified in existing sandbox configurations', () => {
  assert.equal(parseConfig(base).NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE, undefined);
});
test('public voice configuration accepts only explicit zero and one', () => {
  for (const value of ['0', '1']) assert.equal(parseConfig(`${base}NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE=${value}\n`).NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE, value);
});
test('public voice rejects invalid and whitespace-only configuration values', () => {
  for (const value of ['yes', 'true', '2', ' ']) assert.throws(() => parseConfig(`${base}NEXT_PUBLIC_BUSOLA_PUBLIC_VOICE=${value}\n`), /Invalid public voice flag/);
});
test('public preview defaults to the poster and keeps restricted tabs hidden', () => {
  const html = render('1');
  assert.match(html, /aria-label="Voice and avatar preview"/);
  assert.ok(!html.includes('Start voice session'));
  restrictedTabsAbsent(html);
});
test('an explicit off flag preserves poster-only public preview', () => {
  const html = render('1', '0');
  assert.match(html, /aria-label="Voice and avatar preview"/);
  assert.ok(!html.includes('Start voice session'));
  restrictedTabsAbsent(html);
});
test('public voice can be exposed without exposing restricted application tabs', () => {
  const html = render('1', '1');
  assert.match(html, /aria-label="Voice and avatar"/);
  assert.ok(!html.includes('aria-label="Voice and avatar preview"'));
  assert.match(html, /Voice readiness has not been checked/);
  assert.match(html, /Check voice availability/);
  assert.ok(!html.includes('Start voice session'), 'Start is withheld until an explicit readiness check succeeds');
  assert.match(html, /<button\b[^>]*disabled=""[^>]*>Stop session<\/button>/);
  assert.match(html, /No audio is captured while the session is closed/);
  restrictedTabsAbsent(html);
});
test('noncanonical public voice values leave controls hidden at render time', () => {
  const html = render('1', 'true');
  assert.match(html, /aria-label="Voice and avatar preview"/);
  assert.ok(!html.includes('Start voice session'));
  restrictedTabsAbsent(html);
});
test('local mode retains the existing voice panel and application tabs', () => {
  for (const value of [undefined, '0', '1']) {
    const html = render('0', value);
    assert.match(html, /aria-label="Voice and avatar"/);
    for (const tab of ['alerts', 'admin']) assert.ok(html.includes(`id="tab-${tab}"`), `${tab} remains local`);
  }
});
