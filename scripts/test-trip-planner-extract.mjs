import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';import vm from 'node:vm';import ts from 'typescript';
const native=createRequire(import.meta.url),modules=new Map();
function load(n){if(modules.has(n))return modules.get(n);const exp={};modules.set(n,exp);const js=ts.transpileModule(readFileSync(new URL('../src/lib/'+n+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(js,{exports:exp,module:{exports:exp},URL,URLSearchParams,AbortController,AbortSignal,console,performance,setTimeout,clearTimeout,TextDecoder,Uint8Array,require:id=>id.startsWith('node:')||id==='parse5'?native(id):id.endsWith('firecrawl-key')?{}:load(id.split('/').at(-1))});return exp;}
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
 assert.equal(calls,1);assert.equal(rows.length,1);assert.equal(rows[0].semanticProof.readerProvider,'offline-injected-reader');assert.equal(wire.options.maxTokens,1200);assert.equal(wire.options.reasoningEffort,'low');assert.equal(wire.options.taskPurpose,'foreground');assert.equal(wire.options.jsonSchema.type,'object');assert.match(wire.messages[1].content,/PUBLIC SOURCE DATA/);assert.match(wire.messages.at(-1).content,/Analyze these retrieved stay product pages/);assert.ok(!Object.hasOwn(wire.options,'model'));assert.ok(!Object.hasOwn(wire.options,'chat_template_kwargs'));
});
test('semantic reader receives its exact output contract in model-visible instructions',()=>{
 const c=fixture.cases[0],request=componentRequests({input:c.input,pages:[{page:c.page,kinds:[c.kind]}],signal:new AbortController().signal})[0];
 const instruction=request.messages[0].content,task=request.messages.at(-1).content,marker='Output schema: ';
 assert.deepEqual(JSON.parse(instruction.slice(instruction.indexOf(marker)+marker.length,instruction.indexOf('\nEND OUTPUT SCHEMA'))),JSON.parse(JSON.stringify(request.options.jsonSchema)));
 assert.match(task,/compact single-line JSON/);assert.match(task,/JSON boolean true/);assert.doesNotMatch(task,/\b(schema|code|api)\b/i);assert.equal(request.options.maxTokens,1200);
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
 for(const r of requests){assert.equal(r.options.reasoningEffort,'low');assert.equal(r.options.taskPurpose,'foreground');assert.ok(!Object.hasOwn(r.options,'model'));assert.ok(!Object.hasOwn(r.options,'chat_template_kwargs'));const actual=JSON.stringify({messages:r.messages,response_format:{type:'json_object'}}).length;assert.ok(actual+512<=24000);assert.ok(Math.ceil((actual+512)/4)+r.options.maxTokens<=8000);assert.ok(r.messages[1].content.includes('EUR125'));assert.ok(r.messages[1].content.includes('https://source'));}
 let active=0,maxActive=0,calls=0;await extract(context,async()=>{calls++;active++;maxActive=Math.max(maxActive,active);await new Promise(r=>setTimeout(r,5));active--;return {content:'{"offers":[]}',provider:'offline-fixture'};});assert.equal(calls,4);assert.ok(maxActive<=2);
});
test('full actual HTML below the abbreviated markdown supplies pricing and product metadata evidence',()=>{const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),late='Hotel del Patio Valencia habitación doble EUR125 por noche.',p={...c.page,markdown:'Navigation. '.repeat(600),html:'<main>'+('Unpriced article context. '.repeat(500))+'<h2>Hotel del Patio Valencia</h2><p>'+late+'</p></main>'};const text=doc(p);assert.ok(text.includes(late));assert.ok(text.includes(c.page.title));});
test('requested dates copied from the request cannot make a generic quoted price dated',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),row={...c.injectedSemanticResponse.offers[0],appliesToParty:'requested_party',scope:{startDate:c.input.startDate,endDate:c.input.endDate,adults:2,children:0,rooms:1}};const out=verify({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal},JSON.stringify({offers:[row]}));assert.equal(out.length,1);assert.equal(out[0].match,'advertised');
});

test('quote verification uses the exact immutable evidence snapshot sent to the model',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),page={...c.page,html:Array.from({length:9},(_,n)=>'<section><h2>Other property '+n+'</h2><p>Room EUR '+(40+n)+' per night. '+('Other context. '.repeat(90))+'</p></section>').join(''),markdown:c.page.markdown+' Additional factual source context. '.repeat(8)};
 const request=componentRequests({input:c.input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal})[0],sent=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));assert.equal(request.context.pages[0].evidenceText,sent.pages[0].spans.map(s=>s.text).join('\n[OMITTED SOURCE TEXT]\n'));
 // The original actual page is the source of the snapshot. Later changes to a
 // mutable retrieval object cannot change what the model actually received.
 page.markdown='Later retrieval object without the original price';page.html='';
 const out=verify(request.context,JSON.stringify(c.injectedSemanticResponse));assert.equal(out.length,1);assert.equal(out[0].unitPrice,125);
});

test('several pages share a bounded call while evidence remains tied to its source page',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 const pages=[0,1,2].map(n=>({page:{...c.page,url:'https://source'+n+'.example.org/product'},kinds:['stay']}));
 const tasks=componentRequests({input:c.input,pages,signal:new AbortController().signal});
 assert.equal(tasks.length,1);assert.equal(tasks[0].context.pages.length,3);
 const data=JSON.parse(tasks[0].messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));assert.equal(data.pages.length,3);assert.equal(data.pages[0].ref,'p0');assert.equal(data.pages[1].ref,'p1');
 assert.match(tasks[0].messages.at(-1).content,/at most one relevant base offer per page/);
 assert.match(tasks[0].messages.at(-1).content,/never join evidence across pages/);
});

test('booking controls cannot lend roundtrip units to an actual one-way fare',()=>{
 const c=fixture.cases.find(c=>c.id==='oneway-does-not-cover-return');const page={...c.page,title:'Flight fare card',html:'<main><button aria-haspopup="dialog">Roundtrip widget</button><form>Default return dates</form><section><h2>Published flight offer</h2><p>One Way / Economy EUR70 per adult. This published fare card is separate from the journey search controls and carries the real sale conditions.</p></section></main>',markdown:'Roundtrip widget Default return dates One Way / Economy EUR70 per adult.'};
 const actual=doc(page);assert.doesNotMatch(actual,/Roundtrip widget|Default return dates/);assert.match(actual,/One Way \/ Economy EUR70 per adult/);
});
test('target conversion currency is kept for tools and excluded from source analyst priming',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),request=componentRequests({input:{...c.input,currency:'USD'},pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal})[0];
 const data=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));assert.equal(data.trip.currency,undefined);assert.equal(request.context.input.currency,'USD');
 const fields=request.options.jsonSchema.properties.offers.items.properties;assert.equal(fields.amount,undefined);assert.equal(fields.currency,undefined);assert.equal(fields.priceRef.type,'string');assert.ok(data.pages[0].prices.every(price=>price.currency==='EUR'));assert.equal(fields.amountText,undefined);
});

test('published prices in product buttons and rendered rates beyond a generic HTML shell remain evidence',()=>{
 const base={url:'https://operator.example/product',title:'An operator product',observedAt:new Date().toISOString(),html:'<main><button aria-controls="buy">Room rate EUR125 per night</button></main>',markdown:'Room rate EUR125 per night'};assert.match(doc(base),/Room rate EUR125 per night/);
 const shell={...base,html:'<main><button aria-controls="search">Roundtrip</button><p>'+('Generic page shell text. '.repeat(20))+'</p></main>',markdown:'Actual rendered room rate EUR125 per night'};assert.match(doc(shell),/Actual rendered room rate EUR125 per night/);
});

test('a bare dollar semantic price uses only the visible selected currency on the same source page',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const quote='Hotel del Patio Valencia habitación doble $125 por noche.';
 const row={...c.injectedSemanticResponse.offers[0],productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,currency:'USD',currencyText:'$'};
 const control=code=>`<button aria-label="Prices in ${code}"><span>${code}</span></button>`;
 const make=html=>({input:c.input,pages:[{page:{...c.page,markdown:quote,html},kinds:['stay']}],signal:new AbortController().signal});
 assert.equal(verify(make(control('USD')),JSON.stringify({offers:[row]}))[0].currency,'USD');
 for(const html of ['',control('CAD'),control('USD')+control('CAD'),'<div hidden>'+control('USD')+'</div>','<script>'+control('USD')+'</script>'])assert.equal(verify(make(html),JSON.stringify({offers:[row]})).length,0);
});

test('source endonyms qualify the requested city without changing quotes or accepting a different city',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 for(const [city,endonym] of [['Vienna','Wien'],['Prague','Praha'],['Brussels','Bruxelles']]){
  const quote=`Hotel ${endonym} double room EUR125 per night.`;const input={...c.input,origin:'Dublin',destination:city,slot:{id:'stay_1_1',kind:'stay',mode:'room',origin:'',destination:city,startDate:c.input.startDate,endDate:c.input.endDate,occupancy:2}};
  const ctx={input,pages:[{page:{...c.page,markdown:quote,html:''},kinds:['stay']}],signal:new AbortController().signal};const row={...c.injectedSemanticResponse.offers[0],productTitle:`Hotel ${endonym}`,productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote};
  assert.equal(verify(ctx,JSON.stringify({offers:[row]})).length,1);
  assert.equal(verify({...ctx,input:{...input,destination:'Edinburgh'}},JSON.stringify({offers:[row]})).length,0);
 }
});

test('property title can establish city while the literal room rate establishes the price',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Standard Double Room EUR125 per night.';
 const input={...c.input,destination:'Prague',slot:{id:'stay',kind:'stay',mode:'room',origin:'',destination:'Prague',startDate:c.input.startDate,endDate:c.input.endDate,occupancy:2}};
 const row={...c.injectedSemanticResponse.offers[0],productTitle:'Standard Double Room',productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote};
 for(const [title,accepted] of [['Rooms | Royal Court Hotel, Prague | Official Website',1],['Hotel Example Vienna',0],['Best hotels in Prague',0]]){
  const x={input,pages:[{page:{...c.page,title,markdown:quote,html:''},kinds:['stay']}],signal:new AbortController().signal};assert.equal(verify(x,JSON.stringify({offers:[row]})).length,accepted);
 }
});

test('same-price formatting differences do not permit changed amounts or currencies',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Hotel del Patio Valencia habitación doble €14.90 por noche.';
 const ctx={input:c.input,pages:[{page:{...c.page,markdown:quote,html:''},kinds:['stay']}],signal:new AbortController().signal};
 const row={...c.injectedSemanticResponse.offers[0],productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:14.9,amountText:'14.9',currencyText:'EUR'};
 assert.equal(verify(ctx,JSON.stringify({offers:[row]}))[0].unitPrice,14.9);
 for(const patch of [{amount:14,amountText:'14'},{currency:'USD',currencyText:'USD'},{amount:149,amountText:'149'}])assert.equal(verify(ctx,JSON.stringify({offers:[{...row,...patch}]})).length,0);
});

test('compact extraction verifies one literal span and cannot mix source pages',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Hotel del Patio Valencia habitación doble EUR125 por noche.';
 const context={input:c.input,pages:[{page:{...c.page,markdown:quote,html:''},kinds:['stay']},{page:{...c.page,url:'https://other.example/room',markdown:'A different room EUR90 per night.',html:''},kinds:['stay']}],signal:new AbortController().signal};
 const original=c.injectedSemanticResponse.offers[0];const row={...original,evidenceQuote:quote};for(const key of ['productQuote','priceQuote','unitQuote','applicabilityQuote','amountText','currencyText'])delete row[key];
 assert.equal(verify(context,JSON.stringify({offers:[row]}))[0].unitPrice,125);
 for(const patch of [{amount:126},{pageRef:'p1'},{evidenceQuote:'Hotel del Patio Valencia invented price EUR125 per night.'}])assert.equal(verify(context,JSON.stringify({offers:[{...row,...patch}]})).length,0);
});

test('a property starting price without a nightly unit cannot become a room-night total',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Czech Inn Prague from US$15.';
 const ctx={input:{...c.input,destination:'Prague'},pages:[{page:{...c.page,title:'Czech Inn Prague',markdown:quote,html:''},kinds:['stay']}],signal:new AbortController().signal};
 const row={...c.injectedSemanticResponse.offers[0],productTitle:'Czech Inn Prague',evidenceQuote:quote,productQuote:null,amount:15,currency:'USD'};
 const out=verify(ctx,JSON.stringify({offers:[row]}));assert.equal(out[0].estimatedTotal,null);assert.equal(out[0].basis,'unknown');
});

