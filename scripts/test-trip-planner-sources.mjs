import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
const native=createRequire(import.meta.url), modules=new Map();
function load(name){if(modules.has(name))return modules.get(name);const exports={};modules.set(name,exports);
 const file=new URL('../src/lib/'+name+'.ts',import.meta.url);const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(js,{exports,module:{exports},URL,URLSearchParams,AbortController,AbortSignal,performance,structuredClone,console,setTimeout,clearTimeout,TextDecoder,Uint8Array,require:id=>id.startsWith('node:')||id==='parse5'?native(id):id.endsWith('firecrawl-key')?{getFirecrawlKey(){throw Error('network not permitted');}}:id.endsWith('planner-browser')?{readPlannerPage(){throw Error('Unexpected browser')}}:load(id.split('/').at(-1))});return exports;}
const {sourceTripComponents,qualifyTripPage,toPlannerOffers,buildTripSourceQuery,prioritizeSourceCandidates}=load('trip-planner-sources');
const {verifyPlannerBatchExtraction:verifySemantic}=load('trip-planner-extract');
const {pageFromPublicHtml}=load('trip-planner-public-read');
test('browser-upgrade control pages cannot consume a real travel product evidence slot',()=>{
 const html='<title>Flight comparison</title><main><h1>Time for an upgrade</h1><p>Looks like your browser needs a boost. To get the best experience, upgrade to a recent version of Chrome, Firefox, Safari, or Microsoft Edge.</p><a href="/flights">Proceed anyway</a></main>';
 assert.equal(pageFromPublicHtml('https://travel.example.org/flights/unsupported?return=flights',html),null);
});
test('a product page remains readable when only its embedded media has a compatibility notice',()=>{
 const page=pageFromPublicHtml('https://hotel.example.org/rooms','<title>Double rooms</title><main><h1>Double room</h1><p>Two adults, from EUR 95 per room per night.</p><video>Your browser does not support video; update your browser to view the video.</video></main>');
 assert.ok(page);assert.match(page.markdown,/EUR 95 per room per night/);
});
const semanticFixture=(batch,values)=>verifySemantic(batch,JSON.stringify({offers:values.map(v=>{
 const index=batch.pages.findIndex(p=>p.page.url===v.url),page=batch.pages[index].page,quote=page.markdown.replace(/\s+/g,' ').trim();
 return {pageRef:'p'+index,kind:v.kind,productTitle:page.title,productUrl:page.url,priceRole:'base_product',relevance:'requested_component',amount:v.amount,currency:v.currency,amountText:String(v.amount),currencyText:v.currency,productQuote:quote,priceQuote:quote,unitQuote:quote,applicabilityQuote:quote,basis:v.basis,direction:v.direction??'not_applicable',cabin:v.cabin??'unknown',fromPrice:false,appliesToParty:'general_adult',scope:{startDate:null,endDate:null,adults:null,children:null,rooms:null},assumptions:[]};
})}));
// Hermetic examples deliberately use another route from the public acceptance trip.
const trip={origin:'Oslo',destination:'Lyon',startDate:'2027-08-16',endDate:'2027-08-19',travelers:2,currency:'EUR',interests:['food tour']};
const page=(title,text,url='https://transport.example.org/fare')=>({title,markdown:text,html:'',url,observedAt:'2026-11-06T16:30:00Z'});
const query=l=>buildTripSourceQuery(trip,l);
test('lookup scope preserves travel dates, travelers, return route, interests and class search',()=>{
 for(const k of ['flight','stay','activity']){const q=query({kind:k});assert.match(q,/Lyon/);assert.match(q,/Aug 16, 2027/);assert.match(q,/Aug 19, 2027/);assert.match(q,/2 travelers/);}
 assert.match(query({kind:'activity'}),/food (walking )?tour/);assert.match(query({kind:'flight',cabin:'business'}),/round trip business class/);assert.match(query({kind:'flight',reverse:true}),/Lyon to Oslo/);
});
test('dimensions and price basis prevent a misleading party total from a directional flight or room rate',()=>{
 const rows=qualifyTripPage(trip,{kind:'flight'},page('Airline flights from Oslo to Lyon','# Airline flights from Oslo to Lyon\n## Economy return airfare\nRound-trip per passenger EUR 82'));
 const fare=rows.find(v=>v.unitPrice===82);assert.equal(fare.estimatedTotal,164);assert.equal(fare.match,'advertised');assert.equal(fare.cabin,'economy');
 const one=qualifyTripPage(trip,{kind:'flight'},page('Flights from Oslo to Lyon','# Flights from Oslo to Lyon\nOne-way fare EUR 39')).find(v=>v.basis==='oneway_per_person');assert.equal(one.estimatedTotal,null);
 const hotel=qualifyTripPage(trip,{kind:'stay'},page('Arbour Hotel Lyon','# Arbour Hotel Lyon\nClassic Double Room Rate: EUR 91 per room per night')).find(v=>v.basis==='per_room_night');assert.equal(hotel.estimatedTotal,273);assert.equal(hotel.quantity,3);
 const unrelated=qualifyTripPage(trip,{kind:'flight'},page('Flights from Rome to Milan','# Flights from Rome to Milan\nReturn fare EUR 45'));assert.equal(unrelated.length,0);
});
test('protected food interest excludes other activities and does not silently use child or fee-only amounts',()=>{
 const food=qualifyTripPage(trip,{kind:'activity'},page('Lyon Food Tour','# Lyon Food Tour\nAdult price: EUR 65 per person')).find(v=>v.unitPrice===65);assert.equal(food.estimatedTotal,130);assert.ok(food.tags.includes('food tour'));
 const ride=qualifyTripPage(trip,{kind:'activity'},page('Lyon Boat Tour','# Lyon Boat Tour\nAdult price EUR 40 per person'));assert.equal(ride.length,0);
 const fee=qualifyTripPage(trip,{kind:'activity'},page('Lyon Food Tour','# Lyon Food Tour\nBooking fee EUR 9 per person'));assert.equal(fee.length,0);
});
test('search prices must be attached to freshly read pages, not search snippets; FX origin and rate travel with the offer',async()=>{
 const item={url:'https://food.example.org/tours/lyon',title:'Lyon Food Tour',description:'Promotional unrelated snippet amount EUR 2'};
 const deps={search:async()=>({ok:true,results:[item]}),read:async()=>({ok:true,page:page(item.title,'# Lyon Food Tour\nAdult price GBP 70 per person',item.url)}),browser:async()=>{throw Error('no browser allowed');},semantic:async batch=>semanticFixture(batch,[{url:item.url,kind:'activity',amount:70,currency:'GBP',basis:'per_person'}]),fx:async()=>({date:'2026-11-06',rates:{EUR:1,GBP:.875}})};
 const result=await sourceTripComponents({...trip,categories:['activity']},{},deps);const row=toPlannerOffers(result).find(x=>x.amount!==null);assert.equal(row.amount,80);assert.equal(row.currency,'EUR');assert.match(row.note,/Source GBP 70/);assert.match(row.note,/ECB reference/);assert.equal(row.matched,false);
 const empty=await sourceTripComponents({...trip,categories:['activity']},{},{...deps,read:async()=>({ok:false,code:'web_page_restricted',message:'blocked'})});assert.equal(toPlannerOffers(empty).every(o=>o.amount===null),true);assert.ok(empty.traces.some(t=>t.outcome==='web_page_restricted'));
});
test('same day+party must be on the actual offer, and cents alone never make a verifiable cabin upgrade',()=>{
 const p=page('Airline: Oslo to Lyon','# Airline Oslo to Lyon\nEconomy round-trip fare EUR 99 per passenger for 2 adults; 2027-08-16 to 2027-08-19; non-refundable; no checked bag; no changes permitted; all taxes and mandatory fees included; AB105 AB106');
 const fare=qualifyTripPage(trip,{kind:'flight'},p).find(x=>x.match==='dated');assert.ok(fare);assert.equal(fare.fare.cabin,'economy');assert.equal(fare.fare.feesIncluded,true);assert.equal(fare.fare.itineraryKey,'AB105|AB106');
 const noMatches=qualifyTripPage(trip,{kind:'flight'},page('Oslo to Lyon flights','# Oslo to Lyon flights\nRound-trip fare EUR 67 per passenger'));assert.equal(noMatches.some(f=>f.fare),false);assert.equal(noMatches.some(f=>f.cabin),false);
});
test('separate priced one-way flights require both source directions and aggregate into round-trip planning estimate',async()=>{
 const make=(reverse)=>{const route=reverse?'Lyon to Oslo':'Oslo to Lyon';return {url:`https://air.example.org/${reverse?'return':'outbound'}`,title:`Flights from ${route}`,description:''};};
 const deps={search:async(q)=>({ok:true,results:[make(q.includes('Lyon to Oslo'))]}),read:async url=>{const reverse=url.endsWith('/return'),p=make(reverse);return url.includes('air.example')?{ok:true,page:page(p.title,`# ${p.title}\nEconomy one-way fare EUR ${reverse?61:58} per passenger`,url)}:{ok:false,code:'no_web',message:''}},browser:async()=>{throw Error('invalid browser');},semantic:async batch=>semanticFixture(batch,[{url:make(false).url,kind:'flight',amount:58,currency:'EUR',basis:'oneway_per_person',direction:'outbound',cabin:'economy'},{url:make(true).url,kind:'flight',amount:61,currency:'EUR',basis:'oneway_per_person',direction:'inbound',cabin:'economy'}]),fx:async()=>null};
 const report=await sourceTripComponents({...trip,categories:['flight']},{},deps);const flight=report.components.flight.find(f=>f.tags.includes('separate one-way fares'));assert.ok(flight);assert.equal(flight.unitPrice,119);assert.equal(flight.estimatedTotal,238);assert.equal(flight.relatedUrls.length,1);assert.equal(flight.semanticProof.components.length,2);assert.equal(toPlannerOffers(report).find(o=>o.tags.includes('separate one-way fares')).amount,119);
});
test('transfers respect each passenger vs whole vehicle, and a one-sided tariff with unknown return stays unpriced',()=>{
 const cases=[['Fixed rate one-way airport transfer EUR 20 per person','transfer_oneway_per_person',80],['Fixed price airport transfer EUR 58 per vehicle','transfer_oneway_party',116],['One-way airport transfer EUR 58','unknown',null]];
 for(const [line,basis,total] of cases){const r=qualifyTripPage(trip,{kind:'transfer'},page('Lyon airport transfer','# Lyon airport transfer\n'+line));const row=r.find(x=>x.unitPrice);assert.equal(row?.basis??'unknown',basis);assert.equal(row?.estimatedTotal??null,total);}
});
test('hotel-only request does not require origin or start a flight lookup',async()=>{
 const q=[];const noTrips={...trip,origin:'',categories:['stay']};const out=await sourceTripComponents(noTrips,{}, {search:async v=>{q.push(v);return {ok:false,code:'web_rate_limited',message:'unavailable'};},read:async()=>{throw Error('unexpected read')},browser:async()=>{throw Error('unexpected browser')},fx:async()=>null});assert.equal(q.length,1);assert.deepEqual(Object.keys(out.components),['flight','stay','transfer','activity']);assert.ok(q[0].includes('Lyon'));assert.ok(!q[0].includes('flight'));
});
test('component-specific preference search uses only whitelisted public wording, not private traveler text',()=>{
 const i={...trip,preferences:['direct flights only; my private email is private@member.example', 'walkable center and vegan food', 'wheelchair access']};const flight=buildTripSourceQuery(i,{kind:'flight'}),stay=buildTripSourceQuery(i,{kind:'stay'}),tour=buildTripSourceQuery(i,{kind:'activity'});
 assert.match(flight,/nonstop direct flight/);assert.match(stay,/walkable location/);assert.match(tour,/vegan options/);assert.match(tour,/step-free accessible/);assert.ok(![flight,stay,tour].some(s=>s.includes('private')||s.includes('@')));
});
test('a route page cannot lend its fare to an unrelated flight subsection; a party total is counted only once',()=>{
 const unrelated=page('Flights from Oslo to Lyon','# Flights from Oslo to Lyon\n## Flights from Oslo to Madrid\nRound-trip fare per person EUR 45');
 assert.equal(qualifyTripPage(trip,{kind:'flight'},unrelated).filter(o=>o.unitPrice===45).length,0);
 const party=page('Flights from Oslo to Lyon','# Flights from Oslo to Lyon\nReturn fare for both travelers EUR 300 (total party price)');
 const options=qualifyTripPage(trip,{kind:'flight'},party);assert.ok(options.some(o=>o.basis==='party_total'&&o.estimatedTotal===300));assert.ok(!options.some(o=>o.estimatedTotal===600));
});
test('city guide incidental amount cannot become a food tour, even if page title contains the phrase; negative inclusions remain negative',()=>{
 const guide=page('Lyon Food Tour & City Guide','# Lyon Food Tour & City Guide\n## Culinary record\nEUR 35 per adult','https://guide.example.org/city-guides/lyon');assert.equal(qualifyTripPage(trip,{kind:'activity'},guide).length,0);
 const bad=page('Flights from Oslo to Lyon','# Flights from Oslo to Lyon\nBusiness class round-trip fare per person EUR 99 for 2 adults; 2027-08-16 to 2027-08-19. Not all taxes and fees included. No lounge access. AB105 AB106');const option=qualifyTripPage(trip,{kind:'flight',cabin:'business'},bad).find(x=>x.fare);assert.ok(option);assert.equal(option.fare.feesIncluded,false);assert.equal(option.fare.benefit,undefined);
});
test('community forum stories, visitor guides and old conferences cannot become supplier offers',()=>{
 const cases=[['Lyon Food and Wine Walking Tour - Travel Forum','https://community.operator.example.org/travel-forum/foodtour'],['Hotel room to accommodate 3 people - Lyon Forum','https://destination.example.org/ShowTopic-2-Hotel-Lyon'],['Lyon Room Prices 2026: what a room really costs','https://destination.example.org/hotel-price-guide.html'],['Hotel and accomodation - DH2025','https://dh2025.example.org/hotel-and-accomodation/']];
 for(const [title,url] of cases){const r=qualifyTripPage(trip,{kind:title.includes('Tour')?'activity':'stay'},page(title,'# '+title+'\nPrice EUR 78 per night per person',url));assert.equal(r.length,0,title);}
});
test('single room occupancy is not scaled across a two-adult party when only one room was requested',()=>{
 const bad=page('Arbour Hotel Lyon','# Arbour Hotel Lyon\n### Single room\nFrom EUR 39 per room per night. Maximum 1 guest.');assert.equal(qualifyTripPage(trip,{kind:'stay'},bad).length,0);
});

