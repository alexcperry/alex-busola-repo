const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('typescript'),React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../src/components/TripDetailsPanel.tsx'),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exportsObject={};vm.runInNewContext(code,{exports:exportsObject,require});
const Panel=exportsObject.default;
function render(brief){return new JSDOM(renderToStaticMarkup(React.createElement(Panel,{brief,onCorrect(){}}))).window.document;}
function details(doc){return Object.fromEntries([...doc.querySelectorAll('dl > div')].map(d=>[d.querySelector('dt').textContent,d.querySelector('dd').textContent]));}
test('trip details render unknown values honestly without inventing currency, party or dates',()=>{
 const doc=render(),fields=details(doc);
 assert.equal(Object.keys(fields).length,6);
 assert.ok(Object.values(fields).every(v=>v==='Not shared yet'));
 assert.doesNotMatch(doc.body.textContent,/EUR|USD|€|\$/);
 assert.match(doc.body.textContent,/learn what matters/);
});
test('trip details preserve retained multi-city dates, party, room count, budget and preferences',()=>{
 const doc=render({origin:'London',destination:'Lisbon',stops:[{city:'Lisbon',checkIn:'2027-05-11'},{city:'Madrid',checkIn:'2027-05-16'}],startDate:'2027-05-11',endDate:'2027-05-20',adults:3,children:0,rooms:2,budget:5250,currency:'EUR',preferences:['Quiet rooms','Food tours'],interests:['Food tours','Art'],pinnedInterests:['Alfama tour']}),fields=details(doc);
 assert.equal(fields.From,'London');assert.equal(fields.Destinations,'Lisbon → Madrid');
 assert.equal(fields['Travel dates'],'2027-05-11 → 2027-05-20');assert.equal(fields.Travelers,'3 adults, 0 children');
 assert.equal(fields.Rooms,'2');assert.equal(fields['Total trip budget'],'EUR 5,250');
 assert.deepEqual([...doc.querySelectorAll('.bu-badge')].map(e=>e.textContent),['Quiet rooms','Food tours','Art','Alfama tour']);
});
test('trip budget without currency stays explicitly unspecified and zero is not treated as missing',()=>{
 const fields=details(render({budget:0,currency:null,adults:1,rooms:1}));
 assert.equal(fields['Total trip budget'],'Currency not specified 0');assert.equal(fields.Travelers,'1 adult');assert.equal(fields.Rooms,'1');
});
test('partial dates remain visible without inventing the unshared endpoint',()=>{
 const fields=details(render({startDate:'2027-06-01',endDate:null}));
 assert.equal(fields['Travel dates'],'2027-06-01');assert.equal(fields['Total trip budget'],'Not shared yet');
});
