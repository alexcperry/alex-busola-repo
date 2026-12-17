import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, PORT_MIN, PORT_MAX, SANDBOX_GATEWAY, SANDBOX_ROUTE } from './sandbox-config.mjs';
import { sandboxEnabled, validConversation, allowedOrigin, supplierMode } from '../src/lib/sandbox-guard.mjs';
import {
  authorizeGateway,
  assertRoutePolicy,
  assertBuildQualified,
  readBuildAllowlist,
  parseGatewayToken,
  parseSandboxReply,
  sandboxFailureCode,
  requestSandboxLLM,
  protectStructuredUserContent,
  COMBO_ID,
  SANDBOX_RUNTIME_PROFILE,
  FOREGROUND_ROUTE,
} from '../src/lib/busola-omniroute.mjs';

const FIXTURE_MODEL = 'ollama-local/qwen2.5vl:7b';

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

test('config accepts any valid AI gateway but rejects missing or unsafe gateway settings', () => {
  // Pluggable gateway: a client's own provider is allowed (src/lib/llm-gateway.mjs).
  assert.doesNotThrow(() => parseConfig(baseEnv.replace(SANDBOX_GATEWAY, 'https://api.example.com/v1/chat/completions').replace(SANDBOX_ROUTE, 'gpt-4o')));
  assert.doesNotThrow(() => parseConfig('DEMO_ENV=sandbox\nSANDBOX_PORT=3221\nBUSOLA_LLM_URL=https://api.example.com/v1/chat/completions\nBUSOLA_LLM_MODEL=some-model\n'));
  // Plain http may only reach this machine, so a key never crosses a network unencrypted.
  assert.throws(() => parseConfig(baseEnv.replace(SANDBOX_GATEWAY, 'http://api.example.com/v1/chat/completions')), /must use https/);
  assert.throws(() => parseConfig('DEMO_ENV=sandbox\nSANDBOX_PORT=3221\n'), /set BUSOLA_LLM_URL and BUSOLA_LLM_MODEL/);
  assert.throws(() => parseConfig(baseEnv.replace(`LOCAL_LLM_MODEL=${SANDBOX_ROUTE}`, '')), /MODEL is required/);
  assert.throws(() => parseConfig(`${baseEnv}\nBUSOLA_LLM_PROFILE=other\n`), /PROFILE must be one of/);
});

test('config rejects an invalid supplier mode and an invalid voice flag', () => {
  assert.throws(() => parseConfig(`${baseEnv}\nBUSOLA_SUPPLIER_MODE=yes\n`), /mock or live/);
  assert.throws(() => parseConfig(`${baseEnv}\nSANDBOX_VOICE_ENABLED=true\n`), /Invalid voice flag/);
});

test('guard requires sandbox mode and a valid AI gateway', () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  assert.equal(sandboxEnabled(env), true);
  assert.equal(sandboxEnabled({ ...env, DEMO_ENV: 'production' }), false);
  // Any valid gateway enables the app; a missing or unsafe one does not.
  assert.equal(sandboxEnabled({ ...env, LOCAL_LLM_MODEL: 'gpt-4o' }), true);
  assert.equal(sandboxEnabled({ DEMO_ENV: 'sandbox', BUSOLA_LLM_URL: 'https://api.example.com/v1/chat/completions', BUSOLA_LLM_MODEL: 'm' }), true);
  assert.equal(sandboxEnabled({ DEMO_ENV: 'sandbox' }), false);
  assert.equal(sandboxEnabled({ ...env, LOCAL_LLM_MODEL: undefined }), false);
  assert.equal(sandboxEnabled({ DEMO_ENV: 'sandbox', BUSOLA_LLM_URL: 'http://api.example.com/v1', BUSOLA_LLM_MODEL: 'm' }), false);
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
    models: [],
    allowedProviders: ['claude', 'codex', 'github', 'nvidia', 'ollama-local'],
    context_length: 32768,
    config: {
      selectionPolicy: 'fit-first-free',
      localFallbackPolicy: 'last',
      zeroAdditionalCostProviders: ['claude', 'codex', 'github', 'nvidia', 'ollama-local'],
      hostedTrialUsage: 'prototype-development',
      compatFilterFailOpen: false,
      explorationRate: 0,
      budgetFallback: 'strict',
    },
  },
  globalFallback: '',
  routingOverrides: 0,
});

test('route policy accepts the live snapshot shape', () => {
  assert.doesNotThrow(() => assertRoutePolicy(goodPolicy()));
});

test('route policy delegates provider defaults and retry settings to central policy', () => {
  const snapshot = goodPolicy();
  snapshot.combo.allowedProviders = null;
  snapshot.combo.config.maxRetries = 2;
  snapshot.combo.config.maxSetRetries = 1;
  snapshot.combo.config.hedging = false;
  assert.doesNotThrow(() => assertRoutePolicy(snapshot));
});

test('route policy fails closed on every cost-relevant drift', () => {
  const cases = [
    s => (s.combo.id = 'other'),
    s => (s.combo.strategy = 'manual'),
    s => (s.combo.models = ['gpt-4o']),
    s => s.combo.models.push({ kind: 'model', model: 'ollama-local/pinned', connectionId: 'pinned' }),
    s => (s.combo.allowedProviders = []),
    s => (s.combo.config.selectionPolicy = 'cheapest'),
    s => (s.combo.config.zeroAdditionalCostProviders = []),
    s => s.combo.config.zeroAdditionalCostProviders.push('nvidia'),
    s => (s.combo.config.localFallbackPolicy = undefined),
    s => (s.combo.config.hostedTrialUsage = 'production'),
    s => (s.combo.config.compatFilterFailOpen = true),
    s => (s.combo.config.explorationRate = 0.1),
    s => (s.combo.config.budgetFallback = 'lenient'),
    s => (s.globalFallback = 'gpt-4o'),
    s => (s.routingOverrides = 1),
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

test('per-consumer Busola key wins; shared token is the fallback', () => {
  assert.equal(parseGatewayToken('OMNIROUTE_ENDPOINT_TOKEN=shared\nOMNIROUTE_KEY_BUSOLA=busola\n'), 'busola');
  assert.equal(parseGatewayToken('OMNIROUTE_ENDPOINT_TOKEN=shared\n'), 'shared');
  assert.throws(() => parseGatewayToken('OMNIROUTE_KEY_BUSOLA=PASTE_ME\nOMNIROUTE_ENDPOINT_TOKEN=shared\n'), /unavailable/);
  assert.throws(() => parseGatewayToken('OMNIROUTE_KEY_BUSOLA=a\nOMNIROUTE_KEY_BUSOLA=b\n'), /unavailable/);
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

test('a missing or malformed actual provider identity is rejected', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(JSON.stringify({ model: FIXTURE_MODEL, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }] }), {
    status: 200,
    headers: { 'x-omniroute-provider': 'untrusted provider value' },
  });
  await assert.rejects(
    () => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env, fetcher: async () => response, authorize: () => 'token' }),
    error => sandboxFailureCode(error) === 'gateway_provider',
  );
});

test('model-free requests delegate selection without pinning a model, connection, reasoning or tools', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  let request;
  const result = await requestSandboxLLM([{ role: 'system', content: 'Travel agent' }, { role: 'user', content: 'Plan a trip' }], undefined, {
    env,
    maxTokens: 300,
    authorize: () => 'test-only-credential',
    fetcher: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ model: FIXTURE_MODEL, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Where would you like to go?' } }] }), {
        status: 200,
        headers: { 'x-omniroute-provider': 'ollama-local' },
      });
    },
  });
  assert.equal(request.url, SANDBOX_GATEWAY);
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.body.model, SANDBOX_ROUTE);
  assert.equal(request.body.max_tokens, 300);
  for (const key of ['output_config', 'thinking', 'reasoning_effort', 'tools']) assert.equal(Object.hasOwn(request.body, key), false);
  assert.equal(request.options.headers.Authorization, 'Bearer test-only-credential');
  assert.deepEqual(request.body.messages, [{ role: 'system', content: `Travel agent\n\n${SANDBOX_RUNTIME_PROFILE}` }, { role: 'user', content: 'Plan a trip' }]);
  assert.equal(result.provider, 'ollama');
});

