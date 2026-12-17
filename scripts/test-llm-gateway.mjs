import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveGateway, resolveGateways, gatewayConfigured, LEGACY_GATEWAY_URL, LEGACY_GATEWAY_ROUTE } from '../src/lib/llm-gateway.mjs';
import { requestSandboxLLM, authorizeGateway, sandboxFailureCode } from '../src/lib/busola-omniroute.mjs';

const OPENAI_URL = 'https://api.example.com/v1/chat/completions';
const FALLBACK_URL = 'https://backup.example.net/v1/chat/completions';
const standard = { DEMO_ENV: 'sandbox', BUSOLA_LLM_URL: OPENAI_URL, BUSOLA_LLM_MODEL: 'example-model-1' };
const reply = (content, extra = {}) => new Response(JSON.stringify({
  id: 'chatcmpl-abc123', model: 'example-model-1-2026', ...extra,
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
}), { status: 200, headers: { 'content-type': 'application/json' } });
const quiet = async run => { const info = console.info, warn = console.warn; console.info = console.warn = () => {}; try { return await run(); } finally { console.info = info; console.warn = warn; } };

// ---- settings ----

test('the original Headroom/OmniRoute settings resolve to the omniroute profile', () => {
  const gateway = resolveGateway({ LOCAL_LLM_URL: LEGACY_GATEWAY_URL, LOCAL_LLM_MODEL: LEGACY_GATEWAY_ROUTE });
  assert.equal(gateway.profile, 'omniroute');
  assert.deepEqual(gateway.keyNames, ['BUSOLA_LLM_API_KEY', 'OMNIROUTE_KEY_BUSOLA', 'OMNIROUTE_ENDPOINT_TOKEN']);
});

test('any other gateway defaults to the standard openai-compatible profile', () => {
  const gateway = resolveGateway(standard);
  assert.equal(gateway.profile, 'openai-compatible');
  assert.equal(gateway.jsonMode, 'json_schema');
  assert.equal(gateway.providerName, 'api-example-com');
  assert.equal(resolveGateway({ ...standard, BUSOLA_LLM_PROVIDER_NAME: 'acme' }).providerName, 'acme');
});

test('BUSOLA_LLM_ settings take precedence over the legacy LOCAL_LLM_ names', () => {
  const gateway = resolveGateway({ ...standard, LOCAL_LLM_URL: LEGACY_GATEWAY_URL, LOCAL_LLM_MODEL: LEGACY_GATEWAY_ROUTE });
  assert.equal(gateway.url, OPENAI_URL);
  assert.equal(gateway.model, 'example-model-1');
});

test('unsafe or incomplete settings are rejected with a readable reason', () => {
  assert.equal(resolveGateway({}), null);
  assert.throws(() => resolveGateway({ BUSOLA_LLM_URL: OPENAI_URL }), /MODEL is required/);
  assert.throws(() => resolveGateway({ BUSOLA_LLM_MODEL: 'm' }), /URL is required/);
  assert.throws(() => resolveGateway({ BUSOLA_LLM_URL: 'http://api.example.com/v1', BUSOLA_LLM_MODEL: 'm' }), /must use https/);
  assert.throws(() => resolveGateway({ BUSOLA_LLM_URL: 'https://user:pass@api.example.com/v1', BUSOLA_LLM_MODEL: 'm' }), /username or password/);
  assert.throws(() => resolveGateway({ BUSOLA_LLM_URL: 'ftp://api.example.com', BUSOLA_LLM_MODEL: 'm' }), /https/);
  assert.throws(() => resolveGateway({ ...standard, BUSOLA_LLM_MODEL: 'bad model' }), /unsupported characters/);
  assert.throws(() => resolveGateway({ ...standard, BUSOLA_LLM_JSON_MODE: 'xml' }), /JSON_MODE/);
  assert.doesNotThrow(() => resolveGateway({ BUSOLA_LLM_URL: 'http://localhost:11434/v1/chat/completions', BUSOLA_LLM_MODEL: 'llama3' }));
});

test('a fallback is optional, never inherits primary values, and needs a primary', () => {
  assert.equal(resolveGateways(standard).length, 1);
  const both = resolveGateways({ ...standard, BUSOLA_LLM_FALLBACK_URL: FALLBACK_URL, BUSOLA_LLM_FALLBACK_MODEL: 'backup-model' });
  assert.deepEqual(both.map(g => [g.which, g.url, g.model]), [['primary', OPENAI_URL, 'example-model-1'], ['fallback', FALLBACK_URL, 'backup-model']]);
  assert.deepEqual(both[1].keyNames, ['BUSOLA_LLM_FALLBACK_API_KEY']);
  assert.throws(() => resolveGateways({ ...standard, BUSOLA_LLM_FALLBACK_URL: FALLBACK_URL }), /FALLBACK_MODEL is required/);
  assert.throws(() => resolveGateways({ BUSOLA_LLM_FALLBACK_URL: FALLBACK_URL, BUSOLA_LLM_FALLBACK_MODEL: 'x' }), /no primary/);
  assert.equal(gatewayConfigured({ ...standard, BUSOLA_LLM_FALLBACK_URL: 'http://insecure.example' , BUSOLA_LLM_FALLBACK_MODEL: 'x' }), false);
});

