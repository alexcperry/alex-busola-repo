import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const exports={};
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/lib/voice-decision-envelope.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:{exports},exports,structuredClone});
const {createVoiceDecisionEnvelopeReader}=exports;
const clone=value=>JSON.parse(JSON.stringify(value));
const decision={action:'answer',reply:'A relaxed morning sounds lovely.',briefPatch:{preferences:{value:['relaxed mornings'],evidence:0}}};
const facts=[{quote:'relaxed mornings',evidence:0,value:'relaxed mornings',category:'pace',attribute:'pace',subject:'traveler',scope:'lasting'}];
const wire=JSON.stringify({decision,profileFacts:facts});

test('every possible chunk boundary releases a complete first decision exactly once',()=>{
 const coreEnd=wire.indexOf(',"profileFacts"');
 for(let split=0;split<=wire.length;split++){
  const reader=createVoiceDecisionEnvelopeReader(),prefix=wire.slice(0,split);
  const first=reader.observe(prefix);
  if(split<coreEnd)assert.equal(first,undefined,`no premature core at boundary${split}`);
  else assert.deepEqual(clone(first),decision,`complete core at boundary${split}`);
  const second=reader.observe(wire);
  assert.deepEqual(clone(first??second),decision);
  assert.equal(reader.observe(wire),undefined,'same cumulative snapshot cannot emit twice');
  assert.deepEqual(clone(reader.finish()),{decision,profileFacts:facts});
 }
});

test('one-character snapshots handle nested braces, escape sequences and Unicode without cutting a string short',()=>{
 const d={action:'answer',reply:'A "quoted } brace" and backslash \\ are just text. Olá — 東京 🎉',briefPatch:{preferences:{value:['quiet { courtyard }'],evidence:0}}};
 const text=JSON.stringify({decision:d,profileFacts:[]}),reader=createVoiceDecisionEnvelopeReader();let emitted;
 for(let i=0;i<=text.length;i++){const next=reader.observe(text.slice(0,i));if(next){assert.equal(emitted,undefined);emitted=next;}}
 assert.deepEqual(clone(emitted),d);assert.deepEqual(clone(reader.finish()),{decision:d,profileFacts:[]});
});

test('normal-validator mutation of the returned core cannot mutate the stored wire authority',()=>{
 const reader=createVoiceDecisionEnvelopeReader(),core=reader.observe(wire);
 core.briefPatch.preferences.value.push('local normalization');core.budgetChange=null;core.reply='locally changed';
 const final=reader.finish();assert.deepEqual(clone(final.decision),decision);assert.deepEqual(clone(final.profileFacts),facts);
});

test('profile-first order waits for completion and then uses the same whole-envelope fallback',()=>{
 const text=JSON.stringify({profileFacts:facts,decision}),reader=createVoiceDecisionEnvelopeReader();
 for(let i=0;i<=text.length;i++)assert.equal(reader.observe(text.slice(0,i)),undefined);
 assert.deepEqual(clone(reader.finish()),{decision,profileFacts:facts});
});

test('an omitted optional profile tail is an empty tail, not invented disclosures',()=>{
 const text=JSON.stringify({decision}),reader=createVoiceDecisionEnvelopeReader();
 assert.deepEqual(clone(reader.observe(text)),decision);assert.deepEqual(clone(reader.finish()),{decision,profileFacts:[]});
});

test('an incomplete core never emits or passes completion validation',()=>{
 const reader=createVoiceDecisionEnvelopeReader();
 assert.equal(reader.observe('{"decision":{"action":"answer","reply":"not done'),undefined);
 assert.throws(()=>reader.finish(),/voice_envelope_invalid/);
});

test('an incomplete or malformed optional tail cannot replace an already returned core',()=>{
 const prefix=JSON.stringify({decision}).slice(0,-1);
 for(const suffix of [',"profileFacts":[',',"profileFacts":null}',',"unknown":[]}',',"profileFacts":["unfinished',',"profileFacts":[]}garbage']){
  const reader=createVoiceDecisionEnvelopeReader(),core=reader.observe(prefix);assert.deepEqual(clone(core),decision);
  assert.throws(()=>reader.finish(prefix+suffix),/voice_envelope_invalid/);assert.deepEqual(clone(core),decision);
 }
});

test('later duplicate decision or profile keys reject the tail instead of reinterpreting the first core',()=>{
 const prefix=JSON.stringify({decision}).slice(0,-1);
 for(const suffix of [',"decision":{"action":"revise","reply":"Different"}}',',"profileFacts":[],"profileFacts":[]}']){
  const reader=createVoiceDecisionEnvelopeReader(),core=reader.observe(prefix);
  assert.throws(()=>reader.finish(prefix+suffix),/voice_envelope_invalid/);assert.deepEqual(clone(core),decision);
 }
});

