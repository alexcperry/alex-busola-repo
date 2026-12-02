'use client';
import {useEffect,useRef,useState} from 'react';
/** Small local-texture globe; no map SDK, tracking, API key or model selection. */
export default function DestinationGlobe({lat,lon,paused}:{lat?:number;lon?:number;paused:boolean}){
 const ref=useRef<HTMLCanvasElement>(null),target=useRef({lat:lat??15,lon:lon??0,focused:lon!=null}),[fallback,setFallback]=useState(false);
 useEffect(()=>{target.current={lat:lat??15,lon:lon??0,focused:lon!=null};},[lat,lon]);
 useEffect(()=>{
  const canvas=ref.current;if(!canvas)return;const gl=canvas.getContext('webgl',{alpha:true,antialias:false,powerPreference:'low-power'});if(!gl){setFallback(true);return;}
  let frame=0,disposed=false;const shaders:WebGLShader[]=[];
  const compile=(type:number,source:string)=>{const s=gl.createShader(type)!;gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error('globe_shader');shaders.push(s);return s;};
  let program:WebGLProgram|null=null,buffer:WebGLBuffer|null=null,texture:WebGLTexture|null=null;
  try{
   program=gl.createProgram()!;gl.attachShader(program,compile(gl.VERTEX_SHADER,'attribute vec2 p; varying vec2 uv; void main(){uv=p;gl_Position=vec4(p,0.,1.);}'));
   gl.attachShader(program,compile(gl.FRAGMENT_SHADER,`precision mediump float;varying vec2 uv;uniform sampler2D earth;uniform vec2 center;uniform float viewZoom;void main(){vec2 p=uv*viewZoom;float r=dot(p,p);if(r>1.){float halo=exp(-35.*(sqrt(r)-1.));gl_FragColor=vec4(vec3(.16,.45,.8)*halo*.14,halo*.14);return;}vec3 n=vec3(p,sqrt(1.-r));float ca=cos(center.x),sa=sin(center.x);vec3 a=vec3(n.x,n.y*ca+n.z*sa,-n.y*sa+n.z*ca);float cl=cos(center.y),sl=sin(center.y);vec3 w=vec3(a.x*cl+a.z*sl,a.y,-a.x*sl+a.z*cl);vec2 t=vec2(atan(w.x,w.z)/6.2831853+.5,asin(clamp(w.y,-1.,1.))/3.14159265+.5);vec3 color=texture2D(earth,t).rgb;float light=.42+.58*max(0.,dot(n,normalize(vec3(-.4,.3,1.))));float rim=pow(1.-n.z,3.);gl_FragColor=vec4(color*light+vec3(.1,.28,.5)*rim,1.);}`));
   gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('globe_link');gl.useProgram(program);
   buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);const pos=gl.getAttribLocation(program,'p');gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
   texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
   const image=new Image();image.src='/travel/earth.jpg';image.onerror=()=>{if(!disposed)setFallback(true);};image.onload=()=>{
    if(disposed)return;gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,image);
    let longitude=0,latitude=15,zoom=1.06,last=0;const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const draw=(now:number)=>{if(disposed)return;if(now-last>=32){const dt=Math.min((now-last)/1000,.1);last=now;const t=target.current;const d=((t.lon-longitude+540)%360)-180;if(t.focused&&!paused){longitude+=d*(reduced.matches?1:.06);latitude+=(t.lat-latitude)*(reduced.matches?1:.06);}else if(!paused&&!reduced.matches&&!document.hidden)longitude+=dt*2;const size=Math.min(720,Math.round(canvas.clientWidth*Math.min(devicePixelRatio||1,1.5)));if(size>0&&canvas.width!==size){canvas.width=size;canvas.height=size;}if(!paused)zoom+=((t.focused ? 0.68 : 1.06)-zoom)*(reduced.matches?1:.04);gl.viewport(0,0,canvas.width,canvas.height);gl.uniform1f(gl.getUniformLocation(program!,'viewZoom'),zoom);gl.uniform2f(gl.getUniformLocation(program!,'center'),latitude*Math.PI/180,longitude*Math.PI/180);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);}frame=requestAnimationFrame(draw);};frame=requestAnimationFrame(draw);
   };
  }catch{setFallback(true);}
  return()=>{disposed=true;cancelAnimationFrame(frame);if(texture)gl.deleteTexture(texture);if(buffer)gl.deleteBuffer(buffer);if(program)gl.deleteProgram(program);shaders.forEach(s=>gl.deleteShader(s));};
 },[paused]);
 return fallback?<img className="bu-earth-fallback" src="/travel/earth.jpg" alt="Satellite map of the Earth"/>:<canvas className="bu-earth-canvas" ref={ref} role="img" aria-label={lat!=null?`Earth focused at latitude ${lat.toFixed(1)}, longitude ${lon?.toFixed(1)}`:'Earth, slowly rotating'}/>;
}
