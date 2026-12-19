// SPDX-License-Identifier: GPL-3.0-only
export const IDENTITY=new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
function quatMatrix([x,y,z,w]) {
  const xx=x*x,yy=y*y,zz=z*z,xy=x*y,xz=x*z,yz=y*z,xw=x*w,yw=y*w,zw=z*w;
  return new Float32Array([
    1-2*(yy+zz), 2*(xy+zw), 2*(xz-yw), 0,
    2*(xy-zw), 1-2*(xx+zz), 2*(yz+xw), 0,
    2*(xz+yw), 2*(yz-xw), 1-2*(xx+yy), 0,
    0,0,0,1
  ]);
}
function trs(translation,rotation,scale) {
  const m=quatMatrix(rotation);
  for(let i=0;i<3;i++){m[i]*=scale[0];m[4+i]*=scale[1];m[8+i]*=scale[2];}
  m[12]=translation[0];m[13]=translation[1];m[14]=translation[2];
  return m;
}
export function multiply(a,b) {
  const c=new Float32Array(16);
  for(let j=0;j<4;j++)for(let i=0;i<4;i++)for(let k=0;k<4;k++)c[j*4+i]+=a[k*4+i]*b[j*4+k];
  return c;
}
function invertAffine(m) {
  if(!m.every(Number.isFinite))return null;
  const a=m[0],b=m[1],c=m[2],d=m[4],e=m[5],f=m[6],g=m[8],h=m[9],i=m[10];
  const A=e*i-f*h, B=f*g-d*i, C=d*h-e*g;
  const det=a*A+b*B+c*C;
  const magnitude=Math.hypot(a,b,c)*Math.hypot(d,e,f)*Math.hypot(g,h,i);
  if(!magnitude || !Number.isFinite(det) || Math.abs(det)<=magnitude*1e-6)return null;
  const s=1/det;
  const r00=A*s, r01=(c*h-b*i)*s, r02=(b*f-c*e)*s;
  const r10=B*s, r11=(a*i-c*g)*s, r12=(c*d-a*f)*s;
  const r20=C*s, r21=(b*g-a*h)*s, r22=(a*e-b*d)*s;
  const tx=m[12],ty=m[13],tz=m[14];
  const inverse=new Float32Array([
    r00,r01,r02,0, r10,r11,r12,0, r20,r21,r22,0,
    -(r00*tx+r10*ty+r20*tz),-(r01*tx+r11*ty+r21*tz),-(r02*tx+r12*ty+r22*tz),1
  ]);
  return inverse.every(Number.isFinite)?inverse:null;
}
// Resolve parents without recursion so deep skeletons cannot overflow the stack.
export function computeWorlds(joints,pose=new Map()) {
  const worlds=new Array(joints.length),active=new Uint8Array(joints.length);
  for(let i=0;i<joints.length;i++) {
    if(worlds[i])continue;
    const chain=[];let index=i;
    while(Number.isInteger(index) && index>=0 && index<joints.length && !worlds[index] && !active[index]) {
      active[index]=1;chain.push(index);index=joints[index].parent;
    }
    let parent=worlds[index]??IDENTITY;
    while(chain.length) {
      const j=chain.pop(),joint=joints[j];
      parent=worlds[j]=multiply(parent,trs(joint.translation,pose.get(j)??joint.rotation,joint.scale));
      active[j]=0;
    }
  }
  return worlds;
}
// A malformed bind pose must never turn into an identity inverse silently.
export function bindTransforms(joints) {
  const state=new Uint8Array(joints.length);
  for(let i=0;i<joints.length;i++) {
    const j=joints[i];
    if(![...j.scale,...j.rotation,...j.translation].every(Number.isFinite) ||
       (j.w!==undefined && !Number.isFinite(j.w)) ||
       j.scale.some(x=>x===0) || Math.hypot(...j.rotation)===0 ||
       !Number.isInteger(j.parent) || j.parent< -1 || j.parent>=joints.length)
      throw new Error("Invalid skeleton bind transform or parent; skinning is disabled.");
    let index=i;
    while(index!==-1 && state[index]===0) {state[index]=1;index=joints[index].parent;}
    if(index!==-1 && state[index]===1)throw new Error("Cyclic skeleton parents; skinning is disabled.");
    index=i;
    while(index!==-1 && state[index]===1) {state[index]=2;index=joints[index].parent;}
  }
  const worlds=computeWorlds(joints),inverses=worlds.map(invertAffine);
  if(inverses.some(m=>!m))throw new Error("Non-invertible skeleton bind transform; skinning is disabled.");
  return {worlds,inverses};
}