test('adult age-band prices and public metro per-trip fares preserve the actual unit',()=>{
 const tour=qualifyTripPage(trip,{kind:'activity'},page('Lyon Food Tour','# Lyon Food Tour\n#### Adult (From 18)\nFrom EUR 62\n#### Child (4-12)\nFrom EUR 49','https://operator.example.org/lyon/food-tour'));
 assert.equal(tour.find(x=>x.unitPrice===62)?.estimatedTotal,124);
 assert.ok(!tour.some(x=>x.unitPrice===49&&x.estimatedTotal!==null));
 const metro=qualifyTripPage(trip,{kind:'transfer'},page('Lyon Airport Metro','# Lyon Airport Metro\n## Contactless\nEUR 2.20\nPer trip - Valid across the whole network\nEach passenger uses their own card.'));
 assert.equal(metro.find(x=>x.unitPrice===2.2)?.estimatedTotal,8.8);
});

test('multiline adult headings never borrow youth or child prices',()=>{
 const rows=qualifyTripPage(trip,{kind:'activity'},page('Lyon Food Tour',"# Lyon Food Tour\n####\nAdult\n(From 18)\nFrom EUR 69\n####\nYouth\n(13-17)\nFrom EUR 62\n####\nChild\n(4-12)\nFrom EUR 55",'https://operator.example.org/lyon/food-tour'));
 assert.equal(rows.find(x=>x.unitPrice===69)?.estimatedTotal,138);
 assert.ok(!rows.some(x=>[62,55].includes(x.unitPrice)&&x.estimatedTotal!==null));
});

test('an unlabeled Metro journey from stored-value pricing cannot become the airport fare',()=>{
 const p=page('Lyon Airport Metro','# Lyon Airport Metro\n## Tickets\nZapping\nPrepaid credit is needed.\nValid in the network.\nTicket prices.\nMetro journey EUR 1.72\nBank card Metro journey EUR 1.92');
 const r=qualifyTripPage(trip,{kind:'transfer'},p);
 assert.ok(!r.some(x=>x.unitPrice===1.72));assert.equal(r.find(x=>x.unitPrice===1.92)?.estimatedTotal,7.68);
});

