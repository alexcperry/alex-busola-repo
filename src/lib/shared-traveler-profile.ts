import {currentClientProfileSnapshot} from '@/lib/client-profile-repository.mjs';
import {store} from '@/lib/store';
import {travelerContext} from '@/lib/traveler-session';
import {emptyProfile,type TravelerProfile} from '@/lib/contract';

/** SQLite is an operational cache. Only accepted profile fields enter One Brain.
 * Local pause/erase controls are authoritative and never re-enabled by retrieval. */
export async function reconcileTravelerProfile(signal?:AbortSignal,forceRead=false){
 let profile=store.getProfile();
 const context=process.env.NODE_ENV==='test'?undefined:travelerContext?.();
 const scope=context?.scope;
 if(!scope||(!profile.memoryEnabled&&!forceRead))return {profile,sharedMemory:{status:'paused' as const}};
 const {readSharedProfile}=await import('@/lib/busola-profile-memory.mjs');
 const shared=await readSharedProfile(scope,{signal});
 const floor=store.getConversation<{at:number}>('shared-memory-erased-at:v1')?.at??0;
 if(shared.status==='found'&&shared.memory.profile&&shared.memory.updatedAt>floor&&shared.memory.updatedAt>Date.parse(profile.updatedAt)){
  // Recheck after I/O: another request may pause, erase or update local cache.
  const current=store.getProfile();
  if((current.memoryEnabled||(forceRead&&current.storageVersion===profile.storageVersion))&&shared.memory.updatedAt>Date.parse(current.updatedAt)){
   const canonical=shared.memory.profile,canonicalAt=shared.memory.updatedAt;
   try{
    signal?.throwIfAborted();
    const apply=()=>{
     if(canonical.clientProfile)context?.repository.clientProfiles().restore(scope,canonical.clientProfile);
     profile=store.setProfile({...emptyProfile(),...canonical,...(canonical.clientProfile?{clientProfile:currentClientProfileSnapshot(canonical.clientProfile)}:{}),updatedAt:new Date(canonicalAt).toISOString(),pendingConsent:current.pendingConsent},current.storageVersion);
    };
    if(context?.repository)context.repository.transaction(apply);else apply();
   }catch{signal?.throwIfAborted();return {profile:store.getProfile(),sharedMemory:{status:'unavailable' as const,recordId:shared.recordId,diagnostic:'profile_restore_failed'}};}
  }else profile=current;
 }else if(shared.status==='not_found'&&shared.updatedAt&&shared.updatedAt>floor&&shared.updatedAt>Date.parse(profile.updatedAt)){
  const current=store.getProfile();
  if(shared.updatedAt>Date.parse(current.updatedAt)){
   const erasedAt=shared.updatedAt;
   const erase=()=>{
    context?.repository?.clientProfiles().erase(scope);
    profile=store.setProfile({...emptyProfile(),memoryEnabled:false,updatedAt:new Date(erasedAt).toISOString(),pendingConsent:[]},current.storageVersion);
    store.saveConversation('shared-memory-erased-at:v1',{at:erasedAt});
   };
   if(context?.repository)context.repository.transaction(erase);else erase();
  }else profile=current;
 }else profile=store.getProfile();
 const remoteAt=shared.status==='found'?shared.memory.updatedAt:shared.status==='not_found'?shared.updatedAt??0:Infinity;
 if(shared.status!=='unavailable'&&profile.memoryEnabled&&Date.parse(profile.updatedAt)>Math.max(remoteAt,floor)){
  const write=await publishTravelerProfile(profile,signal);
  return {profile,sharedMemory:{...write,readStatus:shared.status}};
 }
 const receipt={status:shared.status,recordId:shared.recordId,...('version' in shared?{version:shared.version}:{}),...('diagnostic' in shared?{diagnostic:shared.diagnostic}:{})};
 return {profile,sharedMemory:receipt};
}
export async function publishTravelerProfile(profile:TravelerProfile,signal?:AbortSignal){
 const scope=process.env.NODE_ENV==='test'?undefined:travelerContext?.()?.scope;
 if(!scope)return {status:'local_only' as const};
 const {saveSharedProfile}=await import('@/lib/busola-profile-memory.mjs');
 const snapshot=travelerContext?.()?.repository?.clientProfiles().read(scope);
 const canonicalProfile=snapshot?{...profile,clientProfile:snapshot}:profile;
 const outcome=await saveSharedProfile(scope,{profile:canonicalProfile,updatedAt:Math.max(1,Date.parse(profile.updatedAt))},{signal});
 return {status:outcome.status,recordId:outcome.recordId,...('version' in outcome?{version:outcome.version}:{}),...('diagnostic' in outcome?{diagnostic:outcome.diagnostic}:{})};
}