test('per-person nightly hotel rates retain their unit and multiply nights and adults',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Hotel del Patio Valencia double room EUR65 per person per night.';
 const ctx={input:{...c.input,adults:2,travelers:2,startDate:'2027-06-08',endDate:'2027-06-11'},pages:[{page:{...c.page,markdown:quote,html:''},kinds:['stay']}],signal:new AbortController().signal};
 const row={...c.injectedSemanticResponse.offers[0],amount:65,currency:'EUR',basis:'per_person_night',evidenceQuote:quote,productQuote:null};
 const out=verify(ctx,JSON.stringify({offers:[row]}));assert.equal(out[0].estimatedTotal,390);assert.equal(out[0].quantity,6);assert.equal(out[0].basis,'per_person_night');
});

test('an actual airport page title supplies city context without turning an individual ticket into a party fare',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),heading='Prague Airport | How much is a ticket to the city centre?',quote='A one-way ticket on the Airport Express bus costs CZK 200.';
 const input={...c.input,origin:'',destination:'Prague',travelers:2,slot:{id:'airport_arrival',kind:'transfer',mode:'airport-arrival',origin:'',destination:'Prague',startDate:c.input.startDate,endDate:c.input.startDate}};
 const ctx={input,pages:[{page:{...c.page,title:heading,markdown:quote,html:''},kinds:['transfer']}],signal:new AbortController().signal};
 const row={...c.injectedSemanticResponse.offers[0],kind:'transfer',productTitle:'Airport Express bus one-way ticket',productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:200,amountText:'200',currency:'CZK',currencyText:'CZK',basis:'transfer_oneway_per_person'};
 const out=verify(ctx,JSON.stringify({offers:[row]}));assert.equal(out[0].estimatedTotal,400);assert.equal(out[0].title,'one-way ticket on the Airport Express bus');
 assert.equal(verify({...ctx,input:{...input,destination:'Rome'}},JSON.stringify({offers:[row]})).length,0);
 const party=verify(ctx,JSON.stringify({offers:[{...row,basis:'transfer_oneway_party'}]}));assert.equal(party[0].estimatedTotal,null);
});

test('numbered source references resolve only to their own actual passages',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),request=componentRequests({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal})[0];
 const spans=request.context.pages[0].evidenceSpans,original=c.injectedSemanticResponse.offers[0];
 const price=spans.find(span=>span.text.includes('125')),product=spans.find(span=>span.text.includes(original.productTitle));
 const row={...original,evidenceRef:price.id,productRef:product.id};for(const key of ['productQuote','priceQuote','unitQuote','applicabilityQuote','amountText','currencyText','assumptions'])delete row[key];
 const out=verify(request.context,JSON.stringify({offers:[row]}));assert.equal(out[0].unitPrice,125);assert.ok(out[0].semanticProof.priceQuote.includes('125'));
 for(const patch of [{evidenceRef:'q999'},{pageRef:'p99'},{amount:126},{currency:'USD'}])assert.equal(verify(request.context,JSON.stringify({offers:[{...row,...patch}]})).length,0);
});

 test('bounded batches retain every retrieved alternative rather than silently dropping pages',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 const pages=Array.from({length:7},(_,n)=>({page:{...c.page,url:'https://alternative'+n+'.example.org/product'},kinds:['stay']}));
 const tasks=componentRequests({input:c.input,pages,signal:new AbortController().signal});
 assert.deepEqual(Array.from(tasks.flatMap(task=>task.context.pages.map(p=>p.page.url))),pages.map(p=>p.page.url));
 for(const task of tasks)assert.ok(task.estimatedContextTokens<=8000);
 });

test('a sourced leg stops redundant queued inference only after a usable price, retaining fallbacks for unknown units',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 const pages=Array.from({length:13},(_,n)=>({page:{...c.page,url:'https://candidate'+n+'.example.org/room'},kinds:['stay']}));
 for(const usable of [true,false]){
  let calls=0;
  const rows=await extract({input:{...c.input,slot:{id:'room',kind:'stay',mode:'room'}},pages,signal:new AbortController().signal},async(messages)=>{
   calls++;const data=JSON.parse(messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));
   return {content:JSON.stringify({offers:[{...c.injectedSemanticResponse.offers[0],productUrl:data.pages[0].url,...usable?{}:{basis:'unknown'}}]}),provider:'offline-injected-reader'};
  });
  if(usable){assert.ok(calls<=2);assert.ok(rows.some(row=>row.estimatedTotal!==null));}
  else {assert.ok(calls>2);assert.ok(rows.every(row=>row.estimatedTotal===null));}
 }
});

test('explicit public room units use the same proof checks and cannot admit a bare starting price or ancillary charge',()=>{
 const literal=load('trip-planner-extract').verifyLiteralPlannerOptions;
 const input={origin:'Riga',destination:'Tallinn',startDate:'2027-08-10',endDate:'2027-08-13',travelers:2,adults:2,rooms:1,slot:{id:'stay',kind:'stay',mode:'room',occupancy:2}};
 const quote='Double room EUR 110 per room per night, two guests.';
 const page={url:'https://linden.example.org/rooms',title:'Linden House Tallinn — Double rooms',observedAt:'2026-11-17T19:00:00Z',html:'',markdown:'# Linden House Tallinn — Double rooms\n'+quote};
 const option={component:'stay',unitPrice:110,currency:'EUR',basis:'per_room_night',evidenceText:quote,fromPrice:true};
 const ctx=new AbortController().signal;const valid=literal(input,page,[option],ctx);assert.equal(valid.length,1);assert.equal(valid[0].estimatedTotal,330);assert.equal(valid[0].match,'advertised');
 for(const bad of ['Double room from EUR 110.','Double room city tax EUR 110 per room per night.','Single room EUR 110 per room per night.','Double room EUR 110 per room per night; breakfast supplement EUR 20.']){
  assert.equal(literal(input,{...page,markdown:page.title+'\n'+bad},[{...option,evidenceText:bad}],ctx).length,0);
 }
 assert.equal(literal(input,page,[{...option,unitPrice:90}],ctx).length,0);
});

test('multi-city price readers share a bounded queue and release capacity after failures',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');let active=0,max=0,calls=0;
 const context=()=>({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal});
 const outputs=await Promise.all(Array.from({length:8},()=>extract(context(),async()=>{
  const call=++calls;active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,5));active--;
  if(call===1)throw Error('fixture transport failure');
  return {content:JSON.stringify(c.injectedSemanticResponse),provider:'offline-injected-reader'};
 })));
 assert.equal(calls,8);assert.ok(max<=2);assert.equal(outputs.filter(rows=>rows.length===1).length,7);assert.equal(active,0);
});

test('cancelled queued price reads never dispatch after another call releases its slot',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');let calls=0;const releases=[];
 const context=signal=>({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal});
 const blocked=async()=>{calls++;await new Promise(resolve=>releases.push(resolve));return {content:'{"offers":[]}',provider:'offline-injected-reader'};};
 const first=[extract(context(new AbortController().signal),blocked),extract(context(new AbortController().signal),blocked)];
 await new Promise(r=>setTimeout(r,0));
 const cancelled=new AbortController();const third=extract(context(cancelled.signal),blocked);cancelled.abort(Error('fixture cancelled'));
 await assert.rejects(third,/fixture cancelled/);assert.equal(calls,2);releases.forEach(release=>release());await Promise.all(first);assert.equal(calls,2);
});

test('a hotel named after the destination cannot override its actual structured location',()=>{
 const literal=load('trip-planner-extract').verifyLiteralPlannerOptions;const quote='Double room EUR 110 per room per night, two guests.';
 const page={url:'https://property.example.org/rooms',title:'Tallinn Hotel — Double rooms',observedAt:'2026-11-17T19:00:00Z',html:'<script type="application/ld+json">{"@type":"Hotel","address":{"addressLocality":"Nairobi"}}</script>',markdown:'# Tallinn Hotel — Double rooms\n'+quote};
 const input={origin:'Riga',destination:'Tallinn',startDate:'2027-08-10',endDate:'2027-08-13',travelers:2,adults:2,rooms:1,slot:{id:'stay',kind:'stay',mode:'room',occupancy:2}};
 assert.equal(literal(input,page,[{component:'stay',unitPrice:110,currency:'EUR',basis:'per_room_night',evidenceText:quote,fromPrice:true}],new AbortController().signal).length,0);
});

test('large embedded media and verbose metadata cannot crowd the actual visible room rate out of the reader',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const price='Double room EUR 110 per room per night for two guests.';
 const page={...c.page,html:'<script type="application/ld+json">'+JSON.stringify({'@type':'Hotel',description:'Amenity metadata. '.repeat(1500)})+'</script><main><img src="data:image/svg+xml;base64,'+'A'.repeat(7000)+'"><h1>Room prices</h1><p>'+price+'</p></main>',markdown:'Image placeholder'};
 const evidence=doc(page,2200);assert.ok(evidence.includes(price));assert.ok(!evidence.includes('A'.repeat(100)));assert.ok(evidence.length<2400);
});

test('a source window can verify adjacent JSON-LD money fields without joining separate objects',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const title='Hotel del Patio Valencia';
 for(const [quote,accepted] of [['prefix "price":125,"priceCurrency":"EUR","name":"cut off',true],['prefix "priceCurrency":"EUR","price":"125.00","name":"cut off',true],['prefix "price":125},{"priceCurrency":"EUR" suffix',false],['prefix "price":120,"priceCurrency":"EUR" suffix',false]]){
  const page={...c.page,html:'',markdown:title+' habitación doble por noche. '+quote};const row={...c.injectedSemanticResponse.offers[0],productQuote:title,priceQuote:quote,unitQuote:'habitación doble por noche.',applicabilityQuote:title};
  assert.equal(verify({input:c.input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal},JSON.stringify({offers:[row]})).length,accepted?1:0);
 }
});

test('a schema.org-shaped answer is repaired once against the same source snapshot',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');let calls=0;const snapshots=[];
 const rows=await extract({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal},async messages=>{snapshots.push(messages[1].content);return {content:JSON.stringify(++calls===1?{'@type':'Offer',price:125}:c.injectedSemanticResponse),provider:'offline-injected-reader'};});
 assert.equal(calls,2);assert.equal(rows.length,1);assert.equal(snapshots[0],snapshots[1]);
});

test('a rejected amount is corrected against the immutable source instead of loosening money verification',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');let calls=0;
 const rows=await extract({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal},async()=>({provider:'offline-injected-reader',content:JSON.stringify(++calls===1?{offers:[{...c.injectedSemanticResponse.offers[0],amount:126,amountText:'126'}]}:c.injectedSemanticResponse)}));
 assert.equal(calls,2);assert.equal(rows.length,1);assert.equal(rows[0].unitPrice,125);
});

test('separate literal room, amount and page-wide unit references support a genuine double-room rate',()=>{
 const title='Hotel Linden House Tallinn',spans=[{id:'q0',text:title},{id:'q1',text:'Double room EUR 110.'},{id:'q2',text:'All room rates are per room per night.'},{id:'q3',text:'Single room EUR 75.'}];
 const page={url:'https://linden.example.org/rooms',title,observedAt:'2026-11-17T19:00:00Z',html:'',markdown:spans.map(s=>s.text).join('\n')};
 const input={origin:'Riga',destination:'Tallinn',startDate:'2027-08-10',endDate:'2027-08-13',travelers:2,adults:2,rooms:1,slot:{id:'stay',kind:'stay',mode:'room',occupancy:2}};
 const context={input,pages:[{page,kinds:['stay'],evidenceSpans:spans,evidenceText:spans.map(s=>s.text).join('\n[OMITTED SOURCE TEXT]\n')}],signal:new AbortController().signal};
 const row={pageRef:'p0',priceRole:'base_product',relevance:'requested_component',amount:110,currency:'EUR',basis:'per_room_night',fromPrice:true,appliesToParty:'general_adult',scope:null,evidenceRef:'q1',productRef:'q1',unitRef:'q2',applicabilityRef:null};
 const good=verify(context,JSON.stringify({offers:[row]}));assert.equal(good.length,1);assert.equal(good[0].estimatedTotal,330);
 assert.equal(verify(context,JSON.stringify({offers:[{...row,unitRef:'q99'}]})).length,0);
 assert.equal(verify(context,JSON.stringify({offers:[{...row,evidenceRef:'q3',amount:75}]})).length,0);
});
test('a remote page-wide nightly-unit statement remains available beside the actual price',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const page={...c.page,html:'',markdown:'Hotel del Patio Valencia double room EUR125. '+('Other hotel information. '.repeat(250))+'All room rates are per room per night.'};
 const evidence=doc(page,2200);assert.ok(evidence.includes('EUR125'));assert.ok(evidence.includes('All room rates are per room per night.'));
});

