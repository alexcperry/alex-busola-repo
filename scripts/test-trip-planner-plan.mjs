import { test } from 'node:test';
import assert from 'node:assert/strict';
import {sourceSlots,slotBrief} from '../src/lib/trip-source-slots.ts';
import { assembleTripPlan, plannerLine } from '../src/lib/trip-planner-plan.ts';

const B = (more={}) => ({origin:'Origin City',destination:'Destination City',startDate:'2027-04-13',endDate:'2027-04-16',adults:2,budget:1800,currency:'EUR',interests:['food tour'],pinnedInterests:[],...more});
const row=(kind,id,amount,basis,patch={})=>({id,kind,title:id,url:`https://operator.example/${id}`,observedAt:'2026-11-01T12:00:00Z',amount,currency:'EUR',basis,matched:false,fromPrice:true,...patch});
const all=[row('flight','economy',250,'roundtrip_per_person'),row('stay','walkable',175,'per_room_night'),row('stay','alternative',100,'per_room_night'),row('transfer','rail',3,'transfer_oneway_per_person'),row('activity','food-tour',75,'per_person'),row('activity','cheaper-tour',20,'per_person',{tags:['food tour']})];

test('one cohesive arrival, full-day food tour and airport return; counts people, both directions and three nights correctly',()=>{
 const p=assembleTripPlan(B(),all);assert.equal(p.subtotal,1187);assert.equal(p.remaining,613);assert.equal(p.withinBudget,true);assert.equal(p.days.length,4);assert.deepEqual(p.days.map(d=>d.date),['2027-04-13','2027-04-14','2027-04-15','2027-04-16']);assert.match(p.days[0].description,/landing.*check in/);assert.match(p.days[1].description,/food-tour/);assert.match(p.days[2].description,/Flexible day.*no paid activity/);assert.match(p.days[3].description,/check out.*before departure.*return/);assert.match(p.lines[2].calculation,/2 airport legs/);assert.match(p.reply,/planning estimates, not reservations/);
});
test('lowering cap preserves the same food tour, swaps stay, and reports the actual savings rather than claiming the budget cut as savings',()=>{
 const before=assembleTripPlan(B({budget:1350}),all);
 const after=assembleTripPlan(B({budget:1100,pinnedInterests:['food tour']}),all,before);
 assert.equal(before.lines[1].offer.id,'walkable');assert.equal(after.lines[1].offer.id,'alternative');assert.equal(after.lines[3].offer.id,'food-tour');assert.equal(after.subtotal,962);assert.equal(after.remaining,138);assert.equal(after.withinBudget,true);assert.match(after.changes.join(' '),/250.00.*225.00 less/);assert.match(after.reply,/Kept food-tour/);
});
test('cutting a cap does not force a downgrade or invent savings if the same choices fit',()=>{
 const a=assembleTripPlan(B(),all);const z=assembleTripPlan(B({budget:1550,pinnedInterests:['food tour']}),all,a);
 assert.equal(z.subtotal,a.subtotal);assert.match(z.reply,/already fit the revised cap/);
});
test('incomplete basis, mixed currency and one-way-only flights cannot claim under-budget; unpriced parts retained',()=>{
 const options=[row('flight','one-way',40,'oneway_per_person'),row('stay','other-currency',80,'per_room_night',{currency:'USD'}),row('transfer','bus',3,'transfer_oneway_per_person')];
 const p=assembleTripPlan(B({pinnedInterests:['food tour']}),options);assert.equal(p.withinBudget,null);assert.equal(p.remaining,null);assert.equal(p.subtotal,12);assert.match(p.lines[0].calculation,/return fare is unknown/);assert.match(p.lines[1].calculation,/USD/);assert.match(p.reply,/unpriced request/);assert.match(p.reply,/not reservations/);
});
test('a cut that cannot be met preserves the food tour and explicitly quantifies the shortfall',()=>{
 const p=assembleTripPlan(B({budget:150,pinnedInterests:['food tour']}),[all[0],all[1],all[3],all[4]]);assert.equal(p.complete,true);assert.equal(p.withinBudget,false);assert.equal(p.remaining,-1037);assert.match(p.reply,/over the target/);
});
test('date or city changes invalidate previous component pins; hotels for larger groups require room count',()=>{
 const p=assembleTripPlan(B(),all);const z=assembleTripPlan(B({startDate:'2027-05-13',endDate:'2027-05-16',pinnedInterests:['food tour']}),all.filter(r=>r.id!=='food-tour'),p);assert.equal(z.lines[3].offer.id,'cheaper-tour');assert.equal(z.changes.length,0);assert.equal(plannerLine(B({adults:4}),'stay',all[1]).total,null);
});
const fare={cabin:'economy',origin:'Origin City',destination:'Destination City',outboundDate:'2027-04-13',returnDate:'2027-04-16',travelers:2,feesIncluded:true,conditionsKey:'nonrefundable;change-fee-50;one-carry-on',itineraryKey:'ABC100@0915/ABC101@1610;direct'};
const economy=row('flight','econ',250,'roundtrip_per_person',{fare,matched:true,fromPrice:false});
const business=row('flight','biz',270,'roundtrip_per_person',{fare:{...fare,cabin:'business',benefit:'The airline lists priority boarding'},matched:true,fromPrice:false});
const pool=(businessFare=business,econ=economy)=>[businessFare,econ,...all.slice(1)];
test('a close comparable business class fare is an opt-in suggestion, never an automatic substitution',()=>{
 const p=assembleTripPlan(B(),pool());assert.equal(p.lines[0].offer.id,'econ');assert.equal(p.optionalUpgrade.premium,40);assert.equal(p.optionalUpgrade.estimatedNewTotal,p.subtotal+40);assert.match(p.optionalUpgrade.text,/priority boarding/);assert.equal(p.optionalUpgrade.url,business.url);
});
test('no upgrade recommendation for an over-budget, unmatched, different-date, unclear-fee or noncomparable fare',()=>{
 for (const patch of [{matched:false},{fromPrice:true},{currency:'USD'},{basis:'party_total'},{fare:{...business.fare,returnDate:'2027-04-17'}},{fare:{...business.fare,feesIncluded:false}},{fare:{...business.fare,conditionsKey:'fully refundable'}},{fare:{...business.fare,itineraryKey:'DIFFERENT104@2130;1-stop'}},{fare:{...business.fare,itineraryKey:undefined}},{fare:{...business.fare,benefit:''}},{amount:350}]){const p=assembleTripPlan(B(),pool({...business,...patch}));assert.equal(p.optionalUpgrade,null,JSON.stringify(patch));}
 assert.equal(assembleTripPlan(B({budget:1200}),pool()).optionalUpgrade,null);assert.equal(assembleTripPlan(B({noExtras:true}),pool()).optionalUpgrade,null);
});

