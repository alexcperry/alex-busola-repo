import {createVoiceTurnJournal} from './voice-turn-journal';
import {conversationForTrip} from './trip-conversation';
import {store} from './store';
import {travelerContext} from './traveler-session';

export function voiceTurnJournal(tripId?:string){
 const id=`voice-turn-journal:${tripId?encodeURIComponent(tripId):'general'}:v1`,scope=travelerContext()?.scope;
 const scopeKey=JSON.stringify([scope?.tenantId??'test',scope?.travelerId??'test',id]);
 return createVoiceTurnJournal({scopeKey,conversation:conversationForTrip(tripId),persistence:{get:()=>store.getConversation(id),set:v=>store.saveConversation(id,v),remove:()=>store.removeConversation(id)}});
}
