export const BUSOLA_CHANNEL_PERSONA:string;
export const BUSOLA_SMS_MAX_BODY:number;
type Options={fetcher?:typeof fetch;readVault?:()=>string;signal?:AbortSignal};
export function sendCammySms(input:{to:string;body:string},options?:Options):Promise<{ok:boolean;state:string;error?:string;messageSid?:string;providerStatus?:string}>;
export function transcribeCammyAudio(audio:Uint8Array,options?:Options):Promise<{ok:boolean;text?:string;error?:string}>;
export function synthesizeCammySpeech(text:string,options?:Options):Promise<{ok:boolean;audio?:Uint8Array;contentType?:string;error?:string}>;
export function probeCammyChannels(options?:Options):Promise<{sms:{configured:boolean;serviceHealthy:boolean;deliveryVerified:boolean};transcription:{serviceHealthy:boolean};speech:{serviceHealthy:boolean};telephony:{connected:boolean;adapterHealthy:boolean;configured:boolean;persona:string;callVerified:boolean;reason:string}}>;

export function callCammyBusola(input:{to:string;sessionCookie:string;purpose:string;tripId?:string},options?:Options):Promise<{ok:boolean;state:string;error?:string;callSid?:string;providerStatus?:string;persona?:string;connectedToHuman?:boolean}>;
