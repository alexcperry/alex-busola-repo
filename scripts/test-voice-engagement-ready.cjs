const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const {JSDOM}=require('jsdom');const dom=new JSDOM('<!doctype html><body></body>',{url:'https://busola.invalid'});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
const React=require('react'),{act}=React,{createRoot}=require('react-dom/client'),ts=require('typescript');
let voiceState;
const noop=()=>{};
const file=path.resolve(__dirname,'../src/components/VoiceAvatarPanel.tsx'),mod=new Module(file),native=Module.createRequire(file);mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));
mod.require=name=>name==='@/hooks/useSandboxVoice'?{useSandboxVoice:()=>voiceState}:native(name);
mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,file);
const Panel=mod.exports.default;
const base={active:false,phase:'off',interim:'',muted:false,micLevel:0,device:'',error:'',framesReady:false,soundBlocked:false,avatarRef:React.createRef(),announce:noop,start:noop,stop:noop,toggleMute:noop,cutOff:noop,enableSound:noop};
test('voice readiness is offered only off or listening with no pending speech text and cleared interim propagates',async()=>{
 voiceState={...base};const ready=[],interims=[],element=document.createElement('div');document.body.appendChild(element);const root=createRoot(element);
 const props={onVoiceTurn:async()=>'',greeting:'Fixture',onEngagementReadyChange:v=>ready.push(v),onInterim:v=>interims.push(v)};
 async function render(next){voiceState={...voiceState,...next};await act(async()=>root.render(React.createElement(Panel,props)));}
 try{
  await render({});assert.equal(ready.at(-1),true);assert.equal(interims.at(-1),'');
  await render({active:true,phase:'connecting'});assert.equal(ready.at(-1),false);
  await render({phase:'listening'});assert.equal(ready.at(-1),true);
  await render({interim:'Please wait'});assert.equal(ready.at(-1),false);assert.equal(interims.at(-1),'Please wait');
  await render({phase:'thinking',interim:''});assert.equal(ready.at(-1),false);assert.equal(interims.at(-1),'');
  await render({phase:'speaking'});assert.equal(ready.at(-1),false);
  await render({phase:'listening'});assert.equal(ready.at(-1),true);
  await render({active:false,phase:'off'});assert.equal(ready.at(-1),true);
 }finally{await act(async()=>root.unmount());element.remove()}
});
