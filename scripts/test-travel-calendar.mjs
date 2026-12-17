import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
const exports={};vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/lib/travel-calendar.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,module:{exports},Date,console});
const {tripCalendar,calendarClaimIssues}=exports;
const brief={startDate:'2027-05-11',endDate:'2027-05-20',stops:[{city:'Lisbon',checkIn:'2027-05-11'},{city:'Madrid',checkIn:'2027-05-15'}]};
for(const reply of ['May 16, 2027 is a Saturday. Your best bet would be Sunday, May 18.','May 13 is a Tuesday.','La Latina on a Sunday morning (May 18).','**Saturday**, *May 16th*.','Sat 16 May.','16th of May is Saturday.','May 16th is Saturday.','Sun 15 to Sun 16 May.','Sat 15 to Mon 16 May.','May 16 is the second morning in Madrid.'])test('reject confirmed mismatch: '+reply,()=>assert.ok(calendarClaimIssues(reply,brief).length));
for(const reply of ['May 16, 2027 is a **Sunday**.','Sunday, May 16.','Sunday (May 16).','Sun 16 May.','16th of May is Sunday.','May 16th is Sunday.','Sat 15 to Sun 16 May.','This Sunday could be lovely.','The market runs on Sundays.','If May 16 were a Saturday, we could go.','May 16 is not Saturday.','No dates here.','May 16 is the first full morning in Madrid.'])test('accept safe or correct: '+reply,()=>assert.equal(calendarClaimIssues(reply,brief).length,0));
test('hypothesis does not hide mismatch in following affirmative sentence',()=>assert.equal(calendarClaimIssues('If May 16 were Saturday, imagine that. May 18 is Sunday.',brief).length,1));
test('cross-year uniquely resolved and ambiguous years skipped',()=>{
 const cross={startDate:'2027-12-30',endDate:'2028-01-03'};assert.equal(calendarClaimIssues('January 2 is Sunday.',cross).length,0);assert.ok(calendarClaimIssues('January 2 is Monday.',cross).length);assert.equal(calendarClaimIssues('May 16 is Saturday.',cross).length,0);
 assert.equal(calendarClaimIssues('May 16 is Saturday.',{startDate:'2027-05-11',endDate:'2028-05-20'}).length,0);
 assert.ok(calendarClaimIssues('May 16, 2027 is Saturday.',cross).length);
});
test('server UTC calendar caps at sixty dates and supplies first full mornings',()=>{
 const value=tripCalendar(brief);assert.equal(value.dates.find(d=>d.date==='2027-05-13').weekday,'Thursday');assert.equal(value.stops[1].firstFullMorning,'2027-05-16');assert.equal(tripCalendar({startDate:'2027-01-01',endDate:'2027-10-01'}).dates.length,60);
});

test('relational pairing never borrows a recurring weekday or a previous dates weekday',()=>{
 assert.equal(calendarClaimIssues('We arrive May 15, and the market runs on Sunday.',brief).length,0);
 assert.equal(calendarClaimIssues('You arrive May 15 (Saturday), so May 16 is El Rastro flea market Sunday in La Latina.',brief).length,0);
 assert.ok(calendarClaimIssues('May 16 is Saturday, but not crowded.',brief).length);
});
test('immediately preceding unique date anchors exact That morning assertion only',()=>{
 assert.ok(calendarClaimIssues('May 16, 2027 is a Sunday. That would be your second morning in Madrid.',brief).length);
 assert.equal(calendarClaimIssues('May 16, 2027 is a Sunday. That would be your first full morning in Madrid.',brief).length,0);
 assert.ok(calendarClaimIssues('May 16 is Sunday. We enjoy markets. That would be your second morning in Madrid.',brief).length);
 assert.equal(calendarClaimIssues('May 16 is Sunday. The following day is free. That would be your second morning in Madrid.',brief).length,0);
});

test('negated schedule and suppose are not affirmative date claims',()=>{for(const reply of ['Suppose May 16 is Saturday, imagine that.','The market is not on Sunday, May 18.'])assert.equal(calendarClaimIssues(reply,brief).length,0);});

test('ordinal pronoun with multiple explicit dates has no unique antecedent',()=>assert.equal(calendarClaimIssues('May 15 is Saturday. May 16 is Sunday. That would be your second morning in Madrid.',brief).length,0));

test('partial trip boundaries outrank today and resolve only unique maximum-window years',()=>{
 const today='2026-12-05';
 for(const partial of [{startDate:'2027-05-11',endDate:null},{startDate:null,endDate:'2027-05-20'}]){assert.equal(calendarClaimIssues('May 16 is Sunday.',partial,today).length,0);assert.ok(calendarClaimIssues('May 16 is Saturday.',partial,today).length);assert.ok(calendarClaimIssues('May 16, 2026 is Sunday.',partial,today).length);}
 assert.equal(calendarClaimIssues('January 2 is Sunday.',{startDate:'2027-12-30',endDate:null},today).length,0);
 assert.ok(calendarClaimIssues('January 2 is Monday.',{startDate:'2027-12-30',endDate:null},today).length);
 assert.equal(calendarClaimIssues('December 31 is Friday.',{startDate:null,endDate:'2028-01-03'},today).length,0);
 assert.equal(calendarClaimIssues('May 11 is Saturday.',{startDate:'2026-05-11',endDate:null},today).length,0,'same day and next-year same day both fit365days, so skip ambiguous year');
});
test('hypothetical direct ordinal and shifted morning antecedents are not confirmed claims',()=>{
 assert.equal(calendarClaimIssues('If May 16 is the second morning in Madrid, we could explore.',brief).length,0);
 for(const period of ['morning','afternoon','evening','night','day'])assert.equal(calendarClaimIssues('May 16 is Sunday. We could go the next '+period+'. That would be your second morning in Madrid.',brief).length,0);
});

test('aggregate weekday and date lists skip ambiguous pairing without hiding a later confirmed error',()=>{
 const ranges=['Saturday and Sunday, May 15 and 16','Sat-Sun, May 15-16','Friday to Sunday, May 14 to 16','Saturday through Sunday, May 15 through 16','Saturday, Sunday, May 15, 16','Saturday & Sunday May 15 & 16','Sat/Sun May 15/16','Saturday and Sunday (May 15 and 16)','Sunday May 15-16'];
 for(const range of ranges){assert.equal(calendarClaimIssues(range,brief).length,0,range);assert.equal(calendarClaimIssues(range+'. May 18 is Sunday.',brief).length,1,'later independent mismatch: '+range);}
 assert.ok(calendarClaimIssues('Sat 15 to Mon 16 May',brief).length,'explicit endpoint pairs remain checked');
});
test('clear lowercase sat and wed verbs are not weekday assertions',()=>{
 for(const reply of ['We sat May 16 in the sun.','They wed May 16.'])assert.equal(calendarClaimIssues(reply,brief).length,0);
 assert.ok(calendarClaimIssues('Sat May 16',brief).length);assert.ok(calendarClaimIssues('sat 16 May',brief).length);
});
