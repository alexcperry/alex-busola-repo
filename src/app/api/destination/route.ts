/** Visual context only: never supplies itinerary prices or availability. */
import {NextResponse} from 'next/server';
import {sandboxEnabled,allowedOrigin} from '@/lib/sandbox-guard.mjs';
export const dynamic='force-dynamic';
const cache=new Map<string,{at:number;value:unknown}>();
const safeImage=(s:unknown)=>{try{const u=new URL(String(s));if(u.protocol==='https:'&&['upload.wikimedia.org','thumb.wikimedia.org'].includes(u.hostname)){u.search='';return u.href;}}catch{}return null;};
export async function GET(request:Request){
 if(!sandboxEnabled(process.env))return NextResponse.json({}, {status:404});
 if(!allowedOrigin(request.headers.get('origin'),process.env))return NextResponse.json({}, {status:403});
 const place=new URL(request.url).searchParams.get('place')?.trim();
 if(!place||place.length>100||/[\x00-\x1f]/.test(place))return NextResponse.json({error:'A place name is required.'},{status:400});
 const prior=cache.get(place.toLowerCase());if(prior&&Date.now()-prior.at<3600000)return NextResponse.json(prior.value);
 try{
  const r=await fetch('https://en.wikipedia.org/api/rest_v1/page/summary/'+encodeURIComponent(place.replace(/ /g,'_')),{headers:{'User-Agent':'BusolaTravelDemo/0.2 (simplesmartai.io)'},signal:AbortSignal.any([request.signal,AbortSignal.timeout(6500)]),redirect:'error',cache:'no-store'});
  if(!r.ok)throw Error();const j=await r.json(),c=j.coordinates;
  if(j.type==='disambiguation'||!c||!Number.isFinite(c.lat)||!Number.isFinite(c.lon)||Math.abs(c.lat)>90||Math.abs(c.lon)>180)throw Error();
  const source='https://en.wikipedia.org/wiki/'+encodeURIComponent(String(j.title).replace(/ /g,'_'));
  // Link the original Commons file for author/license information; no generated destination imagery.
  const image=safeImage(j.thumbnail?.source),original=safeImage(j.originalimage?.source);
  let imageSource:string|null=null;if(original){const parts=new URL(original).pathname.split('/');const thumb=parts.indexOf('thumb');const file=thumb>=0?parts[thumb+3]:parts[parts.length-1];if(file)imageSource='https://commons.wikimedia.org/wiki/File:'+file;}
  let credit:string|null=null,license:string|null=null,licenseUrl:string|null=null;
  if(imageSource){try{const title=decodeURIComponent(new URL(imageSource).pathname.replace('/wiki/',''));const metaUrl=new URL('https://commons.wikimedia.org/w/api.php');metaUrl.search=new URLSearchParams({action:'query',format:'json',prop:'imageinfo',iiprop:'extmetadata',titles:title}).toString();const mr=await fetch(metaUrl,{signal:AbortSignal.any([request.signal,AbortSignal.timeout(2500)]),redirect:'error',cache:'no-store'});if(mr.ok){const mj=await mr.json();const page=Object.values(mj.query?.pages||{})[0] as any;const m=page?.imageinfo?.[0]?.extmetadata;const clean=(v:unknown)=>typeof v==='string'?v.replace(/<[^>]*>/g,'').replace(/&amp;/g,'&').slice(0,200):null;credit=clean(m?.Artist?.value);license=clean(m?.LicenseShortName?.value);if(typeof m?.LicenseUrl?.value==='string'&&m.LicenseUrl.value.startsWith('https://'))licenseUrl=m.LicenseUrl.value;}}catch{}}
  const value={title:String(j.title).slice(0,180),lat:c.lat,lon:c.lon,description:typeof j.description==='string'?j.description.slice(0,220):null,image:credit&&license?image?.replace(/\/\d+px-([^/]+)$/,'/1280px-$1')??null:null,imageSource,credit,license,licenseUrl,source};
  if(cache.size>=100)cache.delete(cache.keys().next().value!);cache.set(place.toLowerCase(),{at:Date.now(),value});
  return NextResponse.json(value);
 }catch{return NextResponse.json({unavailable:true},{headers:{'Cache-Control':'no-store'}});}
}
