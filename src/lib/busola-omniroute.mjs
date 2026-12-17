import {collectSandboxSSE} from './busola-sse-response.mjs';
import {createHash} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readSecret } from './runtime-config.mjs';
import { resolveGateways, LEGACY_GATEWAY_URL, LEGACY_GATEWAY_ROUTE, LEGACY_FOREGROUND_ROUTE } from './llm-gateway.mjs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandboxRequestId, recordSandboxPhase } from './sandbox-request-context.mjs';

/** Central routing client: OmniRoute owns automatic task-fit selection and cost admission.
 * The application supplies its task and output contract, and checks actual response identity.
 * It never selects a fixed provider, model or connection. */

// Diagnostics only (scripts/qualify-gateway.mjs); the request path never reads these.
const database = process.env.OMNIROUTE_DB_PATH || `${process.env.HOME || ''}/.omniroute/storage.sqlite`;
const buildFile = process.env.OMNIROUTE_BUILD_FILE || '/opt/homebrew/lib/node_modules/omniroute/dist/BUILD_SHA';
// The allowlist must come from the active sandbox checkout, never an arbitrary
// path. BUSOLA_OMNIROUTE_ALLOWLIST is allowed only when it stays inside
// BUSOLA_SANDBOX_ROOT (or the cwd-derived root); anything outside fails closed.
const sourceRoot = resolve(process.env.BUSOLA_SANDBOX_ROOT || process.cwd());
function resolveAllowlistFile() {
  const explicit = process.env.BUSOLA_OMNIROUTE_ALLOWLIST;
  if (explicit) {
    const abs = resolve(explicit);
    if (!abs.startsWith(sourceRoot + '/')) {
      throw new Error(`BUSOLA_OMNIROUTE_ALLOWLIST ${abs} is outside sandbox root ${sourceRoot}`);
    }
    return abs;
  }
  return `${sourceRoot}/config/omniroute-build-allowlist.json`;
}
const allowlistFile = (() => { try { return resolveAllowlistFile(); } catch { return `${sourceRoot}/config/omniroute-build-allowlist.json`; } })();

export const SANDBOX_GATEWAY = LEGACY_GATEWAY_URL;
export const SANDBOX_ROUTE = LEGACY_GATEWAY_ROUTE;
// Both are central automatic combos, not application-selected models.
export const FOREGROUND_ROUTE = LEGACY_FOREGROUND_ROUTE;
export const COMBO_ID = '036cbaa6-7746-4fc8-853c-8fcbf392aa53';
export const SANDBOX_RUNTIME_PROFILE = `Internal routing profile: ${SANDBOX_ROUTE}; central automatic task-fit model selection. Do not include this profile in your reply.`;

const failureCodes = new Set([
  'gateway_config',
  'gateway_policy',
  'gateway_build',
  'gateway_unavailable',
  'gateway_provider',
  'gateway_model',
  'gateway_shape',
  'gateway_json',
  'gateway_stream_retryable',
  'reply_json',
  'reply_schema',
]);

function cleanDiagnostic(value) {
  if (!value || !['http', 'timeout', 'cancelled', 'network'].includes(value.kind)) return undefined;
  return Object.freeze({
    kind: value.kind,
    ...(value.kind === 'http' && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599
      ? { status: value.status }
      : {}),
  });
}

export class SandboxReplyError extends Error {
  constructor(code, diagnostic = undefined) {
    super(code);
    this.code = code;
    this.diagnostic = cleanDiagnostic(diagnostic);
  }
}

