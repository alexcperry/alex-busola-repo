import{test}from'node:test';import assert from'node:assert/strict';import{readFileSync}from'node:fs';import{createRequire}from'node:module';import vm from'node:vm';import ts from'typescript';
const native=createRequire(import.meta.url),cache=new Map();
function load(name){if(cache.has(name))return cache.get(name);const exports={};cache.set(name,exports);const code=ts.transpileModule(readFileSync(new URL('../src/lib/'+name+'.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(code,{module:{exports},exports,require:id=>id.startsWith('node:')||id==='parse5'?native(id):id.endsWith('firecrawl-key')?{}:load(id.split('/').at(-1)),URL,URLSearchParams,Intl,Date,Math,Set,Map,JSON,Number,RegExp,Error,AbortController,AbortSignal,performance,console,setTimeout,clearTimeout,TextDecoder,Uint8Array});return exports;}
const{readStructuredPublicCards,structuredHotelPlaces,structuredEventLinks,pricedActivityLinks,isActivityProductListing,readPricedActivityCards}=load('public-structured-cards');
const room=JSON.parse(readFileSync(new URL('./fixtures/actual-public-room-window-20261203.json',import.meta.url),'utf8')).page;
const flights=JSON.parse(readFileSync(new URL('./fixtures/actual-public-flight-cards-20261203.json',import.meta.url),'utf8')).pages;
const roomInput={origin:'',destination:'London',startDate:'2027-05-23',endDate:'2027-05-24',travelers:2,adults:2,rooms:1,currency:'USD',slot:{id:'stay_3_1',kind:'stay',mode:'room',occupancy:2}};
test('actual structured double-room offer remains bound to its visible nightly card rather than generic hotel or cab money',()=>{
 assert.deepEqual(Array.from(structuredHotelPlaces(room)),['London']);const rows=readStructuredPublicCards(roomInput,room);
 assert.ok(rows.some(row=>row.unitPrice===519.63&&row.currency==='USD'&&row.basis==='per_room_night'));
 assert.ok(rows.every(row=>row.unitPrice!==110&&row.unitPrice!==441.09));
 const selected=rows.find(row=>row.unitPrice===519.63);assert.equal(selected.estimatedTotal,519.63);assert.match(selected.semanticProof.priceQuote,/Double room/);assert.match(selected.semanticProof.unitQuote,/\$520 nightly with fees/);assert.equal(selected.match,'advertised');
});
test('an actual one-way headline can qualify its same amount, while a round-trip731 cannot borrow that unit',()=>{
 const input={origin:'Boston',destination:'Istanbul',startDate:'2027-05-14',endDate:'2027-05-14',travelers:2,adults:2,rooms:1,currency:'USD',slot:{id:'flight_out',kind:'flight',mode:'oneway'}};
 const rows=flights.flatMap(page=>Array.from(readStructuredPublicCards(input,page)));
 assert.ok(rows.some(row=>row.unitPrice===318||row.unitPrice===319));assert.ok(rows.every(row=>row.unitPrice!==731));
 assert.ok(rows.every(row=>row.basis==='oneway_per_person'&&row.estimatedTotal===row.unitPrice*2));
 assert.equal(readStructuredPublicCards({...input,origin:'Istanbul',destination:'Boston'},flights[0]).length,0,'reverse direction is not a valid outbound estimate');
});
test('a structured amount without its own visible room unit remains unknown',()=>{
 assert.equal(readStructuredPublicCards(roomInput,{...room,markdown:'The Langham London. Taxi fare GBP110. Double room descriptions are available.'}).length,0);
 assert.equal(readStructuredPublicCards({...roomInput,destination:'Paris'},room).length,0,'an unrelated city cannot borrow the room offer');
 assert.equal(readStructuredPublicCards({...roomInput,slot:{...roomInput.slot,occupancy:1}},room).length,0,'a double-room card does not prove a single-room requested product');
});

test('an actual town-region citation qualifies only geography while the room price stays on its own supplier card',()=>{
 const fixture=JSON.parse(readFileSync(new URL('./fixtures/actual-public-region-room-20261203.json',import.meta.url),'utf8'));
 const input={...roomInput,destination:'Cappadocia',startDate:'2027-05-18',endDate:'2027-05-23',slot:{...roomInput.slot,id:'stay_2_1'}};
 assert.equal(readStructuredPublicCards(input,fixture.room).length,0,'a brand matching the requested region is insufficient');
 const rows=readStructuredPublicCards(input,fixture.room,[fixture.location]);assert.ok(rows.length>0);assert.ok(rows.every(row=>row.basis==='per_room_night'&&row.estimatedTotal===Math.round(row.unitPrice*100)*5/100));
 assert.ok(rows.some(row=>Math.round(row.unitPrice)===141));
 assert.ok(rows.every(row=>row.semanticProof.sourceUrl===fixture.room.url&&row.semanticProof.geographicContext.sourceUrl===fixture.location.page.url));
 assert.equal(readStructuredPublicCards(input,fixture.room,[{...fixture.location,quote:'Göreme is in London.'}]).length,0,'a fabricated hierarchy quote cannot qualify this region');
});

test('an unrelated Hotel offer cannot borrow the primary property geography and visible double-room price',()=>{
 const html=room.html.replace(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi,(script,raw)=>{try{const value=JSON.parse(raw);return value['@type']==='ItemList'&&String(value.description??'').includes('rooms at')?'':script;}catch{return script;}});
 const unrelated={'@type':'Hotel',name:'Unrelated Hotel',address:{'@type':'PostalAddress',addressLocality:'Paris'},makesOffer:[{'@type':'Offer',price:519.63,priceCurrency:'USD',itemOffered:{'@type':'HotelRoom',name:'Double room'}}]};
 const page={...room,html:html+'<script type="application/ld+json">'+JSON.stringify(unrelated)+'</script>'};
 assert.equal(readStructuredPublicCards(roomInput,page).length,0,'same number and room label in a different hotel graph do not establish primary-property ownership');
});

test('an explicit single twin bed cannot silently serve two adults despite a double-room label',()=>{
 const page={...room,markdown:'The Langham London. Double room, 1 twin bed $520 nightly with fees. Show Prices.'};
 assert.equal(readStructuredPublicCards(roomInput,page).length,0);
 const explicit={...page,markdown:'The Langham London. Double room, 1 twin bed, sleeps 2 adults $520 nightly with fees. Show Prices.'};assert.ok(readStructuredPublicCards(roomInput,explicit).length>0);
 const input={origin:'Boston',destination:'Istanbul',startDate:'2027-05-14',endDate:'2027-05-14',travelers:2,adults:2,rooms:1,currency:'USD',slot:{id:'flight_out',kind:'flight',mode:'oneway'}};
 const rows=flights.flatMap(page=>Array.from(readStructuredPublicCards(input,page)));assert.ok(rows.every(row=>row.assumptions.some(note=>note.includes('Cabin is unconfirmed'))));
});

test('actual named Event cards discover their own supplier links without borrowing next-event money or inventing ticket units',()=>{
 const {page}=JSON.parse(readFileSync(new URL('./fixtures/actual-public-events-20261203.json',import.meta.url),'utf8'));
 const links=structuredEventLinks(page,'Istanbul');assert.equal(links.length,2);assert.match(links[0].title,/Dinner Cruise/);assert.match(links[0].url,/t415437/);assert.match(links[1].url,/t1051517/);assert.notEqual(links[0].url,page.url);
 assert.equal(structuredEventLinks(page,'Paris').length,0);
 const input={...roomInput,destination:'Istanbul',slot:{id:'activity_1',kind:'activity',mode:'experience'}};assert.equal(readStructuredPublicCards(input,page).length,0,'Event type alone does not establish an adult per-person fare');
});

test('long actual activity cards retain their exact supplier product anchors as discovery only',()=>{
 const {page}=JSON.parse(readFileSync(new URL('./fixtures/actual-public-activity-anchors-20261203.json',import.meta.url),'utf8'));
 const links=pricedActivityLinks(page,'Istanbul');assert.ok(links.length>0);assert.ok(links.every(row=>row.url.includes('book.tickets-istanbul.com/book/')&&row.title.length<=300));
 assert.equal(pricedActivityLinks(page,'Paris').length,0);assert.equal(pricedActivityLinks({...page,html:'<a href="/book/unpriced">Wonderful museum tour</a>'},'Istanbul').length,0);
});

test('multiple actual activity products make an index discovery-only while a single product remains eligible',()=>{
 const {page}=JSON.parse(readFileSync(new URL('./fixtures/actual-public-events-20261203.json',import.meta.url),'utf8'));assert.equal(isActivityProductListing(page,'Istanbul'),true);
 const primary={'@type':'Event',name:'Museum ticket',url:'https://supplier.example/product/museum',location:{name:'Istanbul'},offers:{price:30,priceCurrency:'EUR'}};
 assert.equal(isActivityProductListing({...page,url:primary.url,html:'<script type="application/ld+json">'+JSON.stringify(primary)+'</script>'},'Istanbul'),false,'own single-product page remains available to normal price verification');
});

test('actual adult-ticket cards bind their own names, links and unit without borrowing a neighboring card',()=>{
 const {page}=JSON.parse(readFileSync(new URL('./fixtures/actual-public-adult-ticket-cards-20261203.json',import.meta.url),'utf8'));
 const input={...roomInput,destination:'Istanbul',slot:{id:'activity_1',kind:'activity',mode:'experience'}};const rows=readPricedActivityCards(input,page);assert.ok(rows.length>0);assert.ok(rows.every(row=>row.title!==page.title&&row.url!==page.url&&row.basis==='per_person'&&row.estimatedTotal===Math.round(row.unitPrice*100)*2/100&&/per adult/i.test(row.semanticProof.unitQuote)));
 const negative={...page,html:'<button aria-label="Prices shown in EUR">EUR</button><a href="/product/a"><h3>Museum tour</h3>from €30</a><a href="/product/b"><h3>Boat cruise</h3>per adult</a>'};assert.equal(readPricedActivityCards(input,negative).length,0,'separate anchors cannot share amount and unit');
 assert.equal(readPricedActivityCards(input,{...page,html:page.html.replace(/<button[\s\S]*?<\/button>/,'')}).length,0,'a bare dollar cannot be defaulted to USD');
});
