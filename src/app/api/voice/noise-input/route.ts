import {allowedOrigin,sandboxEnabled} from '@/lib/sandbox-guard.mjs';
import {withTravelerSession} from '@/lib/traveler-session';
import {store} from '@/lib/store';
import {createNoiseInputBroker,readNoiseConfig} from '@/lib/noise-input-broker.mjs';
export const dynamic='force-dynamic';
export const runtime='nodejs';
async function handle(request:Request){
 if(!sandboxEnabled(process.env)||!allowedOrigin(request.headers.get('origin'),process.env))return Response.json({error:'Sandbox input unavailable.'},{status:403});
 return withTravelerSession(request,()=>createNoiseInputBroker({env:process.env,config:()=>readNoiseConfig(),getLease:()=>store.getConversation('voice:noise-input:v1'),setLease:(lease:unknown)=>store.saveConversation('voice:noise-input:v1',lease),clearLease:(expected:string)=>{if(store.getConversation<{sessionId:string}>('voice:noise-input:v1')?.sessionId===expected)store.removeConversation('voice:noise-input:v1');},isCancelled:(attempt:string)=>Boolean(store.getConversation('voice:noise-cancel:'+attempt)),markCancelled:(attempt:string)=>{const active=store.getConversation<{attemptId:string}>('voice:noise-input:v1')?.attemptId;const rows=store.listConversations().filter(row=>row.id.startsWith('voice:noise-cancel:')&&row.id!=='voice:noise-cancel:'+active);for(const row of rows.slice(0,Math.max(0,rows.length-7)))store.removeConversation(row.id);store.saveConversation('voice:noise-cancel:'+attempt,{at:Date.now()});}})(request));
}
export const GET=handle;export const POST=handle;export const DELETE=handle;
