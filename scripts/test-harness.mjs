import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, PORT_MIN, PORT_MAX, SANDBOX_GATEWAY, SANDBOX_ROUTE } from './sandbox-config.mjs';
import { sandboxEnabled, validConversation, allowedOrigin, supplierMode } from '../src/lib/sandbox-guard.mjs';
import {
  assertRoutePolicy,
  assertBuildQualified,
  readBuildAllowlist,
  parseGatewayToken,
  parseSandboxReply,
  sandboxFailureCode,
  requestSandboxLLM,
  COMBO_ID,
  SANDBOX_LOCAL_MODEL,
  SANDBOX_LOCAL_CONNECTION,
} from '../src/lib/busola-omniroute.mjs';

const baseEnv = [
  'DEMO_ENV=sandbox',
  `SANDBOX_PORT=3221`,
  `LOCAL_LLM_URL=${SANDBOX_GATEWAY}`,
  `LOCAL_LLM_MODEL=${SANDBOX_ROUTE}`,
].join('\n');

test('config accepts the sandbox defaults', () => {
  const config = parseConfig(`${baseEnv}\nSANDBOX_VOICE_ENABLED=1\nBUSOLA_SUPPLIER_MODE=mock\n`);
  assert.equal(config.SANDBOX_PORT, '3221');
  assert.equal(config.BUSOLA_SUPPLIER_MODE, 'mock');
});

test('config rejects an unknown key so credentials cannot be smuggled in', () => {
  assert.throws(() => parseConfig(`${baseEnv}\nBOOKING_API_KEY=abc\n`), /Unexpected sandbox configuration/);
});

test('config rejects the Pressed ports and anything outside the Busola range', () => {
  for (const port of ['3100', '3113', '3199', String(PORT_MIN - 1), String(PORT_MAX + 1)]) {
    assert.throws(() => parseConfig(baseEnv.replace('SANDBOX_PORT=3221', `SANDBOX_PORT=${port}`)), /Sandbox port must be/);
  }
});

test('config rejects a non-sandbox DEMO_ENV', () => {
  assert.throws(() => parseConfig(baseEnv.replace('DEMO_ENV=sandbox', 'DEMO_ENV=production')), /DEMO_ENV must be sandbox/);
});

test('config rejects any gateway or route other than the approved zero-cost one', () => {
  assert.throws(() => parseConfig(baseEnv.replace(SANDBOX_GATEWAY, 'https://api.openai.com/v1/chat')), /loopback/);
  assert.throws(() => parseConfig(baseEnv.replace(SANDBOX_ROUTE, 'gpt-4o')), /zero-additional-cost/);
});

test('config rejects an invalid supplier mode and an invalid voice flag', () => {
  assert.throws(() => parseConfig(`${baseEnv}\nBUSOLA_SUPPLIER_MODE=yes\n`), /mock or live/);
  assert.throws(() => parseConfig(`${baseEnv}\nSANDBOX_VOICE_ENABLED=true\n`), /Invalid voice flag/);
});

test('guard requires the full sandbox environment', () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  assert.equal(sandboxEnabled(env), true);
  assert.equal(sandboxEnabled({ ...env, DEMO_ENV: 'production' }), false);
  assert.equal(sandboxEnabled({ ...env, LOCAL_LLM_MODEL: 'gpt-4o' }), false);
});

test('supplier mode defaults to mock unless live is set explicitly', () => {
  assert.equal(supplierMode({}), 'mock');
  assert.equal(supplierMode({ BUSOLA_SUPPLIER_MODE: 'LIVE' }), 'mock');
  assert.equal(supplierMode({ BUSOLA_SUPPLIER_MODE: 'live' }), 'live');
});

test('origin guard allows only the bound loopback origin', () => {
  const env = { SANDBOX_PORT: '3221' };
  assert.equal(allowedOrigin(undefined, env), true);
  assert.equal(allowedOrigin('http://127.0.0.1:3221', env), true);
  assert.equal(allowedOrigin('http://127.0.0.1:3113', env), false);
  assert.equal(allowedOrigin('https://example.com', env), false);
});

test('conversation validation rejects malformed and oversized input', () => {
  assert.equal(validConversation({ messages: [{ role: 'user', content: 'hi' }] }), true);
  assert.equal(validConversation({ messages: [] }), false);
  assert.equal(validConversation({ messages: [{ role: 'assistant', content: 'hi' }] }), false);
  assert.equal(validConversation({ messages: [{ role: 'system', content: 'hi' }] }), false);
  assert.equal(validConversation({ messages: [{ role: 'user', content: 'x'.repeat(16001) }] }), false);
  assert.equal(validConversation({ messages: Array.from({ length: 81 }, () => ({ role: 'user', content: 'x' })) }), false);
});

