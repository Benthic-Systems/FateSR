// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {ModelViewport,computeWorlds} from "../src/renderer.js";
import {parseG1M} from "../src/formats.js";
import {g1m} from "./fixtures.mjs";

test("wireframe uploads all triangle edges and retains their draw count",()=>{
  const viewport=Object.create(ModelViewport.prototype);
  viewport.gl={ELEMENT_ARRAY_BUFFER:7};
  let uploads=0;
  viewport.buffer=(target,lines)=>{
    assert.equal(target,7);uploads++;
    assert.deepEqual([...lines],[0,1,1,2,2,0,2,1,1,3,3,2]);
    return "buffer";
  };
  const mesh={indices:Uint32Array.of(0,1,2,2,1,3),lb:null};
  viewport.wireBuffer(mesh);viewport.wireBuffer(mesh);
  assert.equal(mesh.lb,"buffer");
  assert.equal(mesh.lineCount,12);
  assert.equal(uploads,1);
});

test("selecting a submesh frames its own bounds and restores the full model",()=>{
  const viewport=Object.create(ModelViewport.prototype);
  let requests=0;
  viewport.upload=m=>({index:m.index});
  viewport.clearMeshes=()=>{viewport.meshes=[];};
  viewport.request=()=>{requests++;};
  const meshes=[
    {index:2,positions:Float32Array.of(-10,0,0,0,2,0)},
    {index:7,positions:Float32Array.of(8,4,2,10,6,4)}
  ];
  viewport.setModel(meshes);
  const full=viewport.box;
  assert.deepEqual(full.center,[0,3,2]);
  assert.equal(full.scale,.1);
  viewport.yaw=1;viewport.pitch=.5;viewport.pan=[1,2,3];viewport.distance=9;
  assert.equal(viewport.selectSubmesh(7),true);
  assert.deepEqual(viewport.box.center,[9,5,3]);
  assert.equal(viewport.box.scale,1);
  assert.deepEqual(viewport.pan,[0,0,0]);
  assert.equal(viewport.distance,4.25);
  assert.equal(viewport.yaw,1);assert.equal(viewport.pitch,.5);
  const cached=viewport.box;
  assert.equal(viewport.selectSubmesh(2),true);
  assert.equal(viewport.selectSubmesh(7),true);
  assert.equal(viewport.box,cached);
  const before=requests;
  assert.equal(viewport.selectSubmesh(99),false);
  assert.equal(viewport.selectSubmesh(NaN),false);
  assert.equal(requests,before);
  assert.equal(viewport.selected,7);
  assert.equal(viewport.selectSubmesh(-1),true);
  assert.equal(viewport.box,full);
  assert.equal(viewport.selected,-1);
});

test("demo framing resets independently of local models",()=>{
  const view=Object.create(ModelViewport.prototype);
  view.clearMeshes=()=>{view.meshes=[];};view.upload=()=>({});view.request=()=>{};
  const meshes=[{index:0,positions:Float32Array.of(-1,0,0,1,1,0)}];
  view.setModel(meshes,{demo:true});
  assert.equal(view.distance,4.25/1.2);
  view.selectSubmesh(0);assert.equal(view.distance,4.25);
  view.selectSubmesh(-1);assert.equal(view.distance,4.25/1.2);
  view.distance=10;view.reset();assert.equal(view.distance,4.25/1.2);
  view.setModel(meshes);assert.equal(view.distance,4.25);assert.equal(view.demoFrame,false);
  view.selectSubmesh(-1);assert.equal(view.distance,4.25);
});

