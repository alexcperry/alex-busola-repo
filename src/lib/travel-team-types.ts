/** Evidence-driven specialist collaboration, scoped to one research job. */
import type {PlannerBrief,PlannerKind} from './trip-planner-types';
import type {PlannerLine} from './trip-planner-plan';
export type SpecialistStatus='queued'|'researching'|'reasoning'|'complete'|'failed';
export interface SpecialistFinding {specialist:PlannerKind;status:SpecialistStatus;summary:string;offerIds:string[];cautions:string[];elapsedMs:number;provider?:string;}
export interface TravelTeamUpdate {
 jobId:string;sequence:number;at:number;stage:'researching'|'coordinating'|'complete';
 specialists:SpecialistFinding[];brief:PlannerBrief;sourcedOptions:PlannerLine[];
}
