import {createHash} from 'node:crypto';
import {requireTravelerContext} from './traveler-session';
export function speculationScope(tripId:string|undefined,token:unknown,generation:string){const s=requireTravelerContext().scope;return createHash('sha256').update(JSON.stringify([s.tenantId,s.travelerId,tripId??null,typeof token==='string'?token:null,generation])).digest('hex');}
