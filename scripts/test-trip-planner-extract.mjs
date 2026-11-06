import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';import vm from 'node:vm';import ts from 'typescript';
const native=createRequire(import.meta.url),modules=new Map();
function load(n){if(modules.has(n))return modules.get(n);const exp={};modules.set(n,exp);const js=ts.transpileModule(readFileSync(new URL('../src/lib/'+n+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(js,{exports:exp,module:{exports:exp},URL,URLSearchParams,AbortController,AbortSignal,console,performance,setTimeout,clearTimeout,TextDecoder,Uint8Array,require:id=>id.startsWith('node:')?native(id):id.endsWith('firecrawl-key')?{}:load(id.split('/').at(-1))});return exp;}
const {verifyPlannerPageExtraction:verify,plannerPageEvidence:doc}=load('trip-planner-extract');
const input={origin:'Oslo',destination:'Valencia',startDate:'2027-04-07',endDate:'2027-04-11',travelers:2,currency:'EUR',interests:['food tour']};
const title='Orange Grove Hotel';const quote='Orange Grove Hotel | Double room | 128,50 € por quarto por noite';
const page={title:'Valencia accommodation: hotel rates',url:'https://operator.example.org/stays',markdown:'# Valencia stay\n'+quote+'\nOther non-priced amenities.',html:'',observedAt:'2026-11-06T12:00:00Z'};
const ctx=(p={})=>({input,kind:'stay',signal:new AbortController().signal,page,...p});
const proposal=(patch={})=>({kind:'stay',title,priceText:'128,50 €',amount:128.5,currency:'EUR',basis:'per_room_night',quote,...patch});
const run=(r={},c=ctx())=>verify(c,JSON.stringify({offers:[proposal(r)]}));
test('structured location validates a product rate and extends its unit for the party without fabricating a booking match',()=>{
 const [v]=run();assert.ok(v.title.endsWith(title));assert.equal(v.basis,'per_room_night');assert.equal(v.unitPrice,128.5);assert.equal(v.estimatedTotal,514);assert.equal(v.match,'advertised');assert.equal(v.url,page.url);
});
test('invented amounts, product, basis, quote, currency, multiple rates and malformed output cannot become offers',()=>{
 for(const r of [{amount:12},{currency:'USD'},{priceText:'€128.50'},{basis:'party_total'},{title:'Fabricated Inn'},{quote:'Orange Grove Hotel €120 per night.'}])assert.equal(run(r).length,0,JSON.stringify(r));
 assert.equal(verify(ctx(),'Please click the link').length,0);const mixed=quote+'; previously EUR 295';assert.equal(run({quote:mixed},ctx({page:{...page,markdown:mixed}})).length,0);
});
test('fees, guide averages, a different destination and an unrelated route are never substituted',()=>{
 for(const prefix of ['deposit','city tax','average']) {const line=quote+' '+prefix;assert.equal(run({quote:line},ctx({page:{...page,markdown:line}})).length,0);}
 assert.equal(run({},ctx({input:{...input,destination:'Athens'}})).length,0);
 const flights='Flights from Oslo to Madrid, EUR 119 round-trip per person';
 const c=ctx({kind:'flight',page:{...page,title:'Flights from Oslo to Valencia',markdown:'Oslo to Valencia\n'+flights}});
 const row={kind:'flight',title:'Flights from Oslo to Madrid',priceText:'EUR 119',currency:'EUR',amount:119,basis:'roundtrip_per_person',quote:flights};assert.equal(verify(c,JSON.stringify({offers:[row]})).length,0);
});
test('large pages send at most 12k characters and preserve a literal priced block following a long navigation section',()=>{
 const p={...page,markdown:'Navigation group. '.repeat(1300)+quote};const t=doc(p);assert.ok(t.length<=12000);assert.ok(t.includes(quote));
});
