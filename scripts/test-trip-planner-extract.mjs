import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';import vm from 'node:vm';import ts from 'typescript';
const native=createRequire(import.meta.url),modules=new Map();
function load(n){if(modules.has(n))return modules.get(n);const exp={};modules.set(n,exp);const js=ts.transpileModule(readFileSync(new URL('../src/lib/'+n+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(js,{exports:exp,module:{exports:exp},URL,URLSearchParams,AbortController,AbortSignal,console,performance,setTimeout,clearTimeout,TextDecoder,Uint8Array,require:id=>id.startsWith('node:')?native(id):id.endsWith('firecrawl-key')?{}:load(id.split('/').at(-1))});return exp;}
const {verifyPlannerBatchExtraction:verify,extractPlannerBatchOffers:extract,plannerComponentRequests:componentRequests,plannerPageEvidence:doc}=load('trip-planner-extract');
const fixture=JSON.parse(readFileSync(new URL('./fixtures/semantic-source-injected.json',import.meta.url),'utf8'));
// Correctly labelled injected responses test the evidence verifier, not model comprehension.
for(const c of fixture.cases)test('semantic evidence contract: '+c.id,()=>{
 const context={input:c.input,pages:[{page:c.page,kinds:[c.kind]}],signal:new AbortController().signal};
 const rows=verify(context,JSON.stringify(c.injectedSemanticResponse));assert.equal(rows.length,c.expectedAccepted.length);
 for(const [i,e] of c.expectedAccepted.entries()){const row=rows[i];assert.equal(row.unitPrice,e.amount);assert.equal(row.currency,e.currency);assert.equal(row.basis,e.basis);assert.equal(row.match,e.match);assert.equal(row.estimatedTotal,e.estimatedTotal);assert.equal(row.semanticProof.contract,'public-source-semantics-v1');if(e.url)assert.equal(row.url,e.url);}
});
test('source token spans, currency, actual URLs and literal quotations cannot be invented',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),context={input:c.input,pages:[{page:c.page,kinds:[c.kind]}],signal:new AbortController().signal},wire=c.injectedSemanticResponse.offers[0];
 for(const patch of [{amount:12,amountText:'12'},{amount:126,amountText:'126'},{currency:'USD',currencyText:'EUR'},{productUrl:'https://unread.example.org/fake'},{priceQuote:'Invented nightly price EUR125'}])assert.equal(verify(context,JSON.stringify({offers:[{...wire,...patch}]})).length,0);
 assert.equal(verify(context,'not JSON').length,0);
});
test('one typed batch covers actual read pages with a separate final natural task and no model pin',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');let calls=0,wire;
 const rows=await extract({input:c.input,pages:[{page:c.page,kinds:[c.kind]}],signal:new AbortController().signal},async(messages,_signal,options)=>{calls++;wire={messages,options};return {content:JSON.stringify(c.injectedSemanticResponse),provider:'offline-injected-reader',model:'fixture-only'};});
 assert.equal(calls,1);assert.equal(rows.length,1);assert.equal(rows[0].semanticProof.readerProvider,'offline-injected-reader');assert.equal(wire.options.maxTokens,2000);assert.equal(wire.options.reasoningEffort,'low');assert.equal(wire.options.jsonSchema.type,'object');assert.match(wire.messages[1].content,/PUBLIC SOURCE DATA/);assert.match(wire.messages.at(-1).content,/Analyze these retrieved stay product pages/);assert.ok(!Object.hasOwn(wire.options,'model'));assert.ok(!Object.hasOwn(wire.options,'chat_template_kwargs'));
});
test('semantic reader receives its exact output contract in model-visible instructions',()=>{
 const c=fixture.cases[0],request=componentRequests({input:c.input,pages:[{page:c.page,kinds:[c.kind]}],signal:new AbortController().signal})[0];
 const instruction=request.messages[0].content,task=request.messages.at(-1).content,marker='Output schema: ';
 assert.deepEqual(JSON.parse(instruction.slice(instruction.indexOf(marker)+marker.length,instruction.indexOf('\nEND OUTPUT SCHEMA'))),JSON.parse(JSON.stringify(request.options.jsonSchema)));
 assert.match(task,/compact single-line JSON/);assert.match(task,/JSON boolean true/);assert.doesNotMatch(task,/\b(schema|code|api)\b/i);assert.equal(request.options.maxTokens,2000);
});
test('semantic reader failure returns no priced fallback',async()=>{const c=fixture.cases[0];const rows=await extract({input:c.input,pages:[{page:c.page,kinds:[c.kind]}],signal:new AbortController().signal},async()=>{throw Error('offline model unavailable');});assert.equal(rows.length,0);});
test('large pages preserve whole local price neighborhoods within the request bound',()=>{const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const original=c.page.markdown,p={...c.page,markdown:'Navigation and unrelated material. '.repeat(900)+original};const text=doc(p);assert.ok(text.length<=6500);assert.ok(text.includes('125'));});