test('profile disclosures are prohibited inside the decision core',()=>{
 const text=JSON.stringify({decision:{...decision,profileFacts:facts},profileFacts:[]});
 const reader=createVoiceDecisionEnvelopeReader();assert.throws(()=>reader.observe(text),/voice_envelope_invalid/);assert.throws(()=>reader.finish(text),/voice_envelope_invalid/);
});

test('a rewritten or shrinking cumulative stream cannot silently replace previous bytes',()=>{
 const reader=createVoiceDecisionEnvelopeReader();reader.observe('{"decision":{');
 assert.throws(()=>reader.observe('{"decision":'),/voice_envelope_invalid/);
 assert.throws(()=>reader.observe('{"profileFacts":[]'),/voice_envelope_invalid/);
 assert.throws(()=>reader.finish('{"profileFacts":[],"decision":{}}'),/voice_envelope_invalid/);
});

test('nested or quoted occurrences of decision cannot be mistaken for the first root key',()=>{
 for(const text of ['{"profileFacts":[{"quote":"decision: {x}"}],"decision":'+JSON.stringify(decision)+'}',JSON.stringify({profileFacts:[{decision:{action:'answer'}}],decision})]){
  const reader=createVoiceDecisionEnvelopeReader();assert.equal(reader.observe(text),undefined);assert.deepEqual(clone(reader.finish().decision),decision);
 }
});

test('structural limits and invalid root shapes fail before any authoritative result',()=>{
 for(const text of ['[]','{"decision":[]}','{"decision":null}','{"decision":{},}','{"decision":{},"profileFacts":{}}','{"decision":{},"unexpected":[]}','{"decision":{}} '+ 'x'.repeat(24000)]){
  const reader=createVoiceDecisionEnvelopeReader();assert.throws(()=>reader.finish(text),/voice_envelope_invalid/);
 }
});

test('exact JSON markdown fences preserve every-boundary incremental core and complete immutable envelope',()=>{
 for(const opening of ['```json\n','```JSON\r\n','```\n']){
  const text='  '+opening+wire+'\n```  ',coreEnd=text.indexOf(',"profileFacts"');
  for(let split=0;split<=text.length;split++){
   const reader=createVoiceDecisionEnvelopeReader(),first=reader.observe(text.slice(0,split));
   if(split<coreEnd)assert.equal(first,undefined);
   const second=reader.observe(text);assert.deepEqual(clone(first??second),decision);assert.equal(reader.observe(text),undefined);
   assert.deepEqual(clone(reader.finish()),{decision,profileFacts:facts});
  }
  const reader=createVoiceDecisionEnvelopeReader();let count=0;
  for(let i=0;i<=text.length;i++)if(reader.observe(text.slice(0,i)))count++;
  assert.equal(count,1);assert.deepEqual(clone(reader.finish()),{decision,profileFacts:facts});
 }
});

test('incomplete fences cannot validate a tail or replace an already emitted core',()=>{
 for(const suffix of ['', '\n`','\n``','\n``` trailing prose']){
  const reader=createVoiceDecisionEnvelopeReader(),text='```json\n'+wire+suffix;
  assert.deepEqual(clone(reader.observe(text)),decision);assert.throws(()=>reader.finish(),/voice_envelope_invalid/);assert.equal(reader.observe(text),undefined);
 }
 for(const text of ['prefix\n```json\n'+wire+'\n```','```javascript\n'+wire+'\n```']){
  const reader=createVoiceDecisionEnvelopeReader();assert.equal(reader.observe(text),undefined);assert.throws(()=>reader.finish(text),/voice_envelope_invalid/);
 }
 const multi=createVoiceDecisionEnvelopeReader(),blocks='```json\n'+wire+'\n```\n```json\n{}\n```';assert.deepEqual(clone(multi.observe(blocks)),decision);assert.throws(()=>multi.finish(),/voice_envelope_invalid/);
 const reader=createVoiceDecisionEnvelopeReader(),duplicate='```json\n{"decision":'+JSON.stringify(decision)+',"decision":{"action":"answer","reply":"Changed"}}\n```';
 assert.deepEqual(clone(reader.observe(duplicate)),decision);assert.throws(()=>reader.finish(),/voice_envelope_invalid/);
});

test('exact JSON markdown fences preserve early core at every character boundary and finish once',()=>{
 for(const [open,close] of [['```json\n','\n```'],['```\n','\n```'],[' \n```JSON\r\n','\r\n```\n ']]){
  const text=open+wire+close,reader=createVoiceDecisionEnvelopeReader();let emitted;
  for(let i=0;i<=text.length;i++){
   const core=reader.observe(text.slice(0,i));
   if(core){assert.equal(emitted,undefined);emitted=core;}
  }
  assert.deepEqual(clone(emitted),decision);assert.deepEqual(clone(reader.finish()),{decision,profileFacts:facts});
 }
});