test('business fare cheaper than matched economy is optional and accurately reports savings',()=>{
 const p=assembleTripPlan(B(),pool({...business,amount:200}));assert.equal(p.optionalUpgrade.premium,-100);assert.equal(p.lines[0].offer.id,'econ');assert.match(p.optionalUpgrade.text,/100.00 less/);
});

test('a fresh lookup that misses a protected experience preserves its identity without importing the old price into a new subtotal',()=>{
 const before=assembleTripPlan(B(),all), revised=assembleTripPlan(B({budget:1550,pinnedInterests:['food tour']}),all.filter(x=>x.id!=='food-tour'),before);
 const tour=revised.lines.find(l=>l.kind==='activity');assert.equal(tour.offer.id,'food-tour');assert.equal(tour.total,null);assert.equal(tour.offer.amount,null);assert.equal(tour.offer.observedAt,all[4].observedAt);assert.match(tour.offer.note,/old amount is excluded/);assert.equal(revised.withinBudget,null);assert.equal(revised.complete,false);
});

test('a business fare identified by its source tag cannot silently replace economy when its neutral title omits the cabin',()=>{
 const tagged=row('flight','neutral fare',100,'roundtrip_per_person',{tags:['business'],fare:undefined});
 const p=assembleTripPlan(B(),[tagged,economy,...all.slice(1)]);
 assert.equal(p.lines[0].offer.id,'econ');assert.equal(p.optionalUpgrade,null);
 const noEconomy=assembleTripPlan(B(),[tagged,...all.slice(1)]);assert.equal(noEconomy.lines[0].offer,null);assert.equal(noEconomy.complete,false);
});

test('person-night and room-night hotel prices use different quantities',()=>{
 const b=B({rooms:1});const person=plannerLine(b,'stay',row('stay','person-rate',65,'per_person_night'));
 const room=plannerLine(b,'stay',row('stay','room-rate',65,'per_room_night'));
 assert.equal(person.total,390);assert.equal(room.total,195);assert.match(person.calculation,/3 nights.*2 travelers/);
});


test('unknown room count for two adults qualifies a double room under an explicit shared-room assumption',()=>{
 const b=B({rooms:null,stops:[{city:'First City',checkIn:'2027-04-13'},{city:'Second City',checkIn:'2027-04-15'}]});
 const stays=sourceSlots(b).filter(s=>s.mode==='room');assert.equal(stays.length,2);
 for(const slot of stays){assert.equal(slot.occupancy,2);assert.match(slot.label,/assuming one shared room/);assert.equal(slotBrief(b,slot).rooms,1);assert.equal(slotBrief(b,slot).adults,2);}
 assert.equal(b.rooms,null,'a pricing assumption must not become a known traveler fact');
 assert.equal(plannerLine(slotBrief(b,stays[0]),'stay',row('stay','double',125,'per_room_night')).total,250);
 const known=sourceSlots({...b,rooms:1}).filter(s=>s.mode==='room');assert.ok(known.every(s=>s.occupancy===2&&!s.label.includes('assuming')));
 const larger=sourceSlots({...b,adults:3}).filter(s=>s.mode==='room');assert.ok(larger.every(s=>s.occupancy===undefined&&!s.label.includes('assuming')));
});