test('currency and amount are an actual pair, including numbers followed by sentence punctuation',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Hotel del Patio Valencia Double room per night: USD 100 or EUR 90.',page={...c.page,markdown:quote,html:''},ctx={input:c.input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal};const base={...c.injectedSemanticResponse.offers[0],productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:100,amountText:'100',currency:'EUR',currencyText:'EUR'};
 assert.equal(verify(ctx,JSON.stringify({offers:[base]})).length,0);const rows=verify(ctx,JSON.stringify({offers:[{...base,amount:90,amountText:'90'}]}));assert.equal(rows.length,1);assert.equal(rows[0].unitPrice,90);
});
test('currency symbols with unique ISO meanings and JSON-LD remain exact source evidence',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 for(const [currencyText,currency] of [['Kč','CZK'],['zł','PLN'],['Ft','HUF']]){const quote='Hotel del Patio Valencia habitación doble 125 '+currencyText+' por noche.',ctx={input:c.input,pages:[{page:{...c.page,markdown:quote},kinds:['stay']}],signal:new AbortController().signal},row={...c.injectedSemanticResponse.offers[0],productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,currencyText,currency};assert.equal(verify(ctx,JSON.stringify({offers:[row]}))[0].currency,currency);}
 const raw='{"name":"Hotel del Patio Valencia","offers":{"price":"125","priceCurrency":"EUR"}}',ctx={input:c.input,pages:[{page:{...c.page,markdown:'Hotel del Patio Valencia habitación doble por noche.',html:'<script type="application/ld+json">'+raw+'</script>'},kinds:['stay']}],signal:new AbortController().signal},row={...c.injectedSemanticResponse.offers[0],productQuote:raw,priceQuote:raw,unitQuote:'habitación doble por noche.',applicabilityQuote:'Hotel del Patio Valencia habitación doble por noche.'};assert.equal(verify(ctx,JSON.stringify({offers:[row]})).length,1);
});

test('all serialized component request content, links and schema fit the real central context calculation',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),body='Primary product Hotel del Patio Valencia habitación doble EUR125 por noche.',links=Array.from({length:180},(_,n)=>'<a href="https://inventory.example.org/'+n+'?detail='+('x'.repeat(1600))+'">Hotel del Patio Valencia</a>').join('');
 const pages=['flight','stay','transfer','activity'].map((kind,n)=>({page:{...c.page,url:'https://source'+n+'.example.org/product',markdown:'Navigation. '.repeat(600),html:'<nav>'+links+'</nav><main>'+body+'</main>'},kinds:[kind]}));const context={input:c.input,pages,signal:new AbortController().signal},requests=componentRequests(context);assert.equal(requests.length,4);
 for(const r of requests){assert.equal(r.options.reasoningEffort,'low');assert.ok(!Object.hasOwn(r.options,'model'));assert.ok(!Object.hasOwn(r.options,'chat_template_kwargs'));const actual=JSON.stringify({messages:r.messages,response_format:{type:'json_schema',json_schema:{name:'busola_reply',schema:r.options.jsonSchema}}}).length;assert.ok(actual+512<=24000);assert.ok(Math.ceil((actual+512)/4)+r.options.maxTokens<=8000);assert.ok(r.messages[1].content.includes('EUR125'));assert.ok(r.messages[1].content.includes('https://source'));}
 let active=0,maxActive=0,calls=0;await extract(context,async()=>{calls++;active++;maxActive=Math.max(maxActive,active);await new Promise(r=>setTimeout(r,5));active--;return {content:'{"offers":[]}',provider:'offline-fixture'};});assert.equal(calls,4);assert.equal(maxActive,2);
});
test('full actual HTML below the abbreviated markdown supplies pricing and product metadata evidence',()=>{const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),late='Hotel del Patio Valencia habitación doble EUR125 por noche.',p={...c.page,markdown:'Navigation. '.repeat(600),html:'<main>'+('Unpriced article context. '.repeat(500))+'<h2>Hotel del Patio Valencia</h2><p>'+late+'</p></main>'};const text=doc(p);assert.ok(text.includes(late));assert.ok(text.includes(c.page.title));});
test('requested dates copied from the request cannot make a generic quoted price dated',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),row={...c.injectedSemanticResponse.offers[0],appliesToParty:'requested_party',scope:{startDate:c.input.startDate,endDate:c.input.endDate,adults:2,children:0,rooms:1}};const out=verify({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal},JSON.stringify({offers:[row]}));assert.equal(out.length,1);assert.equal(out[0].match,'advertised');
});

