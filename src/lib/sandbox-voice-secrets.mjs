import {parseSecretValue,readSecret} from './runtime-config.mjs';
const VOICE_KEYS=['DEEPGRAM_API_KEY','ELEVENLABS_API_KEY','SIMLI_API_KEY'];
export function parseVoiceSecrets(text){
 const output={};
 for(const key of VOICE_KEYS){const value=parseSecretValue(text,key);if(value)output[key]=value;}
 return output;
}
export function readVoiceSecrets(){
 const output={};
 for(const key of VOICE_KEYS){const value=readSecret(key);if(value)output[key]=value;}
 return output;
}