test('fence handling does not alter literal backticks or escaped newlines inside JSON strings',()=>{
 const d={action:'answer',reply:'The literal ```json marker is text, as is a newline\ninside this answer.'};
 const text='```json\n'+JSON.stringify({decision:d})+'\n```',reader=createVoiceDecisionEnvelopeReader();let emitted;
 for(let i=0;i<=text.length;i++){const core=reader.observe(text.slice(0,i));if(core)emitted=core;}
 assert.deepEqual(clone(emitted),d);assert.deepEqual(clone(reader.finish()),{decision:d,profileFacts:[]});
});

test('fenced tails reject prose, missing or extra fences and duplicate immutable decisions',()=>{
 const prefix='```json\n'+JSON.stringify({decision}).slice(0,-1);
 for(const suffix of [',"profileFacts":[]}','} trailing prose\n```','}\n```\nextra','}\n```\n```json\n{}\n```',',"decision":{"action":"answer","reply":"Changed"}}\n```']){
  const reader=createVoiceDecisionEnvelopeReader(),core=reader.observe(prefix);assert.deepEqual(clone(core),decision);
  assert.throws(()=>reader.finish(prefix+suffix),/voice_envelope_invalid/);assert.deepEqual(clone(core),decision);
 }
 for(const text of ['Here is JSON:\n```json\n'+wire+'\n```','```javascript\n'+wire+'\n```'])assert.throws(()=>createVoiceDecisionEnvelopeReader().finish(text),/voice_envelope_invalid/);
});

test('ordered consultation releases independently before a complete immutable decision',()=>{
 const consultation={mode:'consult',reply:'Do you prefer a relaxed pace or lively exploring?'},text=JSON.stringify({consultation,decision,profileFacts:[]}),split=text.indexOf(',"decision"');
 for(let n=0;n<=text.length;n++){
  const r=createVoiceDecisionEnvelopeReader({consultationFirst:true}),prefix=text.slice(0,n);const q=r.observeConsultation(prefix);if(n<split)assert.equal(q,undefined);else assert.deepEqual(clone(q),consultation);
  r.observe(prefix);const next=r.observeConsultation(text);assert.deepEqual(clone(q??next),consultation);r.observe(text);assert.deepEqual(clone(r.finish().decision),decision);assert.equal(r.observeConsultation(text),undefined);
 }
});
test('consultation duplicate keys and replacement never become another spoken frame',()=>{
 const r=createVoiceDecisionEnvelopeReader({consultationFirst:true});assert.throws(()=>r.observeConsultation('{"consultation":{"mode":"consult","reply":"A?","reply":"B?"}'));
 const q={mode:'consult',reply:'What pace do you enjoy?'},reader=createVoiceDecisionEnvelopeReader({consultationFirst:true});reader.observeConsultation(JSON.stringify({consultation:q}).slice(0,-1));assert.throws(()=>reader.observe(JSON.stringify({consultation:{...q,reply:'Different?'},decision})));
});


test('extra consultation fields suppress the early frame without losing a valid complete decision',()=>{
 const consultation={mode:'consult',reply:'Botanical gardens and independent galleries make a lovely pairing.',reply_note:null};
 const text=JSON.stringify({consultation,decision,profileFacts:facts}),reader=createVoiceDecisionEnvelopeReader({consultationFirst:true});
 assert.throws(()=>reader.observeConsultation(text.slice(0,text.indexOf(',"decision"'))),/voice_envelope_invalid/);
 assert.throws(()=>reader.observeConsultation(text),/voice_envelope_invalid/);
 assert.deepEqual(clone(reader.finish(text)),{decision,profileFacts:facts,consultation});
});

test('exact two-field consultation emits once before the core while the full envelope remains valid',()=>{
 const consultation={mode:'consult',reply:'Would you prefer a relaxed pace?'},reader=createVoiceDecisionEnvelopeReader({consultationFirst:true});
 const prefix='{"consultation":'+JSON.stringify(consultation);
 assert.deepEqual(clone(reader.observeConsultation(prefix)),consultation);
 assert.equal(reader.observe(prefix),undefined);
 assert.equal(reader.observeConsultation(prefix),undefined);
 const text=JSON.stringify({consultation,decision,profileFacts:facts});
 assert.equal(reader.observeConsultation(text),undefined);
 assert.deepEqual(clone(reader.observe(text)),decision);
 assert.deepEqual(clone(reader.finish()),{decision,profileFacts:facts,consultation});
});
