import {AsyncLocalStorage} from 'node:async_hooks';
const requests=new AsyncLocalStorage();
export const withSandboxRequest=(requestId,run,phases={})=>requests.run({requestId,phases},run);
export const sandboxRequestId=()=>requests.getStore()?.requestId;
const phaseNames=new Set(['policyMs','headersMs','bodyMs','gatewayValidationMs','modelValidationMs']);
export function recordSandboxPhase(name,started){
 const context=requests.getStore();
 if(context&&phaseNames.has(name))context.phases[name]=Math.round(Math.max(0,performance.now()-started)*100)/100;
}
