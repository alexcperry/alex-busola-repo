import type {PlannerBrief,PlannerKind} from './trip-planner-types';
export interface SourceSlot {id:string;kind:PlannerKind;label:string;origin:string;destination:string;startDate:string;endDate:string;mode:'oneway'|'room'|'airport-arrival'|'airport-departure'|'intercity'|'experience';occupancy?:number;}
const kinds:PlannerKind[]=['flight','stay','transfer','activity'];
export function sourceSlots(b:PlannerBrief):SourceSlot[] {
 const stops=b.stops;
 if(!stops||stops.length<2||!b.origin||!b.startDate||!b.endDate)return [];
 const first=stops[0],last=stops[stops.length-1];
 const wanted=b.categories?.length?b.categories:kinds;
 const out:SourceSlot[]=[];
 const point=(id:string,kind:PlannerKind,mode:SourceSlot['mode'],origin:string,destination:string,date:string,label:string)=>out.push({id,kind,mode,origin,destination,startDate:date,endDate:date,label});
 if(wanted.includes('flight')){
  point('flight_out','flight','oneway',b.origin,first.city,b.startDate,`Outbound flight: ${b.origin} → ${first.city}`);
  point('flight_home','flight','oneway',last.city,b.origin,b.endDate,`Return flight: ${last.city} → ${b.origin}`);
 }
 for(const [n,s] of stops.entries()){
  if(wanted.includes('stay')){
   const party=(b.adults??0)+(b.children??0);
   const implicitSharedRoom=b.rooms==null&&party>0&&party<=2&&(b.children??0)===0&&!b.roomOccupancies?.length;
   const occupancy=b.roomOccupancies?.length?b.roomOccupancies:[b.rooms===1&&party>0||implicitSharedRoom?party:undefined];
   for(const [room,count] of occupancy.entries()){
    out.push({id:`stay_${n+1}_${room+1}`,kind:'stay',mode:'room',origin:'',destination:s.city,startDate:s.checkIn,endDate:stops[n+1]?.checkIn??b.endDate,label:`${s.city} · ${count===1?'Single room':count===2?'Double room':count?`Room for ${count}`:'Stay'}${implicitSharedRoom?' (assuming one shared room)':''}`,occupancy:count});
   }
  }
  if(n>0&&wanted.includes('transfer'))point(`transfer_${n}`,'transfer','intercity',stops[n-1].city,s.city,s.checkIn,`Intercity: ${stops[n-1].city} → ${s.city}`);
  if(wanted.includes('activity')&&(n===0||b.interests.some(interest=>interest.toLowerCase().includes(s.city.toLowerCase())))){
   // An explicitly located experience is looked up in its own city; an
   // unlocated request starts with the first stop.
   const locations=stops.filter(stop=>b.interests.some(interest=>interest.toLowerCase().includes(stop.city.toLowerCase())));
   if(!locations.length||locations.includes(s))out.push({id:`activity_${n+1}`,kind:'activity',mode:'experience',origin:'',destination:s.city,startDate:s.checkIn,endDate:stops[n+1]?.checkIn??b.endDate,label:`Experience: ${s.city}`});
  }
 }
 if(wanted.includes('transfer')&&wanted.includes('flight')){
  point('airport_arrival','transfer','airport-arrival','',first.city,b.startDate,`${first.city} airport → city`);
  point('airport_departure','transfer','airport-departure','',last.city,b.endDate,`${last.city} city → airport`);
 }
 return out;
}
export function slotBrief(b:PlannerBrief,s:SourceSlot):PlannerBrief{
 return {...b,origin:s.origin,destination:s.destination,startDate:s.startDate,endDate:s.endDate,...(s.occupancy?{rooms:1,adults:s.occupancy,children:0}:{})};
}
