// Same account, voice and renderer format. No arbitrary model or paid fallback.
export const SPEECH_MODELS=Object.freeze(['eleven_flash_v2_5','eleven_multilingual_v2','eleven_v4_turbo']);
export function speechProfile(env){
 const model=env.SANDBOX_TTS_MODEL||'eleven_flash_v2_5';
 if(!SPEECH_MODELS.includes(model))throw Error('Unsupported sandbox speech model');
 // Eleven v4 accepts stability and similarity only; style and speed are not available.
 const settings=model.startsWith('eleven_v4')?{stability:0.5,similarity_boost:0.75}:{stability:0.5,similarity_boost:0.75,speed:1.0};
 return {model,format:'pcm_16000',sampleRate:16000,settings};
}
