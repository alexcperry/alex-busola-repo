import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('worker distinguishes explicit last-word UtteranceEnd from soft endpoints without loading media SDKs',()=>{
 const file=fileURLToPath(new URL('../workers/noise-input/agent.py',import.meta.url));
 const script=`import ast,types,sys\np=ast.parse(open(sys.argv[1]).read());fn=next(x for x in p.body if isinstance(x,ast.FunctionDef) and x.name=='true_utterance_boundary');ns={};exec(compile(ast.Module(body=[fn],type_ignores=[]),'fixture','exec'),ns);f=ns['true_utterance_boundary'];a=lambda text='',end_time=0:types.SimpleNamespace(text=text,end_time=end_time);e=lambda alts:types.SimpleNamespace(alternatives=alts)\nassert f(e([a('',3.5)]))\nfor alts in [[],[a('Cut our budget by',3.5)],[a('',0)],[a('',-1)],[a('',float('inf'))],[a('',float('nan'))],[a('',True)],[a('',3),a('',4)],None]:assert not f(e(alts)),repr(alts)\nprint('pass: explicit boundary only; unknown/nonempty endpoints stay soft')`;
 const result=spawnSync('python3',['-c',script,file],{encoding:'utf8',timeout:5000});assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/pass:/);
});
import {parseConfig,SANDBOX_GATEWAY,SANDBOX_ROUTE} from './sandbox-config.mjs';
test('sandbox config accepts only the two explicit Busola input worker names',()=>{
 const base=`DEMO_ENV=sandbox\nSANDBOX_PORT=3238\nLOCAL_LLM_URL=${SANDBOX_GATEWAY}\nLOCAL_LLM_MODEL=${SANDBOX_ROUTE}\n`;
 for(const name of ['busola-noise-input-v1','busola-noise-input-v025-staging'])assert.equal(parseConfig(base+'SANDBOX_NOISE_AGENT='+name).SANDBOX_NOISE_AGENT,name);
 assert.throws(()=>parseConfig(base+'SANDBOX_NOISE_AGENT=another-worker'),/Invalid noise input agent/);
 assert.equal(parseConfig(base).SANDBOX_NOISE_AGENT,undefined);
});
test('isolated staging worker binds an ephemeral health port and leaves production port unchanged',()=>{
 const file=fileURLToPath(new URL('../workers/noise-input/agent.py',import.meta.url));
 const script=`import ast,sys\np=ast.parse(open(sys.argv[1]).read());node=next(x for x in p.body if isinstance(x,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='server' for t in x.targets));ports=[]\nfor name in ['busola-noise-input-v1','busola-noise-input-v025-staging']:\n ns={'AGENT_NAME':name,'AgentServer':lambda **kw:kw};exec(compile(ast.Module(body=[node],type_ignores=[]),'fixture','exec'),ns);ports.append(ns['server']['port'])\nassert ports==[8081,0],ports`;
 const r=spawnSync('python3',['-c',script,file],{encoding:'utf8',timeout:5000});assert.equal(r.status,0,r.stderr);
});
