import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parseSecretValue, readSecret, secretsFilePath, serviceUrl, brainNamespace, configReport, SECRET_NAMES, SERVICES,
} from '../src/lib/runtime-config.mjs';
import { APP_URL_DEFAULT } from '../src/lib/app-url.ts';

const withFile = (text, run) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'busola-config-'));
  const file = path.join(dir, 'secrets.env');
  writeFileSync(file, text);
  try { return run(file); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test('parses exactly one assignment, with export, quotes and trailing comments', () => {
  assert.equal(parseSecretValue('FIRECRAWL_API_KEY=abc', 'FIRECRAWL_API_KEY'), 'abc');
  assert.equal(parseSecretValue('export FIRECRAWL_API_KEY="abc"', 'FIRECRAWL_API_KEY'), 'abc');
  assert.equal(parseSecretValue("FIRECRAWL_API_KEY='abc'", 'FIRECRAWL_API_KEY'), 'abc');
  assert.equal(parseSecretValue('FIRECRAWL_API_KEY=abc # note', 'FIRECRAWL_API_KEY'), 'abc');
  assert.equal(parseSecretValue('OTHER=1\nFIRECRAWL_API_KEY=abc\n', 'FIRECRAWL_API_KEY'), 'abc');
});

test('rejects duplicates, placeholders, blanks and whitespace inside values', () => {
  assert.equal(parseSecretValue('A_KEY=1\nA_KEY=2', 'A_KEY'), undefined);
  assert.equal(parseSecretValue('A_KEY=PASTE_HERE', 'A_KEY'), undefined);
  assert.equal(parseSecretValue('A_KEY=YOUR_KEY', 'A_KEY'), undefined);
  assert.equal(parseSecretValue('A_KEY=', 'A_KEY'), undefined);
  assert.equal(parseSecretValue('A_KEY="a b"', 'A_KEY'), undefined);
  assert.equal(parseSecretValue('', 'A_KEY'), undefined);
  assert.throws(() => parseSecretValue('x', 'bad-name'), /Invalid secret name/);
});

test('a name is never matched as a prefix of a longer name', () => {
  assert.equal(parseSecretValue('ADMIN_TOKEN_OLD=x', 'ADMIN_TOKEN'), undefined);
});

test('there is no default secrets file: an unconfigured deployment reports missing', () => {
  assert.equal(secretsFilePath({}), undefined);
  assert.equal(readSecret('FIRECRAWL_API_KEY', { env: {} }), undefined);
});

test('environment wins over the secrets file; the file is read when env is unset', () => {
  withFile('FIRECRAWL_API_KEY=from-file\n', file => {
    assert.equal(readSecret('FIRECRAWL_API_KEY', { env: { BUSOLA_SECRETS_FILE: file } }), 'from-file');
    assert.equal(readSecret('FIRECRAWL_API_KEY', { env: { BUSOLA_SECRETS_FILE: file, FIRECRAWL_API_KEY: 'from-env' } }), 'from-env');
    assert.equal(readSecret('FIRECRAWL_API_KEY', { env: { BUSOLA_SECRETS_FILE: file, FIRECRAWL_API_KEY: 'PASTE_ME' } }), 'from-file');
  });
});

test('legacy CAMMY_SECRET_VAULT_PATH still works; BUSOLA_SECRETS_FILE takes precedence', () => {
  withFile('BRAIN_API_TOKEN=legacy\n', legacy => withFile('BRAIN_API_TOKEN=current\n', current => {
    assert.equal(readSecret('BRAIN_API_TOKEN', { env: { CAMMY_SECRET_VAULT_PATH: legacy } }), 'legacy');
    assert.equal(readSecret('BRAIN_API_TOKEN', { env: { CAMMY_SECRET_VAULT_PATH: legacy, BUSOLA_SECRETS_FILE: current } }), 'current');
  }));
});

test('an unreadable secrets file is treated as missing, not an exception', () => {
  assert.equal(readSecret('ADMIN_TOKEN', { env: { BUSOLA_SECRETS_FILE: '/nonexistent/busola/secrets.env' } }), undefined);
});

test('readText replaces the secrets source entirely (test injection)', () => {
  assert.equal(readSecret('ADMIN_TOKEN', { env: { ADMIN_TOKEN: 'env' }, readText: () => 'ADMIN_TOKEN=injected' }), 'injected');
  assert.equal(readSecret('ADMIN_TOKEN', { env: { ADMIN_TOKEN: 'env' }, readText: () => '' }), undefined);
});

test('service URLs default to the single-host sandbox and honour overrides', () => {
  assert.equal(serviceUrl('brain', {}), 'http://127.0.0.1:7100');
  assert.equal(serviceUrl('sms', {}), 'http://127.0.0.1:8787');
  assert.equal(serviceUrl('brain', { BUSOLA_BRAIN_URL: 'https://memory.example.com/' }), 'https://memory.example.com');
  assert.throws(() => serviceUrl('brain', { BUSOLA_BRAIN_URL: 'not a url' }), /BUSOLA_BRAIN_URL/);
  assert.throws(() => serviceUrl('brain', { BUSOLA_BRAIN_URL: 'file:///etc/passwd' }), /http or https/);
  assert.throws(() => serviceUrl('nope', {}), /Unknown service/);
});

test('the app URL default matches the TypeScript helper used by suppliers', () => {
  assert.equal(SERVICES.app.fallback, APP_URL_DEFAULT);
});

test('brain namespace defaults to cammy and is validated', () => {
  assert.equal(brainNamespace({}), 'cammy');
  assert.equal(brainNamespace({ BUSOLA_BRAIN_NAMESPACE: 'busola-prod' }), 'busola-prod');
  assert.throws(() => brainNamespace({ BUSOLA_BRAIN_NAMESPACE: 'Bad Name' }), /BUSOLA_BRAIN_NAMESPACE/);
});

test('the config report lists every secret and service but never a secret value', () => {
  withFile('FIRECRAWL_API_KEY=super-secret-value\n', file => {
    const report = configReport({ BUSOLA_SECRETS_FILE: file, ADMIN_TOKEN: 'another-secret' });
    assert.deepEqual(Object.keys(report.secrets).sort(), Object.keys(SECRET_NAMES).sort());
    assert.equal(report.secrets.FIRECRAWL_API_KEY.source, 'secrets file');
    assert.equal(report.secrets.ADMIN_TOKEN.source, 'environment');
    assert.equal(report.secrets.SIMLI_API_KEY.source, 'missing');
    const text = JSON.stringify(report);
    assert.ok(!text.includes('super-secret-value') && !text.includes('another-secret'));
  });
});

test('no application source hardcodes a path on the original developer machine', () => {
  const files = [
    'src/lib/firecrawl-key.ts', 'src/lib/simli-key.ts', 'src/lib/sandbox-voice-secrets.mjs', 'src/lib/browserbase-page.mjs',
    'src/lib/trusted-assistant-persona.mjs', 'src/lib/cammy-demo-channels.mjs', 'src/lib/busola-brain-memory.mjs',
    'src/lib/busola-profile-memory.mjs', 'src/lib/busola-omniroute.mjs', 'scripts/qualify-gateway.mjs', 'scripts/cammy_busola_phone.py',
    'src/lib/noise-input-broker.mjs', 'src/lib/llm-gateway.mjs',
  ];
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  for (const file of files) assert.ok(!readFileSync(path.join(root, file), 'utf8').includes('/Users/atescivitci'), file);
});
