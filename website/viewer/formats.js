// SPDX-License-Identifier: GPL-3.0-only
// Bounded, read-only parsers for the little-endian PC G1 formats.
import {bindTransforms} from "./skeleton.js";
const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_VERTICES = 2_000_000;
const MAX_INDICES = 6_000_000;

function viewOf(input) {
  if (input instanceof ArrayBuffer) return new DataView(input);
  if (ArrayBuffer.isView(input)) return new DataView(input.buffer, input.byteOffset, input.byteLength);
  throw new Error("Expected a binary buffer.");
}
function span(v, at, size, end = v.byteLength) {
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(size) || at < 0 ||
      size < 0 || at + size > end || end > v.byteLength) {
    throw new Error("Truncated or invalid binary range.");
  }
}
function tag(v, at) {
  span(v, at, 4);
  return String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset + at, 4));
}
function u32(v, p, end) { span(v, p, 4, end); return v.getUint32(p, true); }
function u16(v, p, end) { span(v, p, 2, end); return v.getUint16(p, true); }
function limited(n, limit, label) {
  if (n > limit) throw new Error(label + " exceeds the viewer limit.");
  return n;
}
const hex = n => "0x" + n.toString(16).padStart(2, "0");
const FORMATS = new Map([
  [0x00, ["RGBA8", 4]], [0x01, ["BGRA8", 4]],
  [0x06, ["BC1", 8]], [0x59, ["BC1", 8]],
  [0x07, ["BC2", 16]], [0x08, ["BC3", 16]], [0x5b, ["BC3", 16]],
  [0x5c, ["BC4", 8]], [0x5d, ["BC5", 16]], [0x5f, ["BC7", 16]]
]);

export function parseG1T(input) {
  const v = viewOf(input);
  span(v, 0, 28);
  if (tag(v, 0) !== "GT1G") throw new Error("Expected a little-endian PC G1T file.");
  const version = tag(v, 4);
  if (!["0600", "1600", "2600"].includes(version)) throw new Error("Unsupported G1T version " + version + ".");
  const end = u32(v, 8), table = u32(v, 12), count = limited(u32(v, 16), 4096, "Texture count");
  const platform = u32(v, 20);
  if (end > v.byteLength || end < 28 || table < 28 + count * 4) throw new Error("Invalid G1T header.");
  span(v, table, count * 4, end);
  const starts = Array.from({length: count}, (_, i) => table + u32(v, table + i * 4, end));
  for (let i = 0; i < count; i++) {
    if (starts[i] < table + count * 4 || starts[i] >= end || (i && starts[i] <= starts[i-1])) {
      throw new Error("Invalid G1T texture offsets.");
    }
  }
  const textures = starts.map((start, i) => {
    const stop = starts[i+1] ?? end;
    span(v, start, 8, stop);
    const mipSystem = v.getUint8(start), format = v.getUint8(start+1), dimensions = v.getUint8(start+2);
    let width = 2 ** (dimensions & 15), height = 2 ** (dimensions >> 4), data = start + 8;
    if (v.getUint8(start+7)) {
      const extra = u32(v, data, stop);
      if (extra < 12 || extra > 64) throw new Error("Invalid G1T extra header.");
      span(v, data, extra, stop);
      if (extra >= 16) width = u32(v, data+12, stop);
      if (extra >= 20) height = u32(v, data+16, stop);
      data += extra;
    }
    if (!width || !height || width > 16384 || height > 16384 || width * height > MAX_PIXELS) {
      throw new Error("G1T dimensions exceed the viewer limit.");
    }
    const desc = FORMATS.get(format), system = mipSystem & 15;
    const blocked = desc && desc[1] >= 8;
    const length = desc ? (blocked ? Math.ceil(width/4) * Math.ceil(height/4) * desc[1] : width * height * 4) : 0;
    const reason = system !== 0 ? "Only planar textures are supported." :
      !desc ? "Unsupported format " + hex(format) + "." :
      ![0, 1, 10, 16].includes(platform) ? "Unsupported platform " + platform + "." :
      data + length > stop ? "Texture data is truncated." : "";
    return {index:i, width, height, format, formatName:desc?.[0] ?? hex(format),
      mips:mipSystem >> 4, system, data, length, supported:!reason, reason};
  });
  return {kind:"texture", version, platform, textures, view:v};
}

