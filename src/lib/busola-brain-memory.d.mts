import type {PlannerBrief} from './trip-planner-types';
export interface BrainScope {tenantId:string;travelerId:string}
export interface SharedBriefMemory {schemaVersion:1;updatedAt:number;cleared?:boolean;brief:PlannerBrief;notes:string[];summary?:string|{description?:string;complete?:boolean;selectedOfferIds?:string[];sourceUrls?:string[]}}
export interface BrainOptions {tripId?:string;signal?:AbortSignal;timeoutMs?:number;updatedAt?:number;fetcher?:typeof fetch;authorize?:()=>string}
export type SharedRead={status:'found';recordId:string;version:string;memory:SharedBriefMemory}|{status:'not_found';recordId:string;version?:string;updatedAt?:number}|{status:'unavailable';recordId?:string;diagnostic:string};
export type SharedSave={status:'saved'|'unchanged'|'superseded';recordId:string;version:string;updatedAt:number;exactReadback?:true}|{status:'unconfirmed'|'unavailable';recordId?:string;diagnostic:string};
export function brainRecordId(scope:BrainScope,tripId?:string):string;
export function readSharedBrief(scope:BrainScope,options?:BrainOptions):Promise<SharedRead>;
export function saveSharedBrief(scope:BrainScope,input:Omit<SharedBriefMemory,'schemaVersion'|'notes'> & {notes?:string[]},options?:BrainOptions):Promise<SharedSave>;

export function clearSharedBrief(scope:BrainScope,options?:BrainOptions):Promise<SharedSave>;
