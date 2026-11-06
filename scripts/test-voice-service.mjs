import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceService, VOICE_LIMITS } from '../src/lib/busola-voice-service.mjs';

const BASE = 'http://127.0.0.1:3221';
const env = {
  DEMO_ENV: 'sandbox',
  LOCAL_LLM_URL: 'http://127.0.0.1:20128/v1/chat/completions',
  LOCAL_LLM_MODEL: 'busola-ai-local-zero-cost',
  SANDBOX_PORT: '3221',
  SANDBOX_VOICE_ENABLED: '1',
  SANDBOX_VOICE_ID: 'EST9Ui6982FZPSi7gCHi',
  SANDBOX_TTS_MODEL: 'eleven_flash_v2_5',
};
const secrets = () => ({
  DEEPGRAM_API_KEY: 'deepgram-test-key',
  ELEVENLABS_API_KEY: 'elevenlabs-test-key',
  SIMLI_API_KEY: 'simli-test-key',
});

function headers(cookie) {
  return {
    Origin: BASE,
    Host: '127.0.0.1:3221',
    'X-Sandbox-Voice': '1',
    'Content-Type': 'application/json',
    ...(cookie ? { Cookie: cookie } : {}),
  };
}

async function openSession(fetcher) {
  const service = createVoiceService({ env, secrets, fetcher });
  const response = await service(
    new Request(`${BASE}/api/voice/session`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ consent: true }),
    }),
    'session',
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  return { service, body, cookie: response.headers.get('set-cookie') };
}

test('session and Deepgram grants use the bounded session lifetime and reject redirects', async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('simli.ai')) return new Response(JSON.stringify({ session_token: 'simli-session' }));
    return new Response(JSON.stringify({ access_token: 'deepgram-session', expires_in: VOICE_LIMITS.seconds }));
  };
  const { service, body, cookie } = await openSession(fetcher);
  assert.equal(body.seconds, VOICE_LIMITS.seconds);
  assert.equal(JSON.parse(calls[0].init.body).maxSessionLength, VOICE_LIMITS.seconds);
  assert.equal(calls[0].init.redirect, 'error');

  const token = await service(
    new Request(`${BASE}/api/voice/transcription-token`, {
      method: 'POST',
      headers: headers(cookie),
      body: '{}',
    }),
    'transcription-token',
  );
  assert.equal(token.status, 200);
  assert.equal(JSON.parse(calls[1].init.body).ttl_seconds, VOICE_LIMITS.seconds);
  assert.equal(calls[1].init.redirect, 'error');

  const stopped = await service(
    new Request(`${BASE}/api/voice/session`, { method: 'DELETE', headers: headers(cookie) }),
    'session',
  );
  assert.equal(stopped.status, 200);
  assert.match(stopped.headers.get('set-cookie') || '', /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
});

test('ElevenLabs proxy rejects redirects and keeps its provider key server side', async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('simli.ai')) return new Response(JSON.stringify({ session_token: 'simli-session' }));
    return new Response(new Uint8Array([0, 0]), { headers: { 'Content-Type': 'audio/pcm' } });
  };
  const { service, cookie } = await openSession(fetcher);
  const response = await service(
    new Request(`${BASE}/api/voice/speech`, {
      method: 'POST',
      headers: headers(cookie),
      body: JSON.stringify({ text: 'Hello from the sandbox.' }),
    }),
    'speech',
  );
  assert.equal(response.status, 200);
  const call = calls.at(-1);
  assert.equal(call.init.redirect, 'error');
  assert.equal(call.init.headers['xi-api-key'], 'elevenlabs-test-key');
  assert.equal(response.headers.get('content-type'), 'audio/pcm');
});

test('a late speech failure after Stop cannot clear a new session speech request', async () => {
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  const oldSpeech = deferred(), newSpeech = deferred();
  let speechCalls = 0;
  const fetcher = async url => {
    if (url.includes('simli.ai')) return Response.json({ session_token: 'fixture-token' });
    speechCalls++;
    if (speechCalls === 1) return oldSpeech.promise;
    if (speechCalls === 2) return newSpeech.promise;
    return new Response(new Uint8Array([0, 0]));
  };
  const { service, cookie: oldCookie } = await openSession(fetcher);
  const speak = cookie => service(new Request(`${BASE}/api/voice/speech`, {
    method: 'POST', headers: headers(cookie), body: JSON.stringify({ text: 'Fixture speech' }),
  }), 'speech');
  const oldRequest = speak(oldCookie);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(speechCalls, 1);
  await service(new Request(`${BASE}/api/voice/session`, {
    method: 'DELETE', headers: headers(oldCookie),
  }), 'session');
  const opened = await service(new Request(`${BASE}/api/voice/session`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ consent: true }),
  }), 'session');
  assert.equal(opened.status, 200);
  const newCookie = opened.headers.get('set-cookie');
  const newRequest = speak(newCookie);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(speechCalls, 2);
  oldSpeech.reject(new Error('Late response from canceled provider request'));
  assert.equal((await oldRequest).status, 502);
  try {
    assert.equal((await speak(newCookie)).status, 409);
    assert.equal(speechCalls, 2, 'the newer session still permits only one in-flight speech call');
  } finally {
    newSpeech.resolve(new Response(new Uint8Array([0, 0])));
    const response = await newRequest;
    await response.body?.cancel();
  }
});