test('a received incomplete source completion is repaired once without re-reading its pages',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');let calls=0;
 const rows=await extract({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal},async()=>{if(++calls===1)throw Object.assign(Error('incomplete completion'),{code:'gateway_shape'});return {provider:'offline-injected-reader',content:JSON.stringify(c.injectedSemanticResponse)};});
 assert.equal(calls,2);assert.equal(rows.length,1);
});

test('a later source deadline retains an earlier verified price without inventing missing coverage',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),controller=new AbortController();let calls=0;
 const pages=Array.from({length:5},(_,n)=>({page:{...c.page,url:c.page.url+'?source='+n},kinds:['stay']}));
 const rows=await extract({input:c.input,pages,signal:controller.signal},async()=>{
  calls++;
  if(calls===1)return {content:JSON.stringify({offers:[{...c.injectedSemanticResponse.offers[0],productUrl:pages[0].page.url}]}),provider:'offline-injected-reader'};
  controller.abort(Error('source deadline'));throw controller.signal.reason;
 });
 assert.equal(calls,2);assert.equal(rows.length,1);assert.equal(rows[0].unitPrice,125);
});

test('synthetic discovery labels are never mistaken for contiguous source quotes',()=>{
 const literal=load('trip-planner-extract').verifyLiteralPlannerOptions;
 const page={url:'https://operator.example.org/tours',title:'Tallinn Food Tours',observedAt:'2026-11-17T19:00:00Z',html:'',markdown:'# Tallinn Food Tours\n## Market food walk\nThree food tastings. Cost: 80 EUR/person. Includes the market visit.'};
 const input={origin:'',destination:'Tallinn',startDate:'2027-08-10',endDate:'2027-08-10',travelers:2,adults:2,currency:'EUR'};
 const option={component:'activity',title:'Tallinn Food Tours — Market food walk',unitPrice:80,currency:'EUR',basis:'per_person',evidenceText:'Tallinn Food Tours — Market food walk Three food tastings. Cost: 80 EUR/person. Includes the market visit.',fromPrice:false};
 const rows=literal(input,page,[option],new AbortController().signal);assert.equal(rows.length,1);assert.equal(rows[0].estimatedTotal,160);assert.ok(!rows[0].semanticProof.priceQuote.includes('—'));
 assert.equal(literal(input,page,[{...option,evidenceText:option.title+' Invented food walk 80 EUR/person.'}],new AbortController().signal).length,0);
});

test('the AI refines only public retrieval facts, without exposing private preferences or inventing URLs',async()=>{
 const {planRoomRateQuery}=load('trip-planner-extract');let wire;
 const input={origin:'Dublin',destination:'Prague',startDate:'2027-06-08',endDate:'2027-06-11',travelers:2,rooms:1,preferences:['private@example.org'],slot:{mode:'room',occupancy:2}};
 const query=await planRoomRateQuery(input,[],['Prague hotels'],new AbortController().signal,async(messages,signal,options)=>{wire={messages,options};return {content:JSON.stringify({query:'Praha penzion cenik dvouluzkovy pokoj za noc'}),provider:'offline-injected-model'};});
 assert.match(wire.messages[0].content,/JSON/);assert.match(query,/Praha/);assert.ok(!JSON.stringify(wire).includes('private@example.org'));assert.ok(!Object.hasOwn(wire.options,'model'));
 for(const bad of ['Prague hotels','https://invented.example.org/','private@example.org'])assert.equal(await planRoomRateQuery(input,[],['Prague hotels'],new AbortController().signal,async()=>({content:JSON.stringify({query:bad}),provider:'offline-injected-model'})),null);
});

test('Czech double-room tariffs preserve the actual occupancy, nightly unit and crown price',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Penzion Praha Dvoulůžkový pokoj: 2 000,- Kč za noc.';
 const page={...c.page,url:'https://penzion.example.org/cenik',title:'Penzion Praha — ceník',markdown:quote,html:''};
 const input={...c.input,destination:'Prague',travelers:2,adults:2,rooms:1,slot:{id:'stay_1',kind:'stay',mode:'room',occupancy:2}};
 const row={...c.injectedSemanticResponse.offers[0],productUrl:page.url,productTitle:'Penzion Praha',productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:2000,amountText:'2000',currency:'CZK',currencyText:'Kč',basis:'per_room_night'};
 const rows=verify({input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal},JSON.stringify({offers:[row]}));assert.equal(rows.length,1);assert.equal(rows[0].estimatedTotal,6000);
 const single=quote.replace('Dvoulůžkový','Jednolůžkový');assert.equal(verify({input,pages:[{page:{...page,markdown:single},kinds:['stay']}],signal:new AbortController().signal},JSON.stringify({offers:[{...row,productQuote:single,priceQuote:single,unitQuote:single,applicabilityQuote:single}]})).length,0);
});

test('a city-only transit fare cannot silently become an airport-transfer price',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const input={origin:'',destination:'Vienna',startDate:'2027-06-14',endDate:'2027-06-14',travelers:2,adults:2,rooms:1,slot:{id:'airport',kind:'transfer',mode:'airport-departure'}};
 const quote='Vienna city network single ticket EUR 2.40 per adult.';const page={...c.page,url:'https://transit.example.org/tickets',title:'Vienna tickets',markdown:quote,html:''};
 const offer={...c.injectedSemanticResponse.offers[0],kind:'transfer',productTitle:page.title,productUrl:page.url,productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:2.4,amountText:'2.40',currency:'EUR',currencyText:'EUR',basis:'transfer_oneway_per_person'};
 assert.equal(verify({input,pages:[{page,kinds:['transfer']}],signal:new AbortController().signal},JSON.stringify({offers:[offer]})).length,0);
 const exclusion=' City Airport Train and special airport buses are excluded. '+quote;
 assert.equal(verify({input,pages:[{page:{...page,markdown:exclusion},kinds:['transfer']}],signal:new AbortController().signal},JSON.stringify({offers:[{...offer,priceQuote:exclusion,unitQuote:exclusion,applicabilityQuote:exclusion}]})).length,0);
 const valid=quote.replace('city network','airport bus');const rows=verify({input,pages:[{page:{...page,markdown:valid},kinds:['transfer']}],signal:new AbortController().signal},JSON.stringify({offers:[{...offer,productQuote:valid,priceQuote:valid,unitQuote:valid,applicabilityQuote:valid}]}));assert.equal(rows.length,1);assert.equal(rows[0].estimatedTotal,4.8);
});

test('primary JSON-LD pricing is not crowded out by visible related-product prices',()=>{
 const page={url:'https://operator.example.org/tour',title:'Alfama tasting tour',observedAt:'2026-11-17T23:00:00Z',markdown:Array.from({length:80},(_,n)=>`Related excursion ${n}: $${n+20}`).join('\n'),html:'<style>'+'.unused{}'.repeat(55000)+'</style><script type="application/ld+json">'+JSON.stringify({'@type':'Product',name:'Alfama tasting tour',reviews:'Excellent '.repeat(1000),offers:{'@type':'Offer',price:'117.78',priceCurrency:'USD'}})+'</script>'};
 const evidence=doc(page,2200);assert.match(evidence,/117\.78/);assert.match(evidence,/priceCurrency/);assert.match(evidence,/Alfama tasting tour/);
});

test('a visible footer address remains available beside a room tariff and search controls',()=>{
 const page={url:'https://pension.example.org/prices',title:'Price list — Pension Petra',observedAt:'2026-11-17T23:00:00Z',markdown:'Double room 1300 CZK per room per night.',html:'<main><h1>Pension Petra</h1><input name="arrival"><p>Double room 1300 CZK per room per night.</p></main><footer><p>Na Dolnici 39, 155 00 Praha 5, CZ</p></footer>'};
 const evidence=doc(page,2200);assert.match(evidence,/Na Dolnici 39, 155 00 Praha 5, CZ/);assert.match(evidence,/1300 CZK/);
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),input={...c.input,destination:'Prague',travelers:2,adults:2,rooms:1,slot:{id:'stay_1',kind:'stay',mode:'room',occupancy:2}};
 const quote='Double room 1300 CZK per room per night.',row={...c.injectedSemanticResponse.offers[0],productUrl:page.url,productTitle:'Pension Petra',productQuote:'Pension Petra',priceQuote:quote,unitQuote:quote,applicabilityQuote:'Na Dolnici 39, 155 00 Praha 5, CZ',amount:1300,amountText:'1300',currency:'CZK',currencyText:'CZK',basis:'per_room_night'};
 assert.equal(verify({input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal},JSON.stringify({offers:[row]})).length,1);
});

test('dated slot interpretation batches alternatives within the context bound while preserving independent source pages',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const input={...c.input,slot:{id:'stay_1',kind:'stay',mode:'room',occupancy:2}};
 const pages=Array.from({length:3},(_,n)=>({page:{...c.page,url:`https://supplier${n}.example.org/rooms`},kinds:['stay']}));
 const requests=componentRequests({input,pages,signal:new AbortController().signal});assert.ok(requests.length<3);
 assert.equal(JSON.stringify(requests.flatMap(request=>request.context.pages.map(p=>p.page.url))),JSON.stringify(pages.map(p=>p.page.url)));
 requests.forEach(request=>{assert.ok(request.context.pages.length<=3);assert.ok(request.estimatedContextTokens<=8000);assert.equal(Object.hasOwn(request.options,'model'),false);});
});

test('price references bind tool-parsed amounts and currencies to their own page',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const request=componentRequests({input:c.input,pages:[{page:c.page,kinds:['stay']}],signal:new AbortController().signal})[0];
 const page=request.context.pages[0],price=page.priceReferences.find(price=>price.amount===125&&price.currency==='EUR');assert.ok(price);
 const base={...c.injectedSemanticResponse.offers[0],priceRef:price.ref,productRef:null,unitRef:null,applicabilityRef:null,amount:99999,currency:'USD'};
 const rows=verify(request.context,JSON.stringify({offers:[base]}));assert.equal(rows.length,1);assert.equal(rows[0].unitPrice,125);assert.equal(rows[0].currency,'EUR');
 assert.equal(verify(request.context,JSON.stringify({offers:[{...base,priceRef:'p9:q0:m0'}]})).length,0);
});

test('explicit euro labels are parsed without guessing dotted ambiguous crown amounts',()=>{
 const tokens=load('trip-planner-extract').sourcePriceTokens('Double room from 1.300 CZK 52 eurs per room per night.');
 assert.ok(tokens.some(price=>price.amount===52&&price.currency==='EUR'));assert.ok(!tokens.some(price=>price.amount===1300||price.amount===1.3));
 assert.equal(load('trip-planner-extract').sourcePriceTokens('52 eurozone units').length,0);
});

test('city context far from prices remains literal source evidence',()=>{
 const page={url:'https://pension.example.org/rooms',title:'Rooms and prices',observedAt:'2026-11-17T23:00:00Z',html:'',markdown:'Double room EUR52 per room per night. '+('Other amenities. '.repeat(500))+'Our garden room overlooks Prague and has its own entrance.'};
 const evidence=doc(page,2200,'Prague');assert.match(evidence,/overlooks Prague/);assert.match(evidence,/EUR52/);
});