test('legacy regex discoveries cannot become public priced inventory without semantic proof',async()=>{
 const rows=qualifyTripPage(trip,{kind:'stay'},page('Arbour Hotel Lyon','# Arbour Hotel Lyon\nDouble room EUR91 per night'));assert.ok(rows.some(r=>r.unitPrice!==null));
 const report={components:{flight:[],stay:rows,transfer:[],activity:[]},traces:[],elapsedMs:0,cached:false};assert.ok(toPlannerOffers(report).every(o=>o.amount===null&&o.basis==='unknown'));
 const item={url:'https://hotel.example.org/lyon',title:'Arbour Hotel Lyon',description:'Room EUR1'};const deps={search:async()=>({ok:true,results:[item]}),read:async()=>({ok:true,page:page(item.title,'Arbour Hotel Lyon Double room EUR91 per night',item.url)}),browser:async()=>{throw Error('no browser')},fx:async()=>null};const out=await sourceTripComponents({...trip,categories:['stay']},{},deps);assert.ok(toPlannerOffers(out).every(o=>o.amount===null));
});

test('mixed-currency one-way pairing occurs after evidenced FX and preserves both original proofs',async()=>{
 const entries=[{url:'https://air.example.org/go',kind:'flight',amount:58,currency:'GBP',basis:'oneway_per_person',direction:'outbound',cabin:'economy'},{url:'https://air.example.org/back',kind:'flight',amount:61,currency:'USD',basis:'oneway_per_person',direction:'inbound',cabin:'economy'}];
 const deps={search:async q=>({ok:true,results:[{url:entries[q.includes('Lyon to Oslo')?1:0].url,title:'Airline route',description:''}]}),read:async url=>{const e=entries.find(e=>e.url===url);return {ok:true,page:page('Airline '+(e.direction==='outbound'?'Oslo to Lyon':'Lyon to Oslo'),'Airline '+(e.direction==='outbound'?'Oslo to Lyon':'Lyon to Oslo')+' one-way economy '+e.currency+' '+e.amount+' per passenger',url)};},browser:async()=>{throw Error('no browser')},fx:async()=>({date:'2026-11-06',rates:{EUR:1,GBP:.8,USD:1.2}}),semantic:async batch=>semanticFixture(batch,entries)};
 const report=await sourceTripComponents({...trip,categories:['flight']},{},deps);const pair=toPlannerOffers(report).find(o=>o.tags.includes('separate one-way fares'));assert.equal(pair.amount,123.33);assert.equal(pair.currency,'EUR');assert.match(pair.note,/Source GBP 58/);assert.match(pair.note,/Source USD 61/);assert.equal(pair.semanticProof.components.length,2);assert.equal(pair.semanticProof.components[0].conversion.originalCurrency,'GBP');assert.equal(pair.semanticProof.components[1].conversion.originalCurrency,'USD');assert.equal(pair.semanticProof.calculation.amount,123.33);
});

test('adult-only one-way evidence never becomes an unverified whole-party child fare through pairing',async()=>{
 const entries=[{url:'https://air.example.org/go',kind:'flight',amount:58,currency:'EUR',basis:'oneway_per_person',direction:'outbound',cabin:'economy'},{url:'https://air.example.org/back',kind:'flight',amount:61,currency:'EUR',basis:'oneway_per_person',direction:'inbound',cabin:'economy'}];const deps={search:async q=>({ok:true,results:[{url:entries[q.includes('Lyon to Oslo')?1:0].url,title:'Airline route',description:''}]}),read:async url=>{const e=entries.find(e=>e.url===url);return {ok:true,page:page('Airline route','Airline route adult one-way economy EUR '+e.amount+' per passenger',url)};},browser:async()=>{throw Error('no browser')},fx:async()=>null,semantic:async batch=>semanticFixture(batch,entries)};const report=await sourceTripComponents({...trip,travelers:3,adults:2,children:1,categories:['flight']},{},deps);assert.equal(report.components.flight.some(o=>o.tags.includes('separate one-way fares')),false);assert.ok(report.components.flight.every(o=>o.estimatedTotal===null));
});

test('direct public prices bind a room amount to its occupancy and never mark the rate as date matched',()=>{
 const {publicOperatorPages,verifyOperatorPrices}=load('public-operator-prices');
 const input={...trip,origin:'',destination:'Lisbon',travelers:2,slot:{mode:'room',kind:'stay',occupancy:2}};
 const entry=publicOperatorPages(input)[0];
 const read=page('Property in Lisbon','# Rooms\n### Family Room\nMax. 4 guests, double bed. From €42 per night\n### Double Room\nMax. 2 guests. From €99 per night',entry.url);
 const rows=verifyOperatorPrices(input,entry,read);
 assert.equal(rows.length,1);
 assert.equal(rows[0].unitPrice,99);
 assert.equal(rows[0].estimatedTotal,297);
 assert.equal(rows[0].match,'advertised');
 assert.equal(verifyOperatorPrices(input,entry,{...read,url:'https://unrelated.example.org/rooms'}).length,0);
});

test('an Alfama food-tour request finds the existing supplier without naming its tasting count',()=>{
 const {publicOperatorPages,verifyOperatorPrices}=load('public-operator-prices');
 const input={...trip,origin:'',destination:'Lisbon',travelers:3,interests:['Alfama food tour'],pinnedInterests:['Alfama food tour'],slot:{mode:'experience',kind:'activity'}};
 const entry=publicOperatorPages(input)[0];
 assert.equal(entry.url,'https://treasuresoflisboa.com/');
 for(const amount of [93,117]){
  const supplied=page('Lisbon Food Tours','##### Alfama Food Tour\n18 Tastings\n'+amount+'€\n4 hours',entry.url);
  const rows=verifyOperatorPrices(input,entry,supplied);
  assert.equal(rows.length,1);
  assert.equal(rows[0].unitPrice,amount);
  assert.equal(rows[0].estimatedTotal,amount*3);
  assert.equal(rows[0].semanticProof.priceRole,'base_product');
 }
 assert.equal(publicOperatorPages({...input,interests:['Alfama architecture walk'],pinnedInterests:[]}).length,0);
});

test('room discovery follows actual property links, prioritizes requested occupancy and never invents a checkout URL',()=>{
 const {relatedStayLinks}=load('trip-planner-sources');
 const page={url:'https://property.example.org/rooms',title:'Rooms',markdown:'',html:'<a href="/rooms/single">Single room</a><a href="/offers/long-stay">Long stay rate</a><a href="/rooms/double">Double room</a><a href="https://other.example.org/rooms/double">Other property</a><a href="/checkout/pay">Book room</a>'};
 const links=relatedStayLinks(page,2);assert.equal(links.length,2);assert.equal(links[0].url,'https://property.example.org/rooms/double');assert.equal(links[1].url,'https://property.example.org/offers/long-stay');
});

test('a real priced offer link outranks generic navigation when the anchor only says read more',()=>{
 const {relatedStayLinks}=load('trip-planner-sources');const page={url:'https://property.example.org/rooms',title:'Rooms',markdown:'',html:'<nav><a href="/offers">Offers</a><a href="/winter-promo">Winter offer</a></nav>'+('Unrelated description. '.repeat(100))+'<section><h2>Stay longer</h2><p>From EUR 95 per night</p><a href="/stay-longer-save">Read more</a></section>'};
 assert.equal(relatedStayLinks(page,2)[0].url,'https://property.example.org/stay-longer-save');
});

test('room discovery targets geographically scoped public tariffs without a fixed supplier',()=>{
 const query=buildTripSourceQuery({origin:'Zurich',destination:'Lyon',startDate:'2027-06-08',endDate:'2027-06-11',travelers:2,rooms:1,slot:{id:'stay',kind:'stay',mode:'room',occupancy:2}},{kind:'stay'});
 assert.match(query,/"Lyon"/);assert.match(query,/double room/);assert.match(query,/per room per night/);assert.doesNotMatch(query,/booking\.com|kayak|Prague/i);
});

test('verified priced page retires only its unqualified discovery stub and publishes partial evidence',async()=>{
 const url='https://food.example.org/lyon-tour',item={url,title:'Lyon Food Tour',description:'Guided food tour'};
 const deps={search:async()=>({ok:true,results:[item]}),read:async()=>({ok:true,page:page(item.title,'Lyon Food Tour adult ticket EUR 70 per person',url)}),browser:async()=>({ok:false,code:'unavailable'}),fx:async()=>null,semantic:async batch=>semanticFixture(batch,[{url,kind:'activity',amount:70,currency:'EUR',basis:'per_person'}])};
 const partials=[];const report=await sourceTripComponents({...trip,categories:['activity']},{onPartial:r=>partials.push(r)},deps);
 assert.ok(report.components.activity.some(o=>o.unitPrice===70&&o.semanticProof));
 assert.equal(report.components.activity.filter(o=>o.url===url&&!o.semanticProof).length,0);
 assert.ok(partials.some(r=>r.components.activity.some(o=>o.semanticProof)));
 assert.ok(partials[0].components.activity.every(o=>!o.semanticProof),'Earlier snapshot must not be mutated by later semantic reads');
});