test('quote verification uses the exact immutable evidence snapshot sent to the model',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),page={...c.page,html:Array.from({length:9},(_,n)=>'<section><h2>Other property '+n+'</h2><p>Room EUR '+(40+n)+' per night. '+('Other context. '.repeat(90))+'</p></section>').join(''),markdown:c.page.markdown+' Additional factual source context. '.repeat(8)};
 const request=componentRequests({input:c.input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal})[0],sent=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));assert.equal(request.context.pages[0].evidenceText,sent.pages[0].text);
 // The original actual page is the source of the snapshot. Later changes to a
 // mutable retrieval object cannot change what the model actually received.
 page.markdown='Later retrieval object without the original price';page.html='';
 const out=verify(request.context,JSON.stringify(c.injectedSemanticResponse));assert.equal(out.length,1);assert.equal(out[0].unitPrice,125);
});

 test('separate public pages are independent bounded source analyses',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 const pages=[0,1,2].map(n=>({page:{...c.page,url:'https://source'+n+'.example.org/product'},kinds:['stay']}));
 const tasks=componentRequests({input:c.input,pages,signal:new AbortController().signal});
 assert.equal(tasks.length,2);
 for(const task of tasks){assert.equal(task.context.pages.length,1);const data=JSON.parse(task.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));assert.equal(data.pages.length,1);assert.equal(data.pages[0].url,task.context.pages[0].page.url);assert.match(task.messages.at(-1).content,/at most one relevant base offer/);}
 assert.notEqual(tasks[0].context.pages[0].page.url,tasks[1].context.pages[0].page.url);
 });

test('booking controls cannot lend roundtrip units to an actual one-way fare',()=>{
 const c=fixture.cases.find(c=>c.id==='oneway-does-not-cover-return');const page={...c.page,title:'Flight fare card',html:'<main><button aria-haspopup="dialog">Roundtrip widget</button><form>Default return dates</form><section><h2>Published flight offer</h2><p>One Way / Economy EUR70 per adult. This published fare card is separate from the journey search controls and carries the real sale conditions.</p></section></main>',markdown:'Roundtrip widget Default return dates One Way / Economy EUR70 per adult.'};
 const actual=doc(page);assert.doesNotMatch(actual,/Roundtrip widget|Default return dates/);assert.match(actual,/One Way \/ Economy EUR70 per adult/);
});
test('target conversion currency is kept for tools and excluded from source analyst priming',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),request=componentRequests({input:{...c.input,currency:'USD'},pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal})[0];
 const data=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));assert.equal(data.trip.currency,undefined);assert.equal(request.context.input.currency,'USD');
 const numeric=new RegExp(request.options.jsonSchema.properties.offers.items.properties.amountText.pattern);assert.equal(numeric.test('1 234.50'),true);assert.equal(numeric.test('$98'),false);assert.equal(numeric.test('98 EUR'),false);
});

test('published prices in product buttons and rendered rates beyond a generic HTML shell remain evidence',()=>{
 const base={url:'https://operator.example/product',title:'An operator product',observedAt:new Date().toISOString(),html:'<main><button aria-controls="buy">Room rate EUR125 per night</button></main>',markdown:'Room rate EUR125 per night'};assert.match(doc(base),/Room rate EUR125 per night/);
 const shell={...base,html:'<main><button aria-controls="search">Roundtrip</button><p>'+('Generic page shell text. '.repeat(20))+'</p></main>',markdown:'Actual rendered room rate EUR125 per night'};assert.match(doc(shell),/Actual rendered room rate EUR125 per night/);
});