test('table tariffs preserve rowspan columns and bind the actual room occupancy to currency headers',()=>{
 const {publicTablePrices:prices}=load('public-table-prices');
 const html='<table><tr><th>Single use</th><th>CZK</th><th>EUR</th><th rowspan="2"></th><th>Double use</th><th>CZK</th><th>EUR</th></tr><tr><td>1 Person/Night in Double Room</td><td>900,-</td><td>36</td><td>2 People/Night in Double Room</td><td>1500,-</td><td>60</td></tr></table>';
 const facts=prices(html);assert.equal(facts.find(p=>p.ref==='t0:r1:c6').amount,60);assert.equal(facts.find(p=>p.ref==='t0:r1:c6').currency,'EUR');assert.match(facts.find(p=>p.ref==='t0:r1:c6').label,/2 People/);assert.equal(facts.find(p=>p.ref==='t0:r1:c2').amount,36);
});
test('hidden cells do not shift table currencies and ambiguous dollars never acquire an invented currency',()=>{
 const {publicTablePrices:prices}=load('public-table-prices');
 const html='<table><tr><th>Room</th><th hidden>CZK</th><th>EUR</th></tr><tr><td>Double room per night</td><td hidden>1500</td><td>60</td></tr></table>';
 assert.equal(prices(html).length,1);assert.equal(prices(html)[0].currency,'EUR');assert.equal(prices(html)[0].amount,60);
 const dollar='<table><tr><th>Room</th><th>$</th></tr><tr><td>Double room per night</td><td>60</td></tr></table>';assert.equal(prices(dollar).length,0);assert.equal(prices(dollar,'USD')[0].currency,'USD');
 const old='<table><tr><th>Room</th><th>EUR</th></tr><tr><td>Double room per night</td><td><del>90</del>60</td></tr></table>';assert.equal(prices(old)[0].amount,60);
});
test('a real single-room price reference cannot borrow a double-room heading from another table row',()=>{
 const input={destination:'Prague',startDate:'2027-06-08',endDate:'2027-06-11',travelers:2,adults:2,children:0,rooms:1,slot:{mode:'room',occupancy:2}};
 const page={url:'https://hotel.example.org/tariff',title:'Pension Prague Double rooms',observedAt:'2026-11-17T23:00:00Z',markdown:'Pension Prague Double rooms. All rates per room per night.',html:'<h1>Pension Prague Double rooms</h1><p>All rates per room per night.</p><table><tr><th>Room</th><th>EUR</th></tr><tr><td>Single room</td><td>50</td></tr><tr><td>Double room</td><td>100</td></tr></table>'};
 const task=componentRequests({input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal})[0],snapshot=task.context.pages[0];
 const price=amount=>snapshot.priceReferences.find(value=>value.tableBinding&&value.amount===amount);
 const unit=snapshot.evidenceSpans.find(span=>span.text.includes('per room per night'));
 const heading=snapshot.evidenceSpans.find(span=>span.id.endsWith(':label')&&span.text==='Double room');
 const offer={pageRef:'p0',priceRef:price(50).ref,productRef:heading.id,unitRef:unit.id,applicabilityRef:null,locationRef:null,priceRole:'base_product',relevance:'requested_component',basis:'per_room_night',fromPrice:false,appliesToParty:'general_adult',scope:null};
 assert.equal(verify(task.context,JSON.stringify({offers:[offer]})).length,0);
 const accepted=verify(task.context,JSON.stringify({offers:[{...offer,priceRef:price(100).ref}]}));
 assert.equal(accepted.length,1);assert.equal(accepted[0].estimatedTotal,300);assert.equal(accepted[0].semanticProof.tableBinding.label,'Double room');
});
test('room-prefixed breakfast supplements stay ancillary while included breakfast stays a room rate',()=>{
 const input={destination:'Prague',startDate:'2027-06-08',endDate:'2027-06-11',travelers:2,adults:2,children:0,rooms:1,slot:{mode:'room',occupancy:2}};
 for(const [label,amount,expected] of [['Double room breakfast supplement',10,0],['Double room breakfast included',100,1]]){
  const page={url:'https://hotel.example.org/tariff',title:'Pension Prague Double rooms',observedAt:'2026-11-17T23:00:00Z',markdown:'Pension Prague Double rooms. All rates per room per night.',html:`<h1>Pension Prague Double rooms</h1><p>All rates per room per night.</p><table><tr><th>Room</th><th>EUR</th></tr><tr><td>${label}</td><td>${amount}</td></tr></table>`};
  const task=componentRequests({input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal})[0],snapshot=task.context.pages[0];
  const price=snapshot.priceReferences.find(value=>value.tableBinding&&value.amount===amount),unit=snapshot.evidenceSpans.find(span=>span.text.includes('per room per night'));
  const heading=snapshot.evidenceSpans.find(span=>span.id.endsWith(':label')&&span.text===label);
  const offer={pageRef:'p0',priceRef:price.ref,productRef:heading.id,unitRef:unit.id,applicabilityRef:null,locationRef:null,priceRole:'base_product',relevance:'requested_component',basis:'per_room_night',fromPrice:false,appliesToParty:'general_adult',scope:null};
  const accepted=verify(task.context,JSON.stringify({offers:[offer]}));assert.equal(accepted.length,expected,label);
  if(expected){assert.equal(accepted[0].estimatedTotal,300);assert.equal(accepted[0].semanticProof.tableBinding.label,label);}
 }
});

test('partial useful evidence is retained without rewarding a second forged source reference',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),verdicts=[];
 const pages=[0,1].map(n=>({page:{...c.page,url:`https://supplier${n}.example.org/rooms`},kinds:['stay']}));
 const rows=await extract({input:c.input,pages,signal:new AbortController().signal},async()=>({provider:'offline-validator-fixture',reportQuality:async(...v)=>verdicts.push(v),content:JSON.stringify({offers:[{...c.injectedSemanticResponse.offers[0],pageRef:'p0',productUrl:pages[0].page.url},{...c.injectedSemanticResponse.offers[0],pageRef:'p1',productUrl:pages[1].page.url,locationRef:'p1:forged'}]})}));
 assert.equal(rows.length,1);assert.equal(verdicts.length,1);assert.equal(verdicts[0][0],false);assert.equal(verdicts[0][1],'source_validation_failed');
});

test('fresh observation cannot revive a promotion with an explicitly expired source validity period',()=>{
 const {expiredOfferWindow:expired}=load('trip-planner-extract');const at='2026-11-29T00:00:00Z';
 assert.equal(expired('Typical price 350 CZK/person/night SPECIAL OFFER 1.10.2011-20.12.2011 350 CZK/person/night',at),true);
 assert.equal(expired('Rates valid from 2025-06-01 to 2025-08-31 EUR 100 per night',at),true);
 assert.equal(expired('SPECIAL OFFER 1.5.2027-31.5.2027 EUR 100 per night',at),false);
 assert.equal(expired('Hotel built in 1911. Double room EUR 100 per room per night.',at),false);
 assert.equal(expired('Updated 2025-06-01. Room EUR 100 per night.',at),false);
});

test('the actual semantic verifier rejects an expired cited price rather than treating read time as price validity',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const wire=structuredClone(c.injectedSemanticResponse.offers[0]);
 const old=wire.priceQuote;wire.priceQuote=old+' SPECIAL OFFER 1.10.2011-20.12.2011';
 const page={...c.page,markdown:c.page.markdown+'\n'+wire.priceQuote};const reasons=[];
 const rows=verify({input:c.input,pages:[{page,kinds:[c.kind]}],signal:new AbortController().signal,onRead:(_kind,_url,reason)=>reasons.push(reason)},JSON.stringify({offers:[wire]}));
 assert.equal(rows.length,0);assert.ok(reasons.some(reason=>reason.includes('expired_published_offer')));
});

test('encoded tracking data cannot masquerade as an amount and currency pair',()=>{
 const {sourcePriceTokens}=load('trip-planner-extract');
 assert.equal(sourcePriceTokens('3Uvki0slJTTWCWSHk9obnZmYWGJYGNQurxFBJJc4BYrkVSe/DJeKeju4Ql3RxmaC9ykV3FrJZLKk9eGSWFh4RDQ3PWuKe6TSqQ5VUe/Rk1tmLfhC7gTCPJoolDe7ldyhACJcMthL0E18iD6LVPVxE8FT32BckYuh/1PgzMgAxp5a1I').length,0);
 for(const value of ['HUF 8000','8000 Ft','EUR125','125EUR','US$125'])assert.equal(sourcePriceTokens(value).length,1,value);
});
test('freshly scraped month-range hotel promotions remain expired after their stated window',()=>{
 const {expiredOfferWindow}=load('trip-planner-extract');
 assert.equal(expiredOfferWindow('Double room US$18 per night. Availability: February-March 2026 at this price.','2026-12-03T06:00:00Z'),true);
 assert.equal(expiredOfferWindow('Availability: February-March 2027 at this price.','2026-12-03T06:00:00Z'),false);
});


test('a requested region is supported only by literal same-property locality and region evidence',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 for(const [locality,region]of [['Göreme','Cappadocia'],['Florence','Tuscany'],['Town (West)','Region (North)']]){
  const name='Example Cave Hotel',price='Deluxe Double Room EUR125 per night.';
  const location=`${name} is located in ${locality}, in the ${region} region.`;
  const hotel={'@type':'Hotel',name,address:{addressLocality:locality}};
  const input={...c.input,destination:region,slot:{id:'stay',kind:'stay',mode:'room',origin:'',destination:region,startDate:c.input.startDate,endDate:c.input.endDate,occupancy:2}};
  const make=(quote,title=`${name} — Rooms`)=>({input,pages:[{page:{...c.page,title,markdown:price+' '+quote,html:`<script type="application/ld+json">${JSON.stringify(hotel)}</script><main>${price} ${quote}</main>`},kinds:['stay']}],signal:new AbortController().signal});
  const row=quote=>({...c.injectedSemanticResponse.offers[0],productTitle:'Deluxe Double Room',productQuote:price,priceQuote:price,unitQuote:price,applicabilityQuote:price,locationQuote:quote});
  assert.equal(verify(make(location),JSON.stringify({offers:[row(location)]})).length,1);
  for(const quote of [`Another Hotel is located in ${locality}, in the ${region} region.`,`${name} is located in ${locality}, in the Wrong Region.`,`${name} is located in Another City, in the ${region} region.`,`${name} is not located in ${locality}, in the ${region} region.`,`${name} in ${locality} offers tours of the ${region} region.`]){
   assert.equal(verify(make(quote),JSON.stringify({offers:[row(quote)]})).length,0,quote);
  }
  assert.equal(verify(make(location,'Different Property — Rooms'),JSON.stringify({offers:[row(location)]})).length,0,'unrelated structured property cannot lend its region to another hotel');
 }
});


test('room query planning uses low-effort central task selection without model or provider pins',async()=>{
 const {planRoomRateQuery}=load('trip-planner-extract'),c=fixture.cases[0];let options;
 const q=await planRoomRateQuery(c.input,[],[],new AbortController().signal,async(_messages,_signal,o)=>{options=o;return{content:JSON.stringify({query:'private double room official nightly tariff'})};});
 assert.ok(q);assert.equal(options.reasoningEffort,'low');assert.equal(options.taskPurpose,'foreground');assert.ok(!Object.hasOwn(options,'model'));assert.ok(!Object.hasOwn(options,'provider'));
});

test('source-call timeout starts after source-reader admission, not while queued',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),original=AbortSignal.timeout,release=[];let timeouts=0,calls=0;
 AbortSignal.timeout=ms=>{if(ms===32000)timeouts++;return original(ms);};
 const invoke=async(signal)=>extract({input:c.input,pages:[{page:c.page,kinds:[c.kind]}],signal},async()=>{calls++;await new Promise(r=>release.push(r));return{content:'{"offers":[]}',provider:'offline-queue-fixture'};});
 try{
  const a=invoke(new AbortController().signal),b=invoke(new AbortController().signal);await new Promise(r=>setTimeout(r,0));
  const control=new AbortController(),queued=invoke(control.signal).then(()=>null,e=>e);
  await new Promise(r=>setTimeout(r,0));assert.equal(calls,2);assert.equal(timeouts,2,'the queued source must not consume a central-call margin');
  control.abort(Error('cancel queued test'));await queued;release.splice(0).forEach(fn=>fn());await Promise.all([a,b]);assert.equal(calls,2);
 }finally{release.splice(0).forEach(fn=>fn());AbortSignal.timeout=original;}
});


test('a fare from London to Cappadocia cannot price the opposite requested leg by cross-heading word order',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 const raw='Flights from London to Trabzon Flights from London to Van. Flights from London to popular cities in Cappadocia Flights from London to Kayseri from GBP153 Flights from London to Nevşehir from GBP205.';
 const input={...c.input,origin:'Cappadocia',destination:'London',currency:'GBP',startDate:'2027-05-23',endDate:'2027-05-23',slot:{id:'transfer_2',kind:'transfer',mode:'intercity'}};
 const make=quote=>({input,pages:[{page:{...c.page,title:'Cappadocia to London flight options',markdown:quote,html:''},kinds:['transfer']}],signal:new AbortController().signal});
 const row=quote=>({...c.injectedSemanticResponse.offers[0],kind:'transfer',productTitle:'Cappadocia to London flight options',productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:153,amountText:'153',currency:'GBP',currencyText:'GBP',basis:'transfer_oneway_per_person'});
 assert.equal(verify(make(raw),JSON.stringify({offers:[row(raw)]})).length,0);
 for(const quote of ['Flights from Cappadocia to London from GBP153 one way per person.','Cappadocia → London fare GBP153 per person.','Best one-way flight to London from Cappadocia: GBP153 per adult.']){
  assert.equal(verify(make(quote),JSON.stringify({offers:[row(quote)]})).length,1,quote);
 }
 const reverse='Flights from London to Cappadocia from GBP153 per person.';
 const reverseContext=make(reverse);reverseContext.input={...input,origin:'London',destination:'Cappadocia'};
 assert.equal(verify(reverseContext,JSON.stringify({offers:[row(reverse)]})).length,1,'same sourced price is valid only for its real direction');
 const both='Cappadocia to London flights. London to Cappadocia from GBP153 per person.';
 assert.equal(verify(make(both),JSON.stringify({offers:[row(both)]})).length,0,'a forward heading cannot lend its identity to an opposite-direction fare');
});

