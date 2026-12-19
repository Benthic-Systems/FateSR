// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {parseG1T,decodeTexture,parseG1M,computeNormals} from "../src/formats.js";
import {demoModel,demoTexture} from "../src/demo.js";
import {g1t,g1m,g1tCollection} from "./fixtures.mjs";

test("BC1 decodes RGB565 endpoints and transparent mode",()=>{
  const p=parseG1T(g1t());const d=decodeTexture(p);
  assert.equal(d.width,4);assert.deepEqual([...d.rgba.slice(0,4)],[255,0,0,255]);
  const transparent=g1t({blocks:Buffer.from([0,0,255,255,255,255,255,255])});
  assert.deepEqual([...decodeTexture(parseG1T(transparent)).rgba.slice(0,4)],[0,0,0,0]);
});
test("BC3 alpha and color blocks",()=>{
  const blocks=Buffer.from([64,0,0,0,0,0,0,0,0x00,0xf8,0xe0,0x07,0,0,0,0]);
  assert.deepEqual([...decodeTexture(parseG1T(g1t({format:0x5b,blocks}))).rgba.slice(0,4)],[255,0,0,64]);
});
test("BC4 and BC5 channels",()=>{
  const b=Buffer.from([120,0,0,0,0,0,0,0,200,0,0,0,0,0,0,0]);
  assert.deepEqual([...decodeTexture(parseG1T(g1t({format:0x5c,blocks:b}))).rgba.slice(0,4)],[120,120,120,255]);
  assert.deepEqual([...decodeTexture(parseG1T(g1t({format:0x5d,blocks:b}))).rgba.slice(0,4)],[120,200,0,255]);
});
test("BGRA and RGBA channels",()=>{
  const b=Buffer.alloc(64);b.set([10,20,30,40]);
  assert.deepEqual([...decodeTexture(parseG1T(g1t({format:1,blocks:b}))).rgba.slice(0,4)],[30,20,10,40]);
  assert.deepEqual([...decodeTexture(parseG1T(g1t({format:0,blocks:b}))).rgba.slice(0,4)],[10,20,30,40]);
});
test("G1T skips extra header and exposes unsupported entries",()=>{
  assert.equal(decodeTexture(parseG1T(g1t({extra:12}))).rgba[0],255);
  const p=parseG1T(g1t({system:1}));assert.equal(p.textures[0].supported,false);
  assert.throws(()=>decodeTexture(p),/planar/);
  assert.equal(parseG1T(g1t({format:0xff})).textures[0].supported,false);
});
test("BC7 returns compressed blocks for optional GPU decode",()=>{
  const p=parseG1T(g1t({format:0x5f,blocks:Buffer.alloc(16)}));
  assert.equal(decodeTexture(p).compressed.length,16);
});
test("G1T rejects bad bounds, dimensions and offsets",()=>{
  for(const b of [Buffer.alloc(0),Buffer.from("bad")])assert.throws(()=>parseG1T(b));
  const a=g1t();a.writeUInt32LE(0xffffffff,32);assert.throws(()=>parseG1T(a));
  const b=g1t();b.writeUInt32LE(b.length+1,8);assert.throws(()=>parseG1T(b));
  assert.throws(()=>parseG1T(g1t({widthExp:15,heightExp:15})));
  assert.equal(parseG1T(g1t({blocks:Buffer.alloc(2)})).textures[0].supported,false);
});
test("G1M reads positions, normals, UVs and triangle indices",()=>{
  const m=parseG1M(g1m());assert.equal(m.submeshes.length,1);
  const s=m.submeshes[0];assert.equal(s.positions.length,12);assert.equal(s.hasUV,true);
  assert.deepEqual([...s.indices],[0,1,2,0,2,3]);
  assert.deepEqual([...s.positions.slice(3,6)],[1,0,0]);assert.equal(s.normals[2],1);
  assert.deepEqual([...s.uvs.slice(4,6)],[1,1]);
});
test("G1M handles absolute and relative vertex indexing",()=>{
  const a=parseG1M(g1m({start:4,indices:[4,5,6,4,6,7]}));
  const b=parseG1M(g1m({start:4,indices:[0,1,2,0,2,3]}));
  assert.deepEqual([...a.submeshes[0].indices],[...b.submeshes[0].indices]);
});
test("G1M converts triangle strips",()=>{
  const m=parseG1M(g1m({primitive:4,indices:[0,1,2,3]}));
  assert.deepEqual([...m.submeshes[0].indices],[0,1,2,2,1,3]);
});

