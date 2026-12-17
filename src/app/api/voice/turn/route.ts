import {NextResponse} from 'next/server';
import {allowedOrigin,sandboxEnabled} from '@/lib/sandbox-guard.mjs';
import {withTravelerSession} from '@/lib/traveler-session';
import {store} from '@/lib/store';
import {voiceTurnJournal} from '@/lib/scoped-voice-turn';
import {VoiceTurnConflict} from '@/lib/voice-turn-journal';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(request:Request){
 if(!sandboxEnabled(process.env))return json({error:'Sandbox configuration is not enabled.'},503);
 if(!allowedOrigin(request.headers.get('origin'),process.env))return json({error:'Cross-origin requests are blocked.'},403);
 return withTravelerSession(request,async()=>{
  try{
   const raw=await request.text();if(raw.length>16000)return json({error:'Speech turn too large.'},413);
   const body=JSON.parse(raw);
   if(!body||typeof body!=='object'||body.tripId!==undefined&&(typeof body.tripId!=='string'||!store.getTrip(body.tripId)))return json({error:'This saved trip could not be found.'},404);
   const receipt=voiceTurnJournal(body.tripId).accept({turnId:body.turnId,text:body.text,supersedes:body.supersedes});
   return json(receipt);
  }catch(error){return json({error:error instanceof VoiceTurnConflict?error.message:'Speech could not be saved. Your words have not been submitted to AI.'},error instanceof VoiceTurnConflict?409:400);}
 });
}
