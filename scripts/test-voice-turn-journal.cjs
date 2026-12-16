const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const {randomUUID} = require('node:crypto');
const ts = require('typescript');

// Execute the real journal; only its explicitly injected durable adapter and
// conversation readback are in-memory. No provider/network/media is involved.
const filename=path.resolve(__dirname,'../src/lib/voice-turn-journal.ts');
const loaded=new Module(filename);loaded.filename=filename;
loaded.paths=Module._nodeModulePaths(path.dirname(filename));
loaded._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const {createVoiceTurnJournal,VoiceTurnConflict}=loaded.exports;

function fixture(initialUsers=['Plan our trip with EUR 5500.']){
 let value=null,generation='generation-one',head='accepted-base',failWrites=false;
 const records=new Map();
 const context=(token,texts)=>({conversationToken:token,messages:texts.flatMap(content=>[{role:'user',content},{role:'assistant',content:'Recorded reply.'}]),acceptedMessages:texts.map(content=>({role:'user',content})),savedAt:1,offersExpired:false});
 records.set(head,context(head,initialUsers));
 const persistence={get:()=>structuredClone(value),set:next=>{if(failWrites)throw Error('Injected durable-write failure');value=structuredClone(next);},remove:()=>{value=null;}};
 const conversation={resume:token=>structuredClone(records.get(token===undefined?head:token)??null),captureGeneration:()=>generation};
 const scopeKey='offline-'+randomUUID();
 const make=()=>createVoiceTurnJournal({persistence,conversation,scopeKey,now:()=>10});
 const journal=make();
 return {journal,make,read:()=>structuredClone(value),failWrites:on=>{failWrites=on;},setGeneration:g=>{generation=g;},
  commit(token,texts){records.set(token,context(token,texts));head=token;},
  storeFork(token,texts){records.set(token,context(token,texts));},
  users:()=>conversation.resume().acceptedMessages.map(m=>m.content),cleanup:()=>journal.clear()};
}
const input=(text,supersedes)=>({turnId:randomUUID(),text,...(supersedes?{supersedes}:{})});
const signal=()=>new AbortController().signal;
const start=(f,receipt)=>f.journal.begin(receipt,[...receipt.base.userTexts,receipt.text],signal());

test('accepted raw words survive journal reconstruction before inference or parsed fact saves',()=>{
 const f=fixture();try{
  const r=f.journal.accept(input('Actually use EUR 5250, and keep the Alfama tour.'));
  assert.deepEqual(f.make().pending(),{turnId:r.turnId,revision:r.revision,text:r.text});
  assert.deepEqual(f.users(),['Plan our trip with EUR 5500.'],'acceptance is not a parsed fact/AI reply');
  const changed=f.read();changed.entries[0].text='tampered';assert.equal(f.journal.pending().text,r.text,'persistence readback is not a mutable reference');
 }finally{f.cleanup();}
});

test('pending continuation keeps both fragments and starts without waiting for superseded inference',()=>{
 const f=fixture();let first,second;try{
  const a=f.journal.accept(input('Cut the budget by EUR 250.'));first=start(f,a);
  const b=f.journal.accept(input('And keep the Alfama food tour.',a.turnId));
  assert.equal(first.signal.aborted,true);assert.throws(()=>first.assertCurrent(),{name:'AbortError'});
  assert.equal(b.text,'Cut the budget by EUR 250. And keep the Alfama food tour.');
  assert.equal(b.base.token,'accepted-base');assert.deepEqual(b.base.userTexts,['Plan our trip with EUR 5500.']);
  second=start(f,b);assert.equal(second.signal.aborted,false);
  first.close();assert.throws(()=>start(f,b),VoiceTurnConflict,'late old cleanup must not release new ownership');
 }finally{first?.close();second?.close();f.cleanup();}
});

test('commit before lost HTTP delivery means continuation evaluates only new words against committed history',()=>{
 const f=fixture();let first,second;try{
  const a=f.journal.accept(input('Cut the budget by EUR 250.'));first=start(f,a);
  f.commit('cut-committed',[...a.base.userTexts,a.text]);first.applied('cut-committed');
  // The browser did not receive the first HTTP response, but storage did commit.
  const b=f.journal.accept(input('Keep the Alfama food tour.',a.turnId));
  assert.equal(b.text,'Keep the Alfama food tour.');
  assert.equal(b.base.token,'cut-committed');
  assert.deepEqual(b.base.userTexts,['Plan our trip with EUR 5500.','Cut the budget by EUR 250.']);
  assert.ok(!b.text.includes('250'),'a relative reduction must not be replayed as a new operation');
  second=start(f,b);assert.equal(second.signal.aborted,false);
 }finally{first?.close();second?.close();f.cleanup();}
});