test('an unqualified generic city-listing hotel rate cannot fill a double room for two adults',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 const quote='Exceptional · 1,417 reviews From US$117.90 per night Grand Galata Hotel & Spa Hotel in Beyoglu, Istanbul Airport shuttle (additional charge).';
 const input={...c.input,destination:'Istanbul',currency:'USD',slot:{id:'stay_1_1',kind:'stay',mode:'room',occupancy:2}};
 const page={...c.page,title:'The best hotels in Istanbul',markdown:quote,html:''};
 const row={...c.injectedSemanticResponse.offers[0],productTitle:page.title,productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:117.9,amountText:'117.90',currency:'USD',currencyText:'US$'};
 assert.equal(verify({input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal},JSON.stringify({offers:[row]})).length,0);
});


test('an explicitly historical as-of price cannot become current by being scraped again',()=>{
 const {expiredOfferWindow}=load('trip-planner-extract');
 assert.equal(expiredOfferWindow('275 TL (approximately EUR5-6, prices as of mid-2025).','2026-12-03T07:00:00Z'),true);
 assert.equal(expiredOfferWindow('Prices as of August 2026.','2026-12-03T07:00:00Z'),false);
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Airport bus from Istanbul airport to city centre EUR5 per person, prices as of mid-2025.';
 const row={...c.injectedSemanticResponse.offers[0],kind:'transfer',productTitle:'Istanbul Airport Bus',productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:5,amountText:'5',currencyText:'EUR',basis:'transfer_oneway_per_person'};
 const input={...c.input,destination:'Istanbul',slot:{id:'airport_arrival',kind:'transfer',mode:'airport-arrival'}};
 assert.equal(verify({input,pages:[{page:{...c.page,title:row.productTitle,observedAt:'2026-12-03T07:00:00Z',markdown:quote,html:''},kinds:['transfer']}],signal:new AbortController().signal},JSON.stringify({offers:[row]})).length,0);
});

test('a quoted minicab fare cannot be multiplied per person without passenger-unit evidence',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),input={...c.input,destination:'London',currency:'GBP',slot:{id:'airport_departure',kind:'transfer',mode:'airport-departure'}};
 const make=quote=>({input,pages:[{page:{...c.page,title:'Heathrow Airport London transport',markdown:quote,html:''},kinds:['transfer']}],signal:new AbortController().signal});
 const row=quote=>({...c.injectedSemanticResponse.offers[0],kind:'transfer',productTitle:'Heathrow Airport London transport',productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:45,amountText:'45',currency:'GBP',currencyText:'GBP',basis:'transfer_oneway_per_person'});
 for(const quote of ['A Heathrow airport taxi to central London costs roughly GBP45 to GBP75 for a pre-booked minicab.','London Heathrow airport taxi GBP45, bus GBP5 per person.'])assert.equal(verify(make(quote),JSON.stringify({offers:[row(quote)]})).length,0,quote);
 const shared='London Heathrow airport shared taxi GBP45 per person.';assert.equal(verify(make(shared),JSON.stringify({offers:[row(shared)]})).length,1);
 const bus='London Heathrow airport bus GBP45 per person, taxi GBP75.';assert.equal(verify(make(bus),JSON.stringify({offers:[row(bus)]})).length,1);
});

test('public guide ranges remain qualified starting estimates rather than confirmed scalar offers',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='A one-way flight from Istanbul to Cappadocia often costs from about USD30–70 per person when booked a few weeks ahead.';
 const input={...c.input,origin:'Istanbul',destination:'Cappadocia',currency:'USD',slot:{id:'transfer_1',kind:'transfer',mode:'intercity'}};
 const row={...c.injectedSemanticResponse.offers[0],kind:'transfer',productTitle:'Istanbul to Cappadocia guide',productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:30,amountText:'30',currency:'USD',currencyText:'USD',basis:'transfer_oneway_per_person'};
 const context={input,pages:[{page:{...c.page,title:row.productTitle,markdown:quote,html:''},kinds:['transfer']}],signal:new AbortController().signal};
 const [offer]=verify(context,JSON.stringify({offers:[row]}));assert.equal(offer.estimatedTotal,60);assert.equal(offer.match,'advertised');assert.equal(offer.fromPrice,true);assert.match(offer.assumptions.join(' '),/guidance range.*lower end.*not a dated supplier quote/);
 const [unknown]=verify(context,JSON.stringify({offers:[{...row,basis:'unknown'}]}));assert.equal(unknown.estimatedTotal,null);
 assert.equal(verify(context,JSON.stringify({offers:[{...row,priceRole:'unknown'}]})).length,0);
});


test('one-way flight units require source fare meaning rather than an AI enum or search widget',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),input={...c.input,origin:'Boston',destination:'Istanbul',currency:'USD',slot:{id:'flight_out',kind:'flight',mode:'oneway'}};
 const make=quote=>({input,pages:[{page:{...c.page,title:'Flights From Boston to Istanbul',markdown:quote,html:''},kinds:['flight']}],signal:new AbortController().signal});
 const row=quote=>({...c.injectedSemanticResponse.offers[0],kind:'flight',productTitle:'Flights From Boston to Istanbul',productQuote:'Flights From Boston to Istanbul',priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:749,amountText:'749',currency:'USD',currencyText:'USD',basis:'oneway_per_person'});
 const widget='Flights From Boston to Istanbul Boston - Istanbul flights from USD749 expand_more 1 Passenger, Economy expand_more From To Departure date today Return date today Search flight.';
 assert.equal(verify(make(widget),JSON.stringify({offers:[row(widget)]})).length,0);
 const controls='Boston to Istanbul from USD749. One way Round trip 1 passenger Departure date Return date Search flights.';
 assert.equal(verify(make(controls),JSON.stringify({offers:[row(controls)]})).length,0);
 for(const quote of ['Boston to Istanbul One Way / Economy USD749 per adult.','Boston to Istanbul single ticket fare USD749 per adult.','Boston to Istanbul USD749 per adult, aller simple.','Boston to Istanbul USD749 per adult, tek yön.','Boston to Istanbul USD749 per adult, Hinflug.'])assert.equal(verify(make(quote),JSON.stringify({offers:[row(quote)]})).length,1,quote);
 const footnote='Boston to Istanbul fares from USD749. Fares are based on one-way travel. Departure date Return date Search flights.';
 assert.equal(verify(make(footnote),JSON.stringify({offers:[row(footnote)]})).length,1,'an actual fare condition can coexist with page search controls');
});

test('actual public double-room rate and nightly units survive a bounded request alongside cheaper generic hotel metadata',()=>{
 const {page}=JSON.parse(readFileSync(new URL('./fixtures/actual-public-room-window-20261203.json',import.meta.url),'utf8'));
 const input={origin:'',destination:'London',startDate:'2027-05-23',endDate:'2027-05-24',travelers:2,adults:2,children:0,rooms:1,currency:'USD',categories:['stay'],slot:{id:'stay_3_1',kind:'stay',mode:'room',origin:'',destination:'London',startDate:'2027-05-23',endDate:'2027-05-24',occupancy:2}};
 const requests=componentRequests({input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal});assert.equal(requests.length,1);
 const data=JSON.parse(requests[0].messages[1].content.slice('PUBLIC SOURCE DATA\n'.length)),p=data.pages[0];
 assert.ok(p.spans.some(span=>/Double room[^]*\$520 nightly with fees/.test(span.text)),'the actual double-room card must reach the model instead of only hotel-wide $441 metadata');
 assert.ok(p.prices.some(price=>price.amount===519.63&&price.currency==='USD'),'retain the exact source currency/amount from the same double-room structured offer');
 assert.ok(p.spans.some(span=>span.text.includes('London')));assert.equal(p.observedAt,page.observedAt);
});


test('a property transport FAQ price cannot borrow a separate double-room nightly unit',()=>{
 const {page}=JSON.parse(readFileSync(new URL('./fixtures/actual-public-room-window-20261203.json',import.meta.url),'utf8'));
 const input={origin:'',destination:'London',startDate:'2027-05-23',endDate:'2027-05-24',travelers:2,adults:2,children:0,rooms:1,currency:'USD',categories:['stay'],slot:{id:'stay_3_1',kind:'stay',mode:'room',occupancy:2}};
 const request=componentRequests({input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal})[0],data=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length)),p=data.pages[0];
 const unit=p.spans.find(span=>/Double room[^]*\$520 nightly with fees/.test(span.text));
 const candidate=price=>({pageRef:'p0',priceRef:price.ref,productRef:null,unitRef:unit.id,applicabilityRef:null,locationRef:null,priceRole:'base_product',relevance:'requested_component',basis:'per_room_night',fromPrice:true,appliesToParty:'general_adult',scope:null});
 const taxi=p.prices.find(price=>price.amount===110&&price.currency==='GBP');assert.ok(taxi,'actual saved property page contains a separate airport taxi price');
 assert.equal(verify(request.context,JSON.stringify({offers:[candidate(taxi)]})).length,0);
 const room=p.prices.find(price=>price.amount===519.63&&price.currency==='USD');assert.ok(room);
 assert.equal(verify(request.context,JSON.stringify({offers:[candidate(room)]})).length,1,'the real double-room card remains valid despite another transport FAQ on its page');
});


test('a cheapest-one-way header for one price cannot lend its unit to another flight price',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),price='Istanbul offers {"price":731,"priceCurrency":"USD","@type":"Offer"}',heading='Boston to Istanbul: USD319 is the cheapest one-way flight price found by a user in the last five days.';
 const page={...c.page,title:'Boston to Istanbul flights',markdown:price+' '+heading,html:''};
 const input={...c.input,origin:'Boston',destination:'Istanbul',currency:'USD',slot:{id:'flight_out',kind:'flight',mode:'oneway'}};
 const context={input,pages:[{page,kinds:['flight']}],signal:new AbortController().signal};
 const row={...c.injectedSemanticResponse.offers[0],kind:'flight',productTitle:page.title,productQuote:page.title,priceQuote:price,unitQuote:price,applicabilityQuote:heading,amount:731,amountText:'731',currency:'USD',currencyText:'USD',basis:'oneway_per_person'};
 // Include the literal page heading as separately retrievable evidence.
 context.pages[0].page.markdown=page.title+' '+page.markdown;
 assert.equal(verify(context,JSON.stringify({offers:[row]})).length,0);
 const correct={...row,priceQuote:heading,unitQuote:heading,amount:319,amountText:'319'};
 assert.equal(verify(context,JSON.stringify({offers:[correct]})).length,1);
 const general='All fares are based on one-way travel.';context.pages[0].page.markdown+=' '+general;
 assert.equal(verify(context,JSON.stringify({offers:[{...row,unitQuote:general,applicabilityQuote:page.title}]})).length,1,'a nonmonetary actual fare condition remains usable');
});