export function sandboxFailureCode(error) {
  return error instanceof SandboxReplyError && failureCodes.has(error.code) ? error.code : 'reply_validation';
}
export function sandboxFailureDiagnostic(error) {
  return error instanceof SandboxReplyError ? cleanDiagnostic(error.diagnostic) : undefined;
}
function transportDiagnostic(signal) {
  return { kind: signal?.aborted ? (signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled') : 'network' };
}

/** Builds qualified by an actual probe. An unknown build fails closed. */
export function readBuildAllowlist(read = () => readFileSync(allowlistFile, 'utf8')) {
  try {
    const parsed = JSON.parse(read());
    if (!parsed || !Array.isArray(parsed.qualified)) return [];
    return parsed.qualified
      .filter(entry => entry && typeof entry.build === 'string' && /^[0-9a-f]{6,40}(?:\+union-[0-9a-f]{12,64})?$/i.test(entry.build))
      .map(entry => entry.build);
  } catch {
    return [];
  }
}

export function assertBuildQualified(build, allowlist) {
  if (typeof build !== 'string' || !/^[0-9a-f]{6,40}(?:\+union-[0-9a-f]{12,64})?$/i.test(build) || !allowlist.includes(build)) {
    throw new SandboxReplyError('gateway_build');
  }
}

/** The central router owns candidate eligibility, cost admission and task-fit selection. */
// Historical diagnostic validator, not invoked by runtime authorization.
export function assertRoutePolicy(snapshot) {
  const c = snapshot?.combo;
  const validProviders = values => Array.isArray(values) && values.length > 0 &&
    values.every(value => typeof value === 'string' && /^[a-z0-9_-]{1,100}$/i.test(value)) &&
    new Set(values).size === values.length;
  if (
    c?.id !== COMBO_ID || c?.name !== SANDBOX_ROUTE || c?.strategy !== 'auto' ||
    c.autoConfig !== undefined || c.config?.auto !== undefined ||
    !Array.isArray(c.models) || c.models.length !== 0 ||
    (c.allowedProviders != null && !validProviders(c.allowedProviders)) ||
    (c.context_length != null && (!Number.isInteger(c.context_length) || c.context_length <= 0)) ||
    c.config?.selectionPolicy !== 'fit-first-free' || c.config?.localFallbackPolicy !== 'last' ||
    !validProviders(c.config?.zeroAdditionalCostProviders) ||
    ![undefined, 'prototype-development'].includes(c.config?.hostedTrialUsage) ||
    c.config?.finalLocalFallbackModel !== undefined ||
    c.config?.compatFilterFailOpen !== false || c.config?.explorationRate !== 0 ||
    c.config?.budgetFallback !== 'strict' ||
    snapshot.globalFallback || snapshot.routingOverrides !== 0
  ) throw new SandboxReplyError('gateway_policy');
}

// PER_CONSUMER_KEY_V1 (2026-11-26, Ates): Busola sends requests with its own gateway key so
// usage and the gateway-wide cash cap are attributed to Busola. Falls back to the shared
// endpoint token when the Busola key is absent. Each name keeps the same fail-closed strictness.
const GATEWAY_TOKEN_NAMES = ['OMNIROUTE_KEY_BUSOLA', 'OMNIROUTE_ENDPOINT_TOKEN'];
function readNamedToken(text, name) {
  const pattern = new RegExp('^\\s*(?:export\\s+)?' + name + '\\s*=');
  const lines = text.split(/\r?\n/).filter(line => pattern.test(line));
  if (lines.length === 0) return null;
  if (lines.length !== 1) throw Error('Sandbox gateway credential unavailable');
  let token = lines[0].slice(lines[0].indexOf('=') + 1).trim();
  if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
    token = token.slice(1, -1);
  } else token = token.replace(/\s+#.*$/, '');
  if (!token || /\s|PASTE_|YOUR_KEY/.test(token)) throw Error('Sandbox gateway credential unavailable');
  return token;
}

export function parseGatewayToken(text) {
  for (const name of GATEWAY_TOKEN_NAMES) {
    const token = readNamedToken(text, name);
    if (token) return token;
  }
  throw Error('Sandbox gateway credential unavailable');
}

const POLICY_SQL = `SELECT json_object(
 'combo',json((SELECT data FROM combos WHERE name='${SANDBOX_ROUTE}')),
 'globalFallback',coalesce((SELECT value FROM key_value WHERE namespace='settings' AND key='globalFallbackModel'),''),
 'routingOverrides',(SELECT count(*) FROM reasoning_routing_rules)+(SELECT count(*) FROM middleware_hooks)+
  (SELECT count(*) FROM key_value WHERE namespace='settings' AND key='taskRouting' AND json_extract(value,'$.enabled')=1)
);`;

export function readPolicySnapshot() {
  const raw = execFileSync('/usr/bin/sqlite3', [`file:${database}?mode=ro`, POLICY_SQL], {
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 64000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const snapshot = JSON.parse(raw);
  // Preserve the full build identity: a base-commit entry cannot admit a different union.
  snapshot.build = readFileSync(buildFile, 'utf8').trim();
  return snapshot;
}

/** Credentials authenticate Busola to the central stack. Model eligibility,
 * cost admission, task policy and router upgrades belong to Headroom/OmniRoute,
 * not to a client-side build stamp or a duplicate selection-policy allowlist.
 * The actual response identity and structured output are still validated below.
 */
export function authorizeGateway({readVault, keyNames = ['BUSOLA_LLM_API_KEY', ...GATEWAY_TOKEN_NAMES]} = {}) {
  try {
    if (readVault) return parseGatewayToken(readVault());
    for (const name of keyNames) {
      const token = readSecret(name);
      if (token) return token;
    }
    throw Error('Gateway credential unavailable');
  }
  catch { throw new SandboxReplyError('gateway_policy'); }
}

/** OmniRoute control plane (quality feedback). Diagnostics-grade; never used for inference. */
const omnirouteControlUrl = () => (process.env.BUSOLA_OMNIROUTE_URL || 'http://127.0.0.1:20128').replace(/\/+$/, '');
/** Headroom retrieval endpoint, on the same host as the configured Headroom gateway. */
const headroomRetrieveUrl = gatewayUrl => new URL('/v1/retrieve/tool_call', gatewayUrl).toString();

/** Mark structured-call facts without bypassing Headroom processing.
 * Normal context processing, caching and central model selection remain active;
 * any requested retrieval is resolved below. Content-derived tags are cache stable.
 */
export function protectStructuredUserContent(content){
 if(typeof content!=='string')return content;
 const base='busola-facts-'+createHash('sha256').update(content,'utf8').digest('hex').slice(0,20);
 let tag=base,index=0;const lower=content.toLowerCase();
 while(lower.includes('<'+tag)||lower.includes('</'+tag))tag=base+'-'+(++index);
 return `<${tag}>\n${content}\n</${tag}>`;
}

/** Some centrally selected providers require alternating roles. Adjacent
 * messages from the same speaker remain one turn; preserve their exact order
 * and content without inventing an assistant acknowledgement. */
export function coalesceAdjacentMessages(messages){
 const turns=[];
 for(const message of messages){
  const previous=turns.at(-1);
  if(previous&&previous.role===message.role&&['user','assistant'].includes(message.role)&&!previous.tool_calls&&!message.tool_calls)previous.content+='\n\n'+message.content;
  else turns.push({...message});
 }
 return turns;
}

async function requestOmniRoute(
  gateway,
  messages,
  signal,
  { env = process.env, fetcher = fetch, authorize = authorizeGateway, maxTokens = 900, jsonSchema = /** @type {Record<string, unknown> | undefined} */ (undefined), reasoningEffort = /** @type {'low' | 'none' | undefined} */ (undefined), headroomDepth = 0, taskPurpose = /** @type {'foreground' | 'background'} */ ('background'), streamResponse = false,onContentSnapshot = /** @type {((snapshot:{content:string;provider:string;model:string})=>boolean|Promise<boolean>)|undefined} */ (undefined) } = {},
) {
  if (taskPurpose !== 'foreground' && taskPurpose !== 'background') throw new SandboxReplyError('gateway_config');
  if (env.BUSOLA_INTERACTIVE_REASONING !== undefined && !['0','1'].includes(env.BUSOLA_INTERACTIVE_REASONING)) throw new SandboxReplyError('gateway_config');
  if(typeof streamResponse!=='boolean'||streamResponse&&taskPurpose!=='foreground')throw new SandboxReplyError('gateway_config');
  if(onContentSnapshot!==undefined&&(typeof onContentSnapshot!=='function'||!streamResponse))throw new SandboxReplyError('gateway_config');
  const inferenceController=taskPurpose==='foreground'?new AbortController():undefined;
  const inferenceTimer=inferenceController?setTimeout(()=>inferenceController.abort(new DOMException('Inference deadline reached','TimeoutError')),31000):undefined;
  if(inferenceController)signal=signal?AbortSignal.any([signal,inferenceController.signal]):inferenceController.signal;
  try {
  // The original combo pair keeps its foreground/background split; any other configured route is used as given.
  const route = gateway.model === SANDBOX_ROUTE ? (taskPurpose === 'foreground' ? FOREGROUND_ROUTE : SANDBOX_ROUTE) : gateway.model;
  const runtimeProfile = `Internal routing profile: ${route}; central automatic task-fit model selection. Do not include this profile in your reply.`;
  if (signal?.aborted) throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
  if (jsonSchema !== undefined && (!jsonSchema || typeof jsonSchema !== 'object' || Array.isArray(jsonSchema))) throw new SandboxReplyError('gateway_config');
  if (reasoningEffort !== undefined && reasoningEffort !== 'low' && reasoningEffort !== 'none') throw new SandboxReplyError('gateway_config');

  const policyStart = performance.now();
  const transportTiming = {policyMs:0,headersMs:0,bodyMs:0};
  let token;
  try {
    token = authorize();
  } catch (error) {
    throw error instanceof SandboxReplyError ? error : new SandboxReplyError('gateway_policy');
  } finally {
    transportTiming.policyMs=Math.round((performance.now()-policyStart)*100)/100;
    recordSandboxPhase('policyMs', policyStart);
  }

  const headersStart = performance.now();
  const response = await fetcher(gateway.url, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      // Default-off, request-scoped execution preference. The gateway consumes
      // this protocol header after central selection; it is not a model pin,
      // eligibility constraint or Headroom bypass. Background work is unchanged.
      ...(env.BUSOLA_INTERACTIVE_REASONING === '1' && taskPurpose === 'foreground' && reasoningEffort === 'low'
        ? { 'X-OmniRoute-Claude-Low-Effort': 'no-thinking' } : {}),
      // Headroom owns context processing. Do not force passthrough merely
      // because the requested answer uses a JSON schema. Preserve that schema
      // and let the central stack process and select the model normally.
    },
    body: JSON.stringify({
      model: route,
      stream: streamResponse,
      max_tokens: maxTokens,
      temperature: 0.3,
      ...(headroomDepth?{tools:[{type:'function',function:{name:'headroom_retrieve',description:'Retrieve the original content referenced by Headroom compression.',parameters:{type:'object',properties:{hash:{type:'string'}},required:['hash'],additionalProperties:false}}}]}:{}),
      ...(jsonSchema === undefined ? {} : { response_format: { type: 'json_object' },metadata:{omniroute_quality_contract:'busola-json-'+createHash('sha256').update(JSON.stringify(Object.keys(jsonSchema.properties??{}).sort())).digest('hex').slice(0,24)} }),
      // Task effort is optional; central routing owns provider/model compatibility.
      ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
      // Portable JSON syntax is a decoder constraint; the exact contract is model-visible and locally validated.
      // System content also records the exact central model/connection profile.
      messages: coalesceAdjacentMessages([
        { role: 'system', content: (content=>jsonSchema===undefined?content:protectStructuredUserContent(content))([
          ...messages.filter(m => m.role === 'system').map(m => m.content),
          ...(jsonSchema !== undefined && !messages.some(m => m.role === 'system' && m.content.includes(JSON.stringify(jsonSchema)))
            ? ['Return one JSON object conforming to this exact output contract. Do not emit prose outside the object.\nOutput schema: ' + JSON.stringify(jsonSchema) + '\nEND OUTPUT SCHEMA'] : []),
          runtimeProfile,
        ].join('\n\n')) },
        ...messages.filter(m => m.role !== 'system').map(m=>jsonSchema!==undefined&&m.role==='user'?{...m,content:protectStructuredUserContent(m.content)}:m),
      ]).map((message,index,turns)=>jsonSchema!==undefined&&message.role==='user'&&index===turns.length-1
        ? {...message,content:message.content+'\n\nReturn only valid JSON matching the complete system output contract.'}
        : message),
    }),
  })
    .catch(() => {
      throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
    })
    .finally(() => {transportTiming.headersMs=Math.round((performance.now()-headersStart)*100)/100;recordSandboxPhase('headersMs', headersStart);});

  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new SandboxReplyError('gateway_unavailable', { kind: 'http', status: response.status });
  }
  // Defense in depth only: a response check cannot prevent an upstream charge.
  const providerHeader=response.headers.get('x-omniroute-provider');
  const providerReported=providerHeader!==null;
  // This authenticated central stream may omit optional routing telemetry.
  // Unknown underlying identity is reported honestly, never vendor-inferred.
  const provider=streamResponse&&providerHeader===null?'omniroute':providerHeader||'';
  // Identity is supplied by the authenticated central router, not an app provider list.
  if (!/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(provider)) {
    void response.body?.cancel().catch(()=>{});
    throw new SandboxReplyError('gateway_provider');
  }

  const providerAlias = { 'ollama-local': 'ollama', gh: 'github', cc: 'claude', cx: 'codex' };
  const canonicalProvider = providerAlias[provider] || provider;
  const providerPrefixes = new Set([provider, canonicalProvider, ...Object.keys(providerAlias).filter(alias => providerAlias[alias] === canonicalProvider)]);
  const validModelIdentity = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(value) ? value : undefined;
  const placeholders = new Set([SANDBOX_ROUTE, FOREGROUND_ROUTE,'omniroute']);
  const headerModel = response.headers.get('x-omniroute-model');
  const parsedHeaderIdentity = headerModel == null ? undefined : validModelIdentity(headerModel);
  if(headerModel!==null&&!parsedHeaderIdentity){await response.body?.cancel();throw new SandboxReplyError('gateway_model');}
  const headerIdentity = parsedHeaderIdentity && !placeholders.has(parsedHeaderIdentity) ? parsedHeaderIdentity : undefined;
  const reconcileIdentity=value=>{
    const parsed=value===undefined?undefined:validModelIdentity(value);
    if(value!==undefined&&!parsed)throw new SandboxReplyError('gateway_model');
    const bodyIdentity=parsed&&!placeholders.has(parsed)?parsed:undefined;
    if(!headerIdentity||!bodyIdentity||headerIdentity===bodyIdentity)return headerIdentity||bodyIdentity;
    const withoutTransportPrefix=identity=>{const slash=identity.indexOf('/');return slash>0&&providerPrefixes.has(identity.slice(0,slash))?identity.slice(slash+1)||undefined:undefined;};
    const headerSuffix=withoutTransportPrefix(headerIdentity),bodySuffix=withoutTransportPrefix(bodyIdentity);
    if(headerSuffix===bodyIdentity)return bodyIdentity;
    if(bodySuffix===headerIdentity)return headerIdentity;
    if(headerSuffix&&bodySuffix&&headerSuffix===bodySuffix)return headerSuffix;
    throw new SandboxReplyError('gateway_model');
  };
  let acceptedContent=false;
  // In consultation-first mode the first published frame is dialogue, not a
  // validated trip decision. It seals replay, but must not inflate core timing.
  const publicationMetric=env.BUSOLA_CONSULTATION_FIRST==='1'?'publishedFrameMs':'validatedCoreMs';
  const observeContent=streamResponse?async snapshot=>{
    if(transportTiming.firstContentMs===undefined&&typeof snapshot.content==='string'&&snapshot.content.trim())transportTiming.firstContentMs=Math.round((performance.now()-headersStart)*100)/100;
    if(!onContentSnapshot)return false;
    const model=reconcileIdentity(snapshot.model);
    // The authenticated central gateway is the honest attribution when an
    // upstream provider header is absent, just as for a complete response.
    // An actual reconciled model identity is still required before publication.
    if(!model)return false;
    acceptedContent=(await onContentSnapshot({content:snapshot.content,model,provider:canonicalProvider}))===true||acceptedContent;
    if(acceptedContent&&transportTiming[publicationMetric]===undefined)transportTiming[publicationMetric]=Math.round((performance.now()-headersStart)*100)/100;
    return acceptedContent;
  }:undefined;
  const bodyStart = performance.now();
  const result = await (streamResponse&&/text\/event-stream/i.test(response.headers.get('content-type')??'')?collectSandboxSSE(response,signal,{onContentSnapshot:observeContent,validateModel:onContentSnapshot?reconcileIdentity:undefined}):response.json())
    .catch(error => {
      if (signal?.aborted) throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
      if(streamResponse&&/^stream_(?:body|limit|after_done|json|shape|error|model|choice|delta|after_finish|content|tools|finish|incomplete|transport)$/.test(error?.message??''))console.warn(JSON.stringify({event:'busola_stream_rejected',reason:error.message,shapes:error.streamShapes??[]}));
      if(error?.retryableUpstreamStatus===503&&!acceptedContent)throw new SandboxReplyError('gateway_stream_retryable',{kind:'http',status:503});
      throw new SandboxReplyError('gateway_json');
    })
    .finally(() => {transportTiming.bodyMs=Math.round((performance.now()-bodyStart)*100)/100;recordSandboxPhase('bodyMs', bodyStart);if(streamResponse)console.info(JSON.stringify({event:'busola_stream_timing',appRequestId:sandboxRequestId(),route,...(env.BUSOLA_CONSULTATION_FIRST==='1'?{framePublished:acceptedContent}:{coreAccepted:acceptedContent}),aborted:signal?.aborted===true,transportTiming}));});

  const qualityReceipt=response.headers.get('x-omniroute-quality-receipt');
  let qualitySent=false;
  const reportQuality=qualityReceipt&&/^[0-9a-f-]{36}$/i.test(qualityReceipt)?async(accepted,reason='accepted')=>{
    if(qualitySent)return;qualitySent=true;
    const allowed=['accepted','model_output_invalid','model_evidence_invalid','model_price_invalid','tool_arguments_invalid','gateway_shape','source_validation_failed'];
    if(!allowed.includes(reason)||accepted!==(reason==='accepted'))return;
    try{
      // Control-plane verdict only. All inference still uses Headroom above.
      const feedback=await fetcher(omnirouteControlUrl()+'/v1/routing/feedback',{method:'POST',redirect:'error',signal:AbortSignal.timeout(1500),headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({receipt:qualityReceipt,accepted,reason})});
      await feedback.body?.cancel();
      console.info(JSON.stringify({event:'busola_quality_feedback',accepted,reason,status:feedback.status,receipt:qualityReceipt}));
    }catch{console.warn(JSON.stringify({event:'busola_quality_feedback_unavailable',accepted,reason}));}
  }:undefined;
  const validationStart = performance.now();
  const message = result?.choices?.[0]?.message;
  // Headroom may request a read of its compressed context. Some native
  // provider SDKs return the tool name in CamelCase. Complete only this known,
  // read-only tool through Headroom, then let the central stack select again.
  const retrieveCalls=message?.tool_calls;
  if(acceptedContent&&Array.isArray(retrieveCalls)&&retrieveCalls.length)throw new SandboxReplyError('gateway_shape');
  if(headroomDepth<2&&Array.isArray(retrieveCalls)&&retrieveCalls.length>0&&retrieveCalls.length<=2&&retrieveCalls.every(call=>call?.type==='function'&&['headroom_retrieve','HeadroomRetrieve'].includes(call.function?.name)&&typeof call.id==='string'&&/^[a-zA-Z0-9_-]{1,200}$/.test(call.id))){
    const normalized=[],results=[];
    for(const call of retrieveCalls){
      let args;try{args=JSON.parse(call.function.arguments);}catch{throw new SandboxReplyError('gateway_shape');}
      if(!args||Object.keys(args).some(key=>key!=='hash')||typeof args.hash!=='string'||!/^[a-f0-9]{16,64}$/i.test(args.hash))throw new SandboxReplyError('gateway_shape');
      const canonical={...call,function:{...call.function,name:'headroom_retrieve'}};
      const retrieved=await fetcher(headroomRetrieveUrl(gateway.url),{method:'POST',redirect:'error',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({tool_call:canonical,provider:'openai'})});
      if(!retrieved.ok)throw new SandboxReplyError('gateway_unavailable',{kind:'http',status:retrieved.status});
      const data=await retrieved.json();
      if(data?.success!==true||typeof data.data?.original_content!=='string'||data.data.original_content.length>256000||data.data.hash!==args.hash)throw new SandboxReplyError('gateway_shape');
      normalized.push(canonical);results.push({role:'tool',tool_call_id:call.id,name:'headroom_retrieve',content:JSON.stringify(data.data)});
    }
    await reportQuality?.(true);
    console.info(JSON.stringify({event:'busola_headroom_retrieval',count:results.length,depth:headroomDepth+1}));
    return requestOmniRoute(gateway,[...messages,{role:'assistant',content:typeof message.content==='string'?message.content:'',tool_calls:normalized},...results],signal,{env,fetcher,authorize,maxTokens,jsonSchema,reasoningEffort,taskPurpose,streamResponse,onContentSnapshot,headroomDepth:headroomDepth+1});
  }
  // Some JSON-mode providers hit their token limit while emitting trailing
  // whitespace after a complete object. Accept only a fully parsed object;
  // each caller still validates every application field and source citation.
  let completeJsonAtLimit=false;
  if(jsonSchema!==undefined&&result?.choices?.[0]?.finish_reason==='length'&&typeof message?.content==='string'){
    try{const parsed=JSON.parse(message.content);completeJsonAtLimit=parsed!==null&&typeof parsed==='object'&&!Array.isArray(parsed);}catch{}
  }
  if (
    !Array.isArray(result?.choices) || result.choices.length !== 1 ||
    (result.choices[0]?.finish_reason !== 'stop' && !completeJsonAtLimit) ||
    message?.role !== 'assistant' || typeof message.content !== 'string' ||
    (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0)) ||
    message.function_call != null
  ) {
    await reportQuality?.(false,'gateway_shape');
    throw new SandboxReplyError('gateway_shape');
  }
  // Reasoning metadata is never spoken, logged, persisted or fed back.
  const content = message.content.trim();
  if (!content) throw new SandboxReplyError('gateway_shape');

  const upstreamId = response.headers.get('x-omniroute-request-id');
  const model=reconcileIdentity(result.model);
  if(!streamResponse&&!model)throw new SandboxReplyError('gateway_model');
  recordSandboxPhase('gatewayValidationMs', validationStart);
  console.info(
    JSON.stringify({
      event: 'busola_gateway_reply',
      route,
      provider: canonicalProvider,
      ...(streamResponse?{providerReported,modelReported:!!model}:{}),
      model: typeof model === 'string' && /^[a-z0-9._:/-]{1,100}$/i.test(model) ? model : undefined,
      requestId: upstreamId && /^[0-9a-f-]{36}$/i.test(upstreamId) ? upstreamId : undefined,
      appRequestId: sandboxRequestId(),
      transportTiming,
    }),
  );
  return { content, provider: canonicalProvider, model, route, requestId: upstreamId || undefined,...(streamResponse?{providerReported,modelReported:!!model}:{}),...(reportQuality?{reportQuality}:{}) };
  } finally {if(inferenceTimer!==undefined)clearTimeout(inferenceTimer);}
}

