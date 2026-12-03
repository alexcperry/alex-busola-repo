import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=mkdtempSync(path.join(tmpdir(),'busola-trip-intake-'));
after(()=>rmSync(dir,{recursive:true,force:true}));mkdirSync(path.join(dir,'lib'));
for(const name of ['contract','travel-constraints','intent','trip-planner-intake']){
 const src=readFileSync(path.join(root,'src/lib/'+name+'.ts'),'utf8').replace(/(['"])@\/([^'"]+)\1/g,(_m,_q,id)=>JSON.stringify(path.join(dir,id)));
 writeFileSync(path.join(dir,'lib/'+name+'.js'),ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
}
const {readTripPlannerIntake:read,toPlannerBrief:convert}=createRequire(import.meta.url)(path.join(dir,'lib/trip-planner-intake.js'));
const now=new Date('2026-11-06T12:00:00Z');const U=content=>({role:'user',content}), A=content=>({role:'assistant',content});
const replay=(...turns)=>read(turns.map(U),now);
const seed="Plan a trip from Kraków to Porto for two adults, May 4–7, 2027, with an €1,800 total budget, a walkable hotel and a food tour.";
test('greeting and incomplete briefs only gather details; replay cannot promote assistant suggestions',()=>{
 const a=read([U('Hello!'),A('You are flying from Berlin on 2027-02-03 with 4 adults, for €100 total.')],now);
 assert.equal(a.active,true);assert.equal(a.ready,false);assert.equal(a.brief.origin,''); assert.equal(a.brief.travelerCount,0);
 const b=replay('Hi','Lisbon');assert.equal(b.brief.destination,'Lisbon');assert.match(b.question,/leaving from/i);assert.doesNotMatch(b.question,/where would you like to go/i);
});
test('natural complete brief, correction, pinned experience, cut, replay and no repeated question',()=>{
 const a=replay(seed);assert.equal(a.ready,true,JSON.stringify(a));assert.deepEqual([a.brief.origin,a.brief.destination],['Kraków','Porto']);assert.deepEqual([a.brief.startDate,a.brief.endDate],['2027-05-04','2027-05-07']);assert.equal(a.brief.travelerCount,2);
 assert.equal(a.brief.budget.amount,1800);assert.equal(a.brief.budget.currency,'EUR');
 const turns=[U(seed),A('Maybe Venice for four instead?'),U('Actually depart from Vienna instead.'),U('Cut the budget by €250, but keep the food tour.')];
 const b=read(turns,now);assert.equal(b.ready,true);assert.equal(b.brief.budget.amount,1550);assert.deepEqual([b.brief.origin,b.brief.destination],['Vienna','Porto']);assert.ok(b.brief.protectedInterests.includes('food tour'));assert.ok(b.brief.preferences.some(p=>p.includes('walkable hotel')));assert.deepEqual(read(JSON.parse(JSON.stringify(turns)),now),b);
 const c=convert(b.brief);assert.equal(c.adults,2);assert.equal(c.children,null);assert.equal(c.budget,1550);assert.equal(c.currency,'EUR');
});
test('partial followups supply exactly the unknown slot including return date, adults vs total and currency',()=>{
 const items=['Plan a trip to Valencia','Brussels','2027-03-08','2027-03-11','3 people','2','1800','euros'];
 const seen=items.map((_,i)=>replay(...items.slice(0,i+1)));assert.deepEqual(seen.map(x=>x.missing[0]),['origin','startDate','endDate','travelerCount','adults','budget','currency',undefined]);assert.equal(seen.at(-1).ready,true,JSON.stringify(seen.at(-1)));assert.deepEqual([seen.at(-1).brief.children,seen.at(-1).brief.adults],[1,2]);
});
test('new trip resets old facts and protected requests; component-only query stays with existing flow',()=>{
 const initial=replay(seed,'Cut €250, keep the food tour','New trip: three nights in Prague');
 assert.equal(initial.brief.budget,null);assert.deepEqual(initial.brief.protectedInterests,[]);assert.equal(initial.ready,false);
 const single=replay('Show hotels in Paris');assert.equal(single.active,false,JSON.stringify(single));
});
test('cross-month natural dates, explicit natural bare return, rooms and alternatives',()=>{
 const a=replay('A trip from New York to São Paulo, 29 December to 2 January 2028, 2 adults, €2.000,50 total, 1 room');
 assert.equal(a.brief.startDate,'2027-12-29');assert.equal(a.brief.endDate,'2028-01-02');assert.equal(a.brief.budget.amount,2000.5);assert.equal(a.brief.rooms,1);
});
test('unknown dates are not guessed; ask about another missing field when traveler defers',()=>{
 const a=replay('A trip from Lyon to Rome, dates are flexible');assert.notEqual(a.brief.startDate,'2026-11-06');assert.doesNotMatch(a.question,/what dates|when will you return/i);assert.match(a.question,/traveling/i);
});
test('a cross-currency budget cut cannot quietly subtract quantities in different currencies',()=>{
 const b=replay(seed,'Cut £200 and keep the food tour');assert.equal(b.ready,false);assert.equal(b.brief.budget.amount,1800);assert.match(b.question,/budget and currency/);
 const c=replay(seed,'Lower the budget to €1,550');assert.equal(c.brief.budget.amount,1550);
});
test('user-supplied day range is kept across a separate year answer; month/year accepts bare day range',()=>{
 let a=replay('Plan a trip from Utrecht to Bilbao, October 2–5, two adults, €1700');
 assert.match(a.question,/Which year/);assert.equal(a.brief.budget.amount,1700);a=replay('Plan a trip from Utrecht to Bilbao, October 2–5, two adults, €1700','2027');assert.equal(a.ready,true,JSON.stringify(a));assert.equal(a.brief.endDate,'2027-10-05');
 const b=replay('Plan a trip from Utrecht to Bilbao in October 2027, two adults, €1700','2nd to 5th');assert.equal(b.ready,true,JSON.stringify(b));assert.equal(b.brief.endDate,'2027-10-05');
});
test('general trip retains the connected core categories and opt-out preferences on revision',()=>{
 const b=replay(seed,'Cut €250, keep the food tour. No upgrades.');const c=convert(b.brief);assert.deepEqual(c.categories,['flight','stay','transfer','activity']);assert.equal(c.noExtras,true);
 const narrow=replay('Plan a trip to Florence, just a hotel');assert.deepEqual(convert(narrow.brief).categories,['stay']);
});
test('unresolved currency conflict survives an unrelated preference; no guesses on deferral',()=>{
 const a=replay(seed,'Lower the budget by £200','I prefer vegetarian restaurants');assert.equal(a.ready,false);assert.equal(a.brief.budget.amount,1800);
 const b=replay(seed,'Lower the budget by £200','Use €1,500 total');assert.equal(b.ready,true,JSON.stringify(b));assert.equal(b.brief.budget.amount,1500);
 const c=replay('Hello','Not sure yet');assert.equal(c.brief.destination,'');assert.equal(c.ready,false);
});
test('arbitrary non-food experiences can be pinned using natural wording',()=>{
 const b=replay(seed,'Trim €100 while keeping the pottery class');assert.deepEqual(b.brief.protectedInterests,['pottery class']);assert.equal(b.brief.budget.amount,1700);
 const c=replay(seed,'Leave the gallery visit in the itinerary');assert.deepEqual(c.brief.protectedInterests,['gallery visit']);
});

test('spoken US dollar budgets survive followups without being confused with supplier prices',()=>{
 for(const phrase of ['10,000 US dollars','10,000 U.S. dollars','USD 10,000','$10,000']) {
 const a=replay('Plan a trip from Boston to Paris, December 1–8, 2027, three adults, two rooms.', 'Our budget is '+phrase);
 assert.deepEqual(a.brief.budget,{amount:10000,currency:'USD'},phrase);
 const b=replay('Plan a trip from Boston to Paris, December 1–8, 2027, three adults, two rooms.', 'Our budget is '+phrase,'Cut our budget by USD 250');
 assert.deepEqual(b.brief.budget,{amount:9750,currency:'USD'},phrase);
 }
});

test('spoken currency budgets retain exact values without converting dates or ticket prices',()=>{
 for(const [amount,words]of [[1200,'twelve hundred euros'],[1500,'one thousand five hundred euros'],[5500,'five thousand five hundred euros'],[10000,'ten thousand US dollars']]){
  const r=replay(`Two adults from Edinburgh to Copenhagen. Our total budget is ${words}. Please ask before searching.`);
  assert.equal(r.brief.budget?.amount,amount,words);
  assert.equal(r.brief.budget?.currency,amount===10000?'USD':'EUR');
 }
 assert.equal(replay('A tour costs twelve hundred euros per person.').brief.budget,null);
 assert.equal(replay('Our budget is twelve hundred euros.','Cut the budget by two hundred and fifty euros.').brief.budget.amount,950);
});

test('spoken decimal compounds are parsed completely, never as their suffix',()=>{
 for(const [phrase,amount]of [['one point five thousand euros',1500],['zero point seven five thousand euros',750],['twelve hundred and fifty euros',1250]])assert.equal(replay('Our budget is '+phrase+'.').brief.budget?.amount,amount,phrase);
 assert.equal(replay('Our budget is one point twenty five thousand euros.').brief.budget,null);
});

test('currency-first spoken amounts retain the budget without absorbing traveler counts',()=>{
 for(const [phrase,amount]of [['US dollars ten thousand for the two of us',10000],['USD ten thousand',10000],['euros five thousand five hundred',5500],['GBP one point five thousand',1500]])assert.equal(replay('Set our total budget at '+phrase+'.').brief.budget?.amount,amount,phrase);
 for(const phrase of ['USD one point twenty five thousand','USD one and a half thousand','USD one quarter million','USD two thirds of a million'])assert.equal(replay(phrase+'.').brief.budget,null,phrase);
 assert.equal(replay('USD ten thousand and two travelers.').brief.budget,null);
});