test("G1M supports half4 positions and rejects cross-stride attributes",()=>{
  const half=parseG1M(g1m({positionType:11,stride:8,normalOffset:8,uvOffset:8})).submeshes[0];
  assert.deepEqual([...half.positions.slice(3,6)],[1,0,0]);assert.equal(half.hasUV,false);
  assert.deepEqual([...half.normals.slice(0,3)],[0,0,1]);
  const crossed=parseG1M(g1m({normalOffset:28,uvOffset:28})).submeshes[0];
  assert.equal(crossed.hasUV,false);assert.deepEqual([...crossed.normals.slice(0,3)],[0,0,1]);
  assert.throws(()=>parseG1M(g1m({positionType:1})),/No supported/);
});

test("G1M uses local indices when both index ranges overlap",()=>{
  const m=parseG1M(g1m({start:1,indices:[1,2,3]})).submeshes[0];
  assert.deepEqual([...m.indices],[1,2,3]);
});

test("G1T accepts the alternate PC platform marker",()=>{
  assert.equal(parseG1T(g1t({platform:16})).textures[0].supported,true);
});
test("G1M rejects corrupt containers and out-of-range indices",()=>{
  const a=g1m();a.writeUInt32LE(a.length+1,8);assert.throws(()=>parseG1M(a));
  const b=g1m();b.writeUInt32LE(0xffffffff,24+48+4);assert.throws(()=>parseG1M(b));
  assert.throws(()=>parseG1M(g1m({indices:[0,1,99]})),/No supported/);
  assert.throws(()=>parseG1M(g1m({positionType:0xff})),/No supported/);
  assert.throws(()=>parseG1M(g1m().subarray(0,100)));
});
test("normal generation and original synthetic examples",()=>{
  const n=computeNormals(Float32Array.from([0,0,0,1,0,0,0,1,0]),Uint32Array.from([0,1,2]));
  assert.deepEqual([...n],[0,0,1,0,0,1,0,0,1]);
  assert.ok(demoModel().submeshes.length>1);assert.equal(demoTexture().image.rgba.length,256*256*4);
});


test("multi-entry G1T preserves indices and decodes each supported entry",()=>{
  const red=Buffer.from(Array(16).fill([255,0,0,255]).flat());
  const blue=Buffer.from(Array(16).fill([0,0,255,255]).flat());
  const parsed=parseG1T(g1tCollection(g1t({format:0,blocks:red}),g1t({format:254}),g1t({format:0,blocks:blue})));
  assert.deepEqual(parsed.textures.map(t=>t.supported),[true,false,true]);
  assert.deepEqual([...decodeTexture(parsed,0).rgba.slice(0,4)],[255,0,0,255]);
  assert.throws(()=>decodeTexture(parsed,1),/Unsupported format/);
  assert.deepEqual([...decodeTexture(parsed,2).rgba.slice(0,4)],[0,0,255,255]);
});