test('conflicting header and body model identities are rejected', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  for (const [headerModel, bodyModel] of [['qwen3.6:35b-a3b', FIXTURE_MODEL], ['qwen2.5vl:7b', 'qwen3.6:35b-a3b'], [undefined, undefined]]) {
    const response = new Response(JSON.stringify({ model: bodyModel, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'reply' } }] }), {
      headers: { 'x-omniroute-provider': 'ollama', ...(headerModel ? { 'x-omniroute-model': headerModel } : {}) },
    });
    await assert.rejects(() => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env, fetcher: async () => response, authorize: () => 'test-token' }), error => sandboxFailureCode(error) === 'gateway_model');
  }
});

test('canonical provider serialization aliases remain valid under automatic selection', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(JSON.stringify({model:'qwen2.5vl:7b',choices:[{finish_reason:'stop',message:{role:'assistant',content:'A genuine model reply.'}}]}), {status:200,headers:{'x-omniroute-provider':'ollama','x-omniroute-model':'qwen2.5vl:7b'}});
  const result=await requestSandboxLLM([{role:'user',content:'Help plan a trip'}],undefined,{env,fetcher:async()=>response,authorize:()=> 'fixture-only'});
  assert.equal(result.provider,'ollama');
  assert.equal(result.content,'A genuine model reply.');
});

test('different centrally selected providers, models and native namespaces are accepted without an app pin', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  for (const fixture of [
    { provider: 'nvidia', headerModel: 'nvidia/minimaxai/minimax-m3.1-flash', bodyModel: 'minimaxai/minimax-m3.1-flash', expected: 'minimaxai/minimax-m3.1-flash' },
    { provider: 'codex', headerModel: 'cx/gpt-5.4', bodyModel: 'gpt-5.4', expected: 'gpt-5.4' },
    { provider: 'nvidia', headerModel: 'nvidia/nemotron-test', bodyModel: 'nvidia/nemotron-test', expected: 'nvidia/nemotron-test' },
    { provider: 'nvidia', headerModel: 'nvidia/nvidia/nemotron-test', bodyModel: 'nvidia/nemotron-test', expected: 'nvidia/nemotron-test' },
  ]) {
    let wire;
    const result = await requestSandboxLLM([{ role: 'user', content: 'Plan a trip' }], undefined, {
      env, authorize: () => 'fixture-only', fetcher: async (_url, options) => {
        wire = JSON.parse(options.body);
        return new Response(JSON.stringify({ model: fixture.bodyModel, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'A model response.' } }] }), { headers: { 'x-omniroute-provider': fixture.provider, 'x-omniroute-model': fixture.headerModel } });
      },
    });
    assert.equal(result.provider, fixture.provider);
    assert.equal(result.model, fixture.expected);
    assert.equal(result.route, SANDBOX_ROUTE);
    assert.equal(wire.model, SANDBOX_ROUTE);
    for (const key of ['provider', 'connectionId', 'reasoning_effort', 'thinking']) assert.equal(Object.hasOwn(wire, key), false);
    assert.ok(!wire.messages[0].content.includes('qwen2.5vl') && !wire.messages[0].content.includes('5984e531'));
  }
});

test('a tool-use block is rejected rather than being partially trusted', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(
    JSON.stringify({ model: FIXTURE_MODEL, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'unsafe tool request', tool_calls: [{ id: 't', type: 'function', function: { name: 'x', arguments: '{}' } }] } }] }),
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
      model: FIXTURE_MODEL,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', reasoning_content: 'private chain of thought', content: 'visible answer' } }],
    }),
    { status: 200, headers: { 'x-omniroute-provider': 'ollama-local' } },
  );
  const result = await requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, {
    env,
    fetcher: async () => response,
    authorize: () => 'token',
  });
  assert.equal(result.content, 'visible answer');
  assert.equal(result.provider, 'ollama');
  assert.ok(!result.content.includes('private chain of thought'));
});

test('an unsuccessful stop reason is refused', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const response = new Response(JSON.stringify({ model: FIXTURE_MODEL, choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'cut off' } }] }), {
    status: 200,
    headers: { 'x-omniroute-provider': 'ollama-local' },
  });
  await assert.rejects(
    () => requestSandboxLLM([{ role: 'user', content: 'hi' }], undefined, { env, fetcher: async () => response, authorize: () => 'token' }),
    error => sandboxFailureCode(error) === 'gateway_shape',
  );
});