test('the gateway key prefers BUSOLA_LLM_API_KEY and accepts the legacy name', () => {
  const env = name => ({ [name]: 'k-' + name });
  const withEnv = (vars, run) => { const saved = {}; for (const k of Object.keys(vars)) { saved[k] = process.env[k]; process.env[k] = vars[k]; } try { return run(); } finally { for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } } };
  withEnv({ ...env('OMNIROUTE_ENDPOINT_TOKEN') }, () => assert.equal(authorizeGateway(), 'k-OMNIROUTE_ENDPOINT_TOKEN'));
  withEnv({ ...env('BUSOLA_LLM_API_KEY'), ...env('OMNIROUTE_ENDPOINT_TOKEN') }, () => assert.equal(authorizeGateway(), 'k-BUSOLA_LLM_API_KEY'));
  withEnv({ BUSOLA_LLM_FALLBACK_API_KEY: 'fb' }, () => assert.equal(authorizeGateway({ keyNames: ['BUSOLA_LLM_FALLBACK_API_KEY'] }), 'fb'));
});

// ---- standard provider requests ----

test('a standard provider gets a plain OpenAI-style request with no router extras', async () => {
  let call;
  const result = await quiet(() => requestSandboxLLM(
    [{ role: 'system', content: 'Travel agent' }, { role: 'user', content: 'Plan a trip' }], undefined,
    { env: standard, authorize: () => 'client-key', maxTokens: 300, reasoningEffort: 'low',
      fetcher: async (url, options) => { call = { url, options, body: JSON.parse(options.body) }; return reply('Where to?'); } }));
  assert.equal(call.url, OPENAI_URL);
  assert.equal(call.options.redirect, 'error');
  assert.equal(call.options.headers.Authorization, 'Bearer client-key');
  assert.equal(call.body.model, 'example-model-1');
  assert.equal(call.body.max_tokens, 300);
  assert.equal(Object.hasOwn(call.body, 'reasoning_effort'), false);
  assert.deepEqual(call.body.messages, [{ role: 'system', content: 'Travel agent' }, { role: 'user', content: 'Plan a trip' }]);
  assert.deepEqual(result, { content: 'Where to?', provider: 'api-example-com', model: 'example-model-1-2026', route: 'example-model-1', requestId: 'chatcmpl-abc123', gateway: 'primary' });
});

test('structured calls follow the configured JSON mode, without Headroom tags', async () => {
  for (const [mode, expected] of [['json_schema', 'json_schema'], ['json_object', 'json_object'], ['none', undefined]]) {
    let body;
    await quiet(() => requestSandboxLLM([{ role: 'user', content: 'DATA {"a":1}' }], undefined, {
      env: { ...standard, BUSOLA_LLM_JSON_MODE: mode }, jsonSchema: { type: 'object' }, authorize: () => 'k',
      fetcher: async (_url, options) => { body = JSON.parse(options.body); return reply('{"ok":true}'); } }));
    assert.equal(body.response_format?.type, expected, mode);
    const user = body.messages.at(-1);
    assert.equal(user.role, 'user');
    assert.equal(user.content, 'DATA {"a":1}');
    // When the provider cannot enforce the schema, the contract is stated to the model instead.
    const system = body.messages.find(m => m.role === 'system');
    if (mode === 'json_schema') assert.equal(system, undefined);
    else assert.match(system.content, /Output schema: \{"type":"object"\}/);
  }
});

test('the foreground combo is selected automatically and cannot be configured as the base route', () => {
  assert.throws(() => resolveGateway({ LOCAL_LLM_URL: LEGACY_GATEWAY_URL, LOCAL_LLM_MODEL: 'busola-ai-foreground-zero-cost' }), /selected automatically/);
});

test('adjacent turns from the same speaker are merged for providers that require alternation', async () => {
  let body;
  await quiet(() => requestSandboxLLM([{ role: 'user', content: 'one' }, { role: 'user', content: 'two' }], undefined, {
    env: standard, authorize: () => 'k', fetcher: async (_url, options) => { body = JSON.parse(options.body); return reply('ok'); } }));
  assert.deepEqual(body.messages, [{ role: 'user', content: 'one\n\ntwo' }]);
});