function rgb565(n) {
  const r = (n >> 11) & 31, g = (n >> 5) & 63, b = n & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)];
}
function alphaPalette(a, b) {
  const p = [a,b];
  if (a > b) for (let i=1;i<=6;i++) p.push(Math.floor(((7-i)*a+i*b)/7));
  else {
    for (let i=1;i<=4;i++) p.push(Math.floor(((5-i)*a+i*b)/5));
    p.push(0,255);
  }
  return p;
}
function alphaBlock(v, at) {
  const p = alphaPalette(v.getUint8(at),v.getUint8(at+1)), out = [];
  for (let k=0;k<16;k++) {
    const bit = k*3, pos = at+2+(bit >> 3), shift = bit & 7;
    const bits = v.getUint8(pos) | (pos+1 < at+8 ? v.getUint8(pos+1) << 8 : 0);
    out.push(p[(bits >> shift) & 7]);
  }
  return out;
}
function colorBlock(v, at, forceFour) {
  const a=v.getUint16(at,true), b=v.getUint16(at+2,true), p=[rgb565(a),rgb565(b)];
  if (a>b || forceFour) {
    p.push(p[0].map((x,i)=>Math.floor((2*x+p[1][i])/3)),
           p[0].map((x,i)=>Math.floor((x+2*p[1][i])/3)));
  } else p.push(p[0].map((x,i)=>Math.floor((x+p[1][i])/2)),[0,0,0]);
  const bits=v.getUint32(at+4,true), result=[];
  for (let i=0;i<16;i++) {
    const j=(bits >>> (2*i)) & 3;
    result.push([...p[j], (!forceFour && a<=b && j===3) ? 0 : 255]);
  }
  return result;
}

// BC7 is decoded by the browser's optional GPU extension in renderer.js.
export function decodeTexture(parsed, index = 0) {
  const t=parsed.textures[index], v=parsed.view;
  if (!t) throw new Error("Texture index is out of range.");
  if (!t.supported) throw new Error(t.reason);
  const {width:w,height:h,data:at,format,length,formatName}=t;
  span(v,at,length);
  if (formatName==="BC7") {
    return {width:w,height:h,format:formatName, compressed:new Uint8Array(v.buffer,v.byteOffset+at,length)};
  }
  const rgba=new Uint8ClampedArray(w*h*4);
  if (formatName==="RGBA8" || formatName==="BGRA8") {
    for (let i=0;i<w*h;i++) {
      const p=at+i*4, q=i*4;
      rgba[q]=v.getUint8(p+(format===1?2:0)); rgba[q+1]=v.getUint8(p+1);
      rgba[q+2]=v.getUint8(p+(format===1?0:2)); rgba[q+3]=v.getUint8(p+3);
    }
  } else {
    const blockBytes=(formatName==="BC1" || formatName==="BC4")?8:16;
    const bx=Math.ceil(w/4), by=Math.ceil(h/4);
    for (let y=0;y<by;y++) for (let x=0;x<bx;x++) {
      const p=at+(y*bx+x)*blockBytes;
      let colors, alpha;
      if (formatName==="BC4" || formatName==="BC5") {
        const red=alphaBlock(v,p), green=formatName==="BC5"?alphaBlock(v,p+8):null;
        colors=red.map((r,i)=>[r,green?green[i]:r,green?0:r,255]);
      } else {
        colors=colorBlock(v,p+(formatName==="BC1"?0:8),formatName!=="BC1");
        if (formatName==="BC3") alpha=alphaBlock(v,p);
        if (formatName==="BC2") {
          alpha=Array.from({length:16},(_,i)=>((v.getUint8(p+(i>>1)) >> ((i&1)*4))&15)*17);
        }
      }
      for (let j=0;j<16;j++) {
        const px=x*4+(j&3), py=y*4+(j>>2);
        if (px>=w || py>=h) continue;
        const q=(py*w+px)*4; rgba.set(colors[j],q); if(alpha) rgba[q+3]=alpha[j];
      }
    }
  }
  return {width:w,height:h,format:formatName,rgba};
}
function half(x) {
  const sign=(x&0x8000)?-1:1, exp=(x>>10)&31, mant=x&1023;
  return exp===0 ? sign * 2**(-14) * (mant/1024) :
    exp===31 ? NaN : sign * 2**(exp-15) * (1+mant/1024);
}
function vectorLayout(type, components) {
  const t=type>255 && !(type&255)?type>>8:type;
  const shape={1:[4,2],2:[4,3],3:[4,4],10:[2,2],11:[2,4]}[t];
  if(!shape || shape[1]<components || (components===3 && ![2,3,11].includes(t)))return null;
  return {bytes:shape[0],width:shape[0]*shape[1]};
}
function readVector(v, at, layout, components) {
  return Array.from({length:components},(_,i)=>layout.bytes===4?
    v.getFloat32(at+i*4,true):half(v.getUint16(at+i*2,true)));
}
function semantic(x) { return x>255 ? x>>8 : x; }