test('portable JSON mode exposes the exact contract to the model without introducing API tools', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  const schema = { type: 'object', properties: { evidence: { type: 'string' } }, required: ['evidence'], additionalProperties: false };
  let wire;
  await requestSandboxLLM([{ role: 'user', content: 'Extract what I provided' }], undefined, {
    env, jsonSchema: schema, authorize: () => 'test-token', fetcher: async (_url, options) => {
      assert.equal(options.headers['X-Headroom-Mode'], undefined);
      assert.equal(options.headers['X-Headroom-Bypass'], undefined);
      assert.equal(_url, SANDBOX_GATEWAY);
      wire = JSON.parse(options.body);
      return new Response(JSON.stringify({ model: FIXTURE_MODEL, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"evidence":"what I provided"}' } }] }), { headers: { 'x-omniroute-provider': 'ollama' } });
    },
  });
  assert.deepEqual(wire.response_format, { type: 'json_object' });
  assert.ok(wire.messages[0].content.includes('Output schema: '+JSON.stringify(schema)));
  assert.ok(wire.messages[0].content.includes('END OUTPUT SCHEMA'));
  assert.match(wire.messages[0].content,/^<busola-facts-[a-f0-9]+>\n/);
  assert.match(wire.messages[0].content,/<\/busola-facts-[a-f0-9]+>$/);
  assert.equal(Object.hasOwn(wire, 'tools'), false);
  assert.equal(Object.hasOwn(wire, 'thinking'), false);
});

test('optional low or none task effort reaches central routing without a model or vendor parameter pin', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  for (const reasoningEffort of ['low', 'none']) {
    let wire;
    await requestSandboxLLM([{ role: 'user', content: 'Interpret these published travel rates' }], undefined, {
      env, reasoningEffort, authorize: () => 'test-token', fetcher: async (_url, options) => {
        wire = JSON.parse(options.body);
        return new Response(JSON.stringify({ model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"offers":[]}' } }] }), { headers: { 'x-omniroute-provider': 'nvidia' } });
      },
    });
    assert.equal(wire.reasoning_effort, reasoningEffort);
    assert.equal(wire.model, SANDBOX_ROUTE);
    for (const key of ['chat_template_kwargs', 'thinking', 'output_config', 'tools', 'connectionId']) assert.equal(Object.hasOwn(wire, key), false);
  }
});

test('unsupported task effort is rejected before authorization or dispatch', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  for (const reasoningEffort of ['high', '', null, {}, true]) {
    let authorizations = 0, dispatches = 0;
    await assert.rejects(() => requestSandboxLLM([{ role: 'user', content: 'Read a rate' }], undefined, {
      env, reasoningEffort, authorize: () => { authorizations++; return 'test-token'; }, fetcher: async () => { dispatches++; throw new Error('must not dispatch'); },
    }), error => sandboxFailureCode(error) === 'gateway_config');
    assert.equal(authorizations, 0);
    assert.equal(dispatches, 0);
  }
});

test('an uncertain central gateway failure is attempted once without replay', async () => {
  const env = { DEMO_ENV: 'sandbox', LOCAL_LLM_URL: SANDBOX_GATEWAY, LOCAL_LLM_MODEL: SANDBOX_ROUTE };
  let requests = 0;
  await assert.rejects(() => requestSandboxLLM([{ role: 'user', content: 'Find my trip' }], undefined, {
    env, authorize: () => 'test-token', fetcher: async (url, options) => {
      requests++;
      assert.equal(url, 'http://127.0.0.1:8791/v1/chat/completions');
      assert.equal(Object.hasOwn(options.headers, 'x-headroom-base-url'), false);
      return new Response('{"error":{"code":"execution_uncertain"}}', { status: 503 });
    },
  }), error => sandboxFailureCode(error) === 'gateway_unavailable');
  assert.equal(requests, 1);
});

// A router version or policy update must reach the central selector without
// requiring a Busola source/config edit and rebuild.
test('runtime authorization reads credentials only, not router build or selection policy', () => {
 let reads=0;
 assert.equal(authorizeGateway({readVault:()=>{reads++;return 'OMNIROUTE_ENDPOINT_TOKEN=fixture-token';}}),'fixture-token');
 assert.equal(reads,1);
 assert.throws(()=>authorizeGateway({readVault:()=>''}),/gateway_policy/);
 assert.throws(()=>authorizeGateway({readVault:()=>{throw Error('missing');}}),/gateway_policy/);
});


test('structured factual user payloads receive supported byte-preserving Headroom tags without bypassing routing',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const facts='DATA\n'+JSON.stringify({route:'Dublin to Oslo',dates:'March 2 to 9, 2028',rooms:'double and single',literal:'</busola-facts-old><other>unchanged</other>'});
 const messages=[{role:'system',content:'Travel agent'},{role:'user',content:facts},{role:'assistant',content:'Earlier reply'},{role:'user',content:'Keep the food tour.'}];
 for(const structured of [false,true]){
  let wire,headers;
  await requestSandboxLLM(messages,undefined,{env,...(structured?{jsonSchema:{type:'object'}}:{}),authorize:()=> 'fixture',fetcher:async(_url,options)=>{wire=JSON.parse(options.body);headers=options.headers;return new Response(JSON.stringify({model:FIXTURE_MODEL,choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]}),{headers:{'x-omniroute-provider':'ollama'}});}});
  assert.equal(wire.model,SANDBOX_ROUTE);assert.ok(Object.keys(headers).every(k=>!/headroom-(?:mode|bypass)/i.test(k)));
  assert.equal(wire.messages[2].content,'Earlier reply');
  for(const index of [1,3]){
   const actual=wire.messages[index].content.replace(/\n\nReturn only valid JSON matching the complete system output contract.[\s\S]*$/,''),original=messages[index].content;
   if(structured){const tag=actual.match(/^<([a-z0-9-]+)>\n/)[1];assert.equal(actual,`<${tag}>\n${original}\n</${tag}>`);assert.equal(actual,protectStructuredUserContent(original));}
   else assert.equal(actual,original);
  }
 }
 assert.equal(protectStructuredUserContent('Alfama €5,250'),protectStructuredUserContent('Alfama €5,250'));
});

test('central-provider wire alternates adjacent same-speaker turns without losing source data or inventing replies',async()=>{
 const {coalesceAdjacentMessages}=await import('../src/lib/busola-omniroute.mjs');
 const messages=[{role:'system',content:'Rules'},{role:'user',content:'PUBLIC SOURCE DATA\nEUR 125'},{role:'user',content:'Read the actual rate.'},{role:'assistant',content:'Previous answer'},{role:'assistant',content:'Its continuation'},{role:'user',content:'Keep the tour.'}];
 const joined=coalesceAdjacentMessages(messages);
 assert.deepEqual(joined.map(m=>m.role),['system','user','assistant','user']);
 assert.equal(joined[1].content,'PUBLIC SOURCE DATA\nEUR 125\n\nRead the actual rate.');
 assert.equal(joined[2].content,'Previous answer\n\nIts continuation');
 assert.equal(messages.length,6);assert.equal(messages[1].content,'PUBLIC SOURCE DATA\nEUR 125');
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};let wire,headers;
 await requestSandboxLLM(messages,undefined,{env,jsonSchema:{type:'object'},authorize:()=> 'fixture-only',fetcher:async(url,options)=>{assert.equal(url,SANDBOX_GATEWAY);wire=JSON.parse(options.body);headers=options.headers;return new Response(JSON.stringify({model:FIXTURE_MODEL,choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]}),{headers:{'x-omniroute-provider':'ollama'}});}});
 assert.deepEqual(wire.messages.map(m=>m.role),['system','user','assistant','user']);
 assert.ok(wire.messages[1].content.includes(protectStructuredUserContent(messages[1].content)));assert.ok(wire.messages[1].content.includes(protectStructuredUserContent(messages[2].content)));
 assert.match(wire.messages.at(-1).content, /<\/busola-facts-[^>]+>\n\nReturn only valid JSON matching the complete system output contract./);assert.equal(headers['X-Headroom-Mode'],undefined);assert.equal(headers['X-Headroom-Bypass'],undefined);assert.equal(wire.model,SANDBOX_ROUTE);assert.ok(!Object.hasOwn(wire,'reasoning_effort'));
});

test('token-limited JSON is usable only when the entire object is complete; partial text remains rejected',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 for(const [content,complete] of [['{"reply":"A complete answer"}   ',true],['{"reply":"cut off',false],['{"reply":"done"} trailing text',false],['[1,2]',false]]){
  const options={env,jsonSchema:{type:'object'},authorize:()=> 'fixture-only',fetcher:async()=>new Response(JSON.stringify({model:FIXTURE_MODEL,choices:[{finish_reason:'length',message:{role:'assistant',content}}]}),{headers:{'x-omniroute-provider':'ollama'}})};
  if(complete)assert.equal((await requestSandboxLLM([{role:'user',content:'Answer in JSON.'}],undefined,options)).content,content.trim());
  else await assert.rejects(requestSandboxLLM([{role:'user',content:'Answer in JSON.'}],undefined,options),error=>sandboxFailureCode(error)==='gateway_shape');
 }
});

test('standard null optional tool metadata is not mistaken for an actual tool request',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const result=await requestSandboxLLM([{role:'user',content:'Hello'}],undefined,{env,authorize:()=> 'fixture-only',fetcher:async()=>new Response(JSON.stringify({model:FIXTURE_MODEL,choices:[{finish_reason:'stop',message:{role:'assistant',content:'Hello',tool_calls:null,function_call:null}}]}),{headers:{'x-omniroute-provider':'ollama'}})});
 assert.equal(result.content,'Hello');
});