const goodPolicy = () => ({
  combo: {
    id: COMBO_ID,
    name: SANDBOX_ROUTE,
    strategy: 'auto',
    models: [{ kind: 'model', model: SANDBOX_LOCAL_MODEL, providerId: 'ollama-local', connectionId: SANDBOX_LOCAL_CONNECTION }],
    allowedProviders: ['ollama-local'],
    context_length: 131072,
    config: {
      selectionPolicy: 'fit-first-free',
      localFallbackPolicy: 'last',
      zeroAdditionalCostProviders: ['ollama-local'],
      compatFilterFailOpen: false,
      explorationRate: 0,
      budgetFallback: 'strict',
      maxRetries: 0,
      maxSetRetries: 0,
      hedging: false,
    },
  },
  globalFallback: '',
  routingOverrides: 0,
  localConnection: { id: SANDBOX_LOCAL_CONNECTION, provider: 'ollama-local', is_active: 1, base_url: 'http://127.0.0.1:11434/v1', target_format: null },
});

test('route policy accepts the live snapshot shape', () => {
  assert.doesNotThrow(() => assertRoutePolicy(goodPolicy()));
});

test('route policy fails closed on every cost-relevant drift', () => {
  const cases = [
    s => (s.combo.id = 'other'),
    s => (s.combo.strategy = 'manual'),
    s => (s.combo.models = ['gpt-4o']),
    s => (s.combo.models = []),
    s => s.combo.models.push({ ...s.combo.models[0], model: 'nvidia/other' }),
    s => (s.combo.models[0].model = 'ollama-local/other'),
    s => (s.combo.models[0].connectionId = 'other'),
    s => (s.combo.models[0].providerId = 'nvidia'),
    s => (s.combo.allowedProviders = ['claude', 'codex', 'openai']),
    s => (s.combo.config.selectionPolicy = 'cheapest'),
    s => (s.combo.config.zeroAdditionalCostProviders = ['claude']),
    s => s.combo.config.zeroAdditionalCostProviders.push('nvidia'),
    s => (s.combo.config.localFallbackPolicy = undefined),
    s => (s.combo.config.hostedTrialUsage = 'prototype-development'),
    s => (s.combo.config.compatFilterFailOpen = true),
    s => (s.combo.config.maxRetries = 1),
    s => (s.combo.config.maxSetRetries = 1),
    s => (s.combo.config.hedging = true),
    s => (s.combo.config.explorationRate = 0.1),
    s => (s.combo.config.budgetFallback = 'lenient'),
    s => (s.globalFallback = 'gpt-4o'),
    s => (s.routingOverrides = 1),
    s => (s.localConnection = null),
    s => (s.localConnection.is_active = 0),
    s => (s.localConnection.base_url = 'https://external.example/v1'),
    s => (s.localConnection.target_format = 'claude'),
  ];
  for (const mutate of cases) {
    const snapshot = goodPolicy();
    mutate(snapshot);
    assert.throws(() => assertRoutePolicy(snapshot), /gateway_policy/);
  }
});

test('an unqualified build fails closed rather than being accepted', () => {
  assert.throws(() => assertBuildQualified('deadbeef', ['b1f73d08']), /gateway_build/);
  assert.throws(() => assertBuildQualified('', ['b1f73d08']), /gateway_build/);
  assert.throws(() => assertBuildQualified('b1f73d08', []), /gateway_build/);
  assert.doesNotThrow(() => assertBuildQualified('b1f73d08', ['b1f73d08']));
});

test('the shipped allowlist holds the qualified build and nothing malformed', () => {
  const allowlist = readBuildAllowlist();
  assert.ok(allowlist.length >= 1);
  for (const build of allowlist) assert.match(build, /^[0-9a-f]{6,40}(?:\+union-[0-9a-f]{12,64})?$/i);
  assert.deepEqual(readBuildAllowlist(() => JSON.stringify({qualified:[{build:'b1f73d08+union-nothex'},{build:'b1f73d08+union-abc'},{build:'b1f73d08+union-faa7c873debc'}]})), ['b1f73d08+union-faa7c873debc']);
});

