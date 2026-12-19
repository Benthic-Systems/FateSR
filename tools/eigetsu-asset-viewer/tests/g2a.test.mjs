// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {parseMotion,sampleTrack,expmapRotation,samplePose} from "../src/g2a.js";
import {computeWorlds} from "../src/renderer.js";

// Entirely synthetic G2A bytes. No game data is embedded.
function u16(n) { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function cat(...parts) { return Buffer.concat(parts.flat()); }
function align4(b) { return b.length % 4 ? cat(b, Buffer.alloc(4 - b.length % 4)) : b; }

// rows: [exponent, x, y, z] for c1..c4; mantissas are signed 20-bit integers.
function record(rows) {
  const out = Buffer.alloc(32);
  rows.forEach(([exponent, x, y, z], r) => {
    const enc = n => n < 0 ? n + 0x100000 : n;
    const X = enc(x), Y = enc(y), Z = enc(z);
    const high = ((exponent & 0xF) << 28) | (X << 8) | (Y >>> 12);
    const low = ((Y & 0xFFF) << 20) | Z;
    out.writeUInt32LE(low >>> 0, r * 8); out.writeUInt32LE(high >>> 0, r * 8 + 4);
  });
  return out;
}
const constant = (x, y, z) => record([[15, x, y, z], [15, 0, 0, 0], [15, 0, 0, 0], [15, 0, 0, 0]]);

// bones: [{boneId, tracks: [{channel, frames, firstRecord}]}], records: Buffer[].
function buildMotion({version = "0400", fps = 60, length = 10, bones = [], records = [], tableBytes, timingBytes} = {}) {
  const wide = version === "0500", entries = [], parts = [];
  let cursor = 0;
  for (const bone of bones) {
    entries.push((((cursor << (wide ? 12 : 14)) | (bone.boneId << 4) | bone.tracks.length) >>> 0));
    for (const track of bone.tracks) {
      const block = align4(cat(u16(track.channel ?? 0), u16(track.frames.length), u32(track.firstRecord ?? 0),
        ...track.frames.map(u16)));
      parts.push(block); cursor += block.length;
    }
  }
  const table = cat(...entries.map(u32)), timing = cat(parts);
  const header = Buffer.alloc(0x20);
  header.write("_A2G"); header.write(version, 4); header.writeFloatLE(fps, 12);
  header.writeUInt32LE(((length & 0x3FFF) | ((tableBytes ?? table.length) << 18)) >>> 0, 16);
  header.writeUInt32LE(timingBytes ?? timing.length, 20);
  return cat(header, table, timing, records);
}

test("G2A parses the header, bone directory and curve records", () => {
  const rows = [[15, 1, 2, 3], [14, 2, 0, 0], [15, 0, 0, 0], [15, 0, 0, 0]];
  const file = buildMotion({
    length: 10,
    bones: [{boneId: 3, tracks: [{channel: 0, frames: [0, 10], firstRecord: 0}]}],
    records: [record(rows), record(rows)]
  });
  const m = parseMotion(file);
  assert.equal(m.kind, "motion"); assert.equal(m.format, "G2A");
  assert.equal(m.version, "0400"); assert.equal(m.fps, 60);
  assert.equal(m.length, 10); assert.equal(m.recordCount, 2);
  assert.equal(m.bones.length, 1); assert.equal(m.bones[0].boneId, 3);
  const t = m.bones[0].tracks[0];
  assert.equal(t.channel, 0); assert.equal(t.firstRecord, 0);
  assert.deepEqual([...t.frames], [0, 10]);
  assert.equal(t.coefs.length, 2);
  assert.deepEqual(t.coefs[0], [[1, 2, 3], [1, 0, 0], [0, 0, 0], [0, 0, 0]]);
});

test("G2A 0500 reads the shorter bone ID and track offset fields", () => {
  const m = parseMotion(buildMotion({
    version: "0500",
    bones: [{boneId: 0xA2, tracks: [{channel: 1, frames: [0], firstRecord: 0}]}],
    records: [constant(4, 5, 6)]
  }));
  assert.equal(m.version, "0500");
  assert.equal(m.bones[0].boneId, 0xA2);
  assert.equal(m.bones[0].tracks[0].channel, 1);
});

test("G2A bone IDs wrap when the raw ID decreases", () => {
  const a = parseMotion(buildMotion({bones: [{boneId: 0x3FF, tracks: []}, {boneId: 0, tracks: []}]}));
  assert.deepEqual(a.bones.map(b => b.boneId), [1023, 1024]);
  const b = parseMotion(buildMotion({version: "0500", bones: [{boneId: 0xFF, tracks: []}, {boneId: 2, tracks: []}]}));
  assert.deepEqual(b.bones.map(x => x.boneId), [255, 258]);
});

test("G2A rejects bad magic, versions, frame rates and truncation", () => {
  const valid = buildMotion({bones: [{boneId: 1, tracks: [{channel: 0, frames: [0]}]}], records: [constant(0, 0, 0)]});
  assert.throws(() => parseMotion(Buffer.alloc(0)), /G2A binary range/);
  const magic = Buffer.from(valid); magic.write("G2A_");
  assert.throws(() => parseMotion(magic), /G2A motion file/);
  const version = Buffer.from(valid); version.write("0300", 4);
  assert.throws(() => parseMotion(version), /Unsupported G2A version/);
  const fps = Buffer.from(valid); fps.writeFloatLE(0, 12);
  assert.throws(() => parseMotion(fps), /frame rate/);
  assert.throws(() => parseMotion(valid.subarray(0, 0x22)), /exceeds the file/);
  assert.throws(() => parseMotion(valid.subarray(0, valid.length - 10)), /missing curve records/);
});

test("G2A rejects oversized tables, key counts and record ranges", () => {
  assert.throws(() => parseMotion(buildMotion({tableBytes: 0x3FFC, bones: [{boneId: 0, tracks: []}]})), /timing table exceeds/);
  const many = buildMotion({bones: [{boneId: 0, tracks: [{channel: 0, frames: Array.from({length: 4097}, (_, i) => i)}]}]});
  assert.throws(() => parseMotion(many), /key limit/);
  const range = buildMotion({bones: [{boneId: 0, tracks: [{channel: 0, frames: [0, 1], firstRecord: 1}]}], records: [constant(0, 0, 0)]});
  assert.throws(() => parseMotion(range), /missing curve records/);
  const timing = buildMotion({bones: [{boneId: 0, tracks: [{channel: 0, frames: [0, 1]}]}], timingBytes: 8});
  assert.throws(() => parseMotion(timing), /G2A binary range/);
});

test("G2A samples cubic segments and clamps to the clip", () => {
  const track = {frames: [0, 10, 20], coefs: [
    [[0, 0, 0], [1, 0, 0], [0, 0, 0], [0, 0, 0]],
    [[5, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
    [[0, 0, 0], [0, 1, 0], [0, 0, 0], [0, 0, 0]]
  ]};
  assert.deepEqual(sampleTrack(track, 20, -5), [0, 0, 0]);
  assert.deepEqual(sampleTrack(track, 20, 5), [0.5, 0, 0]);
  assert.deepEqual(sampleTrack(track, 20, 10), [5, 0, 0]);
  assert.deepEqual(sampleTrack(track, 20, 15), [5, 0, 0]);
  assert.deepEqual(sampleTrack(track, 20, 25), [0, 1, 0]);
  const cubic = {frames: [0], coefs: [[[1, 0, 0], [0, 0, 0], [0, 0, 0], [1, 0, 0]]]};
  assert.deepEqual(sampleTrack(cubic, 10, 5), [1.125, 0, 0]);
  assert.deepEqual(sampleTrack({frames: [], coefs: []}, 10, 5), [0, 0, 0]);
});

test("exponential map returns unit quaternions", () => {
  assert.deepEqual(expmapRotation([0, 0, 0]), [0, 0, 0, 1]);
  const q = expmapRotation([0, 0, Math.PI / 2]);
  assert.ok(Math.abs(q[2] - Math.SQRT1_2) < 1e-12 && Math.abs(q[3] - Math.SQRT1_2) < 1e-12);
  assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-12);
  const half = expmapRotation([Math.PI, 0, 0]);
  assert.ok(Math.abs(half[0] - 1) < 1e-12 && Math.abs(half[3]) < 1e-12);
  assert.throws(() => expmapRotation([0, 0]), /three finite/);
});

test("G2A poses resolve through the G1MS global-to-local mapping", () => {
  const file = buildMotion({
    length: 10,
    bones: [
      {boneId: 0, tracks: [{channel: 0, frames: [0], firstRecord: 0}]},
      {boneId: 1, tracks: [{channel: 0, frames: [0], firstRecord: 1}]},
      {boneId: 2, tracks: [{channel: 1, frames: [0], firstRecord: 2}]},
      {boneId: 3, tracks: [{channel: 2, frames: [0], firstRecord: 3}]}
    ],
    records: [constant(1, 0, 0), constant(9, 9, 9), constant(1, 2, 3), constant(2, 2, 2)]
  });
  const motion = parseMotion(file);
  const skeleton = {joints: new Array(4), mapping: Uint16Array.of(2, 0xFFFF, 1, 7)};
  const pose = samplePose(motion, skeleton, 0);
  assert.equal(pose.size, 2);
  assert.deepEqual([...pose.get(2).rotation], expmapRotation([1, 0, 0]));
  assert.deepEqual(pose.get(1).translation, [1, 2, 3]);
  assert.equal(pose.has(0), false);
  assert.equal(pose.has(3), false);
  assert.equal(samplePose(motion, {}, 0).size, 0);
});

test("world transforms accept full TRS pose overrides and legacy quaternions", () => {
  const joints = [
    {scale: [1, 1, 1], parent: -1, rotation: [0, 0, 0, 1], translation: [10, 0, 0], w: 0},
    {scale: [1, 1, 1], parent: 0, rotation: [0, 0, 0, 1], translation: [0, 1, 0], w: 0}
  ];
  const worlds = computeWorlds(joints, new Map([[0, {translation: [1, 2, 3], scale: [2, 2, 2]}]]));
  assert.deepEqual([...worlds[0].slice(12, 15)], [1, 2, 3]);
  assert.deepEqual([worlds[0][0], worlds[0][5], worlds[0][10]], [2, 2, 2]);
  assert.deepEqual([...worlds[1].slice(12, 15)], [1, 4, 3]);
  const half = Math.SQRT1_2;
  const legacy = computeWorlds(joints, new Map([[0, [0, 0, half, half]]]));
  assert.deepEqual([...legacy[0].slice(12, 15)], [10, 0, 0]);
  assert.ok(Math.abs(legacy[0][0]) < 1e-6 && Math.abs(legacy[0][1] - 1) < 1e-6);
  assert.deepEqual([...computeWorlds(joints)[0].slice(12, 15)], [10, 0, 0]);
});