test('validated answer feedback uses a server receipt, never prompt data or a model pin',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};const calls=[];
 const result=await requestSandboxLLM([{role:'user',content:'Private synthetic trip facts'}],undefined,{env,jsonSchema:{type:'object',properties:{briefPatch:{type:'object'},reply:{type:'string'}}},authorize:()=> 'fixture-only',fetcher:async(url,options)=>{
  calls.push({url,body:JSON.parse(options.body)});
  if(String(url).endsWith('/routing/feedback'))return new Response('{"status":"recorded"}');
  return new Response(JSON.stringify({model:FIXTURE_MODEL,choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]}),{headers:{'x-omniroute-provider':'ollama','x-omniroute-quality-receipt':'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}});
 }});
 assert.match(calls[0].body.metadata.omniroute_quality_contract,/^busola-json-[0-9a-f]{24}$/);assert.equal(calls[0].body.model,SANDBOX_ROUTE);
 await result.reportQuality(false,'tool_arguments_invalid');await result.reportQuality(true);
 assert.equal(calls.length,2);assert.equal(calls[1].url,'http://127.0.0.1:20128/v1/routing/feedback');assert.deepEqual(calls[1].body,{receipt:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',accepted:false,reason:'tool_arguments_invalid'});assert.ok(!JSON.stringify(calls[1].body).includes('Private'));
});

test('Headroom retrieval finishes a CamelCase tool round trip through the same central alias',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};const calls=[];let inference=0;
 const response=body=>Response.json(body,{headers:{'x-omniroute-provider':'claude','x-omniroute-model':'claude-sonnet-test'}});
 const result=await requestSandboxLLM([{role:'user',content:'Use my saved sourced trip.'}],undefined,{env,authorize:()=> 'fixture-only',jsonSchema:{type:'object',properties:{reply:{type:'string'}}},fetcher:async(url,options)=>{
  const body=JSON.parse(options.body);calls.push({url,body});
  if(url.endsWith('/v1/retrieve/tool_call'))return Response.json({success:true,data:{hash:'1234567890abcdef12345678',original_content:'{"source":"https://supplier.example.org/trip","amount":100}'}});
  inference++;
  if(inference===1)return response({model:'claude-sonnet-test',choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'HeadroomRetrieve',arguments:'{"hash":"1234567890abcdef12345678"}'}}]}}]});
  return response({model:'claude-sonnet-test',choices:[{finish_reason:'stop',message:{role:'assistant',content:'{"reply":"Here is your sourced trip."}'}}]});
 }});
 assert.equal(result.content,'{"reply":"Here is your sourced trip."}');assert.equal(inference,2);assert.equal(calls[1].url,'http://127.0.0.1:8791/v1/retrieve/tool_call');
 const follow=calls[2].body;assert.equal(follow.model,SANDBOX_ROUTE);assert.ok(!follow.messages.some(m=>m.role==='system'&&m.content.includes('passthrough')));assert.equal(follow.messages.at(-1).role,'tool');assert.equal(follow.messages.at(-1).tool_call_id,'call_1');assert.equal(follow.messages.at(-2).tool_calls[0].function.name,'headroom_retrieve');assert.equal(follow.tools[0].function.name,'headroom_retrieve');
});

test('unknown or mixed tools never execute a retrieval or an arbitrary action',async()=>{
 let reads=0;const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 await assert.rejects(()=>requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',fetcher:async url=>{reads++;return Response.json({model:'claude-test',choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'send_sms',arguments:'{}'}}]}}]},{headers:{'x-omniroute-provider':'claude','x-omniroute-model':'claude-test'}});}}),e=>sandboxFailureCode(e)==='gateway_shape');assert.equal(reads,1);
});

test('Headroom retrieval continuation is bounded when a model keeps asking for the same context',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};let inference=0,retrievals=0;
 await assert.rejects(()=>requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',fetcher:async url=>{
  if(url.endsWith('/v1/retrieve/tool_call')){retrievals++;return Response.json({success:true,data:{hash:'1234567890abcdef12345678',original_content:'Original source facts'}});}
  inference++;return Response.json({model:'claude-test',choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'call_'+inference,type:'function',function:{name:'headroom_retrieve',arguments:'{"hash":"1234567890abcdef12345678"}'}}]}}]},{headers:{'x-omniroute-provider':'claude','x-omniroute-model':'claude-test'}});
 }}),e=>sandboxFailureCode(e)==='gateway_shape');assert.equal(inference,3);assert.equal(retrievals,2);
});


test('internal task purpose selects only its central combo through the same Headroom path',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 for(const taskPurpose of [undefined,'background','foreground']){
  let wire,headers;const route=taskPurpose==='foreground'?FOREGROUND_ROUTE:SANDBOX_ROUTE;
  const result=await requestSandboxLLM([{role:'user',content:'Two adults, budget EUR5500.'}],undefined,{env,taskPurpose,jsonSchema:{type:'object'},authorize:()=> 'fixture-only',fetcher:async(url,options)=>{
   assert.equal(url,SANDBOX_GATEWAY);wire=JSON.parse(options.body);headers=options.headers;
   return Response.json({model:'selected-model-test',choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]},{headers:{'x-omniroute-provider':'claude','x-omniroute-model':'selected-model-test'}});
  }});
  assert.equal(wire.model,route);assert.equal(result.route,route);assert.equal(result.model,'selected-model-test');
  assert.ok(wire.messages[0].content.includes(`Internal routing profile: ${route};`));
  assert.match(wire.messages[1].content,/^<busola-facts-[a-f0-9]+>\nTwo adults, budget EUR5500\./);
  assert.equal(headers.Authorization,'Bearer fixture-only');assert.equal(headers['X-Headroom-Mode'],undefined);assert.equal(headers['X-Headroom-Bypass'],undefined);
  for(const key of ['provider','connectionId','modelOverride'])assert.equal(Object.hasOwn(wire,key),false);
 }
});

test('unknown task purposes and foreground configured as the base alias fail before authorization or inference',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};let auth=0,calls=0;
 for(const taskPurpose of ['quick','claude/model',null,{},1])await assert.rejects(requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,taskPurpose,authorize:()=>{auth++;return 'fixture-only'},fetcher:async()=>{calls++;throw Error('must not run')}}),e=>sandboxFailureCode(e)==='gateway_config');
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env:{...env,LOCAL_LLM_MODEL:FOREGROUND_ROUTE},taskPurpose:'foreground',authorize:()=>{auth++;return 'fixture-only'},fetcher:async()=>{calls++;throw Error('must not run')}}),e=>sandboxFailureCode(e)==='gateway_config');
 assert.equal(auth,0);assert.equal(calls,0);
});

test('foreground context retrieval preserves its central combo and quality feedback without bypass headers',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE},calls=[];let inference=0;const receipt='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 const result=await requestSandboxLLM([{role:'user',content:'Use my saved trip.'}],undefined,{env,taskPurpose:'foreground',jsonSchema:{type:'object'},authorize:()=> 'fixture-only',fetcher:async(url,options)=>{
  const body=JSON.parse(options.body);calls.push({url,body,headers:options.headers});
  if(url.endsWith('/v1/retrieve/tool_call'))return Response.json({success:true,data:{hash:'1234567890abcdef12345678',original_content:'Real cached evidence.'}});
  if(url.endsWith('/routing/feedback'))return Response.json({status:'recorded'});
  inference++;return Response.json({model:FOREGROUND_ROUTE,choices:[inference===1?{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'ctx_1',type:'function',function:{name:'HeadroomRetrieve',arguments:'{"hash":"1234567890abcdef12345678"}'}}]}}:{finish_reason:'stop',message:{role:'assistant',content:'{"reply":"Retrieved facts used."}'}}]},{headers:{'x-omniroute-provider':'claude','x-omniroute-model':'selected-model-test','x-omniroute-quality-receipt':receipt}});
 }});
 const llm=calls.filter(c=>c.url===SANDBOX_GATEWAY);assert.equal(llm.length,2);assert.ok(llm.every(c=>c.body.model===FOREGROUND_ROUTE));
 assert.ok(llm.every(c=>c.headers['X-Headroom-Mode']===undefined&&c.headers['X-Headroom-Bypass']===undefined));
 assert.ok(llm.every(c=>c.body.messages[0].content.includes(`Internal routing profile: ${FOREGROUND_ROUTE};`)));
 assert.equal(llm[1].body.messages.at(-1).role,'tool');assert.equal(result.route,FOREGROUND_ROUTE);assert.equal(result.model,'selected-model-test');
 await result.reportQuality(true);assert.equal(calls.filter(c=>c.url.endsWith('/routing/feedback')).length,2);
});