// Optional G1M sub-resources used for skinning and material review. Each is
// parsed leniently: a malformed optional section never blocks geometry preview.
function parseG1MSkeleton(v, chunk) {
  const start=chunk.start,end=chunk.end;
  span(v,start,12,end);
  const jointDataOffset=u32(v,start+12,end);
  const jointCount=limited(u16(v,start+20,end),4096,"Joint count");
  // Before G1MS 0032, joint IDs are implicit and no global table is stored.
  const version=Number(tag(v,start+4).split("").reverse().join(""));
  const tableCount=version>=32?limited(u16(v,start+22,end),4096,"Joint table count"):jointCount;
  const mapping=new Uint16Array(tableCount);
  for(let i=0;i<tableCount;i++)mapping[i]=version>=32?u16(v,start+28+i*2,end):i;
  const joints=[];
  for(let i=0;i<jointCount;i++) {
    const at=start+jointDataOffset+i*48;
    span(v,at,48,end);
    joints.push({
      scale:[v.getFloat32(at,true),v.getFloat32(at+4,true),v.getFloat32(at+8,true)],
      parent:v.getInt32(at+12,true),
      rotation:[v.getFloat32(at+16,true),v.getFloat32(at+20,true),v.getFloat32(at+24,true),v.getFloat32(at+28,true)],
      translation:[v.getFloat32(at+32,true),v.getFloat32(at+36,true),v.getFloat32(at+40,true)],
      w:v.getFloat32(at+44,true)
    });
  }
  // Validate the composed bind pose before exposing any skinning data.
  bindTransforms(joints);
  return {joints,mapping};
}
// A G1MG palette section contains a list of variable-length palettes. Each
// submesh selects one palette, and its vertex indices address slots in that list.
function parseG1MPalettes(v, s) {
  const n=limited(u32(v,s.start,s.end),65536,"Palette count");
  const palettes=[];let at=s.start+4,total=0;
  for(let i=0;i<n;i++) {
    const count=limited(u32(v,at,s.end),65536,"Palette joint count");at+=4;
    total=limited(total+count,65536,"Total palette joints");
    span(v,at,count*12,s.end);
    const joints=[];
    for(let j=0;j<count;j++,at+=12) {
      joints.push({mappingId:v.getUint32(at,true),physics:v.getUint32(at+4,true),joint:v.getUint32(at+8,true)});
    }
    palettes.push(joints);
  }
  return palettes;
}
// Section 0x10002 contains one variable-length record per material.
// The first two words in each record include the flags and texture count.
function parseG1MMaterials(v, s) {
  const n=limited(u32(v,s.start,s.end),65536,"Material count");
  const materials=[];let at=s.start+4,total=0;
  for(let i=0;i<n;i++) {
    span(v,at,16,s.end);
    const flags=u32(v,at,s.end),count=u32(v,at+4,s.end);
    const unknown2=u32(v,at+8,s.end),unknown3=u32(v,at+12,s.end);at+=16;
    total=limited(total+count,65536,"Texture stage count");
    span(v,at,count*12,s.end);
    const textures=[];
    for(let j=0;j<count;j++,at+=12) {
      textures.push({index:u16(v,at,s.end),layer:u16(v,at+2,s.end),type:u16(v,at+4,s.end),
        other:u16(v,at+6,s.end),tileX:u16(v,at+8,s.end),tileY:u16(v,at+10,s.end)});
    }
    materials.push({flags,unknown2,unknown3,textures});
  }
  return materials;
}