test('separate literal public town context supports geography only, never a different page price or unit',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),quote='Göreme was little visited by tourists until the 1970s but by 2000 had become the tourist capital of Cappadocia.',room='Cave Hotel Göreme Double room EUR125 per night.',page={...c.page,title:'Cave Hotel Göreme',markdown:room,html:'<script type="application/ld+json">{"@type":"Hotel","name":"Cave Hotel Göreme","address":{"addressLocality":"Göreme"}}</script>'},geo={page:{...c.page,url:'https://en.wikipedia.org/wiki/G%C3%B6reme',title:'Göreme - Wikipedia',markdown:quote,html:''},place:'Göreme',region:'Cappadocia',quote},input={...c.input,destination:'Cappadocia',slot:{id:'stay_2_1',kind:'stay',mode:'room',occupancy:2}},row={...c.injectedSemanticResponse.offers[0],productTitle:'Cave Hotel Göreme',productQuote:room,priceQuote:room,unitQuote:room,applicabilityQuote:room,locationQuote:'Göreme'},context={input,pages:[{page,kinds:['stay']}],signal:new AbortController().signal};
 assert.equal(verify(context,JSON.stringify({offers:[row]})).length,0);
 const accepted=verify({...context,locationEvidence:[geo]},JSON.stringify({offers:[row]}));assert.equal(accepted.length,1);assert.equal(accepted[0].semanticProof.geographicContext.sourceUrl,geo.page.url);assert.equal(accepted[0].unitPrice,125);
 for(const change of [{place:'London'},{region:'London'},{quote:'Göreme is in Cappadocia.'},{page:{...geo.page,title:'Unrelated hotel'}},{quote:'Göreme is outside Cappadocia.',page:{...geo.page,markdown:'Göreme is outside Cappadocia.'}},{quote:'Göreme offers tours of Cappadocia.',page:{...geo.page,markdown:'Göreme offers tours of Cappadocia.'}}])assert.equal(verify({...context,locationEvidence:[{...geo,...change}]},JSON.stringify({offers:[row]})).length,0);
 const borrowed={...row,unitQuote:quote+' EUR125 per night.'};assert.equal(verify({...context,locationEvidence:[{...geo,page:{...geo.page,markdown:quote+' EUR125 per night.'}}]},JSON.stringify({offers:[borrowed]})).length,0);
 const request=componentRequests({...context,locationEvidence:[geo]})[0],data=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));assert.equal(data.geographicContext.length,1);assert.equal(data.pages.length,1);assert.equal(data.geographicContext[0].sourceUrl,geo.page.url);
});

test('actual airport train fare retains airport applicability outside the product title',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),page=JSON.parse(readFileSync(new URL('./fixtures/actual-public-airport-fare-20261203.json',import.meta.url),'utf8')).page,price='a Single in Standard Class is £26 whilst the same ticket in PREMIER+ Class is £32.',app='Choose from a range of Heathrow Express ticket types to suit your journey and your budget. Book your train tickets to Heathrow Airport, or in the opposite direction, with Heathrow Express in minutes.',unit='Pick any train on that day and travel one way either from London to Heathrow, or the opposite direction,',row={...c.injectedSemanticResponse.offers[0],kind:'transfer',productUrl:page.url,productTitle:page.title,productQuote:page.title,priceQuote:price,unitQuote:unit,applicabilityQuote:app,amount:26,amountText:'26',currency:'GBP',currencyText:'£',basis:'transfer_oneway_per_person',fromPrice:false},context={input:{...c.input,destination:'London',currency:'GBP',slot:{id:'airport_departure',kind:'transfer',mode:'airport-departure'}},pages:[{page,kinds:['transfer'],evidenceText:page.markdown}],signal:new AbortController().signal};
 const rows=verify(context,JSON.stringify({offers:[row]}));assert.equal(rows.length,1);assert.equal(rows[0].estimatedTotal,52);
 const unsupported='Pick any train on that day and travel one way either from London to Reading.';const without={...page,markdown:page.title+' '+price+' '+unsupported};assert.equal(verify({...context,pages:[{page:without,kinds:['transfer']}]},JSON.stringify({offers:[{...row,unitQuote:unsupported,applicabilityQuote:unsupported}]})).length,0);
});

test('publisher runtime display currency needs corroborated structured prices, never a default or quoted example',()=>{
 const {selectedPriceCurrency}=load('web-price-evidence'),page=JSON.parse(readFileSync(new URL('./fixtures/actual-public-display-currency-20261203.json',import.meta.url),'utf8')).page;
 assert.equal(selectedPriceCurrency(page)?.code,'USD');
 const base='<script type="application/ld+json">{"@type":"Offer","priceSpecification":{"minPrice":311,"maxPrice":689,"priceCurrency":"USD"}}</script>';
 for(const runtime of ['<script>window.page={userContext:{currencyCode:"CAD"}};</script>','<script>window.page={userContext:{currencyCode:"USD"},otherUserContext:{currencyCode:"CAD"}};</script>','<script>const example=\'window.page={userContext:{currencyCode:"USD"}};\';</script>','<p>userContext:{currencyCode:"USD"}</p>'])assert.equal(selectedPriceCurrency({...page,html:base+runtime}),null);
 assert.equal(selectedPriceCurrency({...page,html:'<script>window.page={userContext:{currencyCode:"USD"}};</script>'}),null);
 assert.equal(selectedPriceCurrency({...page,html:base+'<script type="application/ld+json">{"price":90,"priceCurrency":"CAD"}</script><script>window.page={userContext:{currencyCode:"USD"}};</script>'}),null);
});

test('airport-only requests preserve actual route coverage and expose its separate reference',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),page=JSON.parse(readFileSync(new URL('./fixtures/actual-public-airport-fare-20261203.json',import.meta.url),'utf8')).page,input={...c.input,destination:'London',slot:{id:'airport_departure',kind:'transfer',mode:'airport-departure'}},request=componentRequests({input,pages:[{page,kinds:['transfer']}],signal:new AbortController().signal})[0],data=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));
 assert.ok(data.pages[0].spans.some(s=>/tickets to Heathrow Airport/.test(s.text)));assert.ok(request.options.jsonSchema.properties.offers.items.properties.locationRef);assert.ok(data.pages[0].prices.some(p=>p.currency==='GBP'&&p.amount===26));
});

test('a small multi-page evidence budget preserves actual forward-route FAQ prices before navigation metadata',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),page=JSON.parse(readFileSync(new URL('./fixtures/actual-public-display-currency-20261203.json',import.meta.url),'utf8')).page,input={...c.input,origin:'Cappadocia',destination:'London',slot:{id:'transfer_2',kind:'transfer',mode:'intercity'}},evidence=doc(page,2200,'London');
 assert.ok(evidence.includes('fastest way to get from Cappadocia to London is to fly'));assert.match(evidence,/\$310/);
 const pages=[{page,kinds:['transfer']},...Array.from({length:3},(_,i)=>({page:{...c.page,url:'https://example.org/transport-'+i,markdown:'City bus EUR10 per person.'},kinds:['transfer']}))],requests=componentRequests({input,pages,signal:new AbortController().signal});
 const data=JSON.parse(requests[0].messages[1].content.slice('PUBLIC SOURCE DATA\n'.length)),actual=data.pages.find(p=>p.url===page.url);assert.ok(actual.prices.some(p=>p.amount===310&&p.currency==='USD'));assert.ok(actual.spans.some(s=>s.text.includes('Cappadocia to London is to fly')));
});

test('unpriced source batches skip impossible inference without suppressing priced candidates',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),empty={...c.page,markdown:'A lovely hotel with views. Contact us for prices.',html:''},traces=[];let calls=0;
 const input={input:c.input,pages:[{page:empty,kinds:['stay']}],signal:new AbortController().signal,onRead:(_kind,_url,outcome)=>traces.push(outcome)};
 assert.equal(componentRequests(input).length,0);assert.equal((await extract(input,async()=>{calls++;return {content:'{"offers":[]}'}})).length,0);assert.equal(calls,0);assert.ok(traces.some(t=>t.includes('without inference')));
 const priced={...input,pages:[{page:c.page,kinds:['stay']},{page:empty,kinds:['stay']}]};await extract(priced,async()=>{calls++;return {content:'{"offers":[]}'}});assert.equal(calls,1,'a priced candidate still reaches central model selection');
});

test('prioritized fare sentences keep decimal amounts whole rather than stopping at punctuation',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),text='The scheduled journey from Porto to Vigo costs EUR29.99 per adult. The fare is not EUR29.',page={...c.page,title:'Porto to Vigo',markdown:text,html:''},input={...c.input,origin:'Porto',destination:'Vigo',slot:{id:'transfer_1',kind:'transfer',mode:'intercity'}},request=componentRequests({input,pages:[{page,kinds:['transfer']}],signal:new AbortController().signal})[0],data=JSON.parse(request.messages[1].content.slice('PUBLIC SOURCE DATA\n'.length)),price=data.pages[0].prices;
 assert.ok(price.some(p=>p.amount===29.99));assert.ok(data.pages[0].spans.some(s=>s.text.includes('costs EUR29.99 per adult.')));
 const exact={...page,markdown:'The scheduled journey from Porto to Vigo costs EUR29.99 per adult.'},evidence=doc(exact,2200,'Vigo');assert.match(evidence,/EUR29\.99/);assert.ok(!load('trip-planner-extract').sourcePriceTokens(evidence).some(p=>p.amount===29));
});

test('an explicitly multi-day selected fare cannot fit a same-day segment or borrow another alternative duration',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),input={...c.input,origin:'Cappadocia',destination:'London',startDate:'2027-05-23',endDate:'2027-05-23',currency:'USD',slot:{id:'transfer_2',kind:'transfer',mode:'intercity'}},bus='The cheapest way to get from Cappadocia to London is by bus which costs USD200 - USD240 and takes 2 days 4h.',flight='The fastest way to get from Cappadocia to London is to fly which takes 7h 35m and costs USD310 - USD700.',page={...c.page,title:'Cappadocia to London travel options',markdown:'Cappadocia to London travel options. '+bus+' '+flight,html:''},ctx={input,pages:[{page,kinds:['transfer']}],signal:new AbortController().signal},make=(price,quote)=>({...c.injectedSemanticResponse.offers[0],kind:'transfer',productTitle:page.title,productUrl:page.url,productQuote:page.title,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,amount:price,amountText:String(price),currency:'USD',currencyText:'USD',basis:'transfer_oneway_per_person'});
 assert.equal(verify(ctx,JSON.stringify({offers:[make(200,bus)]})).length,0);
 assert.equal(verify(ctx,JSON.stringify({offers:[make(310,flight)]})).length,1);
 assert.equal(verify(ctx,JSON.stringify({offers:[make(310,bus+' '+flight)]})).length,1,'the bus duration cannot reject the flight in a separate clause');
 assert.equal(verify({...ctx,input:{...input,endDate:'2027-05-25'}},JSON.stringify({offers:[make(200,bus)]})).length,1,'a three-day window permits a52hour journey');
 const unknown='A flight from Cappadocia to London costs USD310 per adult.';const noDuration={...ctx,pages:[{page:{...page,markdown:page.title+'. '+unknown},kinds:['transfer']}]};assert.equal(verify(noDuration,JSON.stringify({offers:[make(310,unknown)]})).length,1,'unknown durations stay unknown');
});

test('an explicit current Currency:$USD button accepts visible code but never hidden text or choices',()=>{
 const {selectedPriceCurrency}=load('web-price-evidence'),page={...fixture.cases[0].page,html:'<button aria-label="Currency: $ USD"><span>$ USD</span><svg aria-hidden="true"><path d="M0 0"/></svg></button>'};
 assert.equal(selectedPriceCurrency(page)?.code,'USD');
 for(const html of ['<button aria-label="Currency: $ USD"><span hidden>USD</span></button>','<button aria-label="Currency: $ USD"><svg aria-hidden="true"><text>USD</text></svg></button>','<button aria-label="Currency: USD CAD">USD CAD</button>',page.html+'<button aria-label="Currency: CAD">CAD</button>'])assert.equal(selectedPriceCurrency({...page,html}),null);
});

