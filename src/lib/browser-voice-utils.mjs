export function isLikelyEcho(text,spoken){
 const words=value=>value.toLowerCase().replace(/[^a-z0-9 ]/g,' ').split(/\s+/).filter(Boolean);
 const input=words(text),said=new Set(words(spoken));
 return input.length>=4&&input.filter(w=>said.has(w)).length/input.length>=0.8;
}
// Stop audio early, not the brain/cart. Only FINAL text is submitted as a turn.
// Short yes/no stays on the final-transcript path to avoid echo/false activation.
export function shouldInterruptSpeech(text,spoken,confidence){
 return !!spoken&&typeof confidence==='number'&&confidence>=0.7&&
  String(text).trim().split(/\s+/).filter(Boolean).length>=3&&!isLikelyEcho(text,spoken);
}
export function joinPcm(previous,next){
 const all=new Uint8Array(previous.length+next.length);all.set(previous);all.set(next,previous.length);
 const even=all.length-(all.length%2);
 return {complete:all.slice(0,even),remaining:all.slice(even)};
}
export function splitSpeech(text,limit=800){
 const remainingText=String(text).trim();
 if(remainingText.length>6000)throw Error('This answer is too long for one bounded voice turn. Ask for a shorter answer.');
 // Speak the first short sentence on its own so first audio starts sooner.
 const head=remainingText.match(/^.{20,160}?[.!?](?=\s|$)/)?.[0]||'';
 const chunks=head?[head]:[];let remaining=remainingText.slice(head.length).trim();
 while(remaining.length>limit){
  const window=remaining.slice(0,limit+1);
  const sentence=[...window.matchAll(/[.!?]\s/g)].at(-1);
  let cut=sentence&&sentence.index>limit/3?sentence.index+1:window.lastIndexOf(' ');
  if(cut<=0)cut=limit;
  chunks.push(remaining.slice(0,cut).trim());remaining=remaining.slice(cut).trim();
 }
 if(remaining)chunks.push(remaining);
 return chunks;
}
// Applied before persistence/export, not to the customer's actual input.
export function redactDiagnostics(value){
 if(typeof value==='string')return value.replace(/(?:\+?1[-. ()]*)?(?:\(?\d{3}\)?[-. ]*)\d{3}[-. ]*\d{4}\b/g,'[phone redacted]').replace(/\b(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)[\s,.-]+){9,10}(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi,'[phone redacted]').replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[email redacted]');
 if(Array.isArray(value))return value.map(redactDiagnostics);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,/token|secret|api.?key|authorization|^phone$|^email$/i.test(k)?'[redacted]':redactDiagnostics(v)]));
 return value;
}
