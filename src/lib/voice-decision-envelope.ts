/** One immutable decision frame followed by optional profile disclosures.
 * This parser never validates traveler facts or authorizes speech: the normal
 * decision validator and the route's atomic commit must both succeed first. */
type ObjectValue=Record<string,unknown>;
const object=(value:unknown):value is ObjectValue=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const invalid=()=>new Error('voice_envelope_invalid');
const whitespace=(text:string,index:number)=>{while(/\s/.test(text[index]??'')&&index<text.length)index++;return index;};

function stringEnd(text:string,start:number):number|undefined {
 if(text[start]!=='"')throw invalid();
 let escaped=false;
 for(let i=start+1;i<text.length;i++){
  const char=text[i];
  if(escaped){escaped=false;continue;}
  if(char==='\\'){escaped=true;continue;}
  if(char==='"')return i+1;
 }
}
function valueEnd(text:string,start:number):number|undefined {
 if(!['{','['].includes(text[start]))throw invalid();
 const stack:string[]=[];let inString=false,escaped=false;
 for(let i=start;i<text.length;i++){
  const char=text[i];
  if(inString){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')inString=false;continue;}
  if(char==='"'){inString=true;continue;}
  if(char==='{'||char==='[')stack.push(char);
  else if(char==='}'||char===']'){
   const open=stack.pop();if(open!==(char==='}'?'{':'['))throw invalid();
   if(!stack.length)return i+1;
  }
 }
}
function decision(value:unknown):ObjectValue {
 if(!object(value)||Object.hasOwn(value,'profileFacts'))throw invalid();
 return value;
}
function completeEnvelope(text:string,consultationFirst=false):{decision:ObjectValue;profileFacts:unknown[];consultation?:ObjectValue} {
 let i=whitespace(text,0);if(text[i++]!=='{')throw invalid();
 const fields=new Map<string,unknown>();
 for(;;){
  i=whitespace(text,i);if(text[i]==='}')break;
  const endKey=stringEnd(text,i);if(endKey===undefined)throw invalid();
  let key:unknown;try{key=JSON.parse(text.slice(i,endKey));}catch{throw invalid();}
  if(typeof key!=='string'||!(consultationFirst?['consultation','decision','profileFacts']:['decision','profileFacts']).includes(key)||fields.has(key))throw invalid();
  i=whitespace(text,endKey);if(text[i++]!==':')throw invalid();i=whitespace(text,i);
  const end=valueEnd(text,i);if(end===undefined)throw invalid();
  let value:unknown;try{value=JSON.parse(text.slice(i,end));}catch{throw invalid();}
  fields.set(key,value);i=whitespace(text,end);
  if(text[i]===','){i=whitespace(text,i+1);if(text[i]==='}')throw invalid();continue;}
  if(text[i]==='}')break;
  throw invalid();
 }
 if(whitespace(text,i+1)!==text.length||!fields.has('decision'))throw invalid();
 const facts=fields.has('profileFacts')?fields.get('profileFacts'):[];if(!Array.isArray(facts))throw invalid();
 return {decision:decision(fields.get('decision')),profileFacts:facts,...(fields.has('consultation')?{consultation:decision(fields.get('consultation'))}:{})};
}

// Match the existing complete JSON compatibility rule, but retain the raw
// cumulative bytes for monotonicity and require a complete closing fence at EOF.
function envelopeContent(raw:string,complete:boolean):string|undefined {
 const trimmed=raw.trim();
 if(!trimmed.startsWith('`'))return raw;
 if(complete){
  const fence=/^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  if(!fence)throw invalid();
  return fence[1];
 }
 const opening=/^```(?:json)?\s*\n/i.exec(raw.trimStart());
 return opening?raw.trimStart().slice(opening[0].length):undefined;
}

export function createVoiceDecisionEnvelopeReader({consultationFirst=false}:{consultationFirst?:boolean}={}){
 let consultationWire:string|undefined,consultationEmitted=false;
 function consultationPrefix(content:string){
  const normalized=envelopeContent(content,false);if(normalized===undefined)return;
  const prefix=/^\s*\{\s*"consultation"\s*:\s*/.exec(normalized);if(!prefix||prefix[0].length>=normalized.length)return;
  const end=valueEnd(normalized,prefix[0].length);if(end===undefined)return;
  const raw=normalized.slice(prefix[0].length,end);
  // A flat immutable frame permits only mode and reply, with no duplicate keys.
  let at=whitespace(raw,1);const keys=new Set<string>();
  while(raw[at]!=='}'){const kEnd=stringEnd(raw,at);if(kEnd===undefined)throw invalid();const key=JSON.parse(raw.slice(at,kEnd));if(!['mode','reply'].includes(key)||keys.has(key))throw invalid();keys.add(key);at=whitespace(raw,kEnd);if(raw[at++]!==':')throw invalid();at=whitespace(raw,at);if(raw[at]==='"'){const endValue=stringEnd(raw,at);if(endValue===undefined)throw invalid();at=endValue;}else if(raw.slice(at,at+4)==='null')at+=4;else throw invalid();at=whitespace(raw,at);if(raw[at]===','){at=whitespace(raw,at+1);if(raw[at]==='}')throw invalid();}else if(raw[at]!=='}')throw invalid();}
  if(keys.size!==2)throw invalid();
  const value=JSON.parse(raw);if(!['consult','wait_for_decision'].includes(value.mode)||value.reply!==null&&typeof value.reply!=='string')throw invalid();
  if(consultationWire!==undefined&&consultationWire!==raw)throw invalid();
  return {normalized,end,raw,value};
 }
 function observeConsultation(content:string):ObjectValue|undefined{if(!consultationFirst||consultationEmitted)return;const first=consultationPrefix(content);if(!first)return;consultationWire=first.raw;consultationEmitted=true;return structuredClone(first.value);}
 let observed='',emitted=false,originalCore:string|undefined;
 function observe(content:string):ObjectValue|undefined {
  if(typeof content!=='string'||content.length>24000||!content.startsWith(observed))throw invalid();
  observed=content;if(emitted)return;
  // Only an ordered first decision can be released early. Other valid field
  // orders still receive full-completion validation through finish().
  const normalized=envelopeContent(content,false);if(normalized===undefined)return;
  let offset=0;let prefix=/^\s*\{\s*"decision"\s*:\s*/.exec(normalized);
  if(consultationFirst){const first=consultationPrefix(content);if(first){offset=first.end;prefix=/^\s*,\s*"decision"\s*:\s*/.exec(normalized.slice(offset));}}
  if(!prefix||offset+prefix[0].length>=normalized.length)return;
  const start=offset+prefix[0].length;const end=valueEnd(normalized,start);if(end===undefined)return;
  let core:unknown;try{core=JSON.parse(normalized.slice(start,end));}catch{throw invalid();}
  const accepted=decision(core);originalCore=JSON.stringify(accepted);emitted=true;
  // Validation normalizes a copy; it must not mutate the wire comparison.
  return structuredClone(accepted);
 }
 function finish(content=observed){
  if(typeof content!=='string'||content.length>24000||!content.startsWith(observed))throw invalid();
  observed=content;const result=completeEnvelope(envelopeContent(content,true)!,consultationFirst);
  if(originalCore!==undefined&&JSON.stringify(result.decision)!==originalCore)throw invalid();
  return result;
 }
 return {observe,observeConsultation,finish};
}