test('an intercity leg searches air and surface travel rather than forcing a coach journey',()=>{
 const i={origin:'Stockholm',destination:'Athens',startDate:'2027-05-14',endDate:'2027-05-14',travelers:2,currency:'USD',slot:{id:'transfer_1',kind:'transfer',mode:'intercity'}};
 const query=buildTripSourceQuery(i,{kind:'transfer'});assert.match(query,/Stockholm to Athens/);assert.match(query,/transport travel options cost/);assert.doesNotMatch(query,/official|USD|2027/,'discovery stays broad enough for a region-wide journey; dates and currency are checked against evidence downstream');
 const rail=buildTripSourceQuery({...i,preferences:['Prefer train travel']},{kind:'transfer'});assert.match(rail,/train rail/);
 const {publicOperatorPages}=load('public-operator-prices');
 const pages=publicOperatorPages(i);assert.ok(pages.some(p=>p.url.includes('momondo.co.uk/flights/stockholm/athens')));assert.ok(pages.some(p=>p.url.includes('flixbus.com')),'surface travel remains an option, not an exclusion');
});

test('a sourced one-way flight can price an intercity transport slot without changing its passenger unit',()=>{
 const {publicOperatorPages,verifyOperatorPrices}=load('public-operator-prices');const {plannerLine}=load('trip-planner-plan');
 const slot={id:'transfer_1',kind:'transfer',mode:'intercity',origin:'Vienna',destination:'London',startDate:'2027-05-20',endDate:'2027-05-20',label:'Intercity: Vienna → London'};
 const input={origin:'Vienna',destination:'London',startDate:'2027-05-20',endDate:'2027-05-20',travelers:2,adults:2,children:0,currency:'GBP',categories:['transfer'],slot};
 const entry=publicOperatorPages(input).find(row=>row.url.includes('momondo'));assert.ok(entry);
 const page={url:entry.url,title:'Flights from Vienna to London',observedAt:'2026-12-03T12:00:00Z',markdown:'The best one-way flight to London from Vienna in the past 72 hours is £65.',html:'<p>The best one-way flight to London from Vienna in the past 72 hours is £65.</p>'};
 const rows=verifyOperatorPrices(input,entry,page);assert.equal(rows.length,1);assert.equal(rows[0].basis,'transfer_oneway_per_person');assert.equal(rows[0].quantity,2);assert.equal(rows[0].estimatedTotal,130);
 const offers=toPlannerOffers({components:{flight:[],stay:[],transfer:rows,activity:[]},traces:[],elapsedMs:1,cached:false});
 const brief={origin:'Vienna',destination:'London',startDate:'2027-05-20',endDate:'2027-05-20',adults:2,children:0,rooms:1,budget:1000,currency:'GBP',interests:[],pinnedInterests:[]};
 const priced=plannerLine(brief,'transfer',{...offers[0],sourceSlot:slot.id});assert.equal(priced.total,130);assert.equal(priced.offer.semanticProof.unitQuote,page.markdown);assert.equal(priced.offer.matched,false);assert.equal(priced.offer.fromPrice,true);
});

test('flight source queries follow current cabin alternatives without restoring a retired first-class request',()=>{
 const i={origin:'Boston',destination:'Istanbul',startDate:'2027-05-14',endDate:'2027-05-14',travelers:2,currency:'USD',slot:{id:'flight_out',kind:'flight',mode:'oneway'}};
 const query=buildTripSourceQuery({...i,preferences:['First class is not necessary','Business or premium economy if there is a good deal']},{kind:'flight'});
 assert.match(query,/business or premium economy/);assert.doesNotMatch(query,/first class/);
 assert.match(buildTripSourceQuery({...i,preferences:['No first class, premium economy is fine']},{kind:'flight'}),/premium economy/);
 assert.match(buildTripSourceQuery(i,{kind:'flight'}),/economy/);
});

test('missing-slot refinement reuses actual coverage pages and retries interrupted proof without repeating discovery',async()=>{
 const input={origin:'Vienna',destination:'Prague',startDate:'2027-06-09',endDate:'2027-06-09',travelers:2,currency:'EUR',categories:['transfer'],preferences:[],slot:{id:'cache-proof',kind:'transfer',mode:'intercity',origin:'Vienna',destination:'Prague',startDate:'2027-06-09',endDate:'2027-06-09'}};
 const page={url:'https://operator.example.org/vienna-prague',title:'Vienna to Prague tickets',markdown:'Vienna to Prague adult single ticket EUR25 per person.',html:'<p>Vienna to Prague adult single ticket EUR25 per person.</p>',observedAt:'2026-12-03T12:00:00Z'};let searches=0,reads=0,proofs=0;const seen=[];
 const deps={search:async()=>{searches++;return {ok:true,results:[{url:page.url,title:page.title,description:''}]};},read:async()=>{reads++;return {ok:true,page};},browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async x=>{proofs++;seen.push(x.pages[0].page.observedAt);if(proofs===1)throw Error('Controlled interrupted proof');return [];}};
 const signal=new AbortController().signal;
 await sourceTripComponents(input,{signal,phase:'coverage',forceRefresh:true,workId:'one-source-pass'},deps);
 const refined=await sourceTripComponents(input,{signal,phase:'refinement',forceRefresh:true,workId:'one-source-pass'},deps);
 assert.equal(searches,1);assert.equal(reads,1);assert.equal(proofs,2);assert.deepEqual(seen,[page.observedAt,page.observedAt]);assert.ok(refined.traces.some(row=>row.phase==='reuse'));assert.equal(refined.components.transfer.some(row=>row.estimatedTotal!==null),false,'a retry alone cannot invent a price');
 await sourceTripComponents({...input,preferences:['Prefer business-class connecting flights']},{signal,phase:'refinement',workId:'one-source-pass'},deps);
 assert.equal(searches,2,'a cabin constraint change must not reuse a different preference lookup');
 await sourceTripComponents(input,{signal,phase:'refinement',forceRefresh:true,workId:'a-different-source-pass'},deps);assert.equal(searches,3,'a new source job cannot borrow the previous job’s discovery work to bypass its explicit refresh');
});

test('bounded source diagnostics preserve late-leg failures instead of truncating to the first busy slot',()=>{
 const {boundSourceTraces}=load('trip-planner-sources');
 const traces=Array.from({length:180},(_,n)=>({kind:'stay',sourceSlot:'stay_1_1',phase:n===0?'search':'read',elapsedMs:n,outcome:n===0?'Initial hotel search':'Unpriced property page'}));
 traces.push({kind:'flight',sourceSlot:'flight_out',phase:'search',elapsedMs:2,outcome:'Boston to Istanbul source search'});
 traces.push({kind:'flight',sourceSlot:'flight_out',phase:'read',elapsedMs:3,outcome:'Rejected source evidence: flight_unit_not_oneway'});
 traces.push({kind:'stay',sourceSlot:'stay_3_1',phase:'search',elapsedMs:4,outcome:'London double room source search'});
 traces.push({kind:'stay',sourceSlot:'stay_3_1',phase:'read',elapsedMs:5,outcome:'Coverage deadline reached'});
 const bounded=boundSourceTraces(traces,120);assert.equal(bounded.length,120);
 assert.ok(bounded.some(t=>t.sourceSlot==='flight_out'&&t.outcome.includes('flight_unit_not_oneway')));assert.ok(bounded.some(t=>t.sourceSlot==='stay_3_1'&&t.outcome.includes('deadline')));
 assert.ok(bounded.some(t=>t.sourceSlot==='flight_out'&&t.phase==='search'));assert.ok(bounded.some(t=>t.sourceSlot==='stay_1_1'&&t.phase==='search'));
 assert.deepEqual(Array.from(boundSourceTraces([])),[],'an empty diagnostic collection does not manufacture a successful source read');
});