test('a late obsolete completion cannot mark itself applied after a newer accepted revision',()=>{
 const f=fixture();let first;try{
  const a=f.journal.accept(input('Use EUR 5500.'));first=start(f,a);
  const b=f.journal.accept(input('Actually EUR 5250.',a.turnId));
  assert.throws(()=>first.applied('obsolete-token'),{name:'AbortError'});
  assert.deepEqual(f.journal.pending(),{turnId:b.turnId,revision:b.revision,text:b.text});
  assert.equal(f.read().entries.at(-1).appliedToken,undefined);
 }finally{first?.close();f.cleanup();}
});

test('same-id acceptance retry is idempotent while altered or obsolete retries conflict',()=>{
 const f=fixture();try{
  const request=input('Two adults and one child.');const a=f.journal.accept(request);
  assert.deepEqual(f.journal.accept({...request}),a);assert.equal(f.read().entries.length,1);
  assert.throws(()=>f.journal.accept({...request,text:'Three adults.'}),VoiceTurnConflict);
  f.journal.accept(input('One double and one single room.',a.turnId));
  assert.throws(()=>f.journal.accept(request),VoiceTurnConflict,'old retries must not become the newest turn again');
 }finally{f.cleanup();}
});

test('Clear invalidates old pending work and cannot be undone by late acceptance or completion',()=>{
 const f=fixture();let first;try{
  const a=f.journal.accept(input('Remember our budget.'));first=start(f,a);
  f.setGeneration('cleared-generation');
  assert.equal(f.journal.pending(),null);assert.throws(()=>first.assertCurrent(),{name:'AbortError'});
  assert.throws(()=>first.applied('late-token'),{name:'AbortError'});
  assert.throws(()=>f.journal.accept(input('Continue please.',a.turnId)),VoiceTurnConflict);
 }finally{first?.close();f.cleanup();}
});

test('another traveler turn changing the conversation prevents merging into its old basis',()=>{
 const f=fixture();try{
  const a=f.journal.accept(input('I prefer Lisbon.'));
  f.commit('typed-new-history',[...a.base.userTexts,'Actually plan Prague instead.']);
  assert.throws(()=>f.journal.accept(input('And vegetarian food.',a.turnId)),VoiceTurnConflict);
  assert.equal(f.journal.pending().text,a.text);
 }finally{f.cleanup();}
});

test('a typed head advance during model work blocks voice fact commit and a detached fork cannot be applied',()=>{
 const f=fixture();let work;try{
  const a=f.journal.accept(input('Cut the budget by EUR 250.'));work=start(f,a);
  work.assertBasis();
  f.commit('new-typed-head',[...a.base.userTexts,'Actually use USD 10000 instead.']);
  assert.throws(()=>work.assertBasis(),VoiceTurnConflict,'changed traveler history must be detected before profile or planner writes');
  f.storeFork('late-voice-fork',[...a.base.userTexts,a.text]);
  assert.throws(()=>work.applied('late-voice-fork'),VoiceTurnConflict,'existence of a branch token does not mean it became the head');
  assert.equal(f.journal.pending().text,a.text);assert.equal(f.read().entries.at(-1).appliedToken,undefined);
 }finally{work?.close();f.cleanup();}
});

test('a background finding during model work does not invalidate an unchanged traveler basis',()=>{
 const f=fixture();let work;try{
  const a=f.journal.accept(input('Keep a relaxed pace.'));work=start(f,a);
  f.commit('finding-only-head',a.base.userTexts);work.assertBasis();
  f.commit('voice-current',[...a.base.userTexts,a.text]);work.applied('voice-current');
  assert.equal(f.journal.pending(),null);
 }finally{work?.close();f.cleanup();}
});

test('background finding advancing only the token preserves a pending continuation',()=>{
 const f=fixture();try{
  const a=f.journal.accept(input('I enjoy photography.'));
  f.commit('new-finding-same-user-history',a.base.userTexts);
  const b=f.journal.accept(input('But relaxed mornings please.',a.turnId));
  assert.equal(b.text,'I enjoy photography. But relaxed mornings please.');
  assert.equal(b.base.token,'new-finding-same-user-history');
 }finally{f.cleanup();}
});