test("portrait demo framing and lighting do not alter imported model rendering",()=>{
  const view=Object.create(ModelViewport.prototype),matrices=[],demoUniforms=[];
  const noop=()=>{};
  view.gl={COLOR_BUFFER_BIT:1,DEPTH_BUFFER_BIT:2,DEPTH_TEST:3,CULL_FACE:4,
    viewport:noop,clearColor:noop,clear:noop,enable:noop,disable:noop,useProgram:noop,
    uniformMatrix4fv:(_,__,m)=>matrices.push([...m]),uniform1i:(loc,v)=>{if(loc==="uDemo")demoUniforms.push(v);},uniform3fv:noop,
    uniform1f:noop,bindVertexArray:noop};
  view.canvas={clientWidth:100,clientHeight:200,width:100,height:200};
  Object.assign(view,{grid:false,wire:false,selected:-1,meshes:[],loc:{uDemo:"uDemo"},box:{center:[0,0,0],scale:1},
    pan:[0,0,0],yaw:.65,pitch:.32,distance:4.25});
  const original=globalThis.devicePixelRatio;
  try {
    globalThis.devicePixelRatio=1;
    view.demoFrame=false;view.draw();view.draw();
    view.demoFrame=true;view.draw();
    view.demoFrame=false;view.draw();
  } finally {
    if(original===undefined)delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio=original;
  }
  assert.deepEqual(matrices[0],matrices[1]);
  assert.notDeepEqual(matrices[0],matrices[2]);
  assert.deepEqual(matrices[0],matrices[3]);
  assert.deepEqual(demoUniforms,[0,0,1,0]);
});

test("draw submits the full wireframe edge count and switches back to triangles",()=>{
  const viewport=Object.create(ModelViewport.prototype),draws=[];
  const noop=()=>{};
  viewport.gl={
    ELEMENT_ARRAY_BUFFER:1,LINES:2,TRIANGLES:3,UNSIGNED_INT:4,
    COLOR_BUFFER_BIT:8,DEPTH_BUFFER_BIT:16,DEPTH_TEST:32,CULL_FACE:64,
    viewport:noop,clearColor:noop,clear:noop,enable:noop,disable:noop,useProgram:noop,
    uniformMatrix4fv:noop,uniform1i:noop,uniform3fv:noop,uniform1f:noop,uniform4fv:noop,
    bindVertexArray:noop,bindBuffer:noop,
    drawElements:(mode,count)=>draws.push({mode,count})
  };
  viewport.canvas={clientWidth:100,clientHeight:100,width:100,height:100};
  viewport.grid=false;viewport.wire=true;viewport.selected=-1;
  viewport.box={center:[0,0,0],scale:1};viewport.pan=[0,0,0];
  viewport.yaw=0;viewport.pitch=0;viewport.distance=4;viewport.loc={};
  viewport.buffer=()=>({});
  viewport.meshes=[{index:0,indices:Uint32Array.of(0,1,2,2,1,3),count:6,ib:{},vao:{},color:[1,1,1,1]}];
  const original=globalThis.devicePixelRatio;
  try {
    globalThis.devicePixelRatio=1;
    viewport.draw();viewport.wire=false;viewport.draw();
  } finally {
    if(original===undefined)delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio=original;
  }
  assert.deepEqual(draws,[{mode:2,count:12},{mode:3,count:6}]);
});

// Pointer events exercise the same gesture path used by the canvas.
test("touch orbit, pinch zoom, two-finger pan and cancellation",()=>{
  const handlers=new Map(),captured=[];
  const view=Object.create(ModelViewport.prototype);
  view.canvas={addEventListener:(name,fn)=>handlers.set(name,fn),setPointerCapture:id=>captured.push(id)};
  Object.assign(view,{yaw:0,pitch:0,distance:4,pan:[0,0,0],request:()=>{}});
  view.bind();
  const touch=(event,id,x,y)=>handlers.get(event)({pointerType:"touch",pointerId:id,clientX:x,clientY:y,button:0});
  touch("pointerdown",1,0,0);
  touch("pointermove",1,10,10);
  assert.equal(view.yaw,-.09);assert.equal(view.pitch,.09);
  touch("pointerdown",2,110,10);
  touch("pointermove",2,160,10);
  assert.ok(Math.abs(view.distance-4*100/150)<1e-9);
  assert.ok(view.pan.some(n=>n!==0),"Moving the midpoint pans the view");
  const yaw=view.yaw;
  touch("pointercancel",2,160,10);
  touch("pointermove",1,20,10);
  assert.ok(Math.abs(view.yaw-(yaw-.09))<1e-9);
  touch("pointerup",1,20,10);
  const stopped=view.yaw;
  touch("pointermove",1,40,10);
  assert.equal(view.yaw,stopped);
  assert.deepEqual(captured,[1,2]);
});