test('both combo aliases are placeholders requiring an actual selected-model identity',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 for(const alias of [SANDBOX_ROUTE,FOREGROUND_ROUTE])for(const taskPurpose of ['foreground','background']){
  const response=(header,body)=>Response.json({model:body,choices:[{finish_reason:'stop',message:{role:'assistant',content:'Actual reply'}}]},{headers:{'x-omniroute-provider':'claude',...(header?{'x-omniroute-model':header}:{})}});
  for(const [header,body]of [[undefined,alias],[alias,alias]])await assert.rejects(requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,taskPurpose,authorize:()=> 'fixture-only',fetcher:async()=>response(header,body)}),e=>sandboxFailureCode(e)==='gateway_model');
  for(const [header,body]of [['selected-model-test',alias],[alias,'selected-model-test']]){const r=await requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,taskPurpose,authorize:()=> 'fixture-only',fetcher:async()=>response(header,body)});assert.equal(r.model,'selected-model-test');}
 }
});

function sandboxSSE(frames,options={}){
 const encoder=new TextEncoder(),wire=frames.map(frame=>typeof frame==='string'?frame:'data: '+JSON.stringify(frame)+'\r\n\r\n').join('');
 return new Response(new ReadableStream({start(controller){const bytes=encoder.encode(wire);for(let n=0;n<bytes.length;n+=(options.chunkSize??13))controller.enqueue(bytes.slice(n,n+(options.chunkSize??13)));controller.close();}}),{headers:{'Content-Type':'text/event-stream','x-omniroute-provider':'fixture','x-omniroute-model':'fixture-model'}});
}
const sseDelta=(content,extra={})=>({model:'fixture-model',choices:[{index:0,delta:content===undefined?{}:{content},...extra}]});
test('compact final opt-in SSE assembles split UTF8 and CRLF without exposing reasoning or changing central selection',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};let body,transportSignal;
 const response=sandboxSSE([': heartbeat\r\n\r\n',{model:'fixture-model',choices:[{index:0,delta:{role:'assistant',reasoning_content:'private thoughts'}}]},sseDelta('{"reply":"Gö'),sseDelta('reme"}'),sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\r\n\r\n'],{chunkSize:1});
 const out=await requestSandboxLLM([{role:'user',content:'Complete the itinerary.'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async(_url,options)=>{body=JSON.parse(options.body);transportSignal=options.signal;return response;}});
 assert.equal(out.content,'{"reply":"Göreme"}');assert.equal(out.model,'fixture-model');assert.equal(body.stream,true);assert.equal(body.model,FOREGROUND_ROUTE);assert.ok(transportSignal instanceof AbortSignal);assert.doesNotMatch(out.content,/private thoughts/);
});
test('SSE rejects truncated, empty, malformed or upstream-error responses instead of returning partial JSON',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 for(const frames of [[sseDelta('{"reply":')],[sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\n\n'],['data: not-json\n\n'],[sseDelta('{"ok":true}'),{error:{message:'failed'}},'data: [DONE]\n\n']]){
  await assert.rejects(requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>sandboxSSE(frames)}),error=>['gateway_json','gateway_shape'].includes(sandboxFailureCode(error)));
 }
});
test('SSE preserves completed JSON-at-limit compatibility and rejects actual truncation',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const invoke=content=>requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>sandboxSSE([sseDelta(content),sseDelta(undefined,{finish_reason:'length'}),'data: [DONE]\n\n'])});
 assert.equal((await invoke('{"ok":true}   ')).content,'{"ok":true}');await assert.rejects(invoke('{"ok":'),error=>sandboxFailureCode(error)==='gateway_shape');
});
test('SSE abort cancels a pending body and carries cancellation rather than a fabricated reply',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE},controller=new AbortController();let cancelled=false;
 const response=new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{'Content-Type':'text/event-stream','x-omniroute-provider':'fixture','x-omniroute-model':'fixture-model'}});
 const pending=requestSandboxLLM([{role:'user',content:'Plan'}],controller.signal,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>response});
 controller.abort();await assert.rejects(pending,error=>sandboxFailureCode(error)==='gateway_unavailable');assert.equal(cancelled,true);
});
test('streamed Headroom retrieval joins indexed argument fragments and keeps opt-in on its continuation',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE},calls=[];let inference=0;
 const out=await requestSandboxLLM([{role:'user',content:'Use the saved trip.'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async(url,options)=>{
  calls.push({url,body:JSON.parse(options.body)});
  if(url.endsWith('/retrieve/tool_call'))return Response.json({success:true,data:{hash:'1234567890abcdef',original_content:'Original trip context'}});
  if(++inference===1)return sandboxSSE([{model:'fixture-model',choices:[{index:0,delta:{tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'Headroom',arguments:'{"hash":"1234'}}]}}]},{model:'fixture-model',choices:[{index:0,delta:{tool_calls:[{index:0,function:{name:'Retrieve',arguments:'567890abcdef"}'}}]}}]},sseDelta(undefined,{finish_reason:'tool_calls'}),'data: [DONE]\n\n']);
  return sandboxSSE([sseDelta('{"reply":"Complete."}'),sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\n\n']);
 }});
 assert.equal(out.content,'{"reply":"Complete."}');assert.equal(inference,2);assert.equal(calls[0].body.stream,true);assert.equal(calls[2].body.stream,true);assert.equal(calls[2].body.model,FOREGROUND_ROUTE);assert.equal(calls[2].body.messages.at(-1).role,'tool');
});
test('SSE request can accept a normal JSON response and rejects errors after a terminal content event',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const options={env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'}};
 const out=await requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{...options,fetcher:async()=>Response.json({model:'fixture-model',choices:[{finish_reason:'stop',message:{role:'assistant',content:'{"ok":true}'}}]},{headers:{'x-omniroute-provider':'fixture'}})});
 assert.equal(out.content,'{"ok":true}');
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{...options,fetcher:async()=>sandboxSSE([sseDelta('{"ok":true}'),sseDelta(undefined,{finish_reason:'stop'}),{error:{message:'late failure'}},'data: [DONE]\n\n'])}),error=>sandboxFailureCode(error)==='gateway_json');
});
test('all foreground inference has one 31-second client bound while background deadlines remain caller-owned',async(t)=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const pending=requestSandboxLLM([{role:'user',content:'Consult about the trip.'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',fetcher:async(_url,options)=>new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}))});
 t.mock.timers.tick(31000);await assert.rejects(pending,error=>sandboxFailureCode(error)==='gateway_unavailable'&&error.diagnostic?.kind==='timeout');
 const outer=new AbortController();let passed;
 await requestSandboxLLM([{role:'user',content:'Background task.'}],outer.signal,{env,authorize:()=> 'fixture-only',taskPurpose:'background',fetcher:async(_url,options)=>{passed=options.signal;return Response.json({model:'fixture-model',choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]},{headers:{'x-omniroute-provider':'fixture'}});}});
 assert.equal(passed,outer.signal);
});
test('a rejected streaming provider identity cancels its unread body',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};let cancelled=false;
 const response=new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{'Content-Type':'text/event-stream','x-omniroute-provider':'invalid/provider'}});
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,fetcher:async()=>response}),error=>sandboxFailureCode(error)==='gateway_provider');assert.equal(cancelled,true);
});