test('verified product survives duplicate unpriced page titles before session candidate cap',()=>{
 const base={component:'activity',url:'https://example.test/listing',title:'Discovery',unitPrice:null,currency:null,basis:'unknown',estimatedTotal:null,tags:[],assumptions:[],observedAt:new Date().toISOString()};
 const duplicates=Array.from({length:7},(_,i)=>({...base,title:'Discovery '+i}));
 const proof={contract:'public-source-semantics-v1',priceRole:'base_product'};
 const verified={...base,url:'https://example.test/product',title:'Full requested experience',unitPrice:60,currency:'USD',basis:'per_person',estimatedTotal:120,semanticProof:proof};
 const alternative={...verified,title:'Distinct priced room or ticket',unitPrice:70,estimatedTotal:140};
 const report={components:{flight:[],stay:[],transfer:[],activity:[...duplicates,verified,alternative]},traces:[],elapsedMs:1,cached:false};
 const bounded=toPlannerOffers(report).slice(0,4);assert.equal(bounded.length,3);assert.equal(bounded[0].title,verified.title);assert.equal(bounded[1].title,alternative.title);assert.equal(bounded.filter(row=>row.amount===null).length,1);
 assert.equal(prioritizeSourceCandidates([...duplicates,verified,alternative]).length,3);
});

test('own primary verified product survives cheaper related recommendation cards before candidate caps',()=>{
 const sourceUrl='https://supplier.example.org/primary-experience';
 const base={component:'activity',url:sourceUrl,title:'Primary food experience',unitPrice:85,currency:'EUR',basis:'per_person',quantity:2,estimatedTotal:170,match:'advertised',tags:[],assumptions:[],observedAt:new Date().toISOString(),semanticProof:{contract:'public-source-semantics-v1',priceRole:'base_product',sourceUrl,productUrl:sourceUrl}};
 const related=Array.from({length:10},(_,i)=>({...base,title:'Different related experience '+i,url:`https://supplier.example.org/related-${i}`,unitPrice:i+3,estimatedTotal:(i+3)*2,semanticProof:{...base.semanticProof,productUrl:`https://supplier.example.org/related-${i}`}}));
 const bounded=prioritizeSourceCandidates([...related,base]).slice(0,8);assert.equal(bounded[0].title,base.title);assert.equal(bounded.length,8);assert.equal(bounded.filter(row=>row.title.startsWith('Different related')).length,7);
 const report={components:{flight:[],stay:[],transfer:[],activity:[...related,base]},traces:[],elapsedMs:1,cached:false};const sessionBounded=toPlannerOffers(report).slice(0,4);assert.equal(sessionBounded[0].title,base.title);assert.equal(sessionBounded.length,4);assert.ok(sessionBounded.slice(1).every(row=>row.semanticProof.productUrl!==row.semanticProof.sourceUrl));
});

test('protected exact source is reread before generic discovery and enters fresh proof batch',async()=>{
 const exact={url:'https://metro.example.org/lyon-airport',title:'Lyon Airport Metro'},other={url:'https://bus.example.org/lyon-airport',title:'Lyon Airport Bus'};const reads=[],batches=[];
 const fresh=page(exact.title,'# Lyon Airport Metro\nAdult single ticket EUR 7 per person',exact.url);fresh.observedAt='2026-12-06T00:40:00Z';
 const deps={search:async()=>({ok:true,results:[other]}),read:async url=>{reads.push(url);return {ok:true,page:url===exact.url?fresh:page(other.title,'# Lyon Airport Bus\nAdult single ticket EUR 5 per person',other.url)};},browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>{batches.push(batch);return semanticFixture(batch,[{url:exact.url,kind:'transfer',amount:7,currency:'EUR',basis:'transfer_oneway_per_person'}]);}};
 const out=await sourceTripComponents({...trip,categories:['transfer'],protectedProducts:[{...exact,kind:'transfer'}]}, {},deps);assert.equal(reads[0],exact.url);assert.ok(batches.some(b=>b.pages.some(p=>p.page.url===exact.url)));const kept=out.components.transfer.find(x=>x.url===exact.url&&x.unitPrice!==null);assert.equal(kept.unitPrice,7);assert.equal(kept.observedAt,fresh.observedAt);
});
test('unavailable protected page never inherits an old price or proof',async()=>{
 const url='https://metro.example.org/unavailable';const deps={search:async()=>({ok:false,code:'web_unavailable'}),read:async()=>({ok:false,code:'web_unavailable'}),browser:async()=>({ok:false,code:'unused'}),fx:async()=>null};const out=await sourceTripComponents({...trip,categories:['transfer'],protectedProducts:[{url,title:'Lyon Airport Metro',kind:'transfer'}]}, {},deps);assert.equal(out.components.transfer.some(x=>x.url===url&&x.unitPrice!==null),false);assert.ok(out.traces.some(x=>x.url===url&&/protected/i.test(x.outcome)));
});

test('fresh protected product survives the eight-option source cap ahead of cheaper alternatives',async()=>{
 const exact={url:'https://operator.example.org/protected',title:'Lyon Airport Metro'},other={url:'https://other.example.org/options',title:'Airport alternatives'};
 const deps={search:async()=>({ok:true,results:[other]}),read:async url=>({ok:true,page:page(url===exact.url?exact.title:other.title,'# Lyon Airport Metro\nAdult single ticket EUR 70 per person',url)}),browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>{const [own]=semanticFixture(batch,[{url:exact.url,kind:'transfer',amount:70,currency:'EUR',basis:'transfer_oneway_per_person'}]);return [...Array.from({length:10},(_,n)=>({...structuredClone(own),title:'Cheaper alternative '+n,url:'https://alternative.example.org/'+n,unitPrice:n+1,estimatedTotal:(n+1)*2})),own];}};
 const report=await sourceTripComponents({...trip,categories:['transfer'],protectedProducts:[{...exact,kind:'transfer'}]}, {},deps);const own=report.components.transfer.find(x=>x.url===exact.url&&x.unitPrice===70);assert.ok(own);assert.equal(report.components.transfer.length,8);
});

test('airport slots discover a generic official network fare beyond initial unpriced visitor pages',async()=>{
 for(const mode of ['airport-arrival','airport-departure']){
  const input={...trip,origin:'',categories:['transfer'],slot:{id:'connection_'+mode,kind:'transfer',mode,origin:'',destination:'Lyon',startDate:trip.startDate,endDate:trip.startDate}};
  const queries=[],target={url:'https://network.example.org/airport-fares',title:'Lyon Airport Metro',description:'Official airport single journey fare'},visitor={url:'https://visitors.example.org/airport-guide',title:'Lyon airport visitor guide',description:'Getting around'};
  const deps={search:async(q,options)=>{queries.push({q,options});return {ok:true,results:[/contactless.*journey/i.test(q)?target:visitor]};},read:async url=>({ok:true,page:page(url===target.url?target.title:visitor.title,url===target.url?'Lyon Airport Metro adult single ticket EUR 4 per person.':'Welcome to Lyon. Airport travel information.',url)}),browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>batch.pages.some(p=>p.page.url===target.url)?semanticFixture(batch,[{url:target.url,kind:'transfer',amount:4,currency:'EUR',basis:'transfer_oneway_per_person'}]):[]};
  const out=await sourceTripComponents(input,{phase:'coverage',workId:'airport-target-'+mode},deps);assert.equal(queries.length,2);const targeted=queries.find(row=>/contactless.*journey/i.test(row.q));assert.ok(targeted);assert.match(targeted.q,/Lyon/);assert.match(targeted.q,/official/);assert.equal(targeted.options.timeoutMs,6000);assert.equal(targeted.options.limit,6);assert.equal(targeted.options.signal.aborted,false);assert.ok(out.components.transfer.some(row=>row.url===target.url&&row.estimatedTotal===8&&row.semanticProof));assert.ok(out.traces.some(row=>/targeted source candidates/.test(row.outcome)));
 }
});
test('airport targeted discovery cannot continue after cancellation',async()=>{
 const controller=new AbortController(),calls=[];const input={...trip,origin:'',categories:['transfer'],slot:{id:'cancelled-airport',kind:'transfer',mode:'airport-departure',origin:'',destination:'Lyon',startDate:trip.startDate,endDate:trip.startDate}};
 const deps={search:async q=>{calls.push(q);controller.abort(Error('Cancelled source budget'));return {ok:true,results:[]};},read:async()=>{throw Error('Must not read');},browser:async()=>{throw Error('Must not browse');},fx:async()=>null};
 try{await sourceTripComponents(input,{signal:controller.signal},deps);}catch(error){assert.match(error.message,/Cancelled source budget/);}assert.equal(calls.length,1);
});

