import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const compiled=mkdtempSync(path.join(tmpdir(),'busola-adviser-'));
after(()=>rmSync(compiled,{recursive:true,force:true}));
mkdirSync(path.join(compiled,'lib'));
for(const name of ['contract','travel-constraints','travel-feasibility','intent']) {
 const source=readFileSync(path.join(root,`src/lib/${name}.ts`),'utf8').replace(/(['"])@\/([^'"]+)\1/g,(_m,_q,alias)=>JSON.stringify(path.join(compiled,alias)));
 writeFileSync(path.join(compiled,`lib/${name}.js`),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},fileName:`${name}.ts`}).outputText);
}
const require=createRequire(import.meta.url);
const {parseIntent,parseIntentFromMessages}=require(path.join(compiled,'lib/intent.js'));
const {getTravelClarifications,resolveTravelConstraints}=require(path.join(compiled,'lib/travel-constraints.js'));
const {assessTravelFeasibility}=require(path.join(compiled,'lib/travel-feasibility.js'));
const now=new Date('2026-11-05T12:00:00Z');
const parse=(...texts)=>parseIntentFromMessages(texts.map(content=>({role:'user',content})),{now});

test('unknown dates, ages, party and currency do not become default-backed traveler facts',()=>{
 const intent=parse('Find a hotel in Rome under 500');
 assert.ok(intent.startDate); assert.equal(intent.travelerCount,1); // Legacy compatibility only.
 assert.equal(intent.constraints.startDate,null); assert.equal(intent.constraints.endDate,null);
 assert.equal(intent.constraints.travelerCount,null); assert.equal(intent.constraints.adults,null);
 assert.equal(intent.constraints.childAges,null); assert.equal(intent.constraints.budget.currency,null);
});
test('family composition, child ages, rooms and board are typed without losing other products',()=>{
 const intent=parse('Hotels in Rome and a train to Naples for 2 adults and 2 children ages 5 and 8, 2 rooms, half board, seafood restaurants');
 assert.equal(intent.travelerCount,4);
 assert.equal(intent.constraints.travelerCount,4); assert.equal(intent.constraints.adults,2); assert.equal(intent.constraints.children,2);
 assert.deepEqual(intent.constraints.childAges,[5,8]); assert.equal(intent.constraints.rooms,2);assert.equal(intent.constraints.board,'half_board');
 assert.ok(intent.constraints.requestedProducts.includes('hotel'));assert.ok(intent.constraints.requestedProducts.includes('ground_transport'));assert.ok(intent.constraints.requestedProducts.includes('dining'));
});
test('explicit partial correction preserves dates, party and access/diet instead of replacing the entire trip',()=>{
 const first='Hotels in Rome 2027-05-12 to 2027-05-16 for 2 adults and 2 children ages 5 and 8, vegetarian, step free, relaxed pace, all inclusive';
 const intent=parse(first,'Actually 3 adults, breakfast only, no early flights');
 assert.equal(intent.constraints.startDate,'2027-05-12');assert.equal(intent.constraints.endDate,'2027-05-16');
 assert.equal(intent.constraints.adults,3);assert.equal(intent.constraints.travelerCount,5);
 assert.deepEqual(intent.constraints.childAges,[5,8]);assert.equal(intent.constraints.board,'breakfast');
 assert.deepEqual(intent.constraints.dietaryRequirements,['vegetarian']);assert.deepEqual(intent.constraints.accessibilityNeeds,['step-free']);
 assert.equal(intent.constraints.pace,'relaxed');assert.equal(intent.constraints.noEarlyDepartures,true);assert.equal(intent.constraints.departureNotBefore,null);
});
test('negative corrections remove old positive flags and do not silently restore profile defaults',()=>{
 const intent=parse('Luxury direct only flights from Boston to Paris, vegan, wheelchair accessible','Not luxury, connections are okay, no longer vegan, no accessibility needs');
 assert.equal(intent.luxury,false);assert.equal(intent.directOnly,false);
 assert.deepEqual(intent.constraints.dietaryRequirements,[]);assert.deepEqual(intent.constraints.accessibilityNeeds,[]);
});
test('assistant messages do not create traveler facts',()=>{
 const intent=parseIntentFromMessages([{role:'user',content:'Hotels in Rome'},{role:'assistant',content:'You are 2 adults with 2 children ages 5 and 8, all inclusive'}],{now});
 assert.equal(intent.constraints.adults,null);assert.equal(intent.constraints.board,null);
});
test('new-trip instruction resets earlier constraints rather than leaking them into another trip',()=>{
 const intent=parse('Hotels in Rome 2027-05-12 to 2027-05-16 for 4 people, vegan','New trip: hotels in Paris');
 assert.equal(intent.destination,'Paris');assert.equal(intent.constraints.startDate,null);assert.equal(intent.constraints.travelerCount,null);
 assert.deepEqual(intent.constraints.dietaryRequirements,[]);
});
test('date correction preserves an explicit duration; month-only request remains a window',()=>{
 const corrected=parse('Hotels in Rome 2027-05-12 to 2027-05-16','Actually start on 2027-06-01');
 assert.equal(corrected.constraints.startDate,'2027-06-01');assert.equal(corrected.constraints.endDate,'2027-06-05');
 for(const text of ['Hotels in Rome in June','Hotels in Rome May 12','Hotels in Rome next week']) {
  const intent=parse(text);assert.equal(intent.constraints.startDate,null,text);assert.ok(intent.constraints.dateWindow,text);
 }
});
test('exact month ranges and relative dates use supplied clock without default return dates',()=>{
 for(const text of ['Hotels in Rome May 12-16 2027','Hotels in Rome 12-16 May 2027']) {
  const c=parse(text).constraints;assert.equal(c.startDate,'2027-05-12',text);assert.equal(c.endDate,'2027-05-16',text);
 }
 assert.equal(parse('Museum in Rome tomorrow').constraints.startDate,'2026-11-06');
 assert.equal(parse('Museum in Rome tomorrow').constraints.endDate,null);
 assert.equal(parse('Hotels in Rome 2027-05-12 for four nights').constraints.endDate,'2027-05-16');
});
test('invalid calendar dates and reversed dates stay conflicts, not normalized invented dates',()=>{
 for(const text of ['Hotels in Rome 2027-02-30','Hotels in Rome February 30 2027']) {
  const intent=parse(text);assert.equal(intent.constraints.startDate,null,text);assert.ok(intent.constraints.issues.some(i=>i.code==='invalid'),text);
 }
 assert.ok(parse('Hotels in Rome 2027-05-16 to 2027-05-12').constraints.issues.some(i=>i.field==='endDate'&&i.code==='conflict'));
});
test('child-age ranges, inconsistent age counts and stale party composition require clarification',()=>{
 for(const text of ['Hotels in Rome for 2 adults and 2 children ages 5-8','Hotels in Rome for 2 adults and 2 children ages 5']) {
  assert.ok(parse(text).constraints.issues.some(i=>i.field==='childAges'),text);
 }
 assert.ok(parse('Hotels in Rome for 2 adults and 2 children ages 5 and 8','For 3 people').constraints.issues.some(i=>i.field==='travelerCount'));
 const noKids=parse('Hotels in Rome for 2 adults and 2 children ages 5 and 8','No children this time');
 assert.equal(noKids.constraints.children,0);assert.equal(noKids.constraints.travelerCount,2);assert.deepEqual(noKids.constraints.childAges,[]);
});
test('the next blocking question is scoped to discovery or the actual supplier quote requirements',()=>{
 const discovery=parse('Colosseum museum tickets in Rome');
 assert.deepEqual(getTravelClarifications(discovery),[]);
 const quote=getTravelClarifications(parse('Hotels in Rome'),{purpose:'quote'});
 assert.equal(quote.length,1);assert.equal(quote[0].field,'startDate');
 const family=parse('Hotels in Rome for 2 adults and 2 children');
 const age=getTravelClarifications(family,{purpose:'quote',requiredFields:['childAges']});
 assert.equal(age.length,1);assert.equal(age[0].field,'childAges');
 assert.deepEqual(getTravelClarifications(parse('Hotels in Rome'),{purpose:'quote',maxQuestions:0}),[]);
});
test('answered departure question retains direction in explicit constraints',()=>{
 const intent=parse('Flights to Lisbon','Boston','For 2 people');
 assert.equal(intent.constraints.origin,'Boston');assert.equal(intent.constraints.destination,'Lisbon');
});
test('edit scope identifies dining without granting permission to replace unrelated components',()=>{
 const intent=parse('Hotels in Rome and museums','Change only dinner');
 assert.equal(intent.constraints.editScope.component,'dining');assert.equal(intent.constraints.destination,'Rome');
});

