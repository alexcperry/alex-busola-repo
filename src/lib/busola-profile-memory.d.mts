import type {TravelerProfile} from './contract';
import type {BrainScope,BrainOptions,SharedSave} from './busola-brain-memory.mjs';
export interface SharedProfileMemory {schemaVersion:1;updatedAt:number;cleared?:boolean;profile:Omit<TravelerProfile,'pendingConsent'|'storageVersion'>|null}
export type ProfileRead={status:'found';recordId:string;version:string;memory:SharedProfileMemory}|{status:'not_found';recordId:string;version?:string;updatedAt?:number}|{status:'unavailable';recordId?:string;diagnostic:string};
export function profileRecordId(scope:BrainScope):string;
export function readSharedProfile(scope:BrainScope,options?:BrainOptions):Promise<ProfileRead>;
export function saveSharedProfile(scope:BrainScope,input:{updatedAt:number;profile:TravelerProfile|null;cleared?:boolean},options?:BrainOptions):Promise<SharedSave>;
export function clearSharedProfile(scope:BrainScope,options?:BrainOptions):Promise<SharedSave>;