test("G1M parses nested palettes and material texture stages",()=>{
  const m=parseG1M(g1m({skeleton:3,mapping:[2,0,1],palettes:[[0],[2,1]],paletteIndex:1,materialIndex:5,
    blend:true,jointValue:3,sockets:1,materials:[[4,7],[],[9]]}));
  assert.equal(m.skeleton.joints.length,3);
  assert.deepEqual([...m.skeleton.mapping],[2,0,1]);
  assert.deepEqual(m.palettes.map(p=>p.map(e=>e.joint)),[[0],[2,1]]);
  assert.equal(m.submeshes[0].paletteIndex,1);
  assert.equal(m.submeshes[0].material,5);
  assert.deepEqual([...m.submeshes[0].skin.joints.slice(0,4)],[3,0,0,0]);
  assert.equal(m.materialCount,3);
  assert.deepEqual(m.materials.map(x=>x.textures.length),[2,0,1]);
  assert.deepEqual(m.textureStages.map(x=>[x.material,x.index]),[[0,4],[0,7],[2,9]]);
  assert.deepEqual(m.warnings,[]);
});
test("G1M reads blend weights and verified blend indices",()=>{
  const m=parseG1M(g1m({blend:true,skeleton:2,palettes:[[0,1]]}));
  const skin=m.submeshes[0].skin;
  assert.deepEqual([...skin.weights.slice(0,4)],[1,0,0,0]);
  assert.deepEqual([...skin.joints.slice(0,4)],[0,0,0,0]);
});
test("G1M pairs only the first blend layer and disables unsupported additional layers",()=>{
  const first=parseG1M(g1m({blend:true,skeleton:2,palettes:[[0,1]],jointValue:3}));
  assert.deepEqual([...first.submeshes[0].skin.joints.slice(0,4)],[3,0,0,0]);
  assert.deepEqual(first.warnings,[]);
  for(const options of [{jointLayer:1},{extraBlend:true}]) {
    const m=parseG1M(g1m({blend:true,skeleton:2,palettes:[[0,1]],...options}));
    assert.equal(m.submeshes[0].skin,null);
    assert.ok(m.warnings.some(w=>/additional blend layers/.test(w)));
  }
});
test("G1M rejects invalid composed skeleton bind transforms without losing geometry",()=>{
  for(const jointOverrides of [
    {0:{scale:[0,1,1]}},
    {0:{translation:[NaN,0,0]}},
    {0:{rotation:[0,0,0,0]}},
    {0:{rotation:[0.5,0.5,0,0]}},
    {0:{scale:[1e30,1,1]},1:{scale:[1e30,1,1]}},
    {0:{parent:1},1:{parent:0}},
    {0:{parent:9}}
  ]) {
    const m=parseG1M(g1m({blend:true,skeleton:2,palettes:[[0,1]],jointOverrides}));
    assert.equal(m.submeshes.length,1);
    assert.equal(m.skeleton,null);
    assert.equal(m.submeshes[0].skin.joints,null);
    assert.ok(m.warnings.some(w=>/G1MS:.*skinning is disabled/.test(w)));
  }
});
test("G1M checks invalid layouts before allocating skin buffers",()=>{
  const file=g1m({blend:true});
  const geometry=file.indexOf("GM1G"),section=geometry+48;
  let sub=section;
  while(file.readUInt32LE(sub)!==0x10008)sub+=file.readUInt32LE(sub+4);
  file.writeUInt32LE(1_500_000,sub+12+11*4);
  const originalFloat=globalThis.Float32Array,originalByte=globalThis.Uint8Array;
  let large=0;
  const guarded=type=>new Proxy(type,{construct(target,args) {
    if(typeof args[0]==="number" && args[0]>1_000) {large++;throw new Error("Premature allocation");}
    return Reflect.construct(target,args);
  }});
  try {
    globalThis.Float32Array=guarded(originalFloat);globalThis.Uint8Array=guarded(originalByte);
    assert.throws(()=>parseG1M(file),/No supported static geometry/);
    assert.equal(large,0);
  } finally {globalThis.Float32Array=originalFloat;globalThis.Uint8Array=originalByte;}
});
test("G1M checks the cumulative preview budget before allocating the next skin",()=>{
  const file=g1m({blend:true}),geometry=file.indexOf("GM1G"),count=1_000_001;
  const sections=[];let at=geometry+48;
  while(at<file.length) {
    const id=file.readUInt32LE(at),size=file.readUInt32LE(at+4);
    let part=Buffer.from(file.subarray(at,at+size));
    if(id===0x10004) {
      part=Buffer.alloc(28+count*16);
      part.writeUInt32LE(id,0);part.writeUInt32LE(part.length,4);
      part.writeUInt32LE(1,8);part.writeUInt32LE(16,16);part.writeUInt32LE(count,20);
      part.writeFloatLE(NaN,28);
    } else if(id===0x10005) {
      // Share the compact buffer between both references and place weights at offset zero.
      part.writeUInt32LE(0,20);part.writeUInt16LE(0,54);
    } else if(id===0x10008) {
      const record=part.subarray(12,68);
      part=Buffer.concat([part.subarray(0,12),record,record]);
      part.writeUInt32LE(part.length,4);part.writeUInt32LE(2,8);
      for(const p of [12,68]) {part.writeUInt32LE(0,p+10*4);part.writeUInt32LE(count,p+11*4);}
    }
    sections.push(part);at+=size;
  }
  const input=Buffer.concat([file.subarray(0,geometry+48),...sections]);
  input.writeUInt32LE(input.length,8);input.writeUInt32LE(input.length-geometry,geometry+8);
  const originalFloat=globalThis.Float32Array;let allocations=0;
  try {
    globalThis.Float32Array=new Proxy(originalFloat,{construct(target,args) {
      if(args[0]===count*4 && ++allocations>1)throw new Error("Skin allocation exceeded budget");
      return Reflect.construct(target,args);
    }});
    assert.throws(()=>parseG1M(input),/Preview vertex count/);
    assert.equal(allocations,1);
  } finally {globalThis.Float32Array=originalFloat;}
});
test("G1M rejects unverified blend indices and uses the selected palette",()=>{
  for(const options of [
    {jointValue:1,palettes:[[0,1]]},
    {jointValue:3,palettes:[[0],[0,1]],paletteIndex:0},
    {jointValue:0,palettes:[[0x80000001]]},
    {jointValue:0,palettes:[[7]]},
    {jointValue:0,palettes:[[0]],paletteIndex:8}
  ]) {
    const m=parseG1M(g1m({blend:true,skeleton:2,...options}));
    assert.equal(m.submeshes[0].skin.joints,null);
    assert.ok(m.warnings.some(w=>/blend indices/.test(w)));
  }
});
test("G1M without skinning data exposes no skeleton",()=>{
  const m=parseG1M(g1m());
  assert.equal(m.skeleton,null);assert.equal(m.palettes,null);assert.equal(m.submeshes[0].skin,null);
});