export function parseG1M(input) {
  const v=viewOf(input);
  span(v,0,24);
  if(tag(v,0)!=="_M1G") throw new Error("Expected a little-endian PC G1M file.");
  const end=u32(v,8), first=u32(v,12), count=limited(u32(v,20),4096,"Chunk count");
  if(end>v.byteLength || first<24 || first>=end) throw new Error("Invalid G1M header.");
  let p=first, geometry=null, skeletonChunk=null, multipleSkeletons=false, chunkNames=[];
  for(let i=0;i<count;i++) {
    span(v,p,12,end);
    const name=tag(v,p), size=u32(v,p+8,end);
    if(size<12) throw new Error("Invalid G1M chunk size.");
    span(v,p,size,end);
    chunkNames.push(name);
    if(name==="GM1G") {
      if(geometry) throw new Error("Multiple geometry chunks are unsupported.");
      geometry={start:p,end:p+size,version:tag(v,p+4).split("").reverse().join("")};
    } else if(name==="SM1G") {
      if(skeletonChunk) multipleSkeletons=true;
      else skeletonChunk={start:p,end:p+size};
    }
    p+=size;
  }
  if(!geometry) throw new Error("No G1MG geometry chunk found.");
  const g=geometry, newer=Number(g.version)>40;
  span(v,g.start,48,g.end);
  const n=limited(u32(v,g.start+44,g.end),4096,"Geometry sections");
  const sections=new Map();
  p=g.start+48;
  for(let i=0;i<n;i++) {
    const type=u32(v,p,g.end), size=u32(v,p+4,g.end);
    if(size<12) throw new Error("Invalid G1MG section size.");
    span(v,p,size,g.end);
    if(sections.has(type)) throw new Error("Duplicate G1MG section.");
    sections.set(type,{start:p+8,end:p+size});
    p+=size;
  }
  function cursor(type) {
    const s=sections.get(type);
    if(!s) throw new Error("Required geometry section " + hex(type) + " is missing.");
    let at=s.start;
    return {end:s.end, pos:()=>at,
      u32:()=>{const x=u32(v,at,s.end);at+=4;return x;},
      u16:()=>{span(v,at,2,s.end);const x=v.getUint16(at,true);at+=2;return x;},
      byte:()=>{span(v,at,1,s.end);return v.getUint8(at++);},
      skip:(n)=>{span(v,at,n,s.end);at+=n;},
      align:()=>{const q=(at+3)&~3;span(v,at,q-at,s.end);at=q;}
    };
  }
  const warnings=[];
  const optional=(label,fn)=>{
    try{return fn();}catch(error){warnings.push(label+": "+error.message);return null;}
  };
  const sectionOptional=(type,fn)=>{
    const s=sections.get(type);
    return s?optional(hex(type),()=>fn(s)):null;
  };
  if(multipleSkeletons)warnings.push("Multiple G1MS chunks are unsupported; skinning is disabled.");
  const skeleton=!multipleSkeletons && skeletonChunk?optional("G1MS",()=>parseG1MSkeleton(v,skeletonChunk)):null;
  const palettes=sectionOptional(0x10006,s=>parseG1MPalettes(v,s));
  const materials=sectionOptional(0x10002,s=>parseG1MMaterials(v,s));
  const materialCount=materials?.length??null;
  const textureStages=materials?.flatMap((m,material)=>m.textures.map(t=>({...t,material})))??null;
  const buffers=[], layouts=[], indices=[], submeshes=[];
  let c=cursor(0x10004), totalV=0, totalI=0;
  let num=limited(c.u32(),65536,"Vertex buffer count");
  for(let i=0;i<num;i++) {
    c.u32(); const stride=c.u32(), count=c.u32(); if(newer)c.u32();
    if(!stride || stride>4096) throw new Error("Invalid vertex stride.");
    totalV+=count; limited(totalV,MAX_VERTICES,"Vertex count");
    const at=c.pos();c.skip(stride*count);buffers.push({at,stride,count});
  }
  c=cursor(0x10005); num=limited(c.u32(),65536,"Layout count");
  for(let i=0;i<num;i++) {
    const nb=limited(c.u32(),256,"Layout buffer count"), refs=[];
    for(let j=0;j<nb;j++)refs.push(c.u32());
    const na=limited(c.u32(),256,"Attribute count"), attrs=[];
    for(let j=0;j<na;j++) {
      const ref=c.u16(), offset=c.u16(), type=c.u16(), sem=semantic(c.byte()), layer=c.byte();
      attrs.push({buffer:refs[ref],offset,type,sem,layer});
    }
    layouts.push(attrs);
  }
  c=cursor(0x10007);num=limited(c.u32(),65536,"Index buffer count");
  for(let i=0;i<num;i++) {
    const count=c.u32(), bits=c.u32();if(newer)c.u32();
    if(![8,16,32].includes(bits)) throw new Error("Unsupported index width.");
    totalI+=count;limited(totalI,MAX_INDICES,"Index count");
    const bytes=bits/8, at=c.pos();c.skip(count*bytes);c.align();indices.push({at,count,bytes});
  }
  c=cursor(0x10008);num=limited(c.u32(),65536,"Submesh count");
  let renderedV=0, renderedI=0, totalPrimitives=0, extraPrimitives=0;
  for(let i=0;i<num;i++) {
    // Each submesh has a 9-word header followed by one 5-word record per primitive.
    const a=Array.from({length:9},()=>c.u32());
    const primitiveCount=limited(a[8],65536,"Submesh primitive count");
    totalPrimitives=limited(totalPrimitives+primitiveCount,65536,"Total primitive count");
    if(!primitiveCount)warnings.push("Submesh " + i + " has no primitives.");
    for(let k=0;k<primitiveCount;k++) {
      const [primitive,vs,vc,is,ic]=Array.from({length:5},()=>c.u32());
      // Preserve source submesh indices for the first primitive. Extra primitives
      // get distinct indices after the original submesh index range.
      const subIndex=k===0?i:num+extraPrimitives++;
      const layoutId=a[1], ibId=a[7];
      if(!vc || !ic) continue;
      const attrs=layouts[layoutId], ib=indices[ibId];
      const pos=attrs?.find(a=>a.sem===0 && a.layer===0);
      const normal=attrs?.find(a=>a.sem===3 && a.layer===0);
      const uv=attrs?.find(a=>a.sem===5 && a.layer===0);
      // Rigid submeshes use palette slot zero for every vertex.
      const rigid=!!(a[0]&2);
      // Each blend layer pairs its own weights and indices. Additional layers
      // require more influences than this renderer supports.
      const weightAttr=attrs?.find(a=>a.sem===1 && a.layer===0);
      const jointAttr=attrs?.find(a=>a.sem===2 && a.layer===0);
      const extraBlend=!rigid && attrs?.some(a=>(a.sem===1 || a.sem===2) && a.layer!==0);
      const weightBuffer=weightAttr && buffers[weightAttr.buffer];
      const jointBuffer=jointAttr && buffers[jointAttr.buffer];
      const vb=pos && buffers[pos.buffer];
      const posLayout=pos && vectorLayout(pos.type,3);
      if(!pos || !vb || !ib || !posLayout || ![3,4].includes(primitive) ||
         vs+vc>vb.count || is+ic>ib.count || pos.offset+posLayout.width>vb.stride) {
        warnings.push("Skipped submesh " + subIndex + " with an unsupported layout.");continue;
      }
      const maxFaces=primitive===3?ic:Math.max(0,ic-2)*3;
      renderedV+=vc;renderedI+=maxFaces;
      limited(renderedV,MAX_VERTICES,"Preview vertex count");limited(renderedI,MAX_INDICES,"Preview index count");
      if(extraBlend)warnings.push("Submesh " + subIndex + " has unsupported additional blend layers; skinning is disabled.");
      const validWeightLayout=weightAttr?.type===3 && weightBuffer && vs+vc<=weightBuffer.count && weightAttr.offset+16<=weightBuffer.stride;
      const validJointLayout=jointAttr?.type===5 && jointBuffer && vs+vc<=jointBuffer.count && jointAttr.offset+4<=jointBuffer.stride;
      if(!rigid && !extraBlend && (weightAttr || jointAttr) && (!validWeightLayout || !validJointLayout))
        warnings.push("Submesh " + subIndex + " has an incomplete or unsupported blend layout; skinning is disabled.");
      const rigidEntry=palettes?.[a[2]]?.[0];
      const validRigid=rigid && !!skeleton && !!rigidEntry && rigidEntry.joint<skeleton.joints.length;
      if(rigid && !validRigid)warnings.push("Submesh " + subIndex + " has an unavailable rigid palette; skinning is disabled.");
      let weights=(rigid ? validRigid : !extraBlend && validWeightLayout && validJointLayout) ? new Float32Array(vc*4) : null;
      let joints=weights ? new Uint8Array(vc*4) : null;
      const positions=new Float32Array(vc*3), normals=new Float32Array(vc*3), uvs=new Float32Array(vc*2);
      let ok=true, hasNormals=true, hasUV=true, validWeights=true;
      for(let j=0;j<vc;j++) {
        const at=vb.at+(vs+j)*vb.stride+pos.offset;
        const xyz=readVector(v,at,posLayout,3);
        if(!xyz || xyz.some(x=>!Number.isFinite(x) || Math.abs(x)>1e12)) {ok=false;break;}
        positions.set(xyz,j*3);
        for(const [attr,out,dim] of [[normal,normals,3],[uv,uvs,2]]) {
          if(!attr) {if(dim===3)hasNormals=false;else hasUV=false;continue;}
          const b=buffers[attr.buffer];
          const layout=vectorLayout(attr.type,dim);
          if(!b || !layout || vs+j>=b.count || attr.offset+layout.width>b.stride) {
            if(dim===3)hasNormals=false;else hasUV=false;continue;
          }
          const vec=readVector(v,b.at+(vs+j)*b.stride+attr.offset,layout,dim);
          if(!vec || vec.some(x=>!Number.isFinite(x))) {if(dim===3)hasNormals=false;else hasUV=false;}
          else out.set(vec,j*dim);
        }
        if(rigid && weights)weights[j*4]=1;
        else if(weights && validWeights) {
          let sum=0;
          for(let k=0;k<4;k++) {
            const w=v.getFloat32(weightBuffer.at+(vs+j)*weightBuffer.stride+weightAttr.offset+k*4,true);
            if(!Number.isFinite(w) || w<0)validWeights=false;
            weights[j*4+k]=w;sum+=w;
          }
          if(!Number.isFinite(sum) || sum<=0)validWeights=false;
          if(validWeights)for(let k=0;k<4;k++)weights[j*4+k]/=sum;
        }
        if(joints && !rigid)for(let k=0;k<4;k++)joints[j*4+k]=v.getUint8(jointBuffer.at+(vs+j)*jointBuffer.stride+jointAttr.offset+k);
      }
      if(!ok) {warnings.push("Skipped submesh " + subIndex + " with unsupported positions.");continue;}
      if(!validWeights) {
        warnings.push("Submesh " + subIndex + " has invalid blend weights; skinning is disabled.");
        weights=null;joints=null;
      }
      if(joints) {
        const palette=palettes?.[a[2]];
        let valid=!!skeleton && !!palette;
        for(let k=0;k<joints.length && valid;k++) {
          const x=joints[k], entry=palette[x/3];
          // External skeletons are not available to this viewer.
          // Palette joint indices address the local G1MS joint records.
          valid=x%3===0 && !!entry && entry.joint<skeleton.joints.length;
        }
        if(!valid) {warnings.push("Submesh " + subIndex + " has unverified blend indices or an unavailable palette.");joints=null;}
      }
      const raw=new Uint32Array(ic);let min=Infinity,max=-Infinity;
      for(let j=0;j<ic;j++) {
        const at=ib.at+(is+j)*ib.bytes;
        const x=ib.bytes===1?v.getUint8(at):ib.bytes===2?v.getUint16(at,true):v.getUint32(at,true);
        raw[j]=x;min=Math.min(min,x);max=Math.max(max,x);
      }
      // G1M submesh indices normally address the sliced vertex buffer.
      const base=max<vc?0:min>=vs && max<vs+vc?vs:-1;
      if(base<0) {warnings.push("Skipped submesh " + subIndex + " with out-of-range indices.");continue;}
      if(base)warnings.push("Submesh " + subIndex + " used the absolute-index fallback.");
      const triangles=new Uint32Array(maxFaces);let written=0;
      const add=(a,b,d)=>{a-=base;b-=base;d-=base;if(a!==b && b!==d && a!==d){triangles[written++]=a;triangles[written++]=b;triangles[written++]=d;}};
      if(primitive===3) {
        if(ic%3) {warnings.push("Skipped incomplete triangle list " + subIndex + ".");continue;}
        for(let j=0;j<ic;j+=3)add(raw[j],raw[j+1],raw[j+2]);
      } else for(let j=2;j<ic;j++) {
        if(j&1)add(raw[j-1],raw[j-2],raw[j]);else add(raw[j-2],raw[j-1],raw[j]);
      }
      const faces=triangles.subarray(0,written);
      if(!hasNormals) computeNormals(positions,faces,normals);
      if(faces.length)submeshes.push({index:subIndex,positions,normals,uvs,indices:faces,hasUV,material:a[6],paletteIndex:a[2],skin:weights||joints?{weights,joints}:null});
    }
  }
  if(!submeshes.length) throw new Error("No supported static geometry found.");
  return {kind:"model",version:tag(v,4).split("").reverse().join(""),submeshes,chunkNames,warnings,skeleton,palettes,materials,textureStages,materialCount};
}

export function computeNormals(positions,indices,normals=new Float32Array(positions.length)) {
  normals.fill(0);
  for(let i=0;i<indices.length;i+=3) {
    const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3;
    const ux=positions[b]-positions[a],uy=positions[b+1]-positions[a+1],uz=positions[b+2]-positions[a+2];
    const vx=positions[c]-positions[a],vy=positions[c+1]-positions[a+1],vz=positions[c+2]-positions[a+2];
    const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx;
    for(const p of [a,b,c]) {normals[p]+=x;normals[p+1]+=y;normals[p+2]+=z;}
  }
  for(let i=0;i<normals.length;i+=3) {
    const l=Math.hypot(normals[i],normals[i+1],normals[i+2])||1;
    normals[i]/=l;normals[i+1]/=l;normals[i+2]/=l;
  }
  return normals;
}