test('a corrupt allowlist degrades to empty, which fails closed', () => {
  assert.deepEqual(readBuildAllowlist(() => 'not json'), []);
  assert.deepEqual(readBuildAllowlist(() => '{"qualified":"nope"}'), []);
  assert.deepEqual(readBuildAllowlist(() => '{"qualified":[{"build":"zzz"}]}'), []);
});

test('gateway token parsing requires exactly one real value', () => {
  assert.equal(parseGatewayToken('OMNIROUTE_ENDPOINT_TOKEN=abc123\n'), 'abc123');
  assert.equal(parseGatewayToken('export OMNIROUTE_ENDPOINT_TOKEN="abc123"\n'), 'abc123');
  assert.throws(() => parseGatewayToken('OMNIROUTE_ENDPOINT_TOKEN=\n'), /unavailable/);
  assert.throws(() => parseGatewayToken('OMNIROUTE_ENDPOINT_TOKEN=PASTE_ME\n'), /unavailable/);
  assert.throws(() => parseGatewayToken('A=1\n'), /unavailable/);
  assert.throws(() => parseGatewayToken('OMNIROUTE_ENDPOINT_TOKEN=a\nOMNIROUTE_ENDPOINT_TOKEN=b\n'), /unavailable/);
});

test('reply parsing accepts bare and fenced JSON and refuses prose', () => {
  assert.deepEqual(parseSandboxReply('{"a":1}'), { a: 1 });
  assert.deepEqual(parseSandboxReply('```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => parseSandboxReply('Here is your answer: {"a":1}'), /reply_json/);
  assert.throws(() => parseSandboxReply('[1,2]'), /reply_json/);
});

test('a wrong environment is refused before any network call is attempted', async () => {
  let called = false;
  const fetcher = () => {
    called = true;
    throw Error('must not reach the network');
  };
  await assert.rejects(
    () => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env: { DEMO_ENV: 'production' }, fetcher }),
    error => sandboxFailureCode(error) === 'gateway_config',
  );
  assert.equal(called, false);
});

test('a paid provider header is rejected even if the gateway answers', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] }), {
    status: 200,
    headers: { 'x-omniroute-provider': 'openai' },
  });
  await assert.rejects(
    () => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env, fetcher: async () => response, authorize: () => 'token' }),
    error => sandboxFailureCode(error) === 'gateway_provider',
  );
});

test('native-local requests preserve the central route and bound visible output without thinking', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  let request;
  const result = await requestSandboxLLM([{ role: 'system', content: 'Travel agent' }, { role: 'user', content: 'Plan a trip' }], undefined, {
    env,
    maxTokens: 300,
    authorize: () => 'test-only-credential',
    fetcher: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Where would you like to go?' }] }), {
        status: 200,
        headers: { 'x-omniroute-provider': 'ollama-local' },
      });
    },
  });
  assert.equal(request.url, SANDBOX_GATEWAY);
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.body.model, SANDBOX_ROUTE);
  assert.equal(request.body.max_tokens, 300);
  assert.deepEqual(request.body.output_config, { effort: 'none' });
  assert.equal(request.body.system, 'Travel agent');
  assert.deepEqual(request.body.messages, [{ role: 'user', content: 'Plan a trip' }]);
  assert.equal(result.provider, 'ollama-local');
});

test('a tool-use block is rejected rather than being partially trusted', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(
    JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'tool_use', id: 't', name: 'x', input: {} }] }),
    { status: 200, headers: { 'x-omniroute-provider': 'ollama-local' } },
  );
  await assert.rejects(
    () => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env, fetcher: async () => response, authorize: () => 'token' }),
    error => sandboxFailureCode(error) === 'gateway_shape',
  );
});

test('reasoning blocks are discarded and never returned as content', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(
    JSON.stringify({
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: 'private chain of thought' },
        { type: 'text', text: 'visible answer' },
      ],
    }),
    { status: 200, headers: { 'x-omniroute-provider': 'ollama-local' } },
  );
  const result = await requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, {
    env,
    fetcher: async () => response,
    authorize: () => 'token',
  });
  assert.equal(result.content, 'visible answer');
  assert.equal(result.provider, 'ollama-local');
  assert.ok(!result.content.includes('private chain of thought'));
});

test('an unsuccessful stop reason is refused', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(JSON.stringify({ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'cut off' }] }), {
    status: 200,
    headers: { 'x-omniroute-provider': 'ollama-local' },
  });
  await assert.rejects(
    () => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env, fetcher: async () => response, authorize: () => 'token' }),
    error => sandboxFailureCode(error) === 'gateway_shape',
  );
});
