// SPDX-License-Identifier: GPL-3.0-only
import {computeNormals} from "./formats.js";

function shader(gl,type,source) {
  const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(gl,vs,fs) {
  const p=gl.createProgram(),a=shader(gl,gl.VERTEX_SHADER,vs),b=shader(gl,gl.FRAGMENT_SHADER,fs);
  gl.attachShader(p,a);gl.attachShader(p,b);gl.linkProgram(p);gl.deleteShader(a);gl.deleteShader(b);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
  return p;
}
const VERT = [
  "#version 300 es","in vec3 aPosition; in vec3 aNormal; in vec2 aUV; in vec4 aJoints; in vec4 aWeights;",
  "uniform mat4 uVP; uniform vec3 uCenter; uniform float uScale; uniform highp sampler2D uBones; uniform bool uSkinned;",
  "out vec3 vNormal; out vec2 vUV;",
  "mat4 bone(float slot){int i=int(slot+0.5);return mat4(texelFetch(uBones,ivec2(0,i),0),texelFetch(uBones,ivec2(1,i),0),texelFetch(uBones,ivec2(2,i),0),texelFetch(uBones,ivec2(3,i),0));}",
  "void main(){vec4 position=vec4(aPosition,1.0);vec3 normal=aNormal;",
  "if(uSkinned){mat4 skin=aWeights.x*bone(aJoints.x/3.0)+aWeights.y*bone(aJoints.y/3.0)+aWeights.z*bone(aJoints.z/3.0)+aWeights.w*bone(aJoints.w/3.0);position=skin*position;normal=mat3(skin)*normal;}",
  "vNormal=normal;vUV=aUV;gl_Position=uVP*vec4((position.xyz-uCenter)*uScale,1.0);}"
].join("\n");
const FRAG = [
  "#version 300 es","precision highp float;",
  "in vec3 vNormal; in vec2 vUV; uniform vec4 uColor; uniform bool uFlat; uniform bool uTextured;",
  "uniform sampler2D uMap; out vec4 color;",
  "void main(){ if(uFlat){color=uColor;return;}",
  "vec4 base=uTextured?texture(uMap,vUV)*uColor:uColor;",
  "if(uTextured && base.a<0.1)discard;",
  "vec3 n=normalize(vNormal); if(!gl_FrontFacing)n=-n;",
  // Shade in linear space: the albedo is sRGB, the result is tonemapped back.
  "vec3 albedo=pow(base.rgb,vec3(2.2));",
  "vec3 keyDir=normalize(vec3(0.45,0.82,0.55)), fillDir=normalize(vec3(-0.65,0.3,-0.55)), viewDir=vec3(0.0,0.0,1.0);",
  "float key=max(dot(n,keyDir),0.0);",
  "float fill=max(dot(n,fillDir),0.0);",
  "float rim=pow(1.0-max(dot(n,viewDir),0.0),3.0);",
  "vec3 ambient=mix(vec3(0.03,0.035,0.045),vec3(0.12,0.13,0.16),0.5+0.5*n.y);",
  "vec3 light=ambient+vec3(1.0,0.97,0.92)*key*1.25+vec3(0.55,0.66,0.85)*fill*0.38+vec3(0.55,0.65,0.8)*rim*0.25;",
  "vec3 spec=vec3(1.0)*pow(max(dot(n,normalize(keyDir+viewDir)),0.0),48.0)*0.25;",
  "vec3 mapped=(albedo*light+spec)*1.15; mapped=mapped/(mapped+vec3(1.0)); mapped=pow(mapped,vec3(1.0/2.2));",
  "color=vec4(mapped,base.a);}"
].join("\n");
const sub=(a,b)=>a.map((x,i)=>x-b[i]);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>{const l=Math.hypot(...a)||1;return a.map(x=>x/l);};
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const IDENTITY=new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
function quatMatrix([x,y,z,w]) {
  const xx=x*x,yy=y*y,zz=z*z,xy=x*y,xz=x*z,yz=y*z,xw=x*w,yw=y*w,zw=z*w;
  return new Float32Array([
    1-2*(yy+zz), 2*(xy+zw), 2*(xz-yw), 0,
    2*(xy-zw), 1-2*(xx+zz), 2*(yz+xw), 0,
    2*(xz+yw), 2*(yz-xw), 1-2*(xx+yy), 0,
    0,0,0,1
  ]);
}
// Local transform T * R * S for a G1MS joint.
function trs(translation, rotation, scale) {
  const m=quatMatrix(rotation);
  for(let i=0;i<3;i++) {m[i]*=scale[0];m[4+i]*=scale[1];m[8+i]*=scale[2];}
  m[12]=translation[0];m[13]=translation[1];m[14]=translation[2];
  return m;
}
// Affine 4x4 inverse (rotation/scale/translation only), column-major.
function invertAffine(m) {
  const a=m[0],b=m[1],c=m[2],d=m[4],e=m[5],f=m[6],g=m[8],h=m[9],i=m[10];
  const A=e*i-f*h, B=f*g-d*i, C=d*h-e*g;
  const det=a*A+b*B+c*C;
  if(!det || !Number.isFinite(det)) return IDENTITY.slice();
  const s=1/det;
  const r00=A*s, r01=(c*h-b*i)*s, r02=(b*f-c*e)*s;
  const r10=B*s, r11=(a*i-c*g)*s, r12=(c*d-a*f)*s;
  const r20=C*s, r21=(b*g-a*h)*s, r22=(a*e-b*d)*s;
  const tx=m[12],ty=m[13],tz=m[14];
  return new Float32Array([
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    -(r00*tx + r10*ty + r20*tz), -(r01*tx + r11*ty + r21*tz), -(r02*tx + r12*ty + r22*tz), 1
  ]);
}
// A pose value is either a rotation quaternion (legacy) or a partial
// {rotation, translation, scale} override; missing parts keep the bind pose.
function poseOverride(value) {
  if (!value) return null;
  return Array.isArray(value) || ArrayBuffer.isView(value) ? {rotation: value} : value;
}
// Parent-first world transforms. Joints are not guaranteed to be stored in
// topological order, and a parent cycle must not hang the viewer.
export function computeWorlds(joints, pose = new Map()) {
  const worlds = new Array(joints.length), active = new Set();
  const visit = index => {
    if (!Number.isInteger(index) || index < 0 || index >= joints.length) return IDENTITY;
    if (worlds[index]) return worlds[index];
    if (active.has(index)) return IDENTITY;
    active.add(index);
    const joint = joints[index], override = poseOverride(pose.get(index));
    const local = trs(override?.translation ?? joint.translation, override?.rotation ?? joint.rotation,
      override?.scale ?? joint.scale);
    const parent = visit(joint.parent);
    active.delete(index);
    return worlds[index] = multiply(parent, local);
  };
  for (let i = 0; i < joints.length; i++) visit(i);
  return worlds;
}
function multiply(a,b) {
  const c=new Float32Array(16);
  for(let j=0;j<4;j++)for(let i=0;i<4;i++)for(let k=0;k<4;k++)c[j*4+i]+=a[k*4+i]*b[j*4+k];
  return c;
}
function perspective(aspect) {
  const f=1/Math.tan(Math.PI/8),n=.02,far=100;
  return new Float32Array([f/aspect,0,0,0, 0,f,0,0, 0,0,(far+n)/(n-far),-1, 0,0,2*far*n/(n-far),0]);
}
function lookAt(eye,target) {
  const z=norm(sub(eye,target)),x=norm(cross([0,1,0],z)),y=cross(z,x);
  return new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1]);
}
function bounds(meshes) {
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const m of meshes)for(let i=0;i<m.positions.length;i++) {
    const a=i%3,x=m.positions[i];lo[a]=Math.min(lo[a],x);hi[a]=Math.max(hi[a],x);
  }
  if(!Number.isFinite(lo[0]))return {center:[0,0,0],scale:1};
  return {center:lo.map((x,i)=>(x+hi[i])/2),scale:2/(Math.max(...hi.map((x,i)=>x-lo[i]))||1)};
}
export class ModelViewport {
  constructor(canvas) {
    this.canvas=canvas;this.gl=canvas.getContext("webgl2",{alpha:true,antialias:true});
    if(!this.gl)throw new Error("WebGL 2 is unavailable in this browser.");
    const gl=this.gl;this.prog=program(gl,VERT,FRAG);this.meshes=[];this.grid=true;this.wire=false;
    this.selected=-1;this.texture=null;this.box={center:[0,0,0],scale:1};this.frame=0;
    this.loc={};for(const key of ["uVP","uCenter","uScale","uColor","uFlat","uTextured","uMap","uBones","uSkinned"])
      this.loc[key]=gl.getUniformLocation(this.prog,key);
    this.attrs=["aPosition","aNormal","aUV"].map(x=>gl.getAttribLocation(this.prog,x));
    this.skinAttrs=["aJoints","aWeights"].map(x=>gl.getAttribLocation(this.prog,x));
    this.boneTexture=null;this.skeleton=null;this.palettes=null;this.pose=new Map();this.jointLookup=new Map();
    this.bindWorlds=null;this.invBind=null;this.skinWorlds=null;
    this.gridMesh=this.makeGrid();this.reset();this.bind();
    new ResizeObserver(()=>this.request()).observe(canvas);
  }
  buffer(target,data) {
    const gl=this.gl,b=gl.createBuffer();gl.bindBuffer(target,b);gl.bufferData(target,data,gl.STATIC_DRAW);
    if(!b||gl.getError()!==gl.NO_ERROR){gl.deleteBuffer(b);throw new Error("The GPU could not allocate this model buffer.");}
    return b;
  }
  upload(m) {
    const gl=this.gl, vao=gl.createVertexArray();gl.bindVertexArray(vao);
    const bufs=[this.buffer(gl.ARRAY_BUFFER,m.positions),this.buffer(gl.ARRAY_BUFFER,m.normals),
      this.buffer(gl.ARRAY_BUFFER,m.uvs||new Float32Array(m.positions.length/3*2))];
    for(let i=0;i<3;i++){gl.bindBuffer(gl.ARRAY_BUFFER,bufs[i]);gl.enableVertexAttribArray(this.attrs[i]);gl.vertexAttribPointer(this.attrs[i],i===2?2:3,gl.FLOAT,false,0,0);}
    const ib=this.buffer(gl.ELEMENT_ARRAY_BUFFER,m.indices);
    let skinned=false;
    if(m.skin?.joints && m.skin?.weights) {
      const jointBuffer=this.buffer(gl.ARRAY_BUFFER,m.skin.joints);bufs.push(jointBuffer);
      gl.bindBuffer(gl.ARRAY_BUFFER,jointBuffer);gl.enableVertexAttribArray(this.skinAttrs[0]);gl.vertexAttribPointer(this.skinAttrs[0],4,gl.UNSIGNED_BYTE,false,0,0);
      const weightBuffer=this.buffer(gl.ARRAY_BUFFER,m.skin.weights);bufs.push(weightBuffer);
      gl.bindBuffer(gl.ARRAY_BUFFER,weightBuffer);gl.enableVertexAttribArray(this.skinAttrs[1]);gl.vertexAttribPointer(this.skinAttrs[1],4,gl.FLOAT,false,0,0);
      skinned=true;
    }
    gl.bindVertexArray(null);
    return {vao,bufs,ib,lb:null,indices:m.indices,count:m.indices.length,color:m.color||[.72,.78,.82,1],index:m.index,hasUV:m.hasUV,skinned,material:m.material,paletteIndex:m.paletteIndex};
  }
  wireBuffer(m) {
    if(m.lb)return;
    const gl=this.gl,lines=new Uint32Array(m.indices.length*2);
    for(let i=0,j=0;i<m.indices.length;i+=3){const a=m.indices[i],b=m.indices[i+1],c=m.indices[i+2];lines.set([a,b,b,c,c,a],j);j+=6;}
    m.lb=this.buffer(gl.ELEMENT_ARRAY_BUFFER,lines);m.lineCount=lines.length;
  }
  makeGrid() {
    const p=[],n=[],uv=[];
    for(let i=-10;i<=10;i++) {
      const x=i*.2;p.push(-2,-1.08,x,2,-1.08,x,x,-1.08,-2,x,-1.08,2);
      n.push(0,1,0,0,1,0,0,1,0,0,1,0);uv.push(0,0,0,0,0,0,0,0);
    }
    const gl=this.gl,vao=gl.createVertexArray();gl.bindVertexArray(vao);
    const bufs=[this.buffer(gl.ARRAY_BUFFER,new Float32Array(p)),this.buffer(gl.ARRAY_BUFFER,new Float32Array(n)),this.buffer(gl.ARRAY_BUFFER,new Float32Array(uv))];
    for(let i=0;i<3;i++){gl.bindBuffer(gl.ARRAY_BUFFER,bufs[i]);gl.enableVertexAttribArray(this.attrs[i]);gl.vertexAttribPointer(this.attrs[i],i===2?2:3,gl.FLOAT,false,0,0);}
    gl.bindVertexArray(null);return {vao,bufs,count:p.length/3};
  }
  clearMeshes() {
    const gl=this.gl;for(const m of this.meshes){gl.deleteVertexArray(m.vao);for(const b of m.bufs)gl.deleteBuffer(b);gl.deleteBuffer(m.ib);gl.deleteBuffer(m.lb);}
    this.meshes=[];
  }
  setModel(meshes) {
    this.clearMeshes();
    try{for(const m of meshes)this.meshes.push(this.upload(m));}
    catch(e){this.clearMeshes();throw e;}
    this.modelMeshes=meshes;this.fullBox=bounds(meshes);this.box=this.fullBox;
    this.meshBounds=new Map();this.selected=-1;this.reset();
  }
  // Bind-pose skeleton from G1MS plus the joint palettes. Pose overrides are
  // local rotations keyed by local joint index; the inverse bind matrices come
  // from the bind pose, so an unposed skeleton produces identity skin matrices.
  setSkeleton(skeleton,palettes) {
    this.skeleton=skeleton??null;this.palettes=palettes??null;this.pose=new Map();
    this.jointLookup=new Map();
    if(this.skeleton)for(let i=0;i<Math.min(this.skeleton.mapping.length,this.skeleton.joints.length);i++) {
      const id=this.skeleton.mapping[i];
      if(id!==0xffff && !this.jointLookup.has(id))this.jointLookup.set(id,i);
    }
    this.bindWorlds=this.skeleton?computeWorlds(this.skeleton.joints):null;
    this.invBind=this.bindWorlds?this.bindWorlds.map(invertAffine):null;
    this.skinWorlds=this.bindWorlds;this.request();
  }
  poseJoint(index,rotation) {
    if(!this.skeleton)return false;
    if(rotation)this.pose.set(index,rotation);else this.pose.delete(index);
    this.skinWorlds=computeWorlds(this.skeleton.joints,this.pose);
    this.request();return true;
  }
  // The submesh selects a palette by index. Palette joints use G1MS global
  // IDs, while world transforms are indexed by local joint position.
  paletteEntries(mesh) {
    return this.palettes?.[mesh.paletteIndex]??[];
  }
  // One mat4 per palette slot: animated world * inverse bind.
  skinMatrixFor(mesh) {
    const worlds=this.skinWorlds??this.bindWorlds, entries=this.paletteEntries(mesh);
    const data=new Float32Array(entries.length*16);
    entries.forEach((entry,slot)=>{
      const local=this.jointLookup?.get(entry.joint);
      data.set(multiply(worlds?.[local]??IDENTITY,this.invBind?.[local]??IDENTITY),slot*16);
    });
    return data;
  }
  selectSubmesh(index) {
    if(!Number.isInteger(index)||!this.modelMeshes)return false;
    if(index===-1)this.box=this.fullBox;
    else {
      const mesh=this.modelMeshes.find(m=>m.index===index);
      if(!mesh)return false;
      if(!this.meshBounds.has(index))this.meshBounds.set(index,bounds([mesh]));
      this.box=this.meshBounds.get(index);
    }
    // Keep the orbit angle while framing the selected geometry.
    this.selected=index;this.distance=4.25;this.pan=[0,0,0];this.request();
    return true;
  }
  setTexture(image) {
    const gl=this.gl;if(this.texture){gl.deleteTexture(this.texture);this.texture=null;}
    if(image?.rgba) {
      const max=gl.getParameter(gl.MAX_TEXTURE_SIZE);
      if(image.width>max||image.height>max)throw new Error("Texture exceeds this GPU's size limit.");
      this.texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,this.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,image.width,image.height,0,gl.RGBA,gl.UNSIGNED_BYTE,image.rgba);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.REPEAT);
      if(!this.texture||gl.getError()!==gl.NO_ERROR){gl.deleteTexture(this.texture);this.texture=null;throw new Error("The GPU could not upload this texture.");}
    }this.request();
  }
  reset() {this.yaw=.65;this.pitch=.32;this.distance=4.25;this.pan=[0,0,0];this.request();}
  request() {if(!this.frame)this.frame=requestAnimationFrame(()=>{this.frame=0;this.draw();});}
  draw() {
    const gl=this.gl,c=this.canvas;if(!c.clientWidth||!c.clientHeight)return;
    const dpr=Math.min(devicePixelRatio||1,2),w=Math.round(c.clientWidth*dpr),h=Math.round(c.clientHeight*dpr);
    if(c.width!==w||c.height!==h){c.width=w;c.height=h;}
    gl.viewport(0,0,w,h);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.useProgram(this.prog);
    const cp=Math.cos(this.pitch),eye=[this.pan[0]+this.distance*Math.sin(this.yaw)*cp,
      this.pan[1]+this.distance*Math.sin(this.pitch),this.pan[2]+this.distance*Math.cos(this.yaw)*cp];
    const vp=multiply(perspective(w/h),lookAt(eye,this.pan)),l=this.loc;
    gl.uniformMatrix4fv(l.uVP,false,vp);gl.uniform1i(l.uMap,0);
    if(this.grid) {
      gl.uniform3f(l.uCenter,0,0,0);gl.uniform1f(l.uScale,1);gl.uniform1i(l.uFlat,1);gl.uniform1i(l.uTextured,0);
      gl.uniform4f(l.uColor,.29,.35,.46,1);gl.bindVertexArray(this.gridMesh.vao);gl.drawArrays(gl.LINES,0,this.gridMesh.count);
    }
    gl.uniform3fv(l.uCenter,this.box.center);gl.uniform1f(l.uScale,this.box.scale);
    for(const m of this.meshes) {
      if(this.selected>=0 && m.index!==this.selected)continue;
      gl.bindVertexArray(m.vao);gl.uniform1i(l.uFlat,this.wire?1:0);
      const textured=!this.wire&&!!this.texture&&!!m.hasUV;
      gl.uniform1i(l.uTextured,textured?1:0);
      gl.uniform4fv(l.uColor,this.wire?[.73,.63,.73,1]:textured?[1,1,1,1]:m.color);
      const skinned=!this.wire&&m.skinned&&this.skeleton;
      let applied=false;
      if(skinned) {
        const matrices=this.skinMatrixFor(m), rows=matrices.length/16;
        if(rows>0 && rows<=gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
          if(!this.boneTexture)this.boneTexture=gl.createTexture();
          gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.boneTexture);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,4,rows,0,gl.RGBA,gl.FLOAT,matrices);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
          gl.uniform1i(l.uBones,1);gl.activeTexture(gl.TEXTURE0);
          applied=true;
        }
      }
      gl.uniform1i(l.uSkinned,applied?1:0);
      if(this.wire)this.wireBuffer(m);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this.wire?m.lb:m.ib);
      gl.drawElements(this.wire?gl.LINES:gl.TRIANGLES,this.wire?m.lineCount:m.count,gl.UNSIGNED_INT,0);
    }
    gl.bindVertexArray(null);
  }
  bind() {
    const c=this.canvas,pointers=new Map();
    const panBy=(dx,dy)=>{
      const right=[Math.cos(this.yaw),0,-Math.sin(this.yaw)],scale=this.distance*.0015;
      for(let i=0;i<3;i++)this.pan[i]-=right[i]*dx*scale;
      this.pan[1]+=dy*scale;
    };
    const touchPair=()=>{
      const [a,b]=pointers.values();
      return {distance:Math.hypot(a.x-b.x,a.y-b.y),x:(a.x+b.x)/2,y:(a.y+b.y)/2};
    };
    c.addEventListener("contextmenu",e=>e.preventDefault());
    c.addEventListener("pointerdown",e=>{
      const type=e.pointerType||"mouse";
      if(pointers.size&&(type!=="touch"||pointers.size>=2||[...pointers.values()].some(p=>p.type!=="touch")))return;
      pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,type,pan:e.button===2||e.shiftKey});
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener("pointermove",e=>{
      const p=pointers.get(e.pointerId);if(!p)return;
      if(pointers.size===2&&p.type==="touch"){
        const before=touchPair();p.x=e.clientX;p.y=e.clientY;
        const after=touchPair();
        if(before.distance>0&&after.distance>0)
          this.distance=Math.max(.35,Math.min(35,this.distance*before.distance/after.distance));
        panBy(after.x-before.x,after.y-before.y);
      }else{
        const dx=e.clientX-p.x,dy=e.clientY-p.y;p.x=e.clientX;p.y=e.clientY;
        if(p.pan||e.shiftKey)panBy(dx,dy);
        else{this.yaw-=dx*.009;this.pitch=Math.max(-1.5,Math.min(1.5,this.pitch+dy*.009));}
      }
      this.request();
    });
    for(const name of ["pointerup","pointercancel","lostpointercapture"])
      c.addEventListener(name,e=>{pointers.delete(e.pointerId);});
    c.addEventListener("wheel",e=>{e.preventDefault();this.distance=Math.max(.35,Math.min(35,this.distance*Math.exp(e.deltaY*.001)));this.request();},{passive:false});
    c.addEventListener("dblclick",()=>this.reset());
    c.addEventListener("keydown",e=>{
      if(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","+","-","f","F"].includes(e.key))e.preventDefault();else return;
      if(e.key==="f"||e.key==="F")this.reset();
      else if(e.key==="+")this.distance=Math.max(.35,this.distance*.9);
      else if(e.key==="-")this.distance=Math.min(35,this.distance*1.1);
      else if(e.key==="ArrowLeft")this.yaw-=.1;
      else if(e.key==="ArrowRight")this.yaw+=.1;
      else this.pitch=Math.max(-1.5,Math.min(1.5,this.pitch+(e.key==="ArrowUp"?.1:-.1)));
      this.request();
    });
  }
}