test('a numbered combo component price cannot stand for the whole bundle but a real total remains eligible',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),actual=JSON.parse(readFileSync(new URL('./fixtures/actual-partial-activity-bundle-20261203.json',import.meta.url),'utf8')),q=actual.proof,page={...c.page,url:actual.url,title:actual.title,observedAt:q.observedAt,html:'',markdown:[q.productQuote,q.priceQuote,q.unitQuote,q.applicabilityQuote].join('\n')},input={...c.input,destination:'Istanbul',slot:{id:'activity_1',kind:'activity',mode:'experience'}},ctx={input,pages:[{page,kinds:['activity'],evidenceText:page.markdown}],signal:new AbortController().signal},row={...c.injectedSemanticResponse.offers[0],kind:'activity',productTitle:actual.title,productUrl:actual.url,productQuote:q.productQuote,priceQuote:q.priceQuote,unitQuote:q.unitQuote,applicabilityQuote:q.applicabilityQuote,amount:57.49,amountText:'57.49',currency:'EUR',currencyText:'€',basis:'per_person'};
 assert.equal(verify(ctx,JSON.stringify({offers:[row]})).length,0);
 const total='Istanbul complete combo price EUR68.41 per adult total, including both Basilica ticket and Bosphorus cruise.',positive={...page,title:'Istanbul Basilica and Cruise Combo',markdown:total};const good={...row,productTitle:positive.title,productQuote:total,priceQuote:total,unitQuote:total,applicabilityQuote:total,amount:68.41,amountText:'68.41',currencyText:'EUR'};
 assert.equal(verify({...ctx,pages:[{page:positive,kinds:['activity'],evidenceText:positive.markdown}]},JSON.stringify({offers:[good]})).length,1);
});
test('an actual activity JSON-LD amount cannot imply per-person pricing without its own individual-ticket unit',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),actual=JSON.parse(readFileSync(new URL('./fixtures/actual-public-activity-individual-unit-20261203.json',import.meta.url),'utf8')),q=actual.proof,page={...c.page,url:actual.url,title:actual.title,observedAt:q.observedAt,html:'',markdown:[actual.title,q.priceQuote,actual.individualUnit].join('\n')},input={...c.input,destination:'Istanbul',slot:{id:'activity_1',kind:'activity',mode:'experience'}},ctx={input,pages:[{page,kinds:['activity'],evidenceText:page.markdown}],signal:new AbortController().signal},row={...c.injectedSemanticResponse.offers[0],kind:'activity',productTitle:actual.title,productUrl:actual.url,productQuote:actual.title,priceQuote:q.priceQuote,unitQuote:q.unitQuote,applicabilityQuote:actual.title,amount:62.85,amountText:'62.85',currency:'USD',currencyText:'USD',basis:'per_person'};
 assert.equal(verify(ctx,JSON.stringify({offers:[row]})).length,0,'Product/Offer price alone is not an individual ticket unit');
 const good={...row,unitQuote:actual.individualUnit};const rows=verify(ctx,JSON.stringify({offers:[good]}));assert.equal(rows.length,1);assert.equal(rows[0].basis,'per_person');assert.equal(rows[0].estimatedTotal,62.85*input.travelers);
 const other='Another tour costs USD88.21 per person.',wrongPage={...page,markdown:page.markdown+'\n'+other};assert.equal(verify({...ctx,pages:[{page:wrongPage,kinds:['activity'],evidenceText:wrongPage.markdown}]},JSON.stringify({offers:[{...row,unitQuote:other}]})).length,0,'a neighboring different amount cannot lend its individual unit');
 const crowded={...page,html:'<script type="application/ld+json">'+JSON.stringify({'@type':'Product',name:actual.title,description:'Metadata '.repeat(800),offers:{'@type':'Offer',price:'62.85',priceCurrency:'USD'}})+'</script>'};const req=componentRequests({input,pages:[{page:crowded,kinds:['activity']}],signal:new AbortController().signal});const data=JSON.parse(req[0].messages[1].content.split('\n').slice(1).join('\n'));assert.ok(data.pages[0].spans.some(span=>span.text.includes(actual.individualUnit)),'individual unit survives the bounded analyst context before large metadata');
});

test('batch acceptance diagnostics name the accepted product page rather than the first candidate',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');const traces=[];
 const first={...c.page,url:'https://unselected.example.org/room'};
 const rows=await extract({input:c.input,pages:[{page:first,kinds:['stay']},{page:c.page,kinds:['stay']}],signal:new AbortController().signal,onRead:(kind,url,outcome)=>traces.push({kind,url,outcome})},async messages=>{
  assert.match(messages[0].content,/FULL requested product experience/);assert.match(messages[0].content,/cheaper partial alternative/);
  return {provider:'offline-reader',content:JSON.stringify({offers:[{...c.injectedSemanticResponse.offers[0],pageRef:'p1',productUrl:c.page.url}]})};
 });
 assert.equal(rows.length,1);const accepted=traces.filter(t=>t.outcome.startsWith('Verified own source evidence'));assert.equal(accepted.length,1);assert.equal(accepted[0].url,c.page.url);assert.doesNotMatch(accepted[0].url,/unselected/);assert.match(accepted[0].outcome,/basis=per_room_night; comparableTotal=priced/);
});
test('model-rejected partial products do not suppress queued full requested experience sources',async()=>{
 const c=fixture.cases.find(c=>c.id==='adult-food-tour-basis-in-context');let calls=0;
 const pages=Array.from({length:13},(_,n)=>({page:{...c.page,url:`https://candidate${n}.example.org/experience`},kinds:['activity']}));
 const rows=await extract({input:{...c.input,pinnedInterests:['adult food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience'}},pages,signal:new AbortController().signal},async messages=>{
  calls++;const data=JSON.parse(messages[1].content.slice('PUBLIC SOURCE DATA\n'.length));
  assert.match(messages[0].content,/continue evaluating the other supplied pages/);
  return {provider:'offline-model-semantic-decision',content:JSON.stringify({offers:calls<=2?[]:[{...c.injectedSemanticResponse.offers[0],productUrl:data.pages[0].url}]})};
 });
 assert.ok(calls>2,'partial/no-match judgments must leave later evidence batches available');assert.ok(rows.length>0);assert.ok(rows.every(row=>row.component==='activity'));
});

test('quality feedback counts proven claims before display caps and deduplication',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 for(const duplicate of [false,true]){
  const count=duplicate?2:3,pages=Array.from({length:count},(_,i)=>({page:{...c.page,url:c.page.url+'?variant='+i},kinds:[c.kind]})),verdicts=[];
  const claims=pages.map((entry,i)=>({...c.injectedSemanticResponse.offers[0],pageRef:'p'+(duplicate?0:i),productUrl:pages[duplicate?0:i].page.url}));
  const rows=await extract({input:c.input,pages,signal:new AbortController().signal},async()=>({content:JSON.stringify({offers:claims}),reportQuality:async(...v)=>verdicts.push(v)}));
  assert.equal(rows.length,duplicate?1:2);assert.equal(verdicts.length,1);assert.equal(verdicts[0][0],true);assert.equal(rows[0].unitPrice,c.expectedAccepted[0].amount);
 }
});
test('genuinely invalid source claims still fail feedback beside valid duplicate claims',async()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),pages=Array.from({length:3},(_,i)=>({page:{...c.page,url:c.page.url+'?invalid='+i},kinds:[c.kind]})),verdicts=[];
 const good={...c.injectedSemanticResponse.offers[0],pageRef:'p0',productUrl:pages[0].page.url};
 const rows=await extract({input:c.input,pages,signal:new AbortController().signal},async()=>({content:JSON.stringify({offers:[good,good,{...good,pageRef:'p2',productUrl:pages[2].page.url,amount:999999,amountText:'999999'}]}),reportQuality:async(...v)=>verdicts.push(v)}));
 assert.equal(rows.length,1);assert.deepEqual(verdicts[0],[false,'source_validation_failed']);assert.equal(rows[0].unitPrice,c.expectedAccepted[0].amount);
});


test('component relevance keeps protected activity features without requiring tours in airport tickets',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),input={...c.input,destination:'Lyon',interests:['Alfama food tour','gardens'],pinnedInterests:['Alfama food tour'],preferences:['step-free access'],slot:{id:'airport',kind:'transfer',mode:'airport-departure'}};
 const page={...c.page,title:'Lyon Airport Metro',markdown:'Lyon Airport Metro. Adult single ticket EUR4 per person. Step-free access.',html:''};
 const request=componentRequests({input,pages:[{page,kinds:['transfer']}],signal:new AbortController().signal})[0],policy=request.messages[0].content,data=JSON.parse(request.messages[1].content.split('PUBLIC SOURCE DATA\n')[1]);
 assert.match(policy,/For activity products, relevance means the FULL requested product experience/);assert.match(policy,/Other planned experiences and hobbies are planning context/);assert.match(policy,/relevant accessibility, mobility and transport constraints/);assert.deepEqual(Array.from(data.trip.pinnedInterests),['Alfama food tour']);assert.deepEqual(Array.from(data.trip.preferences),['step-free access']);
});


test('suffix currency prices retain their network unit and airport coverage in compact references',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid');
 for(const [literal,currency,amount] of [['1,92€','EUR',1.92],['4.50 £','GBP',4.5]]){
  const coverage='Lyon Metro connects the airport and city centre.',network='Your bank card is the ticket for travel around the metro network. '+literal+' per journey. One card per person.';
  const page={...c.page,title:'Lyon Airport Metro',markdown:'Navigation '.repeat(90)+'\n'+coverage+'\n'+network,html:''},input={...c.input,destination:'Lyon',slot:{id:'airport',kind:'transfer',mode:'airport-departure'}};
  const req=componentRequests({input,pages:[{page,kinds:['transfer']}],signal:new AbortController().signal})[0];assert.ok(req,literal);
  const data=JSON.parse(req.messages[1].content.split('PUBLIC SOURCE DATA\n')[1]),source=data.pages[0],unit=source.spans.find(span=>span.text.includes(literal)&&span.text.includes('per journey')),airport=source.spans.find(span=>span.text.includes(coverage));assert.ok(unit,literal);assert.ok(airport,literal);const price=source.prices.find(price=>price.spanRef===unit.id&&price.amount===amount&&price.currency===currency);assert.ok(price,literal);
  const row={pageRef:'p0',priceRole:'base_product',relevance:'requested_component',basis:'transfer_oneway_per_person',fromPrice:false,appliesToParty:'general_adult',scope:null,priceRef:price.ref,productRef:null,unitRef:unit.id,applicabilityRef:unit.id,locationRef:airport.id};
  const accepted=verify(req.context,JSON.stringify({offers:[row]}));assert.equal(accepted.length,1);assert.equal(accepted[0].unitPrice,amount);assert.equal(accepted[0].estimatedTotal,amount*input.travelers);
  assert.equal(verify(req.context,JSON.stringify({offers:[{...row,priceRef:price.ref+'-invented'}]})).length,0);
 }
});


test('tight airport context retains a priced network unit beside separate airport coverage',()=>{
 const c=fixture.cases.find(c=>c.id==='spanish-room-rate-is-valid'),coverage='The metro connects Lyon airport and the city centre.',network='Your bank card is the ticket. Use contactless travel around the network. 1,92 € per trip. One card per person.';
 const p={...c.page,title:'Lyon Airport Metro',html:'',markdown:coverage+' Airport arrivals: 1,92 € per journey with contactless. '+' Visitor directions '.repeat(100)+'\n'+network+' Route explanation '.repeat(100)},evidence=doc(p,2200,'Lyon',undefined,true);
 assert.ok(evidence.includes(coverage));assert.ok(evidence.includes(network));assert.ok(evidence.includes('[OMITTED SOURCE TEXT]'));
 const unknown={...p,markdown:p.markdown.replaceAll('1,92 €','fare unknown')};assert.equal(componentRequests({input:{...c.input,destination:'Lyon',slot:{id:'airport',kind:'transfer',mode:'airport-departure'}},pages:[{page:unknown,kinds:['transfer']}],signal:new AbortController().signal}).length,0);
});


test('protected activity source interpretation permits only own-source contextual speech resolution',()=>{
 const c=fixture.cases.find(c=>c.id==='adult-food-tour-basis-in-context'),request=componentRequests({input:{...c.input,pinnedInterests:['Heritidge food tour']},pages:[{page:c.page,kinds:['activity']}],signal:new AbortController().signal})[0];
 assert.ok(request);assert.match(request.messages[0].content,/own retrieved canonical name\/place, geography and ALL defining requested features/);assert.match(request.messages[0].content,/Similar spelling alone is insufficient/);assert.match(request.messages[0].content,/Preserve the traveler request unchanged/);assert.match(request.messages[0].content,/different operator, route, private\/premium inclusion/);
 const data=JSON.parse(request.messages[1].content.split('PUBLIC SOURCE DATA\n')[1]);assert.deepEqual(Array.from(data.trip.pinnedInterests),['Heritidge food tour']);
});

test('primary detail discovery binds only an actual same-product priced heading and published anchor',()=>{
 const {primaryActivityDetailLinks}=load('trip-planner-extract'),base={url:'https://operator.example.org/',title:'Lyon Heritage Tours',markdown:'',observedAt:'2026-12-12T13:00:00Z'},html='<h5>Heritage Food Tour</h5><div>18 tastings 93€</div><a href="/heritage-tour/">Explore &amp; Book</a><h5>Private tailor-made</h5><p>Price on request</p><a href="/private/">Explore &amp; Book</a>';
 assert.deepEqual(JSON.parse(JSON.stringify(primaryActivityDetailLinks({...base,html}))),[{url:'https://operator.example.org/heritage-tour/',title:'Heritage Food Tour'}]);
 for(const invalid of [html.replace('93€','price unknown'),'<h5>Heritage Food Tour</h5><div>93€</div><h5>Other Food Tour</h5><a href="/other/">Explore &amp; Book</a>',html.replace('/heritage-tour/','https://unrelated.example.org/offer'),html.replace('/heritage-tour/','/checkout/payment')])assert.equal(primaryActivityDetailLinks({...base,html:invalid}).length,0);
});


