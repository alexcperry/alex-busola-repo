const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');
const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/components/TravelTeamPanel.tsx'),'utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exportsObject={};vm.runInNewContext(code,{exports:exportsObject,require,URL,Intl});
const Panel=exportsObject.default,scope=exportsObject.travelTeamScope;
const brief={origin:'London',destination:'Lisbon',startDate:'2027-05-11',endDate:'2027-05-20',adults:3,children:0,rooms:2,roomOccupancies:[2,1],budget:5500,currency:'EUR',interests:[],pinnedInterests:[],preferences:[]};
const finding=(specialist,status)=>({specialist,status,summary:'',offerIds:[],cautions:[],elapsedMs:0});
const update=(more={})=>({jobId:'job-a',sequence:1,at:1700000000000,stage:'researching',specialists:[finding('flight','researching'),finding('stay','queued')],brief,sourcedOptions:[],...more});
const offer={id:'stay-1',kind:'stay',title:'Quiet courtyard room',url:'https://hotel.example/rooms',amount:90,currency:'EUR',basis:'per_room_night',matched:false,fromPrice:true};
const line={kind:'stay',sourceSlot:'stay_1',label:'Lisbon double room',offer,total:450,calculation:'€90.00 × 5 nights × 1 room',locked:false};
function render(value,props={}){return new JSDOM(renderToStaticMarkup(React.createElement(Panel,{update:value,...props}))).window.document;}
test('does not simulate a working team before any server update exists',()=>{assert.equal(render(null).body.innerHTML,'');});
test('queued and researching members do not claim findings or prices',()=>{
 const doc=render(update());assert.match(doc.body.textContent,/Checking sources/);assert.match(doc.body.textContent,/Waiting to begin/);assert.doesNotMatch(doc.body.textContent,/Findings shared|€|Options found so far/);assert.equal(doc.querySelectorAll('article').length,2);
});
test('new evidence becomes a sourced option before itinerary completion',()=>{
 const before=render(update());assert.equal(before.querySelector('a'),null);
 const after=render(update({sequence:2,sourcedOptions:[line],specialists:[{...finding('stay','reasoning'),summary:'Comparing quiet-room choices near transit.'}]}));
 assert.equal(after.querySelector('[aria-label="Your collaborating travel team"]').dataset.sequence,'2');assert.equal(after.querySelector('a').href,'https://hotel.example/rooms');assert.match(after.body.textContent,/Quiet courtyard room/);assert.match(after.body.textContent,/€450.00/);assert.match(after.body.textContent,/Published estimate/);assert.match(after.body.textContent,/not a final trip total/);assert.doesNotMatch(after.body.textContent,/Research complete/);
});
test('a failed specialist remains explicit while another role shares real findings',()=>{
 const doc=render(update({specialists:[{...finding('flight','failed'),summary:'The flight source did not respond.',cautions:['No usable fare returned.']},{...finding('stay','complete'),summary:'Room sources shared with the team.',offerIds:['stay-1']}],sourcedOptions:[line]}));
 assert.match(doc.body.textContent,/Needs another look/);assert.match(doc.body.textContent,/No usable fare returned/);assert.match(doc.body.textContent,/Findings shared/);assert.equal(doc.querySelectorAll('article').length,2);assert.match(doc.body.textContent,/Quiet courtyard room/);
});
test('unpriced and incomparable offers do not get an invented trip-currency total',()=>{
 const doc=render(update({sourcedOptions:[{...line,total:null,calculation:'Not included: source price is in USD, trip currency EUR.',offer:{...offer,amount:90,currency:'USD'}}]}));assert.match(doc.body.textContent,/US\$90.00.*unit price/);assert.doesNotMatch(doc.body.textContent,/€450|€90/);
 const unknown=render(update({sourcedOptions:[{...line,total:null,calculation:'Price not published.',offer:{...offer,amount:null,currency:null}}]}));assert.match(unknown.body.textContent,/Not priced/);
});
test('non-web links are not made into supplier cards',()=>{
 const doc=render(update({sourcedOptions:[{...line,offer:{...offer,url:'javascript:alert(1)'}}]}));assert.equal(doc.querySelector('a'),null);assert.doesNotMatch(doc.body.textContent,/Quiet courtyard room/);
});
test('completed final itinerary can suppress duplicate temporary option cards',()=>{
 const doc=render(update({stage:'complete',sourcedOptions:[line],specialists:[finding('stay','complete')]}),{showOptions:false});assert.match(doc.body.textContent,/Research complete/);assert.match(doc.body.textContent,/Findings shared/);assert.equal(doc.querySelector('[aria-label="Options found so far"]'),null);
});
test('budget and preference updates preserve compatible research but actual travel changes do not',()=>{
 assert.equal(scope(brief),scope({...brief,budget:5250,preferences:['Photography'],interests:['Alfama tour']}));assert.equal(scope(brief),scope({...brief,categories:['activity','stay','flight','transfer']}));
 for(const changed of [{startDate:'2027-05-12'},{adults:2},{roomOccupancies:[1,2]},{destination:'Prague'},{currency:'USD'}])assert.notEqual(scope(brief),scope({...brief,...changed}));
});