test('failed durable acceptance preserves old words and does not abort the valid in-flight turn',()=>{
 const f=fixture();let first;try{
  const a=f.journal.accept(input('Use EUR 5500.'));first=start(f,a);f.failWrites(true);
  assert.throws(()=>f.journal.accept(input('Actually EUR 5250.',a.turnId)),/durable-write failure/);
  assert.equal(first.signal.aborted,false);first.assertCurrent();
  assert.equal(f.journal.pending().text,a.text);
 }finally{f.failWrites(false);first?.close();f.cleanup();}
});

test('inference requires the exact accepted words and cannot duplicate an in-flight request',()=>{
 const f=fixture();let first;try{
  const a=f.journal.accept(input('Keep our food tour.'));
  assert.throws(()=>f.journal.begin(a,[...a.base.userTexts,'Different words'],signal()),VoiceTurnConflict);
  first=start(f,a);assert.throws(()=>start(f,a),VoiceTurnConflict);
 }finally{first?.close();f.cleanup();}
});

test('separate traveler scopes cannot cancel or claim each other\'s inference',()=>{
 const a=fixture(),b=fixture();let aw,bw;try{
  const ar=a.journal.accept(input('Use EUR 5500.'));aw=start(a,ar);
  const br=b.journal.accept(input('Use USD 10000.'));bw=start(b,br);
  b.journal.accept(input('Keep the London stop.',br.turnId));
  assert.equal(bw.signal.aborted,true);assert.equal(aw.signal.aborted,false);aw.assertCurrent();
 }finally{aw?.close();bw?.close();a.cleanup();b.cleanup();}
});

test('a new unlinked speech turn cannot silently replace accepted but unprocessed words',()=>{
 const f=fixture();try{
  const a=f.journal.accept(input('Our budget is EUR 5500.'));
  assert.throws(()=>f.journal.accept(input('And keep the Alfama food tour.')),VoiceTurnConflict);
  assert.equal(f.journal.pending().text,a.text);
 }finally{f.cleanup();}
});

test('consultation question persists before delivery without facts and survives answer supersession',()=>{
 const f=fixture();try{const a=f.journal.accept(input('Help us plan.')),work=start(f,a);const q={kind:'consultation',requestId:randomUUID(),turnId:a.turnId,revision:a.revision,deliveryId:randomUUID(),reply:'Do you prefer a relaxed pace?',question:true};work.recordConsultation(q);assert.deepEqual(f.make().pending().consultation,q);assert.deepEqual(f.users(),['Plan our trip with EUR 5500.']);assert.throws(()=>work.recordConsultation(q),VoiceTurnConflict);const b=f.journal.accept(input('Yes, relaxed.',a.turnId)),next=start(f,b);assert.equal(work.signal.aborted,true);assert.match(next.contextNotes().join(' '),/Do you prefer a relaxed pace/);assert.match(next.contextNotes().join(' '),/Yes, relaxed/);assert.equal(b.text,'Help us plan. Yes, relaxed.');}finally{f.cleanup();}
});

test('a bare yes after journal reconstruction retains the exact pending question without becoming an invented fact',()=>{
 const f=fixture();try{const a=f.journal.accept(input('Help us plan.')),first=start(f,a);const q={kind:'consultation',requestId:randomUUID(),turnId:a.turnId,revision:a.revision,deliveryId:randomUUID(),reply:'Would you prefer a relaxed pace?',question:true};first.recordConsultation(q);first.close();const restored=f.make();assert.equal(restored.pending().consultation.reply,q.reply);const b=restored.accept(input('Yes.',a.turnId)),next=restored.begin(b,[...b.base.userTexts,b.text],signal());const notes=next.contextNotes().join(' ');assert.match(notes,/Would you prefer a relaxed pace/);assert.match(notes,/"answer":"Yes\."/);assert.deepEqual(f.users(),['Plan our trip with EUR 5500.'],'question and yes remain raw pending dialogue until normal AI fact commit');}finally{f.cleanup();}
});


test('an interrupted early statement remains assistant context, never a question or saved traveler fact',()=>{
 const f=fixture();try{
  const a=f.journal.accept(input('I love sketching buildings.')),work=start(f,a);
  work.recordConsultation({kind:'consultation',requestId:randomUUID(),turnId:a.turnId,revision:a.revision,deliveryId:randomUUID(),reply:'Sketching buildings sounds like a lovely way to explore.',question:false});
  assert.match(work.contextNotes().join(' '),/pending assistant statement/);
  const b=f.journal.accept(input('And small galleries.',a.turnId)),next=start(f,b);
  const notes=next.contextNotes().join(' ');assert.match(notes,/"statement":"Sketching buildings/);assert.doesNotMatch(notes,/"question":"Sketching/);
  assert.deepEqual(f.users(),['Plan our trip with EUR 5500.']);assert.equal(b.text,'I love sketching buildings. And small galleries.');
 }finally{f.cleanup()}
});