test("mouse pan and wheel zoom remain bounded",()=>{
  const handlers=new Map(),view=Object.create(ModelViewport.prototype);
  view.canvas={addEventListener:(name,fn)=>handlers.set(name,fn),setPointerCapture:()=>{}};
  Object.assign(view,{yaw:0,pitch:0,distance:4,pan:[0,0,0],request:()=>{}});
  view.bind();
  handlers.get("pointerdown")({pointerId:1,pointerType:"mouse",clientX:0,clientY:0,button:2});
  handlers.get("pointermove")({pointerId:1,clientX:10,clientY:5});
  assert.deepEqual(view.pan,[-.06,.03,0]);
  handlers.get("lostpointercapture")({pointerId:1});
  handlers.get("wheel")({deltaY:-100000,preventDefault:()=>{}});
  assert.equal(view.distance,.35);
  handlers.get("wheel")({deltaY:100000,preventDefault:()=>{}});
  assert.equal(view.distance,35);
});

test("canvas keyboard controls leave Tab available for navigation",()=>{
  const handlers=new Map(),view=Object.create(ModelViewport.prototype);
  view.canvas={addEventListener:(name,fn)=>handlers.set(name,fn)};
  Object.assign(view,{yaw:0,pitch:0,distance:4,pan:[0,0,0],request:()=>{}});
  view.bind();
  const key=key=>{let prevented=false;handlers.get("keydown")({key,preventDefault:()=>{prevented=true;}});return prevented;};
  assert.equal(key("Tab"),false);
  assert.equal(key("ArrowRight"),true);assert.equal(view.yaw,.1);
  assert.equal(key("ArrowUp"),true);assert.equal(view.pitch,.1);
  assert.equal(key("+"),true);assert.equal(view.distance,3.6);
  assert.equal(key("-"),true);assert.ok(view.distance>3.6);
  view.reset=()=>{view.yaw=0;};
  assert.equal(key("F"),true);assert.equal(view.yaw,0);
});

