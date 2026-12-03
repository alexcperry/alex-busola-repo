import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const exports={};vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/lib/public-source-work-limit.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,module:{exports},Error,Number});
const {createPublicSourceWorkLimit}=exports;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
test('paid web admission is FIFO and an aborted queued request is never called or charged',async()=>{
 const run=createPublicSourceWorkLimit(2),gates=Array.from({length:6},deferred),controllers=Array.from({length:6},()=>new AbortController()),started=[];let active=0,max=0;
 const tasks=controllers.map((c,index)=>run(c.signal,async()=>{started.push(index);active++;max=Math.max(max,active);await gates[index].promise;active--;return index;}));
 const cancelled=assert.rejects(tasks[2]);controllers[2].abort();await cancelled;
 assert.deepEqual(started,[0,1]);gates[0].resolve();await tasks[0];await Promise.resolve();assert.deepEqual(started,[0,1,3]);
 gates[1].resolve();await tasks[1];await Promise.resolve();assert.deepEqual(started,[0,1,3,4]);
 gates[3].resolve();await tasks[3];await Promise.resolve();assert.deepEqual(started,[0,1,3,4,5]);
 gates[4].resolve();gates[5].resolve();await Promise.all([tasks[4],tasks[5]]);assert.equal(max,2);
 const next=await run(new AbortController().signal,async()=>42);assert.equal(next,42,'cancelled waiter does not leak or steal a later permit');
});
test('a cancelled in-flight request releases its own permit after cleanup without over-admitting',async()=>{
 const run=createPublicSourceWorkLimit(1),controller=new AbortController(),gate=deferred();let second=false;
 const first=run(controller.signal,async()=>{await gate.promise;controller.signal.throwIfAborted();});const failed=assert.rejects(first);controller.abort();
 const next=run(new AbortController().signal,async()=>{second=true;return 7;});await Promise.resolve();assert.equal(second,false);gate.resolve();await failed;assert.equal(await next,7);
});