test('markdown-only priced product headings bind their own actual detail anchors without crossing cards',()=>{
 const {primaryActivityDetailLinks}=load('trip-planner-extract'),base={url:'https://operator.example.org/',title:'Lyon Food Tours',html:'',observedAt:'2026-12-12T13:00:00Z'},markdown='##### Heritage Food Tour\n18 tastings 93€ 4 hours\n[Explore & Book](https://operator.example.org/heritage-tour/)\n##### Private Food Tour\nPrice on request\n[Explore & Book](/private/)';
 assert.deepEqual(JSON.parse(JSON.stringify(primaryActivityDetailLinks({...base,markdown}))),[{url:'https://operator.example.org/heritage-tour/',title:'Heritage Food Tour'}]);
 for(const invalid of [markdown.replace('93€','Unknown price'),'##### Heritage Food Tour\n93€\n##### Other Food Tour\n[Explore & Book](/other/)',markdown.replace('https://operator.example.org/heritage-tour/','https://unrelated.example.org/tour'),markdown.replace('/heritage-tour/','/checkout/payment')])assert.equal(primaryActivityDetailLinks({...base,markdown:invalid}).length,0);
});

test('one protected-activity query uses source canonical identity and preserves literal dietary conflicts',async()=>{
 const {planMissingPriceQuery}=load('trip-planner-extract'),input={origin:'',destination:'Lyon',startDate:'2027-05-13',endDate:'2027-05-16',travelers:2,interests:['Heritidge food tour'],pinnedInterests:['Heritidge food tour'],preferences:['Vegetarian food important'],slot:{id:'activity_1',kind:'activity',mode:'experience'}},page={url:'https://operator.example.org/heritage',title:'Lyon Heritage Food Tour',html:'',markdown:'Lyon Heritage Food Tour. 93€ advertised. This tour cannot accommodate vegetarian or vegan diets.',observedAt:'2026-12-12T13:00:00Z'};let captured,options;
 const query=await planMissingPriceQuery(input,[page],['Lyon Heritidge food tour price'],new AbortController().signal,async(m,s,o)=>{captured=m;options=o;return {content:JSON.stringify({query:'Heritage food tour adult ticket price dietary terms'})};});
 assert.match(query,/Heritage food tour adult ticket/);const data=JSON.parse(captured[1].content);assert.deepEqual(Array.from(data.protectedExperiences),['Heritidge food tour']);assert.deepEqual(Array.from(data.preferences),['Vegetarian food important']);assert.ok(data.alreadyReadPages[0].suitabilityStatements.some(text=>text.includes('cannot accommodate vegetarian')));assert.match(captured[0].content,/not permission to claim suitability or silently substitute/);assert.equal(options.maxTokens,900);assert.equal(options.taskPurpose,'foreground');assert.equal(options.model,undefined);
 for(const invalid of ['Lyon Heritidge food tour price','https://invented.example.org/tour','private@example.org'])assert.equal(await planMissingPriceQuery(input,[page],['Lyon Heritidge food tour price'],new AbortController().signal,async()=>({content:JSON.stringify({query:invalid})})),null);
});

test('public item rendering accepts only the own published product CTA, not unrelated or checkout destinations',()=>{
 const {publicActivityItemLinks}=load('trip-planner-extract'),base={url:'https://operator.example.org/heritage-tour/',title:'Heritage Food Tour',html:'',observedAt:'2026-12-12T13:00:00Z'},item='https://tickets.example.org/embeds/book/operator/items/heritage-food-tour/?flow=abc',markdown='[Book Your Food Tour Now]('+item+')';
 assert.deepEqual(JSON.parse(JSON.stringify(publicActivityItemLinks({...base,markdown},base.title))),[{url:item,title:base.title}]);
 for(const text of ['[Book Museum Tour Now]('+item+')','[Book Your Food Tour Now](https://external.example.org/search)','[Book Your Food Tour Now](https://tickets.example.org/items/heritage/checkout)','[Book Your Food Tour Now](https://tickets.example.org/account/items/heritage/)'])assert.equal(publicActivityItemLinks({...base,markdown:text},base.title).length,0);
 assert.equal(publicActivityItemLinks({...base,markdown:''},base.title).length,0,'no URL is invented from a product name');
});

test('normal adult age-tier admission cards bind their own adjacent amount without borrowing child or group totals',()=>{
 const c=fixture.cases.find(c=>c.id==='adult-food-tour-basis-in-context'),base=c.injectedSemanticResponse.offers[0];
 const run=(text,amount=93.34,basis='per_person')=>{const title=c.page.title,page={...c.page,html:'',markdown:title+'\n'+text},row={...base,productTitle:title,productUrl:page.url,productQuote:title,priceQuote:text,unitQuote:text,applicabilityQuote:text,amount,amountText:String(amount),currency:'EUR',currencyText:'EUR',basis,appliesToParty:'general_adult',scope:{startDate:null,endDate:null,adults:null,children:null,rooms:null}};return verify({input:c.input,pages:[{page,kinds:['activity']}],signal:new AbortController().signal},JSON.stringify({offers:[row]}));};
 for(const text of ['€93.34 Adults Ages 13+ €89.15 Children Ages 4–12','Adults Ages 13+ €93.34 Children Ages 4–12 €89.15','Children Ages 4–12 €89.15 Adults Ages 13+ €93.34','Visit family-run spots. €93.34\nAdults\nAges 13+\n€89.15\nChildren\nAges 4-12\nFree\nInfants\nAges 0-3']){const rows=run(text);assert.equal(rows.length,1,text);assert.equal(rows[0].unitPrice,93.34);assert.equal(rows[0].estimatedTotal,93.34*c.input.travelers);assert.equal(rows[0].match,'advertised');const compiled=run(text,93.34,'unknown');assert.equal(compiled[0].basis,'per_person');assert.equal(compiled[0].estimatedTotal,93.34*c.input.travelers);assert.match(compiled[0].semanticProof.unitQuote,/Adults\s+Ages 13\+/);assert.equal(compiled[0].semanticProof.basis,'per_person');assert.equal(compiled[0].match,'advertised');assert.equal(run(text,89.15,'unknown')[0].basis,'unknown');assert.equal(run(text,89.15).length,0,'child money cannot borrow the adult age label');}
 for(const text of ['Group total Adults Ages 13+ €93.34','Family package Adults Ages 13+ €93.34','For 3 adults Adults Ages 13+ €93.34','Group total €93.34 Adults Ages 13+','For 3 adults €93.34 Adults Ages 13+','Adults Ages 13+ Group total €93.34','€93.34 family package Adults Ages 13+','Adults Ages 13+ €93.34 for 3 adults','€93.34 Adults Ages 13+ for 3 adults','€93.34 Adults Ages 13+ family total','Children Ages 4–12 €93.34','€93.34 no individual unit given']){assert.equal(run(text).length,0,text);const unknown=run(text,93.34,'unknown');assert.equal(unknown[0].basis,'unknown',text);assert.equal(unknown[0].estimatedTotal,null,text);}
 const explicitParty=run('Adults Ages 13+ €93.34',93.34,'party_total');assert.equal(explicitParty[0].basis,'unknown');assert.equal(explicitParty[0].quantity,null);
});

test('a current public single-trip airport card proves its own fare and both boarding ends, not its change limit',()=>{
 const {verifyPublishedSingleJourneyTickets}=load('trip-planner-extract'),{pageFromPublicHtml}=load('trip-planner-public-read'),html=readFileSync(new URL('./fixtures/public-airport-single-trip.html',import.meta.url),'utf8');
 const page=pageFromPublicHtml('https://www.emtmadrid.es/ViajarenBus/Titulosytarifas.aspx?lang=en-GB',html);assert.ok(page);
 for(const mode of ['airport-arrival','airport-departure']){
  const input={origin:'London',destination:'Madrid',startDate:'2027-05-15',endDate:'2027-05-15',travelers:3,currency:'EUR',categories:['transfer'],slot:{id:'airport',kind:'transfer',mode,destination:'Madrid',startDate:'2027-05-15',endDate:'2027-05-15'}};
  const rows=verifyPublishedSingleJourneyTickets(input,page,new AbortController().signal);assert.equal(rows.length,1);assert.equal(rows[0].unitPrice,5);assert.equal(rows[0].estimatedTotal,15);assert.equal(rows[0].basis,'transfer_oneway_per_person');assert.equal(rows[0].match,'advertised');assert.match(rows[0].semanticProof.unitQuote,/Valid for one trip/);assert.match(rows[0].semanticProof.applicabilityQuote,/interchange/);assert.match(rows[0].semanticProof.applicabilityQuote,/airport terminals/);assert.doesNotMatch(rows[0].semanticProof.priceQuote,/20 euros/);
 }
});

test('single-trip public ticket compiler is source driven and rejects collective units or missing reciprocal coverage',()=>{
 const {verifyPublishedSingleJourneyTickets}=load('trip-planner-extract'),{pageFromPublicHtml}=load('trip-planner-public-read');
 const html='<title>Lyon Transport Ticket Fares</title><main><h2>Airport Shuttle Ticket</h2><p>Valid for one trip on the airport shuttle bus where it is bought.</p><p>EUR 3.75</p><p>It can be purchased at the city centre interchange and the exits of airport terminals A and B.</p><p>Maximum permitted change: EUR 20.</p></main>',url='https://transit.example.org/fares',input={origin:'Oslo',destination:'Lyon',startDate:'2027-05-15',endDate:'2027-05-15',travelers:2,currency:'EUR',slot:{id:'arrival',kind:'transfer',mode:'airport-arrival',destination:'Lyon',startDate:'2027-05-15',endDate:'2027-05-15'}};
 const compile=(source,signal=new AbortController().signal)=>verifyPublishedSingleJourneyTickets(input,pageFromPublicHtml(url,source),signal);
 const [valid]=compile(html);assert.equal(valid.unitPrice,3.75);assert.equal(valid.estimatedTotal,7.5);
 for(const source of [html.replace('one trip','two trips'),html.replace('shuttle bus where','private shuttle bus where'),html.replace('Airport Shuttle Ticket','Airport Family Ticket'),html.replace('Airport Shuttle Ticket','Airport Group Ticket'),html.replace('one trip on','one trip per vehicle on'),html.replace('EUR 3.75','A pack of four tickets EUR 3.75'),html.replace('EUR 3.75',''),html.replace('airport terminals A and B','rail platforms A and B'),html.replace('city centre interchange','neighbourhood bus stop'),html.replace('city centre interchange and','airport terminal and'),html.replace('where it is bought.','where it is bought. Not valid for the airport.')])assert.equal(compile(source).length,0,source);
 const controller=new AbortController();controller.abort();assert.equal(compile(html,controller.signal).length,0);
});

test('airport ticket proof cannot omit body-only eligibility, collective prices or airport-use prohibitions',()=>{
 const {verifyPublishedSingleJourneyTickets}=load('trip-planner-extract'),{pageFromPublicHtml}=load('trip-planner-public-read');
 const html='<title>Lyon Transport Ticket Fares</title><main><h2>Airport Shuttle Ticket</h2><p>Valid for one trip on the airport shuttle bus where it is bought.</p><p>EUR 3.75</p><p>It can be purchased at the city centre interchange and the exits of airport terminals A and B.</p><p>Maximum permitted change: EUR 20.</p></main>',url='https://transit.example.org/fares',input={origin:'Oslo',destination:'Lyon',startDate:'2027-05-15',endDate:'2027-05-15',travelers:2,currency:'EUR',slot:{id:'arrival',kind:'transfer',mode:'airport-arrival',destination:'Lyon',startDate:'2027-05-15',endDate:'2027-05-15'}};
 const compile=source=>verifyPublishedSingleJourneyTickets(input,pageFromPublicHtml(url,source),new AbortController().signal);
 assert.equal(compile(html)[0].estimatedTotal,7.5);
 for(const source of [html.replace('Valid for','Children only. Valid for'),html.replace('EUR 3.75','EUR 3.75 for two passengers'),html.replace('</main>','<p>This ticket cannot be used for airport journeys.</p></main>'),html.replace('</main>','<h3>Conditions</h3><p>This ticket cannot be used for airport journeys.</p></main>'),html.replace('Valid for','Valid only for children. Valid for'),html.replace('EUR 3.75','EUR 3.75 per child')])assert.equal(compile(source).length,0,source);
 for(const note of ['Children under five travel free.','Adults pay the published fare; children travel free.','Children can travel with an adult.']){const result=compile(html.replace('</main>','<p>'+note+'</p></main>'));assert.equal(result.length,1,note);assert.equal(result[0].estimatedTotal,7.5);}
});
