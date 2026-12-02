const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),ts=require('typescript');
const code=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/app/api/destination/route.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function load(payload){let calls=0;const exports={};vm.runInNewContext(code,{exports,require:n=>n==='next/server'?{NextResponse:{json:Response.json}}:{sandboxEnabled:()=>true,allowedOrigin:()=>true},process:{env:{}},URL,URLSearchParams,AbortSignal,Date,Map,Number,fetch:async url=>{calls++;return Response.json(String(url).includes('commons.wikimedia.org/w/api.php')?{query:{pages:{'1':{imageinfo:[{extmetadata:{Artist:{value:'Fixture Author'},LicenseShortName:{value:'CC BY-SA 4.0'},LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'}}}]}}}}:payload);}});return {...exports,count:()=>calls};}
const request=place=>new Request('https://fixture.invalid/api/destination?place='+encodeURIComponent(place));
test('destination context validates coordinates and preserves verifiable image credit links',async()=>{
 const api=load({title:'Lisbon',description:'Capital of Portugal',coordinates:{lat:38.72,lon:-9.14},thumbnail:{source:'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Lisbon.jpg/320px-Lisbon.jpg'},originalimage:{source:'https://upload.wikimedia.org/wikipedia/commons/a/ab/Lisbon.jpg'}});
 const row=await(await api.GET(request('Lisbon'))).json();assert.equal(row.credit,'Fixture Author');assert.equal(row.license,'CC BY-SA 4.0');assert.ok(row.image);assert.equal(row.lat,38.72);assert.equal(row.lon,-9.14);assert.equal(row.imageSource,'https://commons.wikimedia.org/wiki/File:Lisbon.jpg');assert.equal(row.source,'https://en.wikipedia.org/wiki/Lisbon');assert.ok(!('price' in row));
 await api.GET(request('LISBON'));assert.equal(api.count(),2);
});
test('ambiguous, missing and invalid coordinates stay unavailable instead of inventing a location',async()=>{
 for(const payload of [{type:'disambiguation',coordinates:{lat:1,lon:2}},{title:'Unknown'},{coordinates:{lat:91,lon:2}},{coordinates:{lat:1,lon:181}}]){const api=load(payload),r=await api.GET(request('Unknown'));assert.deepEqual(await r.json(),{unavailable:true});}
});
test('destination context rejects non-Wikimedia images and invalid place input',async()=>{
 const api=load({title:'Lisbon',coordinates:{lat:38,lon:-9},thumbnail:{source:'https://untrusted.invalid/photo.jpg'}});
 assert.equal((await(await api.GET(request('Lisbon'))).json()).image,null);
 const before=api.count();assert.equal((await api.GET(request('x'.repeat(101)))).status,400);assert.equal(api.count(),before);
});