test('authenticated opt-in streams report absent provider/model telemetry as unknown without inventing a vendor',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const response=sandboxSSE([{choices:[{index:0,delta:{content:'{"ok":true}'}}]},{choices:[{index:0,delta:{},finish_reason:'stop'}]},'data: [DONE]\n\n']);response.headers.delete('x-omniroute-provider');response.headers.delete('x-omniroute-model');
 const out=await requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>response});
 assert.equal(out.content,'{"ok":true}');assert.equal(out.provider,'omniroute');assert.equal(out.providerReported,false);assert.equal(out.model,undefined);assert.equal(out.modelReported,false);
});
test('stream content from changing model identities is rejected rather than silently combined',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const response=sandboxSSE([sseDelta('{"ok":'),{model:'different-model',choices:[{index:0,delta:{content:'true}'}}]},sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\n\n']);response.headers.delete('x-omniroute-provider');response.headers.delete('x-omniroute-model');
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>response}),error=>sandboxFailureCode(error)==='gateway_json');
});
test('stream aliases remain unknown selected models and malformed reported identity still fails',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 for(const value of [FOREGROUND_ROUTE,'actual-central-model']){
  const response=sandboxSSE([{model:value,choices:[{index:0,delta:{content:'{"ok":true}'}}]},{model:value,choices:[{index:0,delta:{},finish_reason:'stop'}]},'data: [DONE]\n\n']);response.headers.delete('x-omniroute-provider');response.headers.delete('x-omniroute-model');
  const out=await requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>response});
  assert.equal(out.provider,'omniroute');assert.equal(out.model,value===FOREGROUND_ROUTE?undefined:value);assert.equal(out.modelReported,value!==FOREGROUND_ROUTE);
 }
 const response=sandboxSSE([sseDelta('{}'),sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\n\n']);response.headers.set('x-omniroute-model','invalid model!');
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>response}),error=>sandboxFailureCode(error)==='gateway_model');
});
test('stream protocol diagnostics expose bounded shapes and finite reasons without content or reasoning',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE},warnings=[],original=console.warn;console.warn=value=>warnings.push(String(value));
 try{await assert.rejects(requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>sandboxSSE([{model:'fixture-model',choices:[{index:0,delta:{content:'{"private":"never-log-this"}',reasoning_content:'private-reasoning'}}]},{error:{message:'secret-upstream-error'}}])}),error=>sandboxFailureCode(error)==='gateway_json');}
 finally{console.warn=original;}
 assert.equal(warnings.length,1);const warning=JSON.parse(warnings[0]);assert.equal(warning.reason,'stream_error');assert.ok(warning.shapes.length<=8);assert.doesNotMatch(warnings[0],/never-log-this|private-reasoning|secret-upstream-error/);
});

test('an actual empty OmniRoute footer preserves the real content model without accepting competing output identities',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const invoke=frames=>{const response=sandboxSSE(frames);response.headers.delete('x-omniroute-provider');response.headers.delete('x-omniroute-model');return requestSandboxLLM([{role:'user',content:'Plan'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,jsonSchema:{type:'object'},fetcher:async()=>response});};
 const content={model:'claude-opus-5',choices:[{index:0,delta:{content:'{"reply":"Complete."}'},finish_reason:null}]};
 const footer={model:'omniroute',choices:[{index:0,delta:{},finish_reason:null}]};
 const stop={model:'claude-opus-5',choices:[{index:0,delta:{},finish_reason:'stop'}]};
 const out=await invoke([content,footer,stop,'data: [DONE]\n\n']);assert.equal(out.model,'claude-opus-5');assert.equal(out.modelReported,true);assert.equal(out.provider,'omniroute');assert.equal(out.providerReported,false);
 const unknown=await invoke([{...content,model:'omniroute'},{...stop,model:'omniroute'},'data: [DONE]\n\n']);assert.equal(unknown.model,undefined);assert.equal(unknown.modelReported,false);
 for(const changed of [{...footer,model:'competing-real-model'},{...footer,choices:[{index:0,delta:{content:'unrelated'},finish_reason:null}]},{...footer,choices:[{index:0,delta:{reasoning_content:'private'},finish_reason:null}]}])await assert.rejects(invoke([content,changed,stop,'data: [DONE]\n\n']),error=>sandboxFailureCode(error)==='gateway_json');
});

test('gateway timing telemetry is correlated and excludes credentials and conversation content',async()=>{
 const {withSandboxRequest}=await import('../src/lib/sandbox-request-context.mjs');
 const info=console.info,logs=[];console.info=value=>logs.push(String(value));
 try{
  await withSandboxRequest('timing-request-fixture',()=>requestSandboxLLM([{role:'user',content:'private-traveler-phrase'}],undefined,{env:{DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE},authorize:()=> 'private-fixture-token',fetcher:async()=>Response.json({model:FIXTURE_MODEL,choices:[{finish_reason:'stop',message:{role:'assistant',content:'private-answer-phrase'}}]},{headers:{'x-omniroute-provider':'ollama','x-omniroute-model':FIXTURE_MODEL}})}));
 }finally{console.info=info;}
 const event=logs.map(value=>JSON.parse(value)).find(value=>value.event==='busola_gateway_reply');assert.equal(event.appRequestId,'timing-request-fixture');
 for(const key of ['policyMs','headersMs','bodyMs'])assert.ok(Number.isFinite(event.transportTiming[key])&&event.transportTiming[key]>=0);
 assert.doesNotMatch(logs.join('\n'),/private-traveler-phrase|private-fixture-token|private-answer-phrase/);
});

test('incremental SSE waits for actual selected identity and rejects conflicting identity before publication',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const make=(model,frames)=>{const r=sandboxSSE(frames);r.headers.set('x-omniroute-model',model);return r;};
 let snapshots=[];
 await requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',onContentSnapshot:s=>{snapshots.push(s);return true;},fetcher:async()=>make(SANDBOX_ROUTE,[{choices:[{delta:{content:'{"ok":true}'}}]},sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\n\n'])});
 assert.ok(snapshots.length>0);assert.ok(snapshots.every(s=>s.model==='fixture-model'&&s.provider==='fixture'));assert.equal(snapshots[0].content,'{"ok":true}');
 snapshots=[];
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',onContentSnapshot:s=>{snapshots.push(s);return true;},fetcher:async()=>make('other-model',[sseDelta('{"ok":true}'),sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\n\n'])}),e=>sandboxFailureCode(e)==='gateway_json');
 assert.equal(snapshots.length,0);
});

test('incremental accepted core forbids a late retrieval call without another inference',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};let calls=0,accepted=0;
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',onContentSnapshot:()=>{accepted++;return true;},fetcher:async()=>{calls++;return sandboxSSE([sseDelta('{"ok":true}'),{model:'fixture-model',choices:[{delta:{tool_calls:[{index:0,id:'late',type:'function',function:{name:'headroom_retrieve',arguments:'{}'}}]}}]},'data: [DONE]\n\n']);}}),e=>sandboxFailureCode(e)==='gateway_json');
 assert.equal(calls,1);assert.equal(accepted,1);
});

test('incremental accepted core cancellation stops the pending reader without another inference',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE},abort=new AbortController();let calls=0,cancelled=false,accepted=0;
 const response=new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(sseDelta('{"ok":true}'))+'\n\n'));},cancel(){cancelled=true;}}),{headers:{'Content-Type':'text/event-stream','x-omniroute-provider':'fixture','x-omniroute-model':'fixture-model'}});
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Hi'}],abort.signal,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',onContentSnapshot:()=>{accepted++;abort.abort();return true;},fetcher:async()=>{calls++;return response;}}),e=>sandboxFailureCode(e)==='gateway_unavailable');
 assert.equal(accepted,1);assert.equal(calls,1);assert.equal(cancelled,true);
});

