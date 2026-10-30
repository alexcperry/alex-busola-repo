import {readFileSync} from 'node:fs';
const defaultVault='/Users/atescivitci/cammy/brain-repo/Cammy AI EA/00 Brain/credentials/Ates Secret Master.env';
const vaultPath=()=>process.env.CAMMY_SECRET_VAULT_PATH||defaultVault;
export function parseVoiceSecrets(text){
 const output={};
 for(const key of ['DEEPGRAM_API_KEY','ELEVENLABS_API_KEY','SIMLI_API_KEY']){
  const lines=text.split(/\r?\n/).filter(line=>new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(line));
  if(lines.length!==1)continue;
  let value=lines[0].slice(lines[0].indexOf('=')+1).trim();
  if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1);
  else value=value.replace(/\s+#.*$/,'').trim();
  if(value&&!/PASTE_|YOUR_KEY|\s/.test(value))output[key]=value;
 }
 return output;
}
export function readVoiceSecrets(){try{return parseVoiceSecrets(readFileSync(vaultPath(),'utf8'));}catch{return {};}}
