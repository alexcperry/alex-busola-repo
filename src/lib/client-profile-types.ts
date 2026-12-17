export interface ProfileDisclosure {
 quote:string;evidence:number;category?:string;attribute?:string;value?:string;
 subject?:'traveler'|'companion'|'unspecified';personName?:string|null;relationship?:string|null;
 scope?:'lasting'|'trip';
}
export interface ClientProfileSnapshot {
 schemaVersion:1;tenantId:string;clientId:string;revision:number;
 displayName:string|null;homeCity:string|null;preferredLanguage:string|null;preferredCurrency:string|null;
 createdAt:string;updatedAt:string;
 people:{personId:string;displayName:string|null;relationship:string|null;createdAt:string}[];
 interactions:{interactionId:string;channel:'text'|'voice'|'sms'|'call'|'import';tripId:string|null;occurredAt:string}[];
 facts:{factId:string;personId:string;category:string;attribute:string;value:string;scope:'lasting'|'trip';tripId:string|null;sourceQuote:string;sourceInteractionId:string;sourceHistoryIndex:number;status:'active'|'superseded'|'retracted';supersededBy:string|null;observedAt:string}[];
 contacts:{contactId:string;channel:'email'|'sms'|'phone';address:string;preference:'unknown'|'preferred'|'declined';sourceQuote:string;updatedAt:string}[];
 trips:{tripId:string;linkedAt:string}[];
}