test('incremental central attribution permits absent provider only with actual model before held tail',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 let release,seenResolve,seen=new Promise(r=>{seenResolve=r;}),snapshots=[];
 const response=new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(sseDelta('{"ok":true}'))+'\n\n'));release=()=>{c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(sseDelta(undefined,{finish_reason:'stop'}))+'\n\ndata: [DONE]\n\n'));c.close();};}}),{headers:{'Content-Type':'text/event-stream','x-omniroute-model':'fixture-model'}});
 const pending=requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',onContentSnapshot:s=>{snapshots.push(s);seenResolve();return true;},fetcher:async()=>response});
 await seen;assert.equal(snapshots[0].provider,'omniroute');assert.equal(snapshots[0].model,'fixture-model');release();const result=await pending;assert.equal(result.providerReported,false);assert.equal(result.provider,'omniroute');
 snapshots=[];
 const noModel=sandboxSSE([{choices:[{delta:{content:'{"ok":true}'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'data: [DONE]\n\n']);noModel.headers.delete('x-omniroute-provider');noModel.headers.delete('x-omniroute-model');
 const unknown=await requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',onContentSnapshot:s=>{snapshots.push(s);return true;},fetcher:async()=>noModel});assert.equal(snapshots.length,0);assert.equal(unknown.modelReported,false);
});

test('incremental accepted core cannot be replaced by a late conflicting model identity',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};let calls=0,snapshots=[];
 const response=sandboxSSE([sseDelta('{"decision":{"reply":"Accepted"}}'),{model:'different-model',choices:[{delta:{content:',"profileFacts":[]}'}}]},'data: [DONE]\n\n']);response.headers.delete('x-omniroute-provider');
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Hi'}],undefined,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',onContentSnapshot:s=>{snapshots.push(s);return true;},fetcher:async()=>{calls++;return response;}}),e=>sandboxFailureCode(e)==='gateway_json');assert.equal(calls,1);assert.equal(snapshots.length,1);assert.equal(snapshots[0].model,'fixture-model');
});

test('consultation-first stays off unless explicitly enabled in the sandbox configuration',()=>{
 assert.equal(parseConfig(baseEnv).BUSOLA_CONSULTATION_FIRST,undefined);
 for(const value of ['0','1'])assert.equal(parseConfig(`${baseEnv}\nBUSOLA_CONSULTATION_FIRST=${value}\n`).BUSOLA_CONSULTATION_FIRST,value);
 for(const value of ['true','false','yes','2','none'])assert.throws(()=>parseConfig(`${baseEnv}\nBUSOLA_CONSULTATION_FIRST=${value}\n`),/Invalid consultation first flag/);
});

test('interactive reasoning opt-in is a strict default-off sandbox boolean',()=>{
 assert.equal(parseConfig(baseEnv).BUSOLA_INTERACTIVE_REASONING,undefined);
 for(const value of ['0','1'])assert.equal(parseConfig(`${baseEnv}\nBUSOLA_INTERACTIVE_REASONING=${value}\n`).BUSOLA_INTERACTIVE_REASONING,value);
 for(const value of ['true','false','yes','2','none'])assert.throws(()=>parseConfig(`${baseEnv}\nBUSOLA_INTERACTIVE_REASONING=${value}\n`),/Invalid interactive reasoning flag/);
});

test('interactive reasoning adds only its scoped header for foreground low and preserves the central wire body',async()=>{
 const base={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 const messages=[{role:'user',content:'Please preserve the trip and lower my budget by EUR250.'}],jsonSchema={type:'object',properties:{reply:{type:'string'}}};
 const captures=[];
 for(const taskPurpose of ['foreground','background'])for(const reasoningEffort of ['low','none',undefined])for(const enabled of [undefined,'0','1']){
  const env={...base,...(enabled===undefined?{}:{BUSOLA_INTERACTIVE_REASONING:enabled})};
  await requestSandboxLLM(messages,undefined,{env,taskPurpose,reasoningEffort,jsonSchema,maxTokens:1600,authorize:()=> 'fixture-only',fetcher:async(url,options)=>{
   assert.equal(url,SANDBOX_GATEWAY);const body=JSON.parse(options.body);captures.push({taskPurpose,reasoningEffort,enabled,headers:options.headers,body});
   assert.equal(options.headers['X-OmniRoute-Claude-Low-Effort'],enabled==='1'&&taskPurpose==='foreground'&&reasoningEffort==='low'?'no-thinking':undefined);
   assert.equal(options.headers.Authorization,'Bearer fixture-only');assert.equal(options.headers['X-Headroom-Mode'],undefined);assert.equal(options.headers['X-Headroom-Bypass'],undefined);
   assert.equal(body.model,taskPurpose==='foreground'?FOREGROUND_ROUTE:SANDBOX_ROUTE);assert.equal(body.max_tokens,1600);assert.equal(body.reasoning_effort,reasoningEffort);
   assert.match(body.metadata.omniroute_quality_contract,/^busola-json-[0-9a-f]{24}$/);
   for(const key of ['provider','connectionId','modelOverride','thinking','output_config'])assert.equal(Object.hasOwn(body,key),false);
   return Response.json({model:'selected-model-test',choices:[{finish_reason:'stop',message:{role:'assistant',content:'{"reply":"Budget retained."}'}}]},{headers:{'x-omniroute-provider':'fixture','x-omniroute-model':'selected-model-test'}});
  }});
 }
 for(let i=0;i<captures.length;i+=3){assert.deepEqual(captures[i].body,captures[i+1].body);assert.deepEqual(captures[i].body,captures[i+2].body);}
});

test('invalid interactive reasoning option fails before authorization or network activity',async()=>{
 let auth=0,calls=0;const base={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 for(const value of ['',null,true,1,'true','2',{}])await assert.rejects(requestSandboxLLM([{role:'user',content:'Hello'}],undefined,{env:{...base,BUSOLA_INTERACTIVE_REASONING:value},taskPurpose:'foreground',reasoningEffort:'low',authorize:()=>{auth++;return 'fixture-only'},fetcher:async()=>{calls++;throw Error('must not dispatch');}}),e=>sandboxFailureCode(e)==='gateway_config');
 assert.equal(auth,0);assert.equal(calls,0);
});

test('scoped interactive reasoning survives Headroom retrieval without leaking onto retrieval or feedback calls',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE,BUSOLA_INTERACTIVE_REASONING:'1'},calls=[];let inference=0;const receipt='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
 const result=await requestSandboxLLM([{role:'user',content:'Use my saved trip.'}],undefined,{env,taskPurpose:'foreground',reasoningEffort:'low',jsonSchema:{type:'object'},maxTokens:1600,authorize:()=> 'fixture-only',fetcher:async(url,options)=>{
  const body=JSON.parse(options.body);calls.push({url,body,headers:options.headers});
  if(url.endsWith('/v1/retrieve/tool_call'))return Response.json({success:true,data:{hash:'1234567890abcdef12345678',original_content:'Real cached evidence.'}});
  if(url.endsWith('/routing/feedback'))return Response.json({status:'recorded'});
  inference++;return Response.json({model:FOREGROUND_ROUTE,choices:[inference===1?{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'ctx_1',type:'function',function:{name:'HeadroomRetrieve',arguments:'{"hash":"1234567890abcdef12345678"}'}}]}}:{finish_reason:'stop',message:{role:'assistant',content:'{"reply":"Saved facts used."}'}}]},{headers:{'x-omniroute-provider':'fixture','x-omniroute-model':'selected-model-test','x-omniroute-quality-receipt':receipt}});
 }});
 const llm=calls.filter(c=>c.url===SANDBOX_GATEWAY);assert.equal(llm.length,2);
 for(const call of llm){assert.equal(call.headers['X-OmniRoute-Claude-Low-Effort'],'no-thinking');assert.equal(call.body.model,FOREGROUND_ROUTE);assert.equal(call.body.reasoning_effort,'low');assert.equal(call.body.max_tokens,1600);assert.equal(call.headers['X-Headroom-Mode'],undefined);assert.equal(call.headers['X-Headroom-Bypass'],undefined);assert.match(call.body.metadata.omniroute_quality_contract,/^busola-json-[0-9a-f]{24}$/);}
 assert.equal(llm[0].body.metadata.omniroute_quality_contract,llm[1].body.metadata.omniroute_quality_contract);
 await result.reportQuality(true);for(const call of calls.filter(c=>c.url!==SANDBOX_GATEWAY))assert.equal(call.headers['X-OmniRoute-Claude-Low-Effort'],undefined);
});