test("model canvas focus stays inside the clipped preview",async()=>{
  const css=await readFile(new URL("../src/style.css",import.meta.url),"utf8");
  const rule=css.match(/#model-canvas:focus-visible\s*\{([^}]+)\}/)?.[1];
  assert.ok(rule,"Canvas has a dedicated visible focus rule");
  assert.match(rule,/outline:3px solid var\(--focus\)/);
  assert.match(rule,/outline-offset:-5px/);
  assert.match(css,/@media\(forced-colors:active\)\s*\{\s*#model-canvas:focus-visible\s*\{outline-color:Highlight\}/);
});

test("bind pose skin matrices are identity and posed joints rotate around their pivot",()=>{
  const view=Object.create(ModelViewport.prototype);
  view.request=()=>{};
  const joints=[
    {scale:[1,1,1],parent:-1,rotation:[0,0,0,1],translation:[0,0,0],w:0},
    {scale:[1,1,1],parent:0,rotation:[0,0,0,1],translation:[1,0,0],w:0},
  ];
  view.setSkeleton({joints,mapping:Uint16Array.of(0,1)},[[{joint:0},{joint:1}]]);
  const bind=view.skinMatrixFor({paletteIndex:0});
  for(let m=0;m<2;m++)for(let k=0;k<16;k++)assert.ok(Math.abs(bind[m*16+k]-(k%5?0:1))<1e-6,"bind matrix is identity");
  const half=Math.SQRT1_2;
  view.poseJoint(1,[0,0,half,half]);
  const posed=view.skinMatrixFor({paletteIndex:0}), m1=posed.subarray(16,32);
  const x=m1[0]*2+m1[12], y=m1[1]*2+m1[13];
  assert.ok(Math.abs(x-1)<1e-6 && Math.abs(y-1)<1e-6,"(2,0,0) rotates to (1,1,0)");
  const px=m1[0]+m1[12], py=m1[1]+m1[13];
  assert.ok(Math.abs(px-1)<1e-6 && Math.abs(py)<1e-6,"pivot stays fixed");
});
test("inverse bind matrices invert rotated bind poses",()=>{
  const half=Math.SQRT1_2;
  const joints=[{scale:[1,1,1],parent:-1,rotation:[0,0,half,half],translation:[0,0,0],w:0}];
  const view=Object.create(ModelViewport.prototype);view.request=()=>{};
  view.setSkeleton({joints,mapping:Uint16Array.of(0)},[[{joint:0}]]);
  const m=view.skinMatrixFor({paletteIndex:0});
  for(let k=0;k<16;k++)assert.ok(Math.abs(m[k]-(k%5?0:1))<1e-5,"rotated bind pose must yield identity skin");
});
test("joint traversal is parent-first and survives parent cycles",()=>{
  const joints=[
    {scale:[1,1,1],parent:1,rotation:[0,0,0,1],translation:[0,0,0],w:0},
    {scale:[1,1,1],parent:-1,rotation:[0,0,0,1],translation:[2,0,0],w:0},
  ];
  const worlds=computeWorlds(joints);
  assert.equal(worlds[1][12],2);assert.equal(worlds[0][12],2);
  const cyclic=[{...joints[0],parent:1},{...joints[1],parent:0}];
  assert.equal(computeWorlds(cyclic).length,2);
});

test("skinning selects the submesh palette and uses local joint indices",()=>{
  const view=Object.create(ModelViewport.prototype);view.request=()=>{};
  const joints=Array.from({length:3},()=>({scale:[1,1,1],parent:-1,rotation:[0,0,0,1],translation:[0,0,0]}));
  view.setSkeleton({joints,mapping:Uint16Array.of(0xffff,2,0,0xffff,1)},[[{joint:0}],[{joint:2},{joint:1}]]);
  view.poseJoint(2,[0,0,Math.SQRT1_2,Math.SQRT1_2]);
  const other=view.skinMatrixFor({paletteIndex:0});
  assert.ok(Math.abs(other[0]-1)<1e-6 && Math.abs(other[1])<1e-6);
  const selected=view.skinMatrixFor({paletteIndex:1});
  assert.equal(selected.length,32);
  assert.ok(Math.abs(selected[0])<1e-6 && Math.abs(selected[1]-1)<1e-6);
  assert.ok(Math.abs(selected[16]-1)<1e-6 && Math.abs(selected[17])<1e-6);
  assert.equal(view.skinMatrixFor({paletteIndex:9}).length,0);
});
test("skin matrices are capped to byte-addressable slots and cached until the pose or skeleton changes",()=>{
  const view=Object.create(ModelViewport.prototype);view.request=()=>{};
  const joints=[{scale:[1,1,1],parent:-1,rotation:[0,0,0,1],translation:[0,0,0]}];
  const oversized=Array(65_536).fill({joint:0});
  Object.defineProperty(oversized,86,{get(){throw Error("Unaddressable palette slot accessed");}});
  const skeleton={joints},palettes=[oversized,[{joint:0}]],mesh={paletteIndex:0};
  view.setSkeleton(skeleton,palettes);
  const bind=view.skinMatrixFor(mesh);
  assert.equal(bind.length,86*16);
  assert.equal(view.skinMatrixFor(mesh),bind);
  assert.notEqual(view.skinMatrixFor({paletteIndex:1}),bind);
  view.poseJoint(0,[0,0,Math.SQRT1_2,Math.SQRT1_2]);
  const posed=view.skinMatrixFor(mesh);
  assert.notEqual(posed,bind);
  assert.ok(Math.abs(posed[1]-1)<1e-6);
  assert.equal(view.skinMatrixFor(mesh),posed);
  view.setSkeleton(skeleton,palettes);
  assert.notEqual(view.skinMatrixFor(mesh),posed);
  assert.ok(Math.abs(view.skinMatrixFor(mesh)[0]-1)<1e-6);
});
test("posed wireframes use skinning and check GPU capacity before calculating or uploading matrices",()=>{
  const view=Object.create(ModelViewport.prototype),noop=()=>{},states=[],uploads=[];
  const joints=[{scale:[1,1,1],parent:-1,rotation:[0,0,0,1],translation:[0,0,0]}];
  view.request=noop;view.setSkeleton({joints},[[{joint:0},{joint:0}]]);
  view.poseJoint(0,[0,0,Math.SQRT1_2,Math.SQRT1_2]);
  let capacity=1,calculations=0;
  const calculate=view.skinMatrixFor.bind(view);
  view.skinMatrixFor=mesh=>{calculations++;return calculate(mesh);};
  view.gl={
    COLOR_BUFFER_BIT:1,DEPTH_BUFFER_BIT:2,DEPTH_TEST:3,CULL_FACE:4,LINES:5,UNSIGNED_INT:7,
    ELEMENT_ARRAY_BUFFER:8,TEXTURE1:9,TEXTURE0:10,TEXTURE_2D:11,RGBA32F:12,RGBA:13,FLOAT:14,
    TEXTURE_MIN_FILTER:15,TEXTURE_MAG_FILTER:16,NEAREST:17,MAX_TEXTURE_SIZE:18,
    viewport:noop,clearColor:noop,clear:noop,enable:noop,disable:noop,useProgram:noop,
    uniformMatrix4fv:noop,uniform3fv:noop,uniform1f:noop,uniform4fv:noop,bindVertexArray:noop,bindBuffer:noop,
    uniform1i:(loc,value)=>{if(loc==="skin")states.push(value);},drawElements:mode=>assert.equal(mode,5),
    getParameter:()=>capacity,createTexture:()=>({}),activeTexture:noop,bindTexture:noop,texParameteri:noop,
    texImage2D:(...args)=>uploads.push(args.at(-1))
  };
  Object.assign(view,{canvas:{clientWidth:100,clientHeight:100,width:100,height:100},loc:{uSkinned:"skin"},
    grid:false,wire:true,selected:-1,box:{center:[0,0,0],scale:1},pan:[0,0,0],yaw:0,pitch:0,distance:4,
    meshes:[0,1].map(index=>({index,paletteIndex:0,skinned:true,vao:{},lb:{},lineCount:6})),
    wireBuffer:noop});
  const original=globalThis.devicePixelRatio;
  try {
    globalThis.devicePixelRatio=1;
    view.draw();
    assert.deepEqual(states,[0,0]);assert.equal(calculations,0);assert.equal(uploads.length,0);
    states.length=0;capacity=2;view.draw();
    assert.deepEqual(states,[1,1]);assert.equal(calculations,1);assert.equal(uploads.length,1);
    assert.ok(Math.abs(uploads[0][1]-1)<1e-6,"wireframe uses the posed transform");
  } finally {
    if(original===undefined)delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio=original;
  }
});
test("bone texture sampler uses high precision",async()=>{
  const source=await readFile(new URL("../src/renderer.js",import.meta.url),"utf8");
  assert.match(source,/uniform highp sampler2D uBones/);
});
test("specular and rim lighting use the current camera in the same space as the vertices",async()=>{
  const source=await readFile(new URL("../src/renderer.js",import.meta.url),"utf8");
  assert.match(source,/vPosition=\(position\.xyz-uCenter\)\*uScale/);
  assert.match(source,/viewDir=normalize\(uEye-vPosition\)/);
  assert.match(source,/dot\(n,viewDir\)/);
  assert.match(source,/keyDir\+viewDir/);
  const view=Object.create(ModelViewport.prototype),eyes=[],noop=()=>{};
  view.gl={viewport:noop,clearColor:noop,clear:noop,enable:noop,disable:noop,useProgram:noop,bindVertexArray:noop,
    uniformMatrix4fv:noop,uniform1i:noop,uniform1f:noop,uniform3fv:(loc,value)=>{if(loc==="eye")eyes.push([...value]);},
    COLOR_BUFFER_BIT:1,DEPTH_BUFFER_BIT:2};
  view.canvas={clientWidth:100,clientHeight:100,width:100,height:100};
  Object.assign(view,{loc:{uEye:"eye"},grid:false,meshes:[],box:{center:[0,0,0],scale:1},pan:[1,2,3],yaw:0,pitch:0,distance:4});
  const original=globalThis.devicePixelRatio;
  try {
    globalThis.devicePixelRatio=1;view.draw();view.yaw=Math.PI/2;view.draw();
  } finally {
    if(original===undefined)delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio=original;
  }
  assert.deepEqual(eyes[0],[1,2,7]);
  assert.ok(eyes[1].every((x,i)=>Math.abs(x-[5,2,3][i])<1e-6));
});
test("the viewport clears a previously valid skeleton when a bind pose is invalid",()=>{
  const view=Object.create(ModelViewport.prototype);view.request=()=>{};
  const joint={scale:[1,1,1],parent:-1,rotation:[0,0,0,1],translation:[0,0,0]};
  assert.equal(view.setSkeleton({joints:[joint]},[[{joint:0}]]),true);
  assert.equal(view.setSkeleton({joints:[{...joint,scale:[1,0,1]}]},[[{joint:0}]]),false);
  assert.equal(view.skeleton,null);assert.equal(view.invBind,null);assert.equal(view.skinWorlds,null);
});
test("joint traversal handles the maximum supported skeleton depth",()=>{
  const joints=Array.from({length:4096},(_,i)=>({
    scale:[1,1,1],parent:i?i-1:-1,rotation:[0,0,0,1],translation:[1,0,0]
  })).reverse();
  // Reverse the storage order while keeping parent indices consistent.
  joints.forEach((j,i)=>{j.parent=i===4095?-1:i+1;});
  assert.equal(computeWorlds(joints)[0][12],4096);
});

test("parsed submesh palette survives GPU upload",()=>{
  const model=parseG1M(g1m({skeleton:3,mapping:[2,0,1],palettes:[[0],[2,1]],
    paletteIndex:1,materialIndex:7,blend:true,jointValue:3}));
  const view=Object.create(ModelViewport.prototype);
  const noop=()=>{};
  view.gl={ARRAY_BUFFER:1,ELEMENT_ARRAY_BUFFER:2,FLOAT:3,UNSIGNED_BYTE:4,
    createVertexArray:()=>({}),bindVertexArray:noop,bindBuffer:noop,
    enableVertexAttribArray:noop,vertexAttribPointer:noop};
  view.attrs=[0,1,2];view.skinAttrs=[3,4];view.buffer=()=>({});view.request=noop;
  view.setSkeleton(model.skeleton,model.palettes);
  const mesh=view.upload(model.submeshes[0]);
  assert.equal(mesh.skinned,true);
  assert.equal(mesh.paletteIndex,1);
  assert.equal(view.skinMatrixFor(mesh).length,32);
});

test("grid drawing clears skinning state left by a previous frame",()=>{
  const view=Object.create(ModelViewport.prototype);
  const noop=()=>{},gridStates=[];
  let skinned=0;
  view.gl={
    COLOR_BUFFER_BIT:1,DEPTH_BUFFER_BIT:2,DEPTH_TEST:3,CULL_FACE:4,LINES:5,
    TRIANGLES:6,UNSIGNED_INT:7,ELEMENT_ARRAY_BUFFER:8,TEXTURE1:9,TEXTURE0:10,
    TEXTURE_2D:11,RGBA32F:12,RGBA:13,FLOAT:14,TEXTURE_MIN_FILTER:15,
    TEXTURE_MAG_FILTER:16,NEAREST:17,MAX_TEXTURE_SIZE:18,
    viewport:noop,clearColor:noop,clear:noop,enable:noop,disable:noop,useProgram:noop,
    uniformMatrix4fv:noop,uniform3fv:noop,uniform3f:noop,uniform1f:noop,
    uniform4f:noop,uniform4fv:noop,bindVertexArray:noop,bindBuffer:noop,
    uniform1i:(loc,value)=>{if(loc==="uSkinned")skinned=value;},
    drawArrays:()=>gridStates.push(skinned),drawElements:noop,
    getParameter:()=>4096,createTexture:()=>({}),activeTexture:noop,bindTexture:noop,
    texImage2D:noop,texParameteri:noop
  };
  view.canvas={clientWidth:100,clientHeight:100,width:100,height:100};
  view.loc={uSkinned:"uSkinned"};view.grid=true;view.gridMesh={vao:{},count:4};
  view.wire=false;view.selected=-1;view.skeleton={};view.palettes=[[{joint:0}]];view.skinMatrixFor=()=>new Float32Array(16);
  view.box={center:[0,0,0],scale:1};view.pan=[0,0,0];
  view.yaw=0;view.pitch=0;view.distance=4;
  view.meshes=[{index:0,paletteIndex:0,skinned:true,vao:{},ib:{},color:[1,1,1,1]}];
  const original=globalThis.devicePixelRatio;
  try {
    globalThis.devicePixelRatio=1;
    view.draw();assert.equal(skinned,1);
    view.draw();
  } finally {
    if(original===undefined)delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio=original;
  }
  assert.deepEqual(gridStates,[0,0]);
});