test('same-city airport discovery URLs are reread and independently proved during refinement',async()=>{
 const url='https://network.example.org/airport-ticket',other='https://other.example.org/foreign-airport',reads=[];
 const input={...trip,origin:'',categories:['transfer'],slot:{id:'flight-city-airport',kind:'transfer',mode:'airport-departure',origin:'',destination:'Lyon',startDate:trip.startDate,endDate:trip.startDate}};
 let price=4,searches=0;const deps={search:async()=>{searches++;return {ok:true,results:[]};},read:async u=>{reads.push(u);return {ok:true,page:page('Lyon Airport Metro','Lyon Airport Metro adult single ticket EUR '+price+' per person.',u)};},browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>semanticFixture(batch,[{url,kind:'transfer',amount:price,currency:'EUR',basis:'transfer_oneway_per_person'}])};
 const signal=new AbortController().signal;
 await sourceTripComponents(input,{signal,phase:'coverage',workId:'sibling-urls'},deps);
 price=7;const out=await sourceTripComponents({...input,discoveryHints:[{url,title:'Old title never proves price',city:'Lyon'},{url:other,title:'Airport',city:'Paris'},{url:'http://127.0.0.1/private',title:'Airport',city:'Lyon'}]},{signal,phase:'refinement',workId:'sibling-urls'},deps);
 assert.deepEqual(reads,[url]);assert.equal(searches,2,'refinement reuses its initial discovery instead of repeating searches');const fare=out.components.transfer.find(row=>row.semanticProof);assert.ok(fare);assert.equal(fare.unitPrice,7);assert.equal(fare.estimatedTotal,14);assert.ok(out.traces.some(trace=>/Re-read same-city airport discovery hint/.test(trace.outcome)));
});
test('an unavailable same-city URL hint cannot restore a sibling quote',async()=>{
 const url='https://network.example.org/unavailable',input={...trip,origin:'',categories:['transfer'],slot:{id:'unavailable-hint',kind:'transfer',mode:'airport-arrival',origin:'',destination:'Lyon',startDate:trip.startDate,endDate:trip.startDate},discoveryHints:[{url,title:'Previously priced airport ticket',city:'Lyon'}]};
 const out=await sourceTripComponents(input,{}, {search:async()=>({ok:true,results:[]}),read:async()=>({ok:false,code:'unavailable'}),browser:async()=>({ok:false,code:'unused'}),fx:async()=>null});assert.equal(out.components.transfer.some(row=>row.unitPrice!==null),false);assert.ok(out.traces.some(trace=>/hint unavailable; no prior price reused/.test(trace.outcome)));
});