// Decode a BC7 mip via the optional WebGL BPTC extension into ordinary RGBA.
export function decodeBC7(image) {
  const canvas=document.createElement("canvas"),gl=canvas.getContext("webgl2",{antialias:false});
  if(!gl)throw new Error("BC7 requires WebGL 2.");
  let p=null,src=null,dst=null,fb=null;
  try {
  const ext=gl.getExtension("EXT_texture_compression_bptc");
  if(!ext)throw new Error("BC7 requires the WebGL BPTC extension on this device.");
  if(image.width>gl.getParameter(gl.MAX_TEXTURE_SIZE)||image.height>gl.getParameter(gl.MAX_TEXTURE_SIZE))
    throw new Error("Texture exceeds the GPU limit.");
  p=program(gl,[
    "#version 300 es","out vec2 uv; void main(){",
    "vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));uv=p;gl_Position=vec4(p*2.0-1.0,0,1);}"].join("\n"),
    ["#version 300 es","precision highp float; in vec2 uv; uniform sampler2D tex; out vec4 color; void main(){color=texture(tex,uv);}"].join("\n"));
  src=gl.createTexture();dst=gl.createTexture();fb=gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D,dst);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,image.width,image.height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,dst,0);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error("BC7 framebuffer unavailable.");
    gl.bindTexture(gl.TEXTURE_2D,src);
    gl.compressedTexImage2D(gl.TEXTURE_2D,0,ext.COMPRESSED_RGBA_BPTC_UNORM_EXT,image.width,image.height,0,image.compressed);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    if(gl.getError()!==gl.NO_ERROR)throw new Error("GPU rejected this BC7 texture.");
    gl.viewport(0,0,image.width,image.height);gl.useProgram(p);gl.uniform1i(gl.getUniformLocation(p,"tex"),0);
    gl.drawArrays(gl.TRIANGLES,0,3);const rgba=new Uint8ClampedArray(image.width*image.height*4);
    gl.readPixels(0,0,image.width,image.height,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    if(gl.getError()!==gl.NO_ERROR)throw new Error("BC7 readback failed.");
    return {...image,rgba};
  } finally {
    gl.deleteTexture(src);gl.deleteTexture(dst);gl.deleteFramebuffer(fb);gl.deleteProgram(p);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