const evidence={source:'https://supplier.example/verified-schedule',observedAt:'2026-11-05T12:00:00Z'};
const item=(id,start,end,location=id)=>({id,title:id,startDatetime:`2027-05-12T${start}:00+02:00`,endDatetime:`2027-05-12T${end}:00+02:00`,locationId:location,openingState:'open',openingEvidence:evidence});
test('feasibility detects sourced transfer conflicts and honors the explicit buffer',()=>{
 const plan=[item('museum','10:00','12:00'),item('lunch','12:30','13:30')];
 const leg={fromItemId:'museum',toItemId:'lunch',durationMinutes:25,bufferMinutes:10,evidence};
 const result=assessTravelFeasibility(plan,[leg]);assert.equal(result.status,'conflict');assert.ok(result.issues.some(i=>i.code==='transfer_conflict'));
 assert.equal(result.availabilityChecked,false);assert.equal(plan[0].endDatetime,'2027-05-12T12:00:00+02:00');
});
test('unknown locations and missing/invalid duration evidence cannot earn feasible',()=>{
 const plan=[item('museum','10:00','12:00'),item('lunch','13:00','14:00')];
 assert.equal(assessTravelFeasibility(plan).status,'incomplete');
 assert.equal(assessTravelFeasibility(plan,[{fromItemId:'museum',toItemId:'lunch',durationMinutes:5,evidence:{source:'',observedAt:''}}]).status,'incomplete');
 assert.equal(assessTravelFeasibility([{...plan[0],locationId:null},plan[1]]).issues.some(i=>i.code==='unknown_location'),true);
});
test('only qualified opening evidence for the requested date supports schedule claims',()=>{
 const visit=item('museum','10:00','12:00');
 const windows=[{startDatetime:'2027-05-12T11:00:00+02:00',endDatetime:'2027-05-12T17:00:00+02:00',evidence}];
 assert.ok(assessTravelFeasibility([{...visit,openingWindows:windows}]).issues.some(i=>i.code==='outside_hours'));
 assert.equal(assessTravelFeasibility([{...visit,openingState:'unknown',openingEvidence:undefined}]).status,'incomplete');
 assert.equal(assessTravelFeasibility([{...visit,openingState:'closed'}]).status,'conflict');
});
test('absolute time zones, overlaps, invalid local dates and incomplete times are handled honestly',()=>{
 const overlapping=[item('museum','10:00','12:00'),item('lunch','11:30','13:00')];
 assert.ok(assessTravelFeasibility(overlapping).issues.some(i=>i.code==='overlap'));
 assert.equal(assessTravelFeasibility([{...item('x','10:00','12:00'),startDatetime:'2027-02-30T10:00:00+02:00'}]).status,'incomplete');
 assert.equal(assessTravelFeasibility([{...item('x','10:00','12:00'),startDatetime:'2027-05-12T10:00:00'}]).status,'incomplete');
 assert.equal(assessTravelFeasibility([]).status,'incomplete');
});
test('a feasible sourced schedule is not advertised as availability and conflicting sources remain unknown',()=>{
 const plan=[item('museum','10:00','12:00'),item('lunch','13:00','14:00')];
 const leg={fromItemId:'museum',toItemId:'lunch',durationMinutes:30,bufferMinutes:10,evidence};
 const pass=assessTravelFeasibility(plan,[leg]);assert.equal(pass.status,'feasible');assert.equal(pass.availabilityChecked,false);
 assert.equal(assessTravelFeasibility(plan,[leg,{...leg,durationMinutes:55}]).status,'incomplete');
});