test('required clarification context uses the next answer without claiming the question was never spoken',()=>{
 const f=fixture();try{const a=f.journal.accept(input('I enjoy sketching.')),work=start(f,a);work.deferClarification('Which dates should I use?');f.commit('done',[...a.base.userTexts,a.text]);work.applied('done');work.deferClarification('Which dates should I use?');work.close();
  const b=f.journal.accept(input('September 4 to 11, 2027.',a.turnId)),next=start(f,b);const notes=next.contextNotes().join(' ');
  assert.match(notes,/may already have been displayed or spoken/);assert.match(notes,/never re-ask an answered question/);assert.doesNotMatch(notes,/not yet asked/);assert.match(b.text,/September 4/);
 }finally{f.cleanup()}
});

test('preview context is read-only and matches accepted initial and applied-parent context',()=>{
 const f=fixture();try{
  const before=f.read(),history=f.users();f.failWrites(true);const empty=f.journal.previewContextNotes('Gardens please.');assert.deepEqual(f.read(),before);assert.deepEqual(f.users(),history);f.failWrites(false);
  const a=f.journal.accept(input('Gardens please.')),work=start(f,a);assert.deepEqual(work.contextNotes(),empty);
  work.recordConsultation({kind:'consultation',requestId:randomUUID(),turnId:a.turnId,revision:a.revision,deliveryId:randomUUID(),reply:'Do you enjoy quiet walks?',question:true});
  f.commit('preview-parent',[...a.base.userTexts,a.text]);work.applied('preview-parent');work.deferClarification('What dates suit you?');work.close();
  const saved=f.read();f.failWrites(true);const notes=f.journal.previewContextNotes('Yes, in May.',a.turnId);assert.deepEqual(f.read(),saved);f.failWrites(false);
  const b=f.journal.accept(input('Yes, in May.',a.turnId)),next=start(f,b);assert.deepEqual(next.contextNotes(),notes);assert.match(notes.join(' '),/quiet walks/);assert.match(notes.join(' '),/What dates/);
 }finally{f.cleanup()}
});
test('preview refuses pending, stale or nonlatest parents without mutating the journal',()=>{
 const f=fixture();try{
  const a=f.journal.accept(input('A thought'));const before=f.read();assert.throws(()=>f.journal.previewContextNotes('and another',a.turnId),VoiceTurnConflict);assert.throws(()=>f.journal.previewContextNotes('new'),VoiceTurnConflict);assert.deepEqual(f.read(),before);
  f.setGeneration('changed');assert.throws(()=>f.journal.previewContextNotes('new',a.turnId),VoiceTurnConflict);assert.deepEqual(f.read(),before);
 }finally{f.cleanup()}
});

test('preview rejects changed committed history and nonlatest applied parent read-only',()=>{
 const f=fixture();try{
  const a=f.journal.accept(input('Gardens')),w=start(f,a);f.commit('applied-a',[...a.base.userTexts,a.text]);w.applied('applied-a');w.close();
  f.commit('other-history',['Entirely different trip']);const before=f.read();assert.throws(()=>f.journal.previewContextNotes('Yes',a.turnId),VoiceTurnConflict);assert.deepEqual(f.read(),before);
  f.commit('applied-a',[...a.base.userTexts,a.text]);const b=f.journal.accept(input('Art galleries',a.turnId)),v=start(f,b);f.commit('applied-b',[...b.base.userTexts,b.text]);v.applied('applied-b');v.close();const saved=f.read();assert.throws(()=>f.journal.previewContextNotes('Yes',a.turnId),VoiceTurnConflict);assert.deepEqual(f.read(),saved);
 }finally{f.cleanup()}
});
test('preview rejects eighty or more accepted history turns without writing',()=>{
 for(const count of [80,81]){const f=fixture(Array.from({length:count},(_,i)=>'Turn '+i));try{const before=f.read();f.failWrites(true);assert.throws(()=>f.journal.previewContextNotes('Gardens'),VoiceTurnConflict);assert.deepEqual(f.read(),before);f.failWrites(false)}finally{f.cleanup()}}
});