/** Standard OpenAI-compatible profile: any provider or gateway that speaks the
 * chat-completions format. No router-specific fields, headers or tags. Carries over the
 * portable parts of the omniroute profile: adjacent-message coalescing, a model-visible
 * output contract when the provider cannot enforce a JSON schema, and acceptance of a
 * complete JSON object cut at the token limit. Streaming is not used: a streaming caller
 * receives one final content snapshot. */
async function requestOpenAICompatible(
  gateway,
  messages,
  signal,
  { fetcher = fetch, authorize, maxTokens = 900, jsonSchema = undefined, reasoningEffort = undefined, taskPurpose = 'background', streamResponse = false, onContentSnapshot = undefined } = {},
) {
  if (taskPurpose !== 'foreground' && taskPurpose !== 'background') throw new SandboxReplyError('gateway_config');
  if (typeof streamResponse !== 'boolean' || (streamResponse && taskPurpose !== 'foreground')) throw new SandboxReplyError('gateway_config');
  if (onContentSnapshot !== undefined && (typeof onContentSnapshot !== 'function' || !streamResponse)) throw new SandboxReplyError('gateway_config');
  if (jsonSchema !== undefined && (!jsonSchema || typeof jsonSchema !== 'object' || Array.isArray(jsonSchema))) throw new SandboxReplyError('gateway_config');
  if (reasoningEffort !== undefined && reasoningEffort !== 'low' && reasoningEffort !== 'none') throw new SandboxReplyError('gateway_config');
  // Same interactive deadline as the omniroute profile.
  const inferenceController = taskPurpose === 'foreground' ? new AbortController() : undefined;
  const inferenceTimer = inferenceController ? setTimeout(() => inferenceController.abort(new DOMException('Inference deadline reached', 'TimeoutError')), 31000) : undefined;
  if (inferenceController) signal = signal ? AbortSignal.any([signal, inferenceController.signal]) : inferenceController.signal;
  try {
    if (signal?.aborted) throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
    const policyStart = performance.now();
    let token;
    try { token = authorize(); }
    catch (error) { throw error instanceof SandboxReplyError ? error : new SandboxReplyError('gateway_policy'); }
    finally { recordSandboxPhase('policyMs', policyStart); }

    const contract = jsonSchema !== undefined && gateway.jsonMode !== 'json_schema' &&
      !messages.some(m => m.role === 'system' && m.content.includes(JSON.stringify(jsonSchema)))
      ? ['Return one JSON object conforming to this exact output contract. Do not emit prose outside the object.\nOutput schema: ' + JSON.stringify(jsonSchema) + '\nEND OUTPUT SCHEMA'] : [];
    const systemContent = [...messages.filter(m => m.role === 'system').map(m => m.content), ...contract];
    const responseFormat = jsonSchema === undefined || gateway.jsonMode === 'none' ? {}
      : gateway.jsonMode === 'json_object' ? { response_format: { type: 'json_object' } }
      : { response_format: { type: 'json_schema', json_schema: { name: 'busola_reply', schema: jsonSchema } } };

    const headersStart = performance.now();
    const response = await fetcher(gateway.url, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: gateway.model,
        stream: false,
        max_tokens: maxTokens,
        temperature: 0.3,
        ...responseFormat,
        messages: coalesceAdjacentMessages([
          ...(systemContent.length ? [{ role: 'system', content: systemContent.join('\n\n') }] : []),
          ...messages.filter(m => m.role !== 'system'),
        ]),
      }),
    })
      .catch(() => { throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal)); })
      .finally(() => recordSandboxPhase('headersMs', headersStart));

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new SandboxReplyError('gateway_unavailable', { kind: 'http', status: response.status });
    }
    const provider = gateway.providerName;
    if (!/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(provider)) throw new SandboxReplyError('gateway_provider');

    const bodyStart = performance.now();
    const result = await response.json()
      .catch(() => {
        if (signal?.aborted) throw new SandboxReplyError('gateway_unavailable', transportDiagnostic(signal));
        throw new SandboxReplyError('gateway_json');
      })
      .finally(() => recordSandboxPhase('bodyMs', bodyStart));

    const validationStart = performance.now();
    const message = result?.choices?.[0]?.message;
    let completeJsonAtLimit = false;
    if (jsonSchema !== undefined && result?.choices?.[0]?.finish_reason === 'length' && typeof message?.content === 'string') {
      try { const parsed = JSON.parse(message.content); completeJsonAtLimit = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed); } catch {}
    }
    if (
      !Array.isArray(result?.choices) || result.choices.length !== 1 ||
      (result.choices[0]?.finish_reason !== 'stop' && !completeJsonAtLimit) ||
      message?.role !== 'assistant' || typeof message.content !== 'string' ||
      (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0)) ||
      message.function_call != null
    ) throw new SandboxReplyError('gateway_shape');
    const content = message.content.trim();
    if (!content) throw new SandboxReplyError('gateway_shape');

    const validModelIdentity = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._:/@-]{0,199}$/i.test(value) ? value : undefined;
    // A provider that names the answering model must name it validly; otherwise the configured model stands.
    if (result.model != null && !validModelIdentity(result.model)) throw new SandboxReplyError('gateway_model');
    const model = validModelIdentity(result.model) || gateway.model;
    const upstreamId = typeof result.id === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(result.id) ? result.id : undefined;
    recordSandboxPhase('gatewayValidationMs', validationStart);
    if (onContentSnapshot) await onContentSnapshot({ content, model, provider });
    console.info(JSON.stringify({ event: 'busola_gateway_reply', gateway: gateway.which, route: gateway.model, provider, model: /^[a-z0-9._:/@-]{1,100}$/i.test(model) ? model : undefined, requestId: upstreamId, appRequestId: sandboxRequestId() }));
    return { content, provider, model, route: gateway.model, requestId: upstreamId, ...(streamResponse ? { providerReported: true, modelReported: true } : {}) };
  } finally { if (inferenceTimer !== undefined) clearTimeout(inferenceTimer); }
}