test('interactive reasoning cancellation does not dispatch an aborted foreground request',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE,BUSOLA_INTERACTIVE_REASONING:'1'},controller=new AbortController();controller.abort();let auth=0,calls=0;
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Stop'}],controller.signal,{env,taskPurpose:'foreground',reasoningEffort:'low',authorize:()=>{auth++;return 'fixture-only'},fetcher:async()=>{calls++;throw Error('must not dispatch');}}),e=>sandboxFailureCode(e)==='gateway_unavailable');assert.equal(auth,0);assert.equal(calls,0);
});

test('interactive reasoning keeps early-core observation and cancels its held SSE reader',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE,BUSOLA_INTERACTIVE_REASONING:'1'},abort=new AbortController();let calls=0,cancelled=false,accepted=0;
 const response=new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(sseDelta('{"ok":true}'))+'\n\n'));},cancel(){cancelled=true;}}),{headers:{'Content-Type':'text/event-stream','x-omniroute-provider':'fixture','x-omniroute-model':'fixture-model'}});
 await assert.rejects(requestSandboxLLM([{role:'user',content:'Hello'}],abort.signal,{env,authorize:()=> 'fixture-only',streamResponse:true,taskPurpose:'foreground',reasoningEffort:'low',onContentSnapshot:snapshot=>{accepted++;assert.equal(snapshot.content,'{"ok":true}');assert.equal(snapshot.model,'fixture-model');abort.abort();return true;},fetcher:async(url,options)=>{calls++;assert.equal(url,SANDBOX_GATEWAY);assert.equal(options.headers['X-OmniRoute-Claude-Low-Effort'],'no-thinking');return response;}}),e=>sandboxFailureCode(e)==='gateway_unavailable');
 assert.equal(accepted,1);assert.equal(calls,1);assert.equal(cancelled,true);
});

test('consultation publication timing is never reported as a validated trip core',async()=>{
 const original=console.info,logs=[];console.info=value=>{try{logs.push(JSON.parse(value));}catch{}};
 try{
  for(const enabled of [undefined,'1']){
   logs.length=0;
   const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE,...(enabled?{BUSOLA_CONSULTATION_FIRST:enabled}:{})};
   await requestSandboxLLM([{role:'user',content:'What would make this trip special?'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,onContentSnapshot:()=>true,fetcher:async()=>sandboxSSE([sseDelta('{"ok":true}'),sseDelta(undefined,{finish_reason:'stop'}),'data: [DONE]\n\n'])});
   const timing=logs.find(row=>row.event==='busola_stream_timing');assert.ok(timing);
   if(enabled){assert.equal(timing.framePublished,true);assert.equal(timing.coreAccepted,undefined);assert.equal(timing.transportTiming.validatedCoreMs,undefined);assert.ok(Number.isFinite(timing.transportTiming.publishedFrameMs));}
   else {assert.equal(timing.coreAccepted,true);assert.ok(Number.isFinite(timing.transportTiming.validatedCoreMs));assert.equal(timing.transportTiming.publishedFrameMs,undefined);}
  }
 }finally{console.info=original;}
});

test('partial upstream 503 is sanitized retryable only before accepted core and without tools',async()=>{
 const env={DEMO_ENV:'sandbox',LOCAL_LLM_URL:SANDBOX_GATEWAY,LOCAL_LLM_MODEL:SANDBOX_ROUTE};
 for(const [error,accepted,tools,retryable]of [[{status:503,code:'UNAVAILABLE',message:'private upstream text'},false,false,true],[{code:'UNAVAILABLE'},false,false,true],[{code:'service_unavailable',type:'server_error'},false,false,true],[{code:'heap_pressure',type:'server_error'},false,false,true],[{status:401,code:'heap_pressure'},false,false,false],[{code:'heap_pressure'},true,false,false],[{code:'heap_pressure'},false,true,false],[{status:402,code:'service_unavailable'},false,false,false],[{code:'service_unavailable'},true,false,false],[{code:'service_unavailable'},false,true,false],[{code:'internal_server_error'},false,false,false],[{status:402,code:'UNAVAILABLE'},false,false,false],[{status:503,code:402},false,false,false],[{status:402,code:503},false,false,false],[{status:503,statusCode:401,code:'UNAVAILABLE'},false,false,false],[{code:503},false,false,true],[{status:503},true,false,false],[{status:503},false,true,false],[{message:'503 UNAVAILABLE'},false,false,false]]){
  const frames=tools?[{model:'fixture-model',choices:[{delta:{tool_calls:[{index:0,id:'tool',type:'function',function:{name:'headroom_retrieve',arguments:'{}'}}]}}]}]:[sseDelta('{"decision":')];
  frames.push({error});await assert.rejects(requestSandboxLLM([{role:'user',content:'Budget cut'}],undefined,{env,authorize:()=> 'fixture-only',taskPurpose:'foreground',streamResponse:true,onContentSnapshot:()=>accepted,fetcher:async()=>sandboxSSE(frames)}),e=>{assert.equal(e.code,retryable?'gateway_stream_retryable':'gateway_json');if(retryable)assert.deepEqual(e.diagnostic,{kind:'http',status:503});assert.doesNotMatch(JSON.stringify(e),/private upstream text/);return true;});
 }
});
test('compact initial decision app flag is strictly parsed and disabled by omission',()=>{
 assert.equal(parseConfig(baseEnv).BUSOLA_COMPACT_INITIAL_DECISION,undefined);
 for(const value of ['0','1'])assert.equal(parseConfig(`${baseEnv}\nBUSOLA_COMPACT_INITIAL_DECISION=${value}\n`).BUSOLA_COMPACT_INITIAL_DECISION,value);
 for(const value of ['true','false','2','yes'])assert.throws(()=>parseConfig(`${baseEnv}\nBUSOLA_COMPACT_INITIAL_DECISION=${value}\n`),/Invalid compact initial decision flag/);
});

test('independent consultation remains opt-in and accepts only a Busola boolean flag',()=>{
 assert.equal(parseConfig(baseEnv).BUSOLA_INDEPENDENT_CONSULTATION,undefined);
 for(const value of ['0','1'])assert.equal(parseConfig(`${baseEnv}\nBUSOLA_INDEPENDENT_CONSULTATION=${value}\n`).BUSOLA_INDEPENDENT_CONSULTATION,value);
 for(const value of ['true','false','yes','2','none'])assert.throws(()=>parseConfig(`${baseEnv}\nBUSOLA_INDEPENDENT_CONSULTATION=${value}\n`),/Invalid independent consultation flag/);
});