test('bare party answers become explicit constraints while duration and currency answers do not',()=>{
 assert.equal(parse('Hotels in Rome','For two').constraints.travelerCount,2);
 assert.equal(parse('Hotels in Rome','For 20-30 euros').constraints.travelerCount,null);
 assert.equal(parse('Hotels in Rome','For four nights').constraints.travelerCount,null);
 assert.equal(parse('Hotels in Rome for 2 adults').constraints.adults,2);
 assert.equal(parse('Hotels in Rome for 2 adults').constraints.children,null);
});
test('a rejected destination or product in an explicit alternative is not retained as the request',()=>{
 const intent=parse('Hotels in Rome for two','Not Rome but Paris');
 assert.equal(intent.destination,'Paris');assert.equal(intent.constraints.destination,'Paris');
 const fresh=parse('Not a hotel but a museum in Rome');
 assert.ok(!fresh.categories.includes('hotel'));assert.ok(fresh.categories.includes('activity'));
});

test('correcting one party component updates adapter count without forgetting the other',()=>{
 const intent=parse('Hotels in Rome for 2 adults and 2 children ages 5 and 8','Actually 3 adults');
 assert.equal(intent.travelerCount,5);assert.equal(intent.constraints.travelerCount,5);
});
test('explicit checkout corrections update known duration and conflicting simultaneous dates are not hidden',()=>{
 const corrected=parse('Hotels in Rome 2027-05-12 for four nights','Check out 2027-05-15');
 assert.equal(corrected.constraints.startDate,'2027-05-12');assert.equal(corrected.constraints.endDate,'2027-05-15');assert.equal(corrected.constraints.nights,3);
 assert.ok(parse('Hotels in Rome 2027-05-12 to 2027-05-16 for 3 nights').constraints.issues.some(i=>i.field==='nights'));
});