/** Failures after which the next configured gateway is tried: the gateway could not
 * be reached, answered with an HTTP error, or its credential is missing. Integrity
 * failures (wrong shape, untrusted identity) are never retried elsewhere, nor is a
 * request whose content was already published to the traveller. */
const FALLBACK_CODES = new Set(['gateway_unavailable', 'gateway_policy']);

/** Send one model request through the configured gateway(s). See src/lib/llm-gateway.mjs. */
export async function requestSandboxLLM(messages, signal, options = {}) {
  const { env = process.env, authorize = undefined, authorizeFallback = undefined, onContentSnapshot = undefined, ...rest } = options;
  if (env.DEMO_ENV !== 'sandbox') throw new SandboxReplyError('gateway_config');
  let gateways;
  try { gateways = resolveGateways(env); } catch { throw new SandboxReplyError('gateway_config'); }
  if (!gateways.length) throw new SandboxReplyError('gateway_config');
  let published = false;
  const observe = onContentSnapshot && (async snapshot => { const accepted = await onContentSnapshot(snapshot); if (accepted === true) published = true; return accepted; });
  for (let index = 0; index < gateways.length; index++) {
    const gateway = gateways[index];
    const auth = (index === 0 ? authorize : authorizeFallback) ?? (() => authorizeGateway({ keyNames: gateway.keyNames }));
    const request = gateway.profile === 'omniroute' ? requestOmniRoute : requestOpenAICompatible;
    try {
      const result = await request(gateway, messages, signal, { ...rest, env, authorize: auth, ...(observe ? { onContentSnapshot: observe } : {}) });
      return { ...result, gateway: gateway.which };
    } catch (error) {
      const retry = error instanceof SandboxReplyError && FALLBACK_CODES.has(error.code) && !signal?.aborted && !published && index < gateways.length - 1;
      if (!retry) throw error;
      console.warn(JSON.stringify({ event: 'busola_gateway_fallback', from: gateway.providerName, code: error.code, appRequestId: sandboxRequestId() }));
    }
  }
  throw new SandboxReplyError('gateway_config');
}

/** Accept the two observed serialization styles, never extract JSON from prose. */
export function parseSandboxReply(content) {
  try {
    const text = content.trim();
    const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(text);
    const reply = JSON.parse(fence ? fence[1] : text);
    if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw Error();
    return reply;
  } catch {
    throw new SandboxReplyError('reply_json');
  }
}