test('a streaming caller on a standard provider receives one final snapshot', async () => {
  const snapshots = [];
  const result = await quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, {
    env: standard, authorize: () => 'k', taskPurpose: 'foreground', streamResponse: true,
    onContentSnapshot: async snapshot => { snapshots.push(snapshot); return true; },
    fetcher: async (_url, options) => { assert.equal(JSON.parse(options.body).stream, false); return reply('hello'); } }));
  assert.deepEqual(snapshots, [{ content: 'hello', model: 'example-model-1-2026', provider: 'api-example-com' }]);
  assert.equal(result.content, 'hello');
});


test('a provider that omits the model name falls back to the configured model; an invalid one is rejected', async () => {
  const noModel = new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }] }), { status: 200 });
  const result = await quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env: standard, authorize: () => 'k', fetcher: async () => noModel }));
  assert.equal(result.model, 'example-model-1');
  await assert.rejects(() => quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env: standard, authorize: () => 'k', fetcher: async () => reply('hi', { model: 'bad model name' }) })),
    error => sandboxFailureCode(error) === 'gateway_model');
});

test('null tool_calls and function_call (common in standard responses) are accepted; real tool calls are not', async () => {
  const withNulls = new Response(JSON.stringify({ model: 'm', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'hi', tool_calls: null, function_call: null } }] }), { status: 200 });
  assert.equal((await quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env: standard, authorize: () => 'k', fetcher: async () => withNulls }))).content, 'hi');
  const withTool = new Response(JSON.stringify({ model: 'm', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'hi', tool_calls: [{ id: 'x' }] } }] }), { status: 200 });
  await assert.rejects(() => quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env: standard, authorize: () => 'k', fetcher: async () => withTool })),
    error => sandboxFailureCode(error) === 'gateway_shape');
});

test('no gateway configured fails closed without touching the network', async () => {
  await assert.rejects(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env: { DEMO_ENV: 'sandbox' }, fetcher: () => { throw Error('network'); } }),
    error => sandboxFailureCode(error) === 'gateway_config');
});

// ---- fallback ----

const withFallback = { ...standard, BUSOLA_LLM_FALLBACK_URL: FALLBACK_URL, BUSOLA_LLM_FALLBACK_MODEL: 'backup-model' };

test('an unreachable or failing primary falls back to the second gateway with its own key', async () => {
  for (const failure of [async () => { throw Error('connect ECONNREFUSED'); }, async () => new Response('busy', { status: 503 })]) {
    const calls = [];
    const result = await quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, {
      env: withFallback, authorize: () => 'primary-key', authorizeFallback: () => 'fallback-key',
      fetcher: async (url, options) => { calls.push([url, options.headers.Authorization]); return url === OPENAI_URL ? failure() : reply('from backup', { model: 'backup-model' }); } }));
    assert.deepEqual(calls, [[OPENAI_URL, 'Bearer primary-key'], [FALLBACK_URL, 'Bearer fallback-key']]);
    assert.equal(result.content, 'from backup');
    assert.equal(result.gateway, 'fallback');
    assert.equal(result.route, 'backup-model');
  }
});

test('a missing primary key also falls back', async () => {
  const urls = [];
  const result = await quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, {
    env: withFallback, authorize: () => { throw Error('no key'); }, authorizeFallback: () => 'fallback-key',
    fetcher: async url => { urls.push(url); return reply('ok'); } }));
  assert.deepEqual(urls, [FALLBACK_URL]);
  assert.equal(result.gateway, 'fallback');
});

test('integrity failures are not retried on the fallback', async () => {
  const urls = [];
  await assert.rejects(() => quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, {
    env: withFallback, authorize: () => 'k', authorizeFallback: () => 'k2',
    fetcher: async url => { urls.push(url); return new Response('{"choices":[]}', { status: 200 }); } })),
    error => sandboxFailureCode(error) === 'gateway_shape');
  assert.deepEqual(urls, [OPENAI_URL]);
});

test('a cancelled request is not retried on the fallback', async () => {
  const controller = new AbortController();
  const urls = [];
  await assert.rejects(() => quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], controller.signal, {
    env: withFallback, authorize: () => 'k', authorizeFallback: () => 'k2',
    fetcher: async url => { urls.push(url); controller.abort(); throw Error('aborted'); } })),
    error => sandboxFailureCode(error) === 'gateway_unavailable');
  assert.deepEqual(urls, [OPENAI_URL]);
});

test('when both gateways fail, the fallback error is reported', async () => {
  await assert.rejects(() => quiet(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, {
    env: withFallback, authorize: () => 'k', authorizeFallback: () => 'k2',
    fetcher: async () => new Response('down', { status: 502 }) })),
    error => sandboxFailureCode(error) === 'gateway_unavailable' && error.diagnostic?.status === 502);
});