test("G1M uses local palette indices with sparse global mappings and legacy skeletons",()=>{
  for(const options of [
    {mapping:[0xffff,2,0,0xffff,1]},
    {skeletonVersion:31}
  ]) {
    const m=parseG1M(g1m({blend:true,skeleton:3,palettes:[[2,1]],jointValue:3,...options}));
    assert.deepEqual([...m.submeshes[0].skin.joints.slice(0,4)],[3,0,0,0]);
    assert.deepEqual(m.warnings,[]);
    if(options.skeletonVersion===31)assert.deepEqual([...m.skeleton.mapping],[0,1,2]);
  }
});
test("multiple G1MS chunks leave geometry available with a warning",()=>{
  const file=g1m({blend:true,skeleton:2,palettes:[[0,1]]});
  const skeleton=file.subarray(24,24+file.readUInt32LE(32));
  const doubled=Buffer.concat([file.subarray(0,24),skeleton,file.subarray(24)]);
  doubled.writeUInt32LE(doubled.length,8);doubled.writeUInt32LE(3,20);
  const m=parseG1M(doubled);
  assert.equal(m.submeshes.length,1);
  assert.equal(m.skeleton,null);
  assert.equal(m.submeshes[0].skin?.joints,null);
  assert.ok(m.warnings.some(w=>/Multiple G1MS/.test(w)));
});
test("G1M rejects invalid weights and normalizes positive weights",()=>{
  for(const weightValues of [[0,0,0,0],[NaN,0,0,0],[Infinity,0,0,0],[-1,2,0,0]]) {
    const m=parseG1M(g1m({blend:true,skeleton:1,palettes:[[0]],weightValues}));
    assert.equal(m.submeshes.length,1);
    assert.equal(m.submeshes[0].skin,null);
    assert.ok(m.warnings.some(w=>/invalid blend weights/.test(w)));
  }
  const m=parseG1M(g1m({blend:true,skeleton:1,palettes:[[0]],weightValues:[2,2,0,0]}));
  assert.deepEqual([...m.submeshes[0].skin.weights.slice(0,4)],[.5,.5,0,0]);
  assert.deepEqual(m.warnings,[]);
});