test('unrelated priced recommendation cards cannot close protected activity coverage before primary source interpretation',async()=>{
 const target={url:'https://operator.example.org/lyon-heritage-food',title:'Lyon Heritage Food Tour',description:'Published food tour prices'},listing={url:'https://catalog.example.org/lyon-tours',title:'Lyon Tours',description:'Travel experiences'};let calls=0;
 const input={...trip,categories:['activity'],interests:['Heritidge food tour'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async()=>({ok:true,results:[target,listing]}),read:async url=>({ok:true,page:url===target.url?page(target.title,'Lyon Heritage Food Tour. Adult ticket EUR93 per person.',url):{...page(listing.title,'Lyon sightseeing recommendations.',url),html:'<a href="https://catalog.example.org/lyon-walking-tour"><h3>Lyon Walking Tour</h3>from €1 per adult</a>'}}),browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>{calls++;assert.deepEqual(Array.from(batch.input.pinnedInterests),['Heritidge food tour']);assert.ok(batch.pages.some(row=>row.page.url===target.url));return semanticFixture(batch,[{url:target.url,kind:'activity',amount:93,currency:'EUR',basis:'per_person'}]);}};
 const out=await sourceTripComponents(input,{},deps);assert.equal(calls,1,'unrelated verified money cannot suppress checking the protected identity');const own=out.components.activity.find(row=>row.url===target.url&&row.semanticProof);assert.ok(own);assert.equal(own.unitPrice,93);assert.equal(own.estimatedTotal,186);assert.equal(out.components.activity[0].url,target.url,'primary price is preserved ahead of cheaper related-card offers');
});
test('literal own-product protected activity coverage does not add a redundant semantic read',async()=>{
 const named='Lyon Heritage Food Tour',url='https://catalog.example.org/lyon-tours';let calls=0;
 const input={...trip,categories:['activity'],interests:[named],pinnedInterests:[named],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async()=>({ok:true,results:[{url,title:'Lyon Tours',description:''}]}),read:async()=>({ok:true,page:{...page('Lyon Tours','Lyon sightseeing tickets.',url),html:'<a href="https://catalog.example.org/lyon-heritage-food"><h3>'+named+'</h3>from €93 per adult</a>'}}),browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async()=>{calls++;throw Error('No redundant semantic read');}};
 const out=await sourceTripComponents(input,{},deps);assert.equal(calls,0);assert.ok(out.components.activity.some(row=>row.title===named&&row.semanticProof&&row.unitPrice===93));
});

test('one existing detail-read slot is reserved for a price-bound own product instead of unrelated recommendations',async()=>{
 const root='https://operator.example.org/',detail=root+'heritage-tour/',catalog='https://catalog.example.org/lyon',reads=[];let ownSeen=false;
 const input={...trip,categories:['activity'],interests:['Heritidge food tour'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const entry=n=>({'@type':'Event',name:'Lyon Other Food Tour '+n,url:'https://catalog.example.org/lyon-other-'+n,location:{name:'Lyon'},offers:{price:10,priceCurrency:'EUR'}});
 const deps={search:async()=>({ok:true,results:[{url:catalog,title:'Lyon food tours',description:''},{url:root,title:'Lyon Heritage Food Tours',description:''}]}),read:async url=>{reads.push(url);if(url===root){await new Promise(resolve=>setTimeout(resolve,5));return {ok:true,page:{...page('Lyon Heritage Food Tours','Heritage Food Tour 93€ Explore & Book',url),html:'<h5>Heritage Food Tour</h5><p>93€</p><a href="/heritage-tour/">Explore &amp; Book</a>'}};}if(url===catalog)return {ok:true,page:{...page('Lyon food tours','Lyon food tours',url),html:'<script type="application/ld+json">'+JSON.stringify([entry(1),entry(2)])+'</script>'}};return {ok:true,page:page(url===detail?'Lyon Heritage Food Tour':'Lyon Other Food Tour',url===detail?'Lyon Heritage Food Tour adult ticket EUR97 per person.':'Lyon Other Food Tour details without a price.',url)};},browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>{ownSeen=batch.pages.some(row=>row.page.url===detail);return ownSeen?semanticFixture(batch,[{url:detail,kind:'activity',amount:97,currency:'EUR',basis:'per_person'}]):[];}};
 const out=await sourceTripComponents(input,{},deps);assert.ok(reads.includes(detail));assert.equal(reads.filter(url=>url.startsWith('https://catalog.example.org/lyon-other-')).length,0);assert.ok(ownSeen);const proven=out.components.activity.find(row=>row.url===detail&&row.semanticProof);assert.ok(proven);assert.equal(proven.unitPrice,97,'detail own price wins; parent 93 is not copied');assert.equal(proven.estimatedTotal,194);
 const noUnit={...deps,read:async url=>url===root?deps.read(url):url===catalog?deps.read(url):{ok:true,page:page('Lyon Heritage Food Tour','Details available on request, with no published price or individual unit.',url)},semantic:async()=>[]};const unknown=await sourceTripComponents(input,{},noUnit);assert.equal(unknown.components.activity.some(row=>row.url===detail&&row.estimatedTotal!==null),false,'parent money cannot fill a detail page without a unit');
});


test('unrelated priced cards on the primary page cannot suppress its own protected-product detail read',async()=>{
 const root='https://operator.example.org/',detail=root+'heritage-tour/',reads=[];
 const input={...trip,categories:['activity'],interests:['Heritidge food tour'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const html='<h5>Heritage Food Tour</h5><p>93€</p><a href="/heritage-tour/">Explore &amp; Book</a><h5>Recommendations</h5><a href="/lyon-museum-ticket"><h3>Lyon Museum Ticket</h3>from €2 per adult</a>';
 const deps={search:async()=>({ok:true,results:[{url:root,title:'Lyon Heritage Food Tours',description:''}]}),read:async url=>{reads.push(url);return {ok:true,page:url===root?{...page('Lyon Heritage Food Tours','Lyon Heritage Food Tour from93€',root),html}:page('Lyon Heritage Food Tour','Lyon Heritage Food Tour adult ticket EUR97 per person.',url)};},browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>batch.pages.some(row=>row.page.url===detail)?semanticFixture(batch,[{url:detail,kind:'activity',amount:97,currency:'EUR',basis:'per_person'}]):[]};
 const out=await sourceTripComponents(input,{},deps);assert.ok(reads.includes(detail));assert.ok(out.components.activity.some(row=>row.url===detail&&row.unitPrice===97&&row.estimatedTotal===194&&row.semanticProof));assert.equal(reads.length,2,'same existing bounded detail allowance; no unrelated recommendation read');
});


test('markdown-only primary tour links reach independent detail price and unit verification',async()=>{
 const root='https://operator.example.org/',detail=root+'heritage-tour/',reads=[];const input={...trip,categories:['activity'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async()=>({ok:true,results:[{url:root,title:'Lyon Heritage Food Tours',description:''}]}),read:async url=>{reads.push(url);return {ok:true,page:page(url===root?'Lyon Heritage Food Tours':'Lyon Heritage Food Tour',url===root?'##### Heritage Food Tour\n93€\n[Explore & Book](/heritage-tour/)':'Lyon Heritage Food Tour adult ticket EUR97 per person.',url)};},browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,semantic:async batch=>batch.pages.some(row=>row.page.url===detail)?semanticFixture(batch,[{url:detail,kind:'activity',amount:97,currency:'EUR',basis:'per_person'}]):[]};
 const out=await sourceTripComponents(input,{},deps);assert.deepEqual(reads,[root,detail]);assert.ok(out.components.activity.some(row=>row.url===detail&&row.unitPrice===97&&row.estimatedTotal===194&&row.semanticProof));
});

test('missing protected activity gets one AI-refined query and independently priced detail without borrowing parent money',async()=>{
 const old='https://operator.example.org/home',detail='https://operator.example.org/heritage',queries=[];let planned=0,proofs=0;const directReads=[],fallbackBounds=[];
 const input={...trip,categories:['activity'],interests:['Heritidge food tour'],pinnedInterests:['Heritidge food tour'],preferences:['vegetarian important'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={direct:async(url,signal)=>{directReads.push(url);assert.equal(signal.aborted,false);return null;},search:async q=>{queries.push(q);const refined=q==='Lyon Heritage food tour adult price';return {ok:true,results:[{url:refined?detail:old,title:'Lyon Heritage Food Tour',description:''}]};},read:async(url,bounds)=>{if(url===detail)fallbackBounds.push(bounds);return {ok:true,page:page('Lyon Heritage Food Tour',url===old?'Lyon Heritage Food Tour EUR93. Dietary details unconfirmed.':'Lyon Heritage Food Tour adult ticket EUR97 per person.',url)};},browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,planQuery:async(i,p,previous,s)=>{planned++;assert.deepEqual(Array.from(i.pinnedInterests),['Heritidge food tour']);assert.deepEqual(Array.from(i.preferences),['vegetarian important']);assert.ok(p.some(row=>row.url===old));assert.equal(s.aborted,false);return 'Lyon Heritage food tour adult price';},semantic:async batch=>{proofs++;return batch.pages.some(row=>row.page.url===detail)?semanticFixture(batch,[{url:detail,kind:'activity',amount:97,currency:'EUR',basis:'per_person'}]):[];}};
 const out=await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'activity-query'},deps);assert.equal(planned,1);assert.equal(queries.length,2);assert.equal(proofs,2);assert.deepEqual(directReads,[detail]);assert.equal(fallbackBounds.length,1);assert.equal(fallbackBounds[0].timeoutMs,6200);assert.equal(fallbackBounds[0].signal.aborted,false);assert.ok(out.components.activity.some(row=>row.url===detail&&row.unitPrice===97&&row.estimatedTotal===194&&row.semanticProof));assert.equal(input.pinnedInterests[0],'Heritidge food tour');
 let coverageQueries=0;await sourceTripComponents(input,{signal:new AbortController().signal,phase:'coverage'}, {...deps,planQuery:async()=>{coverageQueries++;return null;}});assert.equal(coverageQueries,0,'coverage pass cannot start another query refinement');
 const cancelled=new AbortController(),beforeCancel=queries.length;await assert.rejects(sourceTripComponents(input,{signal:cancelled.signal,phase:'refinement',workId:'cancel-refinement'}, {...deps,planQuery:async()=>{cancelled.abort(Error('Cancelled refinement'));return 'Lyon Heritage food tour adult price';}}),error=>/Cancelled refinement/.test(error.message));assert.equal(queries.length,beforeCancel+1,'cancellation prevents the refined search');
 const missing=await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'activity-query-no-unit'}, {...deps,semantic:async()=>[]});assert.equal(missing.components.activity.some(row=>row.estimatedTotal!==null),false,'query success cannot invent a child price or person unit');
 const priced={...deps,semantic:async batch=>semanticFixture(batch,[{url:old,kind:'activity',amount:93,currency:'EUR',basis:'per_person'}]),read:async url=>({ok:true,page:page('Lyon Heritage Food Tour','Lyon Heritage Food Tour adult ticket EUR93 per person.',url)}),planQuery:async()=>{throw Error('A priced own product needs no refinement');}};const complete=await sourceTripComponents({...input,pinnedInterests:['Lyon Heritage Food Tour']},{signal:new AbortController().signal,phase:'refinement',workId:'activity-query-already-priced'},priced);assert.ok(complete.components.activity.some(row=>row.estimatedTotal===186));assert.ok(!complete.traces.some(row=>/AI-refined/.test(row.outcome)));
});


test('an unrelated priced own-primary product cannot suppress protected activity refinement',async()=>{
 const wrong='https://operator.example.org/lyon-walk',right='https://operator.example.org/lyon-heritage';let refinements=0;
 const input={...trip,categories:['activity'],pinnedInterests:['Lyon Heritage Food Tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async q=>({ok:true,results:[{url:q==='Lyon Heritage food tour adult price'?right:wrong,title:q==='Lyon Heritage food tour adult price'?'Lyon Heritage Food Tour':'Lyon Walking Tour',description:''}]}),read:async url=>({ok:true,page:page(url===right?'Lyon Heritage Food Tour':'Lyon Walking Tour',url===right?'Lyon Heritage Food Tour adult ticket EUR97 per person.':'Lyon Walking Tour adult ticket EUR2 per person.',url)}),browser:async()=>({ok:false,code:'unused'}),fx:async()=>null,planQuery:async()=>{refinements++;return 'Lyon Heritage food tour adult price';},semantic:async batch=>{const own=batch.pages[0].page;return semanticFixture(batch,[{url:own.url,kind:'activity',amount:own.url===right?97:2,currency:'EUR',basis:'per_person'}]);}};
 const out=await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'wrong-primary-protected'},deps);assert.equal(refinements,1);assert.ok(out.components.activity.some(row=>row.url===wrong&&row.unitPrice===2&&row.semanticProof));assert.ok(out.components.activity.some(row=>row.url===right&&row.unitPrice===97&&row.semanticProof));
});

test('one own published public booking item is rendered inside the original two detail reads',async()=>{
 const root='https://operator.example.org/',detail=root+'heritage-tour/',item='https://tickets.example.org/embeds/book/operator/items/heritage-food-tour/',reads=[],renders=[];
 const input={...trip,categories:['activity'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async()=>({ok:true,results:[{url:root,title:'Lyon Heritage Food Tours',description:''}]}),read:async url=>{reads.push(url);return {ok:true,page:page('Lyon Heritage Food Tour',url===root?'##### Heritage Food Tour\n93€\n[Explore & Book](/heritage-tour/)':'# Heritage Food Tour\n[Book Your Food Tour Now]('+item+')',url)};},render:async(url,bounds)=>{renders.push({url,bounds});return {ok:true,page:page('Lyon Heritage Food Tour','Lyon Heritage Food Tour adult ticket EUR97 per person. Published date December 14, 2026 only; requested dates not confirmed.',url)};},browser:async()=>{throw Error('No other browser allowed');},fx:async()=>null,semantic:async batch=>batch.pages.some(row=>row.page.url===item)?semanticFixture(batch,[{url:item,kind:'activity',amount:97,currency:'EUR',basis:'per_person'}]):[]};
 const out=await sourceTripComponents(input,{},deps);assert.deepEqual(reads,[root,detail]);assert.equal(renders.length,1);assert.equal(renders[0].url,item);assert.equal(renders[0].bounds.timeoutMs,10000);assert.equal(renders[0].bounds.signal.aborted,false);const offer=out.components.activity.find(row=>row.url===item);assert.ok(offer?.semanticProof);assert.equal(offer.unitPrice,97);assert.equal(offer.estimatedTotal,194);assert.equal(offer.match,'advertised','a public reference date is not the requested trip quote');
 const unknown=await sourceTripComponents(input,{}, {...deps,render:async url=>({ok:true,page:page('Lyon Heritage Food Tour','Public item information with no price or individual ticket unit.',url)}),semantic:async()=>[]});assert.equal(unknown.components.activity.some(row=>row.url===item&&row.estimatedTotal!==null),false,'homepage money is never inherited by item landing');
});

test('a directly discovered primary activity detail follows its own item without requiring its homepage',async()=>{
 const detail='https://operator.example.org/heritage-tour/',item='https://tickets.example.org/items/heritage-food-tour/',reads=[],renders=[];
 const input={...trip,categories:['activity'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async()=>({ok:true,results:[{url:detail,title:'Lyon Heritage Food Tour',description:''}]}),read:async url=>{reads.push(url);return {ok:true,page:page('Lyon Heritage Food Tour','# Lyon Heritage Food Tour\n[Book Your Food Tour Now]('+item+')',url)};},render:async(url,bounds)=>{renders.push({url,bounds});return {ok:true,page:page('Lyon Heritage Food Tour','Lyon Heritage Food Tour adult ticket EUR97 per person. Published reference date December 14, 2026 only.',url)};},browser:async()=>{throw Error('No other browser allowed');},fx:async()=>null,semantic:async batch=>batch.pages.some(row=>row.page.url===item)?semanticFixture(batch,[{url:item,kind:'activity',amount:97,currency:'EUR',basis:'per_person'}]):[]};
 const out=await sourceTripComponents(input,{},deps);assert.deepEqual(reads,[detail]);assert.equal(renders.length,1);assert.equal(renders[0].url,item);assert.equal(renders[0].bounds.timeoutMs,10000);const offer=out.components.activity.find(row=>row.url===item&&row.semanticProof);assert.ok(offer);assert.equal(offer.estimatedTotal,194);assert.equal(offer.match,'advertised');
});

test('the one refined activity search follows literal own-product booking links and proves the item price independently',async()=>{
 const old='https://guide.example.org/lyon-heritage',detail='https://operator.example.org/heritage-tour/?source=search',item='https://tickets.example.org/items/heritage-food-tour/',queries=[],reads=[],renders=[];
 const input={...trip,categories:['activity'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async q=>{queries.push(q);return {ok:true,results:[{url:q==='Canonical heritage adult price'?detail:old,title:'Lyon Heritage Food Tour',description:''}]};},direct:async()=>null,read:async(url,bounds)=>{reads.push({url,bounds});return {ok:true,page:page('Lyon Heritage Food Tour',url===old?'Lyon Heritage Food Tour EUR93. No individual unit established.':'# Lyon Heritage Food Tour\n[Book Your Food Tour Now]('+item+')',url)};},render:async(url,bounds)=>{renders.push({url,bounds});return {ok:true,page:page('Lyon Heritage Food Tour','Lyon Heritage Food Tour adult ticket EUR97 per person. Published reference date December 14, 2026 only.',url)};},browser:async()=>{throw Error('No other browser allowed');},fx:async()=>null,planQuery:async()=> 'Canonical heritage adult price',semantic:async batch=>batch.pages.some(row=>row.page.url===item)?semanticFixture(batch,[{url:item,kind:'activity',amount:97,currency:'EUR',basis:'per_person'}]):[]};
 const out=await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'refined-own-item'},deps);assert.equal(queries.length,2);assert.deepEqual(reads.map(row=>row.url),[old,detail]);assert.equal(renders.length,1);assert.equal(renders[0].url,item);assert.equal(renders[0].bounds.timeoutMs,10000);const offer=out.components.activity.find(row=>row.url===item&&row.semanticProof);assert.ok(offer);assert.equal(offer.unitPrice,97);assert.equal(offer.estimatedTotal,194);assert.equal(offer.match,'advertised');assert.equal(input.pinnedInterests[0],'Heritidge food tour');
 const unknown=await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'refined-item-no-own-price'},{...deps,render:async url=>({ok:true,page:page('Lyon Heritage Food Tour','Item page has no adult ticket price or unit.',url)}),semantic:async()=>[]});assert.equal(unknown.components.activity.some(row=>row.estimatedTotal!==null),false,'parent money cannot become the child item price');
});

test('concurrent refined activity pages still reserve at most one item renderer and Stop cancels it',async()=>{
 const root='https://guide.example.org/heritage',details=['https://operator.example.org/one','https://operator.example.org/two','https://operator.example.org/three'],renders=[];
 const input={...trip,categories:['activity'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async q=>({ok:true,results:(q==='Find actual product'?details:[root]).map(url=>({url,title:'Lyon Heritage Food Tour',description:''}))}),direct:async()=>null,read:async url=>({ok:true,page:page('Lyon Heritage Food Tour',url===root?'Lyon Heritage Food Tour EUR93 without adult unit.':'# Lyon Heritage Food Tour\n[Book Your Food Tour Now](https://tickets.example.org/items/'+url.split('/').at(-1)+'/)',url)}),render:async(url,bounds)=>{renders.push({url,bounds});return {ok:true,page:page('Lyon Heritage Food Tour','Unpriced own product',url)};},browser:async()=>{throw Error('No other browser allowed');},fx:async()=>null,planQuery:async()=> 'Find actual product',semantic:async()=>[]};
 await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'parallel-own-items'},deps);assert.equal(renders.length,1,'parallel item CTAs cannot allocate another renderer');
 const controller=new AbortController();await assert.rejects(sourceTripComponents(input,{signal:controller.signal,phase:'refinement',workId:'cancel-own-item'},{...deps,render:async(url,bounds)=>{controller.abort(Error('Stop item read'));assert.equal(bounds.signal.aborted,true);throw controller.signal.reason;}}),/Stop item read/);
});

test('a failed own-item render cannot be repeated by the generic scraped-page browser fallback',async()=>{
 const item='https://tickets.example.org/items/heritage-food-tour/';let itemRenders=0,genericRenders=0;
 const input={...trip,categories:['activity'],pinnedInterests:['Heritidge food tour'],slot:{id:'activity_1',kind:'activity',mode:'experience',destination:'Lyon',startDate:trip.startDate,endDate:trip.endDate}};
 const deps={search:async()=>({ok:true,results:[{url:item,title:'Lyon Heritage Food Tour',description:''}]}),read:async url=>({ok:true,page:{...page('Lyon Heritage Food Tour','# Lyon Heritage Food Tour\n[Book Your Food Tour Now]('+item+')',url),scrapeId:'fixture-only'}}),render:async url=>{itemRenders++;return {ok:true,page:page('Lyon Heritage Food Tour','Own item without a source price or unit.',url)};},browser:async()=>{genericRenders++;return {ok:false,code:'unused'};},fx:async()=>null,semantic:async()=>[]};
 const out=await sourceTripComponents(input,{},deps);assert.equal(itemRenders,1);assert.equal(genericRenders,0,'an unpriced render must not open a second session for the item');assert.equal(out.components.activity.some(row=>row.estimatedTotal!==null),false);
});

test('a freshly reread sibling airport URL compiles only its own reciprocal single-trip card, without AI or old money',async()=>{
 const {pageFromPublicHtml}=load('trip-planner-public-read'),html=readFileSync(new URL('./fixtures/public-airport-single-trip.html',import.meta.url),'utf8'),url='https://www.emtmadrid.es/ViajarenBus/Titulosytarifas.aspx?lang=en-GB';
 const input={...trip,destination:'Madrid',startDate:'2027-05-15',endDate:'2027-05-15',travelers:3,categories:['transfer'],slot:{id:'arrival',kind:'transfer',mode:'airport-arrival',destination:'Madrid',startDate:'2027-05-15',endDate:'2027-05-15'},discoveryHints:[{url,title:'Historical EUR1 price is never proof',city:'Madrid'}]};let reads=0;
 const deps={search:async()=>({ok:true,results:[]}),read:async u=>{reads++;assert.equal(u,url);return {ok:true,page:pageFromPublicHtml(u,html)};},browser:async()=>{throw Error('No browser allowed');},fx:async()=>null,semantic:async()=>[]};
 const out=await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'literal-airport-both-ends'},deps);const offer=out.components.transfer.find(row=>row.semanticProof);assert.equal(reads,1);assert.ok(offer);assert.equal(offer.unitPrice,5);assert.equal(offer.estimatedTotal,15);assert.match(offer.semanticProof.applicabilityQuote,/interchange/);assert.match(offer.semanticProof.applicabilityQuote,/airport terminals/);
 const absent=await sourceTripComponents(input,{signal:new AbortController().signal,phase:'refinement',workId:'literal-airport-incomplete'},{...deps,read:async u=>({ok:true,page:pageFromPublicHtml(u,html.replace(/airport terminals/g,'rail platforms'))})});assert.equal(absent.components.transfer.some(row=>row.semanticProof),false,'a sibling departure URL alone cannot prove the airport-arrival journey');
});
