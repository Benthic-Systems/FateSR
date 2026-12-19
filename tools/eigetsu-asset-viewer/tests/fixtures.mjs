// SPDX-License-Identifier: GPL-3.0-only
// Entirely synthetic G1 fixtures. No game data is embedded.
const b=(n)=>Buffer.alloc(n);
function u32(n){const x=b(4);x.writeUInt32LE(n);return x;}
function bytes(s){return Buffer.from(s,"ascii");}
function cat(...x){return Buffer.concat(x.flat());}
export function g1t({format=0x59,blocks,system=0,version="0600",widthExp=2,heightExp=2,platform=10,extra=0}={}) {
  if(!blocks)blocks=Buffer.from([0x00,0xf8,0xe0,0x07,0,0,0,0]);
  const hdr=b(32);hdr.write("GT1G"+version);hdr.writeUInt32LE(32,12);hdr.writeUInt32LE(1,16);hdr.writeUInt32LE(platform,20);
  const tex=b(8);tex[0]=0x10|system;tex[1]=format;tex[2]=(heightExp<<4)|widthExp;tex[7]=extra?1:0;
  const ext=extra?b(extra):b(0);if(extra)ext.writeUInt32LE(extra);
  const out=cat(hdr,u32(4),tex,ext,blocks);out.writeUInt32LE(out.length,8);return out;
}
function section(id,data){return cat(u32(id),u32(data.length+8),data);}
// G1MS stores local joint indices in a table indexed by global ID.
function skeletonSection(joints,mapping,version,overrides) {
  const ids=version>=32?(mapping??Array.from({length:joints},(_,i)=>i)):[];
  const tableCount=ids.length, headerLength=(28+tableCount*2+3)&~3, total=headerLength+joints*48;
  const chunk=b(total);
  const versionTag=String(version).padStart(4,"0").split("").reverse().join("");
  chunk.write("SM1G"+versionTag,0);chunk.writeUInt32LE(total,8);chunk.writeUInt32LE(headerLength,12);
  chunk.writeUInt16LE(joints,20);chunk.writeUInt16LE(tableCount,22);
  for(let i=0;i<tableCount;i++)chunk.writeUInt16LE(ids[i],28+i*2);
  for(let i=0;i<joints;i++){
    const at=headerLength+i*48;
    chunk.writeFloatLE(1,at);chunk.writeFloatLE(1,at+4);chunk.writeFloatLE(1,at+8);
    chunk.writeInt32LE(i?i-1:-1,at+12);
    chunk.writeFloatLE(1,at+28);
    const joint=overrides[i];
    if(joint) {
      joint.scale?.forEach((v,k)=>chunk.writeFloatLE(v,at+k*4));
      if(joint.parent!==undefined)chunk.writeInt32LE(joint.parent,at+12);
      joint.rotation?.forEach((v,k)=>chunk.writeFloatLE(v,at+16+k*4));
      joint.translation?.forEach((v,k)=>chunk.writeFloatLE(v,at+32+k*4));
      if(joint.w!==undefined)chunk.writeFloatLE(joint.w,at+44);
    }
  }
  return chunk;
}
export function g1m({start=0,indices=[0,1,2,0,2,3],primitive=3,positionType=2,stride=32,normalOffset=12,uvOffset=24,
  skeleton=0,skeletonVersion=32,mapping=null,jointOverrides={},palettes=0,textureStages=0,materials=0,sockets=0,paletteIndex=0,materialIndex=0,submeshFlags=0,blend=false,jointValue=0,jointLayer=0,extraBlend=false,submeshes=null,weightValues=[1,0,0,0]}={}) {
  if(blend && stride<48)stride=48;
  const pts=[[0,0,0],[1,0,0],[1,1,0],[0,1,0]];
  const vertex=b((start+4)*stride);
  pts.forEach((p,i)=>{const at=(i+start)*stride;
    p.forEach((v,j)=>{if(positionType===11)vertex.writeUInt16LE(v?0x3c00:0,at+2*j);else vertex.writeFloatLE(v,at+4*j);});
    if(normalOffset+12<=stride)vertex.writeFloatLE(1,at+normalOffset+8);
    if(uvOffset+8<=stride){vertex.writeFloatLE(p[0],at+uvOffset);vertex.writeFloatLE(p[1],at+uvOffset+4);}
    if(blend)for(let k=0;k<4;k++)vertex.writeFloatLE(weightValues[k],at+32+k*4);
  });
  const jointData=blend?Buffer.from(Array.from({length:(start+4)*4},(_,i)=>i%4===0?jointValue:0)):null;
  const vbRecord=blend
    ?cat(u32(0),u32(stride),u32(start+4),u32(0),vertex,u32(0),u32(4),u32(start+4),u32(0),jointData)
    :cat(u32(0),u32(stride),u32(start+4),u32(0),vertex);
  const vb=section(0x10004,cat(u32(blend?2:1),vbRecord));
  const attr=(offset,type,semantic,layer=0,ref=0)=>{const x=b(8);x.writeUInt16LE(ref,0);x.writeUInt16LE(offset,2);x.writeUInt16LE(type,4);x[6]=semantic;x[7]=layer;return x;};
  const layout=section(0x10005,blend
    ?cat(u32(1),u32(2),u32(0),u32(1),u32(extraBlend?7:5),attr(0,positionType,0),attr(normalOffset,2,3),attr(uvOffset,1,5),attr(32,3,1),attr(0,5,2,jointLayer,1),
      extraBlend?[attr(32,3,1,1),attr(0,5,2,1,1)]:[])
    :cat(u32(1),u32(1),u32(0),u32(3),attr(0,positionType,0),attr(normalOffset,2,3),attr(uvOffset,1,5)));
  const extra=[];
  if(sockets)extra.push(section(0x10001,cat(u32(sockets),b(sockets*64))));
  const groups=Array.isArray(materials)?materials:Array.from({length:materials||(textureStages?1:0)},(_,i)=>
    i===0?(Array.isArray(textureStages)?textureStages:Array.from({length:textureStages},(_,j)=>j)):[]);
  if(groups.length) {
    const records=groups.map(ids=>{
      const stages=ids.map(id=>{const x=b(12);x.writeUInt16LE(id,0);return x;});
      return cat(u32(0x100),u32(ids.length),u32(0),u32(0),stages);
    });
    extra.push(section(0x10002,cat(u32(groups.length),records)));
  }
  const maps=Array.isArray(palettes)?palettes:Array.from({length:palettes},(_,i)=>[i]);
  if(maps.length) {
    let id=0;
    const records=maps.map(joints=>cat(u32(joints.length),joints.map(joint=>
      cat(u32(id++),u32(0),u32(joint)))));
    extra.push(section(0x10006,cat(u32(maps.length),records)));
  }
  const idx=b(indices.length*2);indices.forEach((v,i)=>idx.writeUInt16LE(v,i*2));
  const padded=cat(idx,b((4-idx.length%4)%4));
  const ib=section(0x10007,cat(u32(1),u32(indices.length),u32(16),u32(0),padded));
  const subRecords=submeshes??[{paletteIndex,materialIndex,primitives:[{primitive,vertexStart:start,vertexCount:4,indexStart:0,indexCount:indices.length}]}];
  const subs=section(0x10008,cat(u32(subRecords.length),subRecords.map(s=>cat(
    u32(s.flags??submeshFlags),u32(0),u32(s.paletteIndex??paletteIndex),u32(0),u32(0),u32(0),u32(s.materialIndex??materialIndex),u32(0),u32(s.primitives.length),
    s.primitives.map(p=>cat(u32(p.primitive??3),u32(p.vertexStart??start),u32(p.vertexCount??4),u32(p.indexStart??0),u32(p.indexCount??indices.length)))
  ))));
  const sections=cat(vb,layout,ib,subs,extra),geo=b(48);geo.write("GM1G5400");geo.writeUInt32LE(48+sections.length,8);
  geo.writeUInt32LE(4+extra.length,44);
  const header=b(24);header.write("_M1G9300");header.writeUInt32LE(24,12);header.writeUInt32LE(skeleton?2:1,20);
  const out=cat(header,skeleton?skeletonSection(skeleton,mapping,skeletonVersion,jointOverrides):b(0),geo,sections);out.writeUInt32LE(out.length,8);return out;
}


// Combine single-entry synthetic G1T fixtures into one container.
export function g1tCollection(...files){
  if(!files.length)throw new Error("At least one fixture is required.");
  const header=Buffer.alloc(Math.max(32,28+files.length*4)),blocks=files.map(f=>f.subarray(36));
  files[0].copy(header,0,0,32);
  header.writeUInt32LE(header.length,12);header.writeUInt32LE(files.length,16);
  let offset=files.length*4;
  const offsets=files.map((_,i)=>{const at=u32(offset);offset+=blocks[i].length;return at;});
  const out=cat(header,offsets,blocks);out.writeUInt32LE(out.length,8);return out;
}