test("G1M reads every primitive and preserves subsequent submesh boundaries",()=>{
  const file=g1m({submeshes:[
    {materialIndex:4,primitives:[{indexStart:0,indexCount:3},{indexStart:3,indexCount:3}]},
    {materialIndex:6,primitives:[{indexCount:6}]}
  ]});
  const m=parseG1M(file);
  assert.deepEqual(m.submeshes.map(s=>[s.index,s.material,[...s.indices]]),[
    [0,4,[0,1,2]],[2,4,[0,2,3]],[1,6,[0,1,2,0,2,3]]
  ]);
  assert.deepEqual(m.warnings,[]);
});
test("G1M skips empty primitive lists without desynchronizing later submeshes",()=>{
  const m=parseG1M(g1m({submeshes:[
    {primitives:[]},{primitives:[{indexCount:3}]}
  ]}));
  assert.equal(m.submeshes.length,1);assert.equal(m.submeshes[0].index,1);
  assert.ok(m.warnings.some(w=>/no primitives/.test(w)));
});
test("G1M bounds the total primitive count before reading records",()=>{
  const file=g1m({submeshes:[{primitives:[{indexCount:3}]},{primitives:[{indexCount:3}]}]});
  let section=file.indexOf("GM1G")+48;
  while(file.readUInt32LE(section)!==0x10008)section+=file.readUInt32LE(section+4);
  const second=section+8+4+(9+5)*4;
  file.writeUInt32LE(65536,second+8*4);
  assert.throws(()=>parseG1M(file),/Total primitive count exceeds/);
  file.writeUInt32LE(65537,second+8*4);
  assert.throws(()=>parseG1M(file),/Submesh primitive count exceeds/);
});
test("G1M rigid submeshes use the first slot of their selected palette",()=>{
  for(const blend of [false,true]) {
    const m=parseG1M(g1m({submeshFlags:2,skeleton:2,palettes:[[0],[1]],paletteIndex:1,
      blend,jointValue:1,weightValues:[NaN,0,0,0]}));
    const skin=m.submeshes[0].skin;
    assert.equal(m.submeshes[0].paletteIndex,1);
    assert.deepEqual([...skin.joints],Array(16).fill(0));
    assert.deepEqual([...skin.weights],[1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0]);
    assert.deepEqual(m.warnings,[]);
  }
});
test("G1M rigid submeshes fall back to static geometry for unavailable palettes",()=>{
  for(const options of [{skeleton:0,palettes:[[0]]},{skeleton:1,palettes:[]},
    {skeleton:1,palettes:[[]]},{skeleton:1,palettes:[[1]]},{skeleton:1,palettes:[[0]],paletteIndex:3}]) {
    const m=parseG1M(g1m({submeshFlags:2,...options}));
    assert.equal(m.submeshes.length,1);assert.equal(m.submeshes[0].skin,null);
    assert.ok(m.warnings.some(w=>/rigid palette/.test(w)));
  }
});

